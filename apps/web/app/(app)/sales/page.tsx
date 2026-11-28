'use client';
import { useMemo, useState, type FormEvent } from 'react';
import { useAuth } from '@/lib/auth';
import { newIdempotencyKey } from '@/lib/api';
import { post, qs, useAction, useApi, useLookups } from '@/lib/hooks';
import { fmtDate, fmtMoney, fmtQty, today } from '@/lib/format';
import { customerSchema, fieldErrors, soSchema } from '@/lib/schemas';
import { Button, Card, DataTable, ErrorState, Field, Loading, Pager, QueryView, SelectInput, StatusBadge, TabPanel, Tabs, TextInput } from '@/components/ui';
import { emptyLine, LinesEditor, type LineDraft } from '@/features/shared/LinesEditor';

const PAGE = 15;
interface SoLine { id: string; line_no: number; item_id: string; qty: string; unit_price: string; shipped_qty: string; invoiced_qty: string }
const dec4 = (x: string) => { const [i, f = ''] = x.split('.'); return BigInt(i) * 10000n + BigInt((f + '0000').slice(0, 4)); };
const sub4 = (a: string, b: string) => { const d = dec4(a) - dec4(b); const v = d < 0n ? 0n : d; return `${v / 10000n}.${(v % 10000n).toString().padStart(4, '0')}`.replace(/\.?0+$/, '') || '0'; };

function OrderForm({ onCreated, onCancel }: { onCreated: (id: string) => void; onCancel: () => void }) {
  const lk = useLookups(); const cust = useApi<{ data: { id: string; code: string; name: string }[] }>(['cust', 'all'], '/sales/customers?limit=100'); const { me } = useAuth();
  const [v, setV] = useState({ customerId: '', branchId: '', departmentId: '', warehouseId: '' }); const [lines, setLines] = useState<LineDraft[]>([emptyLine()]); const [errors, setErrors] = useState<Record<string, string>>({});
  const create = useAction((b: object) => post<{ id: string; number: string }>('/sales/orders', b), { success: (r) => `Sales order ${r.number} created`, invalidate: [['so']], onSuccess: (r) => onCreated(r.id) });
  if (lk.isLoading || cust.isLoading) return <Loading />; if (lk.isError || cust.isError) return <ErrorState message="Could not load reference data" />;
  const L = lk.data!; void me;
  function go(e: FormEvent) {
    e.preventDefault(); const body = { ...v, lines: lines.map((l) => ({ itemId: l.itemId, qty: l.qty.trim(), unitPrice: l.unitPrice.trim(), ...(l.taxCodeId ? { taxCodeId: l.taxCodeId } : {}) })) };
    const r = soSchema.safeParse(body); if (!r.success) return setErrors(fieldErrors(r.error)); setErrors({}); create.mutate(body);
  }
  return (
    <Card title="New sales order"><form onSubmit={go} noValidate className="space-y-4" aria-label="New sales order">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Customer" error={errors.customerId}>{(p) => <SelectInput {...p} value={v.customerId} onChange={(e) => setV({ ...v, customerId: e.target.value })}><option value="">Select…</option>{cust.data!.data.map((c) => <option key={c.id} value={c.id}>{c.code} — {c.name}</option>)}</SelectInput>}</Field>
        <Field label="Branch" error={errors.branchId}>{(p) => <SelectInput {...p} value={v.branchId} onChange={(e) => setV({ ...v, branchId: e.target.value, departmentId: '', warehouseId: '' })}><option value="">Select…</option>{L.branches.map((b) => <option key={b.id} value={b.id}>{b.code}</option>)}</SelectInput>}</Field>
        <Field label="Department" error={errors.departmentId}>{(p) => <SelectInput {...p} value={v.departmentId} onChange={(e) => setV({ ...v, departmentId: e.target.value })}><option value="">Select…</option>{L.departments.filter((d) => d.branch_id === v.branchId).map((d) => <option key={d.id} value={d.id}>{d.code} — {d.name}</option>)}</SelectInput>}</Field>
        <Field label="Shipping warehouse" error={errors.warehouseId}>{(p) => <SelectInput {...p} value={v.warehouseId} onChange={(e) => setV({ ...v, warehouseId: e.target.value })}><option value="">Select…</option>{L.warehouses.filter((w) => w.branch_id === v.branchId).map((w) => <option key={w.id} value={w.id}>{w.code}</option>)}</SelectInput>}</Field>
      </div>
      <LinesEditor lines={lines} setLines={setLines} lookups={L} errors={errors} />
      <div className="flex gap-2"><Button type="submit" busy={create.isPending}>Create draft</Button><Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button></div>
    </form></Card>
  );
}

