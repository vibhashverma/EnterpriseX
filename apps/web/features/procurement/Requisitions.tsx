'use client';
import { useState, type FormEvent } from 'react';
import { useAuth } from '@/lib/auth';
import { post, qs, useAction, useApi, useLookups } from '@/lib/hooks';
import { fmtDate, fmtMoney, fmtQty } from '@/lib/format';
import { fieldErrors, requisitionSchema } from '@/lib/schemas';
import { Button, Card, DataTable, ErrorState, Field, Loading, Pager, QueryView, SelectInput, StatusBadge } from '@/components/ui';
import { emptyLine, LinesEditor, type LineDraft } from '../shared/LinesEditor';

const PAGE = 15;
interface Req { id: string; number: string; status: string; total: string; department: string; requested_by_name: string; created_at: string }

function Detail({ id }: { id: string }) {
  const { can } = useAuth(); const lk = useLookups(); const vendors = useApi<{ data: { id: string; code: string; name: string }[] }>(['vendors', 'all'], '/procurement/vendors?limit=100');
  const q = useApi<{ id: string; number: string; status: string; total: string; branch_id: string; lines: { id: string; sku: string; name: string; qty: string; est_unit_price: string }[] }>(['req', id], `/procurement/requisitions/${id}`);
  const [conv, setConv] = useState({ vendorId: '', warehouseId: '' }); const [open, setOpen] = useState(false);
  const submit = useAction(() => post<{ total: string }>(`/procurement/requisitions/${id}/submit`), { success: (r) => `Submitted for approval (estimated ${fmtMoney(r.total)})`, invalidate: [['req'], ['appr']] });
  const convert = useAction((b: object) => post<{ number: string }>(`/procurement/requisitions/${id}/convert`, b), { success: (r) => `Draft purchase order ${r.number} created`, invalidate: [['req'], ['po']], onSuccess: () => setOpen(false) });
  if (q.isLoading || lk.isLoading) return <Loading />; if (q.isError) return <ErrorState message={(q.error as Error).message} />;
  const rq = q.data!;
  return (
    <Card title={<span className="flex items-center gap-2">{rq.number} <StatusBadge status={rq.status} /></span>} actions={<>
      {rq.status === 'draft' && can('procurement:write') && <Button onClick={() => submit.mutate()} busy={submit.isPending}>Submit for approval</Button>}
      {rq.status === 'approved' && can('procurement:write') && <Button variant="secondary" onClick={() => setOpen(!open)}>Convert to purchase order</Button>}</>}>
      <p className="mb-2 text-sm text-slate-600">Estimated total <strong>{fmtMoney(rq.total)}</strong>. Approval limits and segregation of duties apply; the PO created from this requisition follows its own approval.</p>
      <DataTable caption="Requisition lines" rows={rq.lines} cols={[{ key: 'sku', header: 'SKU' }, { key: 'name', header: 'Item' }, { key: 'qty', header: 'Quantity', numeric: true, render: (l) => fmtQty(l.qty) }, { key: 'est_unit_price', header: 'Est. unit price', numeric: true, render: (l) => fmtMoney(l.est_unit_price) }]} />
      {open && (
        <form className="mt-4 flex flex-wrap items-end gap-3 rounded-md border border-blue-200 bg-blue-50 p-3" aria-label="Convert requisition" onSubmit={(e) => { e.preventDefault(); convert.mutate({ ...conv, branchId: rq.branch_id }); }}>
          <Field label="Vendor">{(p) => <SelectInput {...p} required value={conv.vendorId} onChange={(e) => setConv({ ...conv, vendorId: e.target.value })}><option value="">Select…</option>{vendors.data?.data.map((v) => <option key={v.id} value={v.id}>{v.code} — {v.name}</option>)}</SelectInput>}</Field>
          <Field label="Receiving warehouse">{(p) => <SelectInput {...p} required value={conv.warehouseId} onChange={(e) => setConv({ ...conv, warehouseId: e.target.value })}><option value="">Select…</option>{lk.data!.warehouses.filter((w) => w.branch_id === rq.branch_id).map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}</SelectInput>}</Field>
          <Button type="submit" busy={convert.isPending} disabled={!conv.vendorId || !conv.warehouseId}>Create draft PO</Button>
        </form>
      )}
    </Card>
  );
}

export function Requisitions() {
  const { can } = useAuth(); const lk = useLookups(); const [page, setPage] = useState(1); const [sel, setSel] = useState<string | null>(null); const [creating, setCreating] = useState(false);
  const q = useApi<{ data: Req[] }>(['req', page], `/procurement/requisitions${qs({ limit: PAGE, page })}`);
  const [dept, setDept] = useState(''); const [lines, setLines] = useState<LineDraft[]>([emptyLine()]); const [errors, setErrors] = useState<Record<string, string>>({});
  const create = useAction((b: object) => post<{ id: string; number: string }>('/procurement/requisitions', b), { success: (r) => `Requisition ${r.number} created`, invalidate: [['req']], onSuccess: (r) => { setCreating(false); setSel(r.id); setLines([emptyLine()]); } });
  function go(e: FormEvent) {
    e.preventDefault(); const body = { departmentId: dept, lines: lines.map((l) => ({ itemId: l.itemId, qty: l.qty.trim(), estUnitPrice: l.unitPrice.trim() })) };
    const r = requisitionSchema.safeParse(body); if (!r.success) return setErrors(fieldErrors(r.error)); setErrors({}); create.mutate(body);
  }
  return (
    <div className="space-y-4">
      {creating && lk.data && (
        <Card title="New purchase requisition"><form onSubmit={go} noValidate className="space-y-4" aria-label="New purchase requisition">
          <Field label="Department" error={errors.departmentId}>{(p) => <SelectInput {...p} value={dept} onChange={(e) => setDept(e.target.value)}><option value="">Select…</option>{lk.data!.departments.map((d) => <option key={d.id} value={d.id}>{lk.data!.branches.find((b) => b.id === d.branch_id)?.code} / {d.code} — {d.name}</option>)}</SelectInput>}</Field>
          <LinesEditor lines={lines} setLines={setLines} lookups={lk.data} errors={Object.fromEntries(Object.entries(errors).map(([k, v]) => [k.replace('estUnitPrice', 'unitPrice'), v]))} showTax={false} priceLabel="Estimated unit price" />
          <div className="flex gap-2"><Button type="submit" busy={create.isPending}>Create draft</Button><Button type="button" variant="secondary" onClick={() => setCreating(false)}>Cancel</Button></div>
        </form></Card>
      )}
      <Card title="Purchase requisitions" actions={can('procurement:write') && <Button onClick={() => setCreating(true)}>New requisition</Button>}>
        <QueryView q={q} empty={(d) => d.data.length === 0}>{(d) => <><DataTable caption="Purchase requisitions" rows={d.data} selectedId={sel} onRowClick={(r) => setSel(r.id)} cols={[{ key: 'number', header: 'Number' }, { key: 'department', header: 'Department' }, { key: 'requested_by_name', header: 'Requested by' }, { key: 'status', header: 'Status', render: (r) => <StatusBadge status={r.status} /> }, { key: 'total', header: 'Estimated total', numeric: true, render: (r) => fmtMoney(r.total) }, { key: 'created_at', header: 'Created', render: (r) => fmtDate(r.created_at) }]} /><Pager page={page} setPage={setPage} hasMore={d.data.length === PAGE} /></>}</QueryView>
      </Card>
      {sel && <Detail key={sel} id={sel} />}
    </div>
  );
}
