'use client';
import { useState, type FormEvent } from 'react';
import { useAuth } from '@/lib/auth';
import { post, qs, useAction, useApi } from '@/lib/hooks';
import { fmtDate, fmtMoney } from '@/lib/format';
import { fieldErrors, vendorSchema } from '@/lib/schemas';
import { Button, Card, DataTable, EmptyState, Field, Pager, QueryView, SelectInput, StatusBadge, TabPanel, Tabs, TextInput } from '@/components/ui';
import { PoForm } from '@/features/procurement/PoForm';
import { PoDetail } from '@/features/procurement/PoDetail';
import { Requisitions } from '@/features/procurement/Requisitions';

const PAGE = 15;

function Orders() {
  const { can } = useAuth(); const [page, setPage] = useState(1); const [status, setStatus] = useState(''); const [creating, setCreating] = useState(false); const [sel, setSel] = useState<string | null>(null);
  const q = useApi<{ data: { id: string; number: string; vendor: string; status: string; total: string; created_at: string }[]; page: { total: number } }>(['po', page, status], `/procurement/purchase-orders${qs({ limit: PAGE, page, status })}`);
  return (
    <div className="space-y-4">
      {creating && <PoForm onCancel={() => setCreating(false)} onCreated={(id) => { setCreating(false); setSel(id); }} />}
      <Card title="Purchase orders" actions={<>
        <label className="sr-only" htmlFor="po-status">Filter by status</label>
        <SelectInput id="po-status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All statuses</option>{['draft', 'pending_approval', 'approved', 'partially_received', 'received'].map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}</SelectInput>
        {can('procurement:write') && <Button onClick={() => setCreating(true)}>New purchase order</Button>}</>}>
        <QueryView q={q} empty={(d) => d.data.length === 0}>
          {(d) => <><DataTable caption="Purchase orders" rows={d.data} selectedId={sel} onRowClick={(r) => setSel(r.id)} cols={[
            { key: 'number', header: 'Number' }, { key: 'vendor', header: 'Vendor' }, { key: 'status', header: 'Status', render: (r) => <StatusBadge status={r.status} /> },
            { key: 'total', header: 'Total', numeric: true, render: (r) => fmtMoney(r.total) }, { key: 'created_at', header: 'Created', render: (r) => fmtDate(r.created_at) }]} />
            <Pager page={page} setPage={setPage} hasMore={page * PAGE < d.page.total} /></>}
        </QueryView>
      </Card>
      {sel && <PoDetail key={sel} id={sel} />}
    </div>
  );
}

function Vendors() {
  const { can } = useAuth(); const [page, setPage] = useState(1); const [search, setSearch] = useState('');
  const q = useApi<{ data: { id: string; code: string; name: string; email: string | null; payment_terms_days: number; active: boolean }[] }>(['vendors', page, search], `/procurement/vendors${qs({ limit: PAGE, page, q: search })}`);
  const [f, setF] = useState({ code: '', name: '', email: '' }); const [errors, setErrors] = useState<Record<string, string>>({});
  const create = useAction((b: object) => post('/procurement/vendors', b), { success: 'Vendor created', invalidate: [['vendors']], onSuccess: () => setF({ code: '', name: '', email: '' }) });
  function go(e: FormEvent) { e.preventDefault(); const body = { code: f.code, name: f.name, ...(f.email ? { email: f.email } : {}) }; const r = vendorSchema.safeParse(body); if (!r.success) return setErrors(fieldErrors(r.error)); setErrors({}); create.mutate(body); }
  return (
    <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
      <Card title="Vendors" actions={<><label className="sr-only" htmlFor="v-search">Search vendors</label><TextInput id="v-search" placeholder="Search…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} /></>}>
        <QueryView q={q} empty={(d) => d.data.length === 0}>{(d) => <><DataTable caption="Vendors" rows={d.data} cols={[{ key: 'code', header: 'Code' }, { key: 'name', header: 'Name' }, { key: 'email', header: 'Email' }, { key: 'payment_terms_days', header: 'Terms (days)', numeric: true }]} /><Pager page={page} setPage={setPage} hasMore={d.data.length === PAGE} /></>}</QueryView>
      </Card>
      {can('procurement:write') && (
        <Card title="Add vendor"><form onSubmit={go} noValidate className="space-y-3" aria-label="Add vendor">
          <Field label="Code" error={errors.code}>{(p) => <TextInput {...p} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} />}</Field>
          <Field label="Name" error={errors.name}>{(p) => <TextInput {...p} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />}</Field>
          <Field label="Email (optional)" error={errors.email}>{(p) => <TextInput {...p} type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />}</Field>
          <Button type="submit" busy={create.isPending}>Create vendor</Button>
        </form><p className="mt-2 text-xs text-slate-500">Segregation of duties: whoever creates a vendor can never pay it.</p></Card>
      )}
    </div>
  );
}