function OrderDetail({ id }: { id: string }) {
  const { can } = useAuth(); const lk = useLookups(); const q = useApi<{ id: string; number: string; status: string; total: string; lines: SoLine[] }>(['so', id], `/sales/orders/${id}`);
  const stock = useApi<{ data: { sku: string; warehouse: string; available: string }[] }>(['stock'], '/inventory/stock-levels');
  const [panel, setPanel] = useState<'ship' | 'invoice' | null>(null); const [qty, setQty] = useState<Record<string, string>>({}); const [date, setDate] = useState(today()); const [key] = useState(newIdempotencyKey);
  const names = useMemo(() => new Map((lk.data?.items ?? []).map((i) => [i.id, i])), [lk.data]);
  const inv = [['so'], ['stock'], ['sinv'], ['tb'], ['ledger']];
  const confirm = useAction(() => post(`/sales/orders/${id}/confirm`), { success: 'Order confirmed and stock reserved', invalidate: inv });
  const cancel = useAction(() => post(`/sales/orders/${id}/cancel`), { success: 'Order cancelled', invalidate: inv });
  const ship = useAction((lines: object[]) => post<{ number: string; cost: string }>(`/sales/orders/${id}/shipments`, { date, lines }, { idempotencyKey: key }), { success: (r) => `Shipment ${r.number} posted (COGS ${fmtMoney(r.cost)})`, invalidate: inv, onSuccess: () => setPanel(null) });
  const invoice = useAction((lines: object[]) => post<{ number: string; total: string }>(`/sales/orders/${id}/invoices`, { date, lines }), { success: (r) => `Invoice ${r.number} posted (${fmtMoney(r.total)})`, invalidate: inv, onSuccess: () => setPanel(null) });
  if (q.isLoading || lk.isLoading) return <Loading />; if (q.isError) return <ErrorState message={(q.error as Error).message} />;
  const so = q.data!; const open = (l: SoLine, p: 'ship' | 'invoice') => (p === 'ship' ? sub4(l.qty, l.shipped_qty) : sub4(l.shipped_qty, l.invoiced_qty));
  const start = (p: 'ship' | 'invoice') => { setQty(Object.fromEntries(so.lines.map((l) => [l.id, open(l, p)]))); setPanel(p); };
  const lines = () => so.lines.filter((l) => /^\d+(\.\d{1,4})?$/.test(qty[l.id] ?? '') && Number(qty[l.id]) > 0).map((l) => ({ soLineId: l.id, qty: qty[l.id] }));
  return (
    <Card title={<span className="flex items-center gap-2">{so.number} <StatusBadge status={so.status} /></span>} actions={<>
      {so.status === 'draft' && can('sales:write') && <Button onClick={() => confirm.mutate()} busy={confirm.isPending}>Confirm &amp; reserve</Button>}
      {['draft', 'confirmed'].includes(so.status) && can('sales:write') && <Button variant="secondary" onClick={() => cancel.mutate()}>Cancel</Button>}
      {['confirmed', 'partially_shipped'].includes(so.status) && can('inventory:write') && <Button variant="secondary" onClick={() => start('ship')}>Ship</Button>}
      {['partially_shipped', 'shipped', 'invoiced'].includes(so.status) && can('finance:post') && <Button variant="secondary" onClick={() => start('invoice')}>Invoice</Button>}</>}>
      <p className="mb-2 text-sm text-slate-600">Order total (incl. tax): <strong>{fmtMoney(so.total)}</strong></p>
      <DataTable caption="Sales order lines" rows={so.lines} cols={[{ key: 'line_no', header: '#' }, { key: 'item', header: 'Item', render: (l) => names.get(l.item_id)?.sku ?? l.item_id }, { key: 'qty', header: 'Ordered', numeric: true, render: (l) => fmtQty(l.qty) },
        { key: 'avail', header: 'Available now', numeric: true, render: (l) => fmtQty(stock.data?.data.find((s) => s.sku === names.get(l.item_id)?.sku)?.available) }, { key: 'unit_price', header: 'Unit price', numeric: true, render: (l) => fmtMoney(l.unit_price) },
        { key: 'shipped_qty', header: 'Shipped', numeric: true, render: (l) => fmtQty(l.shipped_qty) }, { key: 'invoiced_qty', header: 'Invoiced', numeric: true, render: (l) => fmtQty(l.invoiced_qty) }]} />
      {panel && (
        <form className="mt-4 space-y-3 rounded-md border border-blue-200 bg-blue-50 p-3" aria-label={panel === 'ship' ? 'Ship order' : 'Invoice order'} onSubmit={(e) => { e.preventDefault(); (panel === 'ship' ? ship : invoice).mutate(lines()); }}>
          <h3 className="text-sm font-semibold">{panel === 'ship' ? 'Ship — issues stock at weighted-average cost (Dr COGS / Cr Inventory)' : 'Invoice shipped quantities (Dr Receivable / Cr Revenue + Tax)'}</h3>
          <Field label="Date">{(p) => <TextInput {...p} type="date" value={date} onChange={(e) => setDate(e.target.value)} />}</Field>
          {so.lines.map((l) => <Field key={l.id} label={`${names.get(l.item_id)?.sku ?? 'Line'} quantity (max ${fmtQty(open(l, panel))})`}>{(p) => <TextInput {...p} inputMode="decimal" value={qty[l.id] ?? ''} onChange={(e) => setQty({ ...qty, [l.id]: e.target.value })} />}</Field>)}
          <div className="flex gap-2"><Button type="submit" busy={ship.isPending || invoice.isPending} disabled={lines().length === 0}>{panel === 'ship' ? 'Post shipment' : 'Post invoice'}</Button><Button type="button" variant="secondary" onClick={() => setPanel(null)}>Cancel</Button></div>
        </form>
      )}
    </Card>
  );
}

