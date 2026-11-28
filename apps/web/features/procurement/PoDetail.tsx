'use client';
import { useMemo, useState, type FormEvent } from 'react';
import { useAuth } from '@/lib/auth';
import { api, downloadFile, errorMessage, newIdempotencyKey } from '@/lib/api';
import { post, useAction, useApi, useLookups } from '@/lib/hooks';
import { fmtDate, fmtMoney, fmtQty, today } from '@/lib/format';
import { fieldErrors, receiptSchema, vendorInvoiceSchema } from '@/lib/schemas';
import { Button, Card, DataTable, ErrorState, Field, Loading, StatusBadge, TextInput, useToast } from '@/components/ui';

interface PoLine { id: string; line_no: number; item_id: string; qty: string; unit_price: string; received_qty: string; invoiced_qty: string; tolerance_pct: string }
interface Po { id: string; number: string; status: string; subtotal: string; tax_total: string; total: string; vendor_id: string; lines: PoLine[] }

/** Remaining = a - b on decimal strings via BigInt scaling (display defaults only; server validates). */
const rem = (a: string, b: string) => { const S = 10000n; const p = (x: string) => { const [i, f = ''] = x.split('.'); return BigInt(i) * S + BigInt((f + '0000').slice(0, 4)); }; const d = p(a) - p(b); const v = d < 0n ? 0n : d; return `${v / S}.${(v % S).toString().padStart(4, '0')}`.replace(/\.?0+$/, '') || '0'; };

export function PoDetail({ id }: { id: string }) {
  const { can } = useAuth(); const lk = useLookups(); const toast = useToast();
  const q = useApi<Po>(['po', id], `/procurement/purchase-orders/${id}`);
  const ack = useApi<{ mock: boolean; acknowledgement: { status: string; vendor_ref: string } | null }>(['po', id, 'ack'], `/integrations/purchase-orders/${id}/acknowledgement`);
  const docs = useApi<{ data: { id: string; filename: string; size_bytes: number; sha256: string }[] }>(['po', id, 'docs'], `/integrations/documents?entity=purchase_order&entityId=${id}`);
  const [panel, setPanel] = useState<'receive' | 'invoice' | null>(null);
  const refresh = [['po'], ['stock'], ['inv'], ['tb']];
  const submit = useAction(() => post<{ total: string }>(`/procurement/purchase-orders/${id}/submit`), { success: (r) => `Submitted for approval (total ${fmtMoney(r.total)})`, invalidate: refresh });
  const send = useAction(() => post(`/integrations/purchase-orders/${id}/send`), { success: 'Queued for the vendor (MOCK vendor API)', invalidate: [['po', id, 'ack']] });
  const upload = useAction(async (f: File) => {
    const buf = new Uint8Array(await f.arrayBuffer()); let bin = ''; buf.forEach((b) => { bin += String.fromCharCode(b); });
    return post('/integrations/documents', { entity: 'purchase_order', entityId: id, filename: f.name, contentType: f.type || 'application/octet-stream', contentBase64: btoa(bin) });
  }, { success: 'Document attached', invalidate: [['po', id, 'docs']] });

  const names = useMemo(() => new Map((lk.data?.items ?? []).map((i) => [i.id, `${i.sku} — ${i.name}`])), [lk.data]);
  if (q.isLoading || lk.isLoading) return <Loading />;
  if (q.isError) return <ErrorState message={(q.error as Error).message} onRetry={() => q.refetch()} />;
  const po = q.data!; const received = po.lines.some((l) => Number(l.received_qty) > 0);

  return (
    <Card title={<span className="flex items-center gap-2">{po.number} <StatusBadge status={po.status} /></span>}
      actions={<>
        {po.status === 'draft' && can('procurement:write') && <Button onClick={() => submit.mutate()} busy={submit.isPending}>Submit for approval</Button>}
        {['approved', 'partially_received'].includes(po.status) && can('inventory:write') && <Button variant="secondary" onClick={() => setPanel(panel === 'receive' ? null : 'receive')}>Receive goods</Button>}
        {received && can('procurement:write') && <Button variant="secondary" onClick={() => setPanel(panel === 'invoice' ? null : 'invoice')}>Record vendor invoice</Button>}
        {['approved', 'partially_received'].includes(po.status) && can('procurement:write') && <Button variant="ghost" onClick={() => send.mutate()} busy={send.isPending}>Send to vendor (mock)</Button>}
      </>}>
      <p className="mb-2 text-sm text-slate-600">Subtotal {fmtMoney(po.subtotal)} · Tax {fmtMoney(po.tax_total)} · <strong>Total {fmtMoney(po.total)}</strong>{ack.data?.acknowledgement && <> · Vendor: <StatusBadge status={ack.data.acknowledgement.status} /> <span className="text-xs">({ack.data.acknowledgement.vendor_ref}, mock)</span></>}</p>
      <DataTable caption="Purchase order lines" rows={po.lines} cols={[
        { key: 'line_no', header: '#' }, { key: 'item', header: 'Item', render: (l) => names.get(l.item_id) ?? l.item_id },
        { key: 'qty', header: 'Ordered', numeric: true, render: (l) => fmtQty(l.qty) }, { key: 'unit_price', header: 'Unit price', numeric: true, render: (l) => fmtMoney(l.unit_price) },
        { key: 'received_qty', header: 'Received', numeric: true, render: (l) => fmtQty(l.received_qty) }, { key: 'invoiced_qty', header: 'Invoiced', numeric: true, render: (l) => fmtQty(l.invoiced_qty) },
        { key: 'tolerance_pct', header: 'Tolerance %', numeric: true, render: (l) => fmtQty(l.tolerance_pct) },
      ]} />
      {panel === 'receive' && <ReceiveForm po={po} names={names} onDone={() => setPanel(null)} />}
      {panel === 'invoice' && <InvoiceForm po={po} names={names} onDone={() => setPanel(null)} />}
      <div className="mt-4 border-t pt-3">
        <h3 className="mb-2 text-sm font-semibold">Attachments</h3>
        {docs.data?.data.length ? <ul className="mb-2 space-y-1 text-sm">{docs.data.data.map((d) => <li key={d.id}><button className="text-blue-700 underline" onClick={() => downloadFile(`/integrations/documents/${d.id}/download`, d.filename).catch((e) => toast.push('error', errorMessage(e)))}>{d.filename}</button> <span className="text-xs text-slate-500">{Math.ceil(d.size_bytes / 1024)} KB · sha256 {d.sha256.slice(0, 10)}…</span></li>)}</ul> : <p className="mb-2 text-sm text-slate-500">No attachments.</p>}
        {can('procurement:write') && <label className="text-sm">Attach a document (pdf, png, jpeg, csv, txt; max 2 MB) <input type="file" accept=".pdf,.png,.jpg,.jpeg,.csv,.txt" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate(f); e.target.value = ''; }} /></label>}
      </div>
    </Card>
  );
}