interface Inv { id: string; number: string; vendor_invoice_no: string; vendor: string; po_number: string; status: string; total: string; amount_paid: string; due_date: string; match: { exceptions?: string[]; goods?: string; grni?: string; tax?: string } | null }
function Invoices() {
  const [page, setPage] = useState(1); const [sel, setSel] = useState<Inv | null>(null);
  const q = useApi<{ data: Inv[] }>(['inv', page], `/procurement/vendor-invoices${qs({ limit: PAGE, page })}`);
  return (
    <div className="space-y-4">
      <Card title="Vendor invoices"><QueryView q={q} empty={(d) => d.data.length === 0}>{(d) => <><DataTable caption="Vendor invoices" rows={d.data} selectedId={sel?.id} onRowClick={setSel} cols={[
        { key: 'number', header: 'Number' }, { key: 'vendor_invoice_no', header: 'Vendor ref' }, { key: 'vendor', header: 'Vendor' }, { key: 'po_number', header: 'PO' },
        { key: 'status', header: 'Status', render: (r) => <StatusBadge status={r.status} /> }, { key: 'total', header: 'Total', numeric: true, render: (r) => fmtMoney(r.total) }, { key: 'paid', header: 'Paid', numeric: true, render: (r) => fmtMoney(r.amount_paid) }, { key: 'due_date', header: 'Due', render: (r) => fmtDate(r.due_date) }]} /><Pager page={page} setPage={setPage} hasMore={d.data.length === PAGE} /></>}</QueryView></Card>
      {sel && (
        <Card title={`Three-way match — ${sel.number}`}>
          {sel.match ? <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4"><div><dt className="text-slate-500">Goods (invoice)</dt><dd className="tabular-nums">{fmtMoney(sel.match.goods)}</dd></div><div><dt className="text-slate-500">GRNI cleared (at PO price)</dt><dd className="tabular-nums">{fmtMoney(sel.match.grni)}</dd></div><div><dt className="text-slate-500">Input tax</dt><dd className="tabular-nums">{fmtMoney(sel.match.tax)}</dd></div><div><dt className="text-slate-500">Result</dt><dd><StatusBadge status={sel.match.exceptions?.length ? 'match_exception' : 'posted'} /></dd></div></dl> : <EmptyState title="No match record" />}
          {sel.match?.exceptions?.length ? <ul className="mt-3 list-disc pl-5 text-sm text-red-800">{sel.match.exceptions.map((x) => <li key={x}>{x}</li>)}</ul> : null}
        </Card>
      )}
    </div>
  );
}

function Payments() {
  const [page, setPage] = useState(1); const q = useApi<{ data: { id: string; number: string; vendor: string; amount: string; payment_date: string; status: string }[] }>(['vpay', page], `/procurement/vendor-payments${qs({ limit: PAGE, page })}`);
  return <Card title="Vendor payments"><p className="mb-2 text-xs text-slate-500">Payments are made by the finance team (Finance → Payments).</p><QueryView q={q} empty={(d) => d.data.length === 0}>{(d) => <><DataTable caption="Vendor payments" rows={d.data} cols={[{ key: 'number', header: 'Number' }, { key: 'vendor', header: 'Vendor' }, { key: 'status', header: 'Status', render: (r) => <StatusBadge status={r.status} /> }, { key: 'amount', header: 'Amount', numeric: true, render: (r) => fmtMoney(r.amount) }, { key: 'payment_date', header: 'Date', render: (r) => fmtDate(r.payment_date) }]} /><Pager page={page} setPage={setPage} hasMore={d.data.length === PAGE} /></>}</QueryView></Card>;
}

export default function ProcurementPage() {
  const [tab, setTab] = useState('orders');   // requisitions are the first tab; purchase orders stay the default landing view
  return (
    <div>
      <h1 className="mb-3 text-2xl font-bold">Procurement</h1>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'req', label: 'Requisitions' }, { id: 'orders', label: 'Purchase orders' }, { id: 'vendors', label: 'Vendors' }, { id: 'invoices', label: 'Invoices & matching' }, { id: 'payments', label: 'Payments' }]} />
      <TabPanel id="req" value={tab}><Requisitions /></TabPanel><TabPanel id="orders" value={tab}><Orders /></TabPanel><TabPanel id="vendors" value={tab}><Vendors /></TabPanel>
      <TabPanel id="invoices" value={tab}><Invoices /></TabPanel><TabPanel id="payments" value={tab}><Payments /></TabPanel>
    </div>
  );
}