function Orders() {
  const { can } = useAuth(); const [page, setPage] = useState(1); const [creating, setCreating] = useState(false); const [sel, setSel] = useState<string | null>(null);
  const q = useApi<{ data: { id: string; number: string; status: string; total: string }[] }>(['so', page], `/sales/orders${qs({ limit: PAGE, page })}`);
  return (
    <div className="space-y-4">
      {creating && <OrderForm onCancel={() => setCreating(false)} onCreated={(id) => { setCreating(false); setSel(id); }} />}
      <Card title="Sales orders" actions={can('sales:write') && <Button onClick={() => setCreating(true)}>New sales order</Button>}>
        <QueryView q={q} empty={(d) => d.data.length === 0}>{(d) => <><DataTable caption="Sales orders" rows={d.data} selectedId={sel} onRowClick={(r) => setSel(r.id)} cols={[{ key: 'number', header: 'Number' }, { key: 'status', header: 'Status', render: (r) => <StatusBadge status={r.status} /> }, { key: 'total', header: 'Total', numeric: true, render: (r) => fmtMoney(r.total) }]} /><Pager page={page} setPage={setPage} hasMore={d.data.length === PAGE} /></>}</QueryView>
      </Card>
      {sel && <OrderDetail key={sel} id={sel} />}
    </div>
  );
}