function ReceiveForm({ po, names, onDone }: { po: Po; names: Map<string, string>; onDone: () => void }) {
  const [date, setDate] = useState(today()); const [qty, setQty] = useState<Record<string, string>>(() => Object.fromEntries(po.lines.map((l) => [l.id, rem(l.qty, l.received_qty)])));
  const [errors, setErrors] = useState<Record<string, string>>({}); const [key] = useState(newIdempotencyKey);
  const act = useAction((body: object) => post<{ number: string; replayed: boolean; total?: string }>(`/procurement/purchase-orders/${po.id}/receipts`, body, { idempotencyKey: key }), { success: (r) => `Goods receipt ${r.number} posted${r.total ? ` (inventory +${fmtMoney(r.total)})` : ''}`, invalidate: [['po'], ['stock'], ['tb'], ['inv']], onSuccess: onDone });
  function go(e: FormEvent) {
    e.preventDefault();
    const body = { date, lines: po.lines.filter((l) => Number(qty[l.id] || 0) > 0).map((l) => ({ poLineId: l.id, qty: qty[l.id].trim() })) };
    const r = receiptSchema.safeParse(body); if (!r.success) return setErrors(fieldErrors(r.error)); setErrors({}); act.mutate(body);
  }
  return (
    <form onSubmit={go} noValidate className="mt-4 space-y-3 rounded-md border border-blue-200 bg-blue-50 p-3" aria-label="Receive goods">
      <h3 className="text-sm font-semibold">Receive goods — posts stock and Dr Inventory / Cr GRNI</h3>
      {errors.lines && <p role="alert" className="text-xs text-red-700">{errors.lines}</p>}
      <Field label="Receipt date" error={errors.date}>{(p) => <TextInput {...p} type="date" value={date} onChange={(e) => setDate(e.target.value)} />}</Field>
      {po.lines.map((l, i) => <Field key={l.id} label={`${names.get(l.item_id) ?? 'Line'} — quantity (remaining ${fmtQty(rem(l.qty, l.received_qty))})`} error={errors[`lines.${i}.qty`]}>{(p) => <TextInput {...p} inputMode="decimal" value={qty[l.id]} onChange={(e) => setQty({ ...qty, [l.id]: e.target.value })} />}</Field>)}
      <div className="flex gap-2"><Button type="submit" busy={act.isPending}>Post receipt</Button><Button type="button" variant="secondary" onClick={onDone}>Cancel</Button></div>
    </form>
  );
}

