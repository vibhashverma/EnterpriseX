import { AppError, Db, audit } from '../../db/pool';
import { Principal, approvalLimit, can } from '../../auth/security';

/** Submit a draft PO: computes totals server-side, opens an approval request. */
export async function submitPo(c: Db, p: Principal, poId: string, requestId?: string) {
  const po = (await c.query('SELECT * FROM procurement.purchase_orders WHERE id=$1 AND org_id=$2 FOR UPDATE', [poId, p.orgId])).rows[0];
  if (!po) throw new AppError(404, 'NOT_FOUND', 'Purchase order not found');
  if (!can(p, 'procurement:write', { branchId: po.branch_id, departmentId: po.department_id })) throw new AppError(403, 'FORBIDDEN', 'You do not have permission for this action or resource');
  if (po.status !== 'draft') throw new AppError(409, 'INVALID_STATE', `Purchase order is '${po.status}', only drafts can be submitted`);
  const t = (await c.query(
    `SELECT sum(round(l.qty*l.unit_price,4))::text AS sub,
            sum(round(round(l.qty*l.unit_price,4)*coalesce(t.rate,0)/100,4))::text AS tax
       FROM procurement.po_lines l LEFT JOIN finance.tax_codes t ON t.id=l.tax_code_id WHERE l.po_id=$1`, [poId])).rows[0];
  if (!t.sub) throw new AppError(422, 'VALIDATION', 'Purchase order has no lines');
  const total = (await c.query('SELECT ($1::numeric+$2::numeric)::text s', [t.sub, t.tax])).rows[0].s;
  await c.query("UPDATE procurement.purchase_orders SET status='pending_approval', subtotal=$2, tax_total=$3, total=$4, version=version+1 WHERE id=$1", [poId, t.sub, t.tax, total]);
  const ar = (await c.query(
    `INSERT INTO platform.approval_requests (org_id, doc_type, doc_id, amount, department_id, requested_by) VALUES ($1,'purchase_order',$2,$3,$4,$5) RETURNING id`,
    [p.orgId, poId, total, po.department_id, p.id])).rows[0].id;
  await audit(c, { actor: p.id, requestId, action: 'purchase_order.submit', entity: 'purchase_order', entityId: poId, detail: { total } });
  return { approvalId: ar as string, total };
}

/**
 * Decide an approval. Server enforces: scope, approval limit (escalation required above it),
 * no self-approval, segregation of duties (PO creator can't approve), and single decision under concurrency.
 */
export async function decideApproval(c: Db, p: Principal, approvalId: string, decision: 'approved' | 'rejected', comment: string | undefined, requestId?: string) {
  const ar = (await c.query('SELECT * FROM platform.approval_requests WHERE id=$1 AND org_id=$2 FOR UPDATE', [approvalId, p.orgId])).rows[0];
  if (!ar) throw new AppError(404, 'NOT_FOUND', 'Approval request not found');
  if (ar.status !== 'pending') throw new AppError(409, 'ALREADY_DECIDED', `Approval already ${ar.status}`);
  // The same rules apply to every approvable document: scope, limit/escalation, no self-approval, creator cannot approve.
  const isReq = ar.doc_type === 'requisition';
  const doc = isReq
    ? (await c.query('SELECT r.*, d.branch_id, r.requested_by AS owner FROM procurement.requisitions r JOIN platform.departments d ON d.id=r.department_id WHERE r.id=$1 FOR UPDATE OF r', [ar.doc_id])).rows[0]
    : (await c.query('SELECT *, created_by AS owner FROM procurement.purchase_orders WHERE id=$1 FOR UPDATE', [ar.doc_id])).rows[0];
  if (!doc) throw new AppError(404, 'NOT_FOUND', 'Document not found');
  const res = { branchId: doc.branch_id, departmentId: doc.department_id };
  if (!can(p, 'approvals:decide', res)) throw new AppError(403, 'FORBIDDEN', 'You do not have permission for this action or resource');
  if (ar.requested_by === p.id) throw new AppError(403, 'SELF_APPROVAL', 'You cannot approve a document you submitted');
  if (doc.owner === p.id) throw new AppError(403, 'SEGREGATION_OF_DUTIES', `The creator of a ${isReq ? 'requisition' : 'purchase order'} cannot approve it`);
  if (decision === 'approved') {
    const limit = approvalLimit(p, res);
    if (limit === null || Number(ar.amount) > Number(limit))
      throw new AppError(403, 'APPROVAL_LIMIT_EXCEEDED', `Amount exceeds your approval limit; escalate to a higher approver`, { amount: ar.amount, limit });
  }
  await c.query('UPDATE platform.approval_requests SET status=$2, decided_by=$3, decided_at=now(), comment=$4 WHERE id=$1', [approvalId, decision, p.id, comment ?? null]);
  if (isReq) await c.query('UPDATE procurement.requisitions SET status=$2, version=version+1 WHERE id=$1', [doc.id, decision]);   // a rejected requisition is final
  else await c.query('UPDATE procurement.purchase_orders SET status=$2, version=version+1 WHERE id=$1', [doc.id, decision === 'approved' ? 'approved' : 'draft']);
  await audit(c, { actor: p.id, requestId, action: `approval.${decision}`, entity: isReq ? 'requisition' : 'purchase_order', entityId: doc.id, detail: { amount: ar.amount, comment } });
  return { status: decision };
}