function Customers() {
  const { can } = useAuth(); const [page, setPage] = useState(1); const q = useApi<{ data: { id: string; code: string; name: string; credit_limit: string }[] }>(['cust', page], `/sales/customers${qs({ limit: PAGE, page })}`);
  const [f, setF] = useState({ code: '', name: '', creditLimit: '0' }); const [errors, setErrors] = useState<Record<string, string>>({});
  const create = useAction((b: object) => post('/sales/customers', b), { success: 'Customer created', invalidate: [['cust']], onSuccess: () => setF({ code: '', name: '', creditLimit: '0' }) });
  function go(e: FormEvent) { e.preventDefault(); const r = customerSchema.safeParse(f); if (!r.success) return setErrors(fieldErrors(r.error)); setErrors({}); create.mutate(f); }
  return (
    <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
      <Card title="Customers"><QueryView q={q} empty={(d) => d.data.length === 0}>{(d) => <><DataTable caption="Customers" rows={d.data} cols={[{ key: 'code', header: 'Code' }, { key: 'name', header: 'Name' }, { key: 'credit_limit', header: 'Credit limit', numeric: true, render: (r) => fmtMoney(r.credit_limit) }]} /><Pager page={page} setPage={setPage} hasMore={d.data.length === PAGE} /></>}</QueryView></Card>
      {can('sales:write') && <Card title="Add customer"><form onSubmit={go} noValidate className="space-y-3" aria-label="Add customer">
        <Field label="Code" error={errors.code}>{(p) => <TextInput {...p} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} />}</Field>
        <Field label="Name" error={errors.name}>{(p) => <TextInput {...p} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />}</Field>
        <Field label="Credit limit" error={errors.creditLimit}>{(p) => <TextInput {...p} inputMode="decimal" value={f.creditLimit} onChange={(e) => setF({ ...f, creditLimit: e.target.value })} />}</Field>
        <Button type="submit" busy={create.isPending}>Create customer</Button></form></Card>}
    </div>
  );
}

function SalesInvoices({ withReceipts = false }: { withReceipts?: boolean }) {
  const [page, setPage] = useState(1); const q = useApi<{ data: { id: string; number: string; customer: string; order_number: string; status: string; total: string; amount_paid: string; due_date: string }[] }>(['sinv', page], `/sales/invoices${qs({ limit: PAGE, page })}`);
  const rc = useApi<{ data: { id: string; number: string; customer: string; amount: string; receipt_date: string; status: string }[] }>(['crec'], '/sales/customer-receipts?limit=15', withReceipts);
  return (
    <div className="space-y-4">
      <Card title="Customer invoices & payment status"><QueryView q={q} empty={(d) => d.data.length === 0}>{(d) => <><DataTable caption="Customer invoices" rows={d.data} cols={[{ key: 'number', header: 'Invoice' }, { key: 'order_number', header: 'Order' }, { key: 'customer', header: 'Customer' }, { key: 'status', header: 'Status', render: (r) => <StatusBadge status={r.status} /> },
        { key: 'total', header: 'Total', numeric: true, render: (r) => fmtMoney(r.total) }, { key: 'amount_paid', header: 'Paid', numeric: true, render: (r) => fmtMoney(r.amount_paid) }, { key: 'due_date', header: 'Due', render: (r) => fmtDate(r.due_date) }]} /><Pager page={page} setPage={setPage} hasMore={d.data.length === PAGE} /></>}</QueryView></Card>
      {withReceipts && <Card title="Customer receipts"><QueryView q={rc} empty={(d) => d.data.length === 0}>{(d) => <DataTable caption="Customer receipts" rows={d.data} cols={[{ key: 'number', header: 'Receipt' }, { key: 'customer', header: 'Customer' }, { key: 'amount', header: 'Amount', numeric: true, render: (r) => fmtMoney(r.amount) }, { key: 'receipt_date', header: 'Date', render: (r) => fmtDate(r.receipt_date) }, { key: 'status', header: 'Status', render: (r) => <StatusBadge status={r.status} /> }]} />}</QueryView></Card>}
    </div>
  );
}

export default function SalesPage() {
  const [tab, setTab] = useState('orders');
  return (
    <div><h1 className="mb-3 text-2xl font-bold">Sales</h1>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'orders', label: 'Orders' }, { id: 'customers', label: 'Customers' }, { id: 'invoices', label: 'Invoices & payments' }]} />
      <TabPanel id="orders" value={tab}><Orders /></TabPanel><TabPanel id="customers" value={tab}><Customers /></TabPanel><TabPanel id="invoices" value={tab}><SalesInvoices withReceipts /></TabPanel></div>
  );
}