function InvoiceForm({ po, names, onDone }: { po: Po; names: Map<string, string>; onDone: () => void }) {
  const [no, setNo] = useState(''); const [date, setDate] = useState(today());
  const [rows, setRows] = useState(() => po.lines.map((l) => ({ poLineId: l.id, qty: rem(l.received_qty, l.invoiced_qty), unitPrice: l.unit_price.replace(/0+$/, '').replace(/\.$/, '') })));
  const [errors, setErrors] = useState<Record<string, string>>({}); const [result, setResult] = useState<{ status: string; number: string; exceptions?: string[] } | null>(null);
  const act = useAction((body: object) => api<{ status: string; number: string; exceptions?: string[] }>('/procurement/vendor-invoices', { method: 'POST', body }), { invalidate: [['po'], ['inv'], ['tb']], onSuccess: setResult });
  function go(e: FormEvent) {
    e.preventDefault();
    const body = { poId: po.id, vendorInvoiceNo: no, invoiceDate: date, lines: rows.filter((r) => Number(r.qty) > 0).map((r) => ({ ...r, qty: r.qty.trim(), unitPrice: r.unitPrice.trim() })) };
    const r = vendorInvoiceSchema.safeParse(body); if (!r.success) return setErrors(fieldErrors(r.error)); setErrors({}); act.mutate(body);
  }
  return (
    <form onSubmit={go} noValidate className="mt-4 space-y-3 rounded-md border border-blue-200 bg-blue-50 p-3" aria-label="Record vendor invoice">
      <h3 className="text-sm font-semibold">Vendor invoice — three-way match against PO and receipts</h3>
      {result && (result.status === 'posted'
        ? <p role="status" className="rounded bg-green-100 p-2 text-sm text-green-900">Invoice {result.number} matched and posted (Dr GRNI + tax / Cr Accounts payable).</p>
        : <div role="alert" className="rounded bg-red-100 p-2 text-sm text-red-900"><p className="font-semibold">Invoice {result.number} stored with a match exception — nothing was posted.</p><ul className="list-disc pl-5">{result.exceptions?.map((x) => <li key={x}>{x}</li>)}</ul></div>)}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Vendor invoice number" error={errors.vendorInvoiceNo}>{(p) => <TextInput {...p} value={no} onChange={(e) => setNo(e.target.value)} />}</Field>
        <Field label="Invoice date" error={errors.invoiceDate}>{(p) => <TextInput {...p} type="date" value={date} onChange={(e) => setDate(e.target.value)} />}</Field>
      </div>
      {rows.map((r, i) => (
        <div key={r.poLineId} className="grid grid-cols-2 gap-3">
          <Field label={`${names.get(po.lines[i].item_id) ?? 'Line'} — invoiced quantity`} error={errors[`lines.${i}.qty`]}>{(p) => <TextInput {...p} inputMode="decimal" value={r.qty} onChange={(e) => setRows(rows.map((x, k) => (k === i ? { ...x, qty: e.target.value } : x)))} />}</Field>
          <Field label="Invoice unit price" hint={`PO price ${fmtMoney(po.lines[i].unit_price)}`} error={errors[`lines.${i}.unitPrice`]}>{(p) => <TextInput {...p} inputMode="decimal" value={r.unitPrice} onChange={(e) => setRows(rows.map((x, k) => (k === i ? { ...x, unitPrice: e.target.value } : x)))} />}</Field>
        </div>
      ))}
      <div className="flex gap-2"><Button type="submit" busy={act.isPending}>Match and post</Button><Button type="button" variant="secondary" onClick={onDone}>Close</Button></div>
    </form>
  );
}
