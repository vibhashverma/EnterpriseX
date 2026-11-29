'use client';
import { useMemo, useState, type FormEvent } from 'react';
import { useAuth } from '@/lib/auth';
import { ApiError, api, downloadFile, errorMessage, newIdempotencyKey } from '@/lib/api';
import { post, qs, useAction, useApi } from '@/lib/hooks';
import { fmtDate, fmtMoney, today } from '@/lib/format';
import { fieldErrors, journalSchema, paymentSchema, sumDecimal } from '@/lib/schemas';
import { Button, Card, DataTable, EmptyState, Field, Pager, QueryView, SelectInput, StatusBadge, TabPanel, Tabs, TextInput, useToast } from '@/components/ui';

const PAGE = 15;
interface Account { id: string; code: string; name: string; type: string; is_postable: boolean; system_key: string | null }

function Accounts() {
  const q = useApi<{ data: Account[] }>(['accounts'], '/finance/accounts');
  return <Card title="Chart of accounts"><QueryView q={q} empty={(d) => d.data.length === 0}>{(d) => <DataTable caption="Chart of accounts" rows={d.data} cols={[{ key: 'code', header: 'Code' }, { key: 'name', header: 'Name' }, { key: 'type', header: 'Type' }, { key: 'is_postable', header: 'Postable', render: (r) => (r.is_postable ? 'Yes' : 'Header') }, { key: 'system_key', header: 'Control / system role', render: (r) => r.system_key ?? '—' }]} />}</QueryView></Card>;
}

const NEW = () => ({ account: '', debit: '', credit: '' });
function Journals() {
  const { can } = useAuth(); const [page, setPage] = useState(1); const [sel, setSel] = useState<string | null>(null);
  const q = useApi<{ data: { id: string; number: string; entry_date: string; description: string; source_type: string; amount: string; reversed_by_id: string | null }[] }>(['je', page], `/finance/journal-entries${qs({ limit: PAGE, page })}`);
  const accts = useApi<{ data: Account[] }>(['accounts'], '/finance/accounts');
  const [date, setDate] = useState(today()); const [desc, setDesc] = useState(''); const [lines, setLines] = useState([NEW(), NEW()]); const [errors, setErrors] = useState<Record<string, string>>({}); const [open, setOpen] = useState(false);
  const total = (k: 'debit' | 'credit') => sumDecimal(lines.map((l) => l[k] || '0'));
  const create = useAction((b: object) => post<{ number: string }>('/finance/journal-entries', b), { success: (r) => `Journal ${r.number} posted`, invalidate: [['je'], ['tb'], ['gl']], onSuccess: () => { setOpen(false); setLines([NEW(), NEW()]); setDesc(''); } });
  const manual = (accts.data?.data ?? []).filter((a) => a.is_postable && !['ar', 'ap', 'grni', 'inventory', 'tax_input', 'tax_output'].includes(a.system_key ?? ''));
  function go(e: FormEvent) {
    e.preventDefault(); const body = { date, description: desc, lines: lines.map((l) => ({ account: l.account, debit: l.debit || '0', credit: l.credit || '0' })) };
    const r = journalSchema.safeParse(body); if (!r.success) return setErrors(fieldErrors(r.error)); setErrors({}); create.mutate(body);
  }
  return (
    <div className="space-y-4">
      {open && (
        <Card title="New manual journal"><form onSubmit={go} noValidate className="space-y-3" aria-label="New manual journal">
          <div className="grid gap-3 sm:grid-cols-[1fr_2fr]"><Field label="Date" error={errors.date}>{(p) => <TextInput {...p} type="date" value={date} onChange={(e) => setDate(e.target.value)} />}</Field><Field label="Description" error={errors.description}>{(p) => <TextInput {...p} value={desc} onChange={(e) => setDesc(e.target.value)} />}</Field></div>
          {errors.lines && <p role="alert" className="text-xs text-red-700">{errors.lines}</p>}
          {lines.map((l, i) => (
            <div key={i} className="grid grid-cols-3 items-end gap-2">
              <Field label={`Account (line ${i + 1})`} error={errors[`lines.${i}.account`]}>{(p) => <SelectInput {...p} value={l.account} onChange={(e) => setLines(lines.map((x, k) => (k === i ? { ...x, account: e.target.value } : x)))}><option value="">Select…</option>{manual.map((a) => <option key={a.id} value={a.code}>{a.code} — {a.name}</option>)}</SelectInput>}</Field>
              <Field label="Debit" error={errors[`lines.${i}.debit`]}>{(p) => <TextInput {...p} inputMode="decimal" value={l.debit} onChange={(e) => setLines(lines.map((x, k) => (k === i ? { ...x, debit: e.target.value } : x)))} />}</Field>
              <Field label="Credit">{(p) => <TextInput {...p} inputMode="decimal" value={l.credit} onChange={(e) => setLines(lines.map((x, k) => (k === i ? { ...x, credit: e.target.value } : x)))} />}</Field>
            </div>
          ))}
          <p className={`text-sm ${total('debit') === total('credit') ? 'text-green-700' : 'text-red-700'}`} role="status">Debits {fmtMoney(total('debit'))} · Credits {fmtMoney(total('credit'))} {total('debit') === total('credit') ? '— balanced' : '— not balanced'}</p>
          <p className="text-xs text-slate-500">Control accounts (receivables, payables, GRNI, inventory, tax) are not available here: they change only through their documents.</p>
          <div className="flex gap-2"><Button type="button" variant="secondary" onClick={() => setLines([...lines, NEW()])}>Add line</Button><Button type="submit" busy={create.isPending}>Post journal</Button><Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button></div>
        </form></Card>
      )}
      <Card title="Journal entries" actions={can('finance:post') && !open && <Button onClick={() => setOpen(true)}>New manual journal</Button>}>
        <QueryView q={q} empty={(d) => d.data.length === 0}>{(d) => <><DataTable caption="Journal entries" rows={d.data} selectedId={sel} onRowClick={(r) => setSel(r.id)} cols={[{ key: 'number', header: 'Number' }, { key: 'entry_date', header: 'Date', render: (r) => fmtDate(r.entry_date) }, { key: 'description', header: 'Description' }, { key: 'source_type', header: 'Source', render: (r) => r.source_type.replace(/_/g, ' ') }, { key: 'amount', header: 'Amount', numeric: true, render: (r) => fmtMoney(r.amount) }, { key: 'rev', header: '', render: (r) => (r.reversed_by_id ? <StatusBadge status="reversed" /> : null) }]} /><Pager page={page} setPage={setPage} hasMore={d.data.length === PAGE} /></>}</QueryView>
      </Card>
      {sel && <JournalDetail key={sel} id={sel} />}
    </div>
  );
}
function JournalDetail({ id }: { id: string }) {
  const { can } = useAuth(); const q = useApi<{ number: string; description: string; source_type: string; source_id: string | null; reversed_by_id: string | null; lines: { line_no: number; account: string; name: string; debit: string; credit: string }[] }>(['je', id], `/finance/journal-entries/${id}`);
  const rev = useAction(() => post(`/finance/journal-entries/${id}/reverse`, { date: today(), reason: 'Reversed from the UI' }), { success: 'Reversing entry posted', invalidate: [['je'], ['tb']] });
  const link: Record<string, string> = { goods_receipt: '/procurement', vendor_invoice: '/procurement', vendor_payment: '/procurement', shipment: '/sales', customer_invoice: '/sales', customer_receipt: '/sales' };
  return (
    <Card title={`Entry ${q.data?.number ?? ''}`} actions={q.data && q.data.source_type === 'manual' && !q.data.reversed_by_id && can('finance:post') && <Button variant="danger" onClick={() => rev.mutate()} busy={rev.isPending}>Reverse</Button>}>
      <QueryView q={q}>{(d) => <>
        <p className="mb-2 text-sm text-slate-600">{d.description} · Source: <strong>{d.source_type.replace(/_/g, ' ')}</strong>{link[d.source_type] && <> — <a className="text-blue-700 underline" href={link[d.source_type]}>open {d.source_type.split('_')[0]} module</a></>}</p>
        <DataTable caption="Journal lines" rows={d.lines.map((l) => ({ ...l, id: String(l.line_no) }))} cols={[{ key: 'account', header: 'Account' }, { key: 'name', header: 'Name' }, { key: 'debit', header: 'Debit', numeric: true, render: (l) => (Number(l.debit) ? fmtMoney(l.debit) : '') }, { key: 'credit', header: 'Credit', numeric: true, render: (l) => (Number(l.credit) ? fmtMoney(l.credit) : '') }]} /></>}</QueryView>
    </Card>
  );
}

function Ledger() {
  const accts = useApi<{ data: Account[] }>(['accounts'], '/finance/accounts'); const [code, setCode] = useState('1200');
  const q = useApi<{ account: Account; data: { entry_id: string; number: string; entry_date: string; description: string; source_type: string; debit: string; credit: string; running_balance: string }[] }>(['gl', code], `/finance/general-ledger${qs({ account: code, limit: 100 })}`);
  return (
    <Card title="General ledger" actions={<><label className="sr-only" htmlFor="gl-acct">Account</label><SelectInput id="gl-acct" value={code} onChange={(e) => setCode(e.target.value)}>{(accts.data?.data ?? []).filter((a) => a.is_postable).map((a) => <option key={a.id} value={a.code}>{a.code} — {a.name}</option>)}</SelectInput></>}>
      <QueryView q={q} empty={(d) => d.data.length === 0}>{(d) => <DataTable caption="General ledger" rows={d.data.map((r, i) => ({ ...r, id: `${r.entry_id}-${i}` }))} cols={[{ key: 'entry_date', header: 'Date', render: (r) => fmtDate(r.entry_date) }, { key: 'number', header: 'Entry' }, { key: 'description', header: 'Description' }, { key: 'source_type', header: 'Source', render: (r) => r.source_type.replace(/_/g, ' ') }, { key: 'debit', header: 'Debit', numeric: true, render: (r) => (Number(r.debit) ? fmtMoney(r.debit) : '') }, { key: 'credit', header: 'Credit', numeric: true, render: (r) => (Number(r.credit) ? fmtMoney(r.credit) : '') }, { key: 'running_balance', header: 'Balance', numeric: true, render: (r) => fmtMoney(r.running_balance) }]} />}</QueryView>
    </Card>
  );
}

function TrialBalance() {
  const q = useApi<{ data: { code: string; name: string; type: string; debit: string; credit: string; balance: string }[]; totals: { debit: string; credit: string; balanced: boolean } }>(['tb'], '/finance/trial-balance');
  return <Card title="Trial balance" actions={q.data && <StatusBadge status={q.data.totals.balanced ? 'balanced' : 'out_of_balance'} />}><QueryView q={q}>{(d) => <>
    <DataTable caption="Trial balance" rows={d.data.filter((r) => Number(r.debit) || Number(r.credit)).map((r) => ({ ...r, id: r.code }))} cols={[{ key: 'code', header: 'Account' }, { key: 'name', header: 'Name' }, { key: 'debit', header: 'Debit', numeric: true, render: (r) => fmtMoney(r.debit) }, { key: 'credit', header: 'Credit', numeric: true, render: (r) => fmtMoney(r.credit) }, { key: 'balance', header: 'Balance', numeric: true, render: (r) => fmtMoney(r.balance) }]} />
    <p className="mt-2 text-right text-sm font-semibold">Total debits {fmtMoney(d.totals.debit)} · Total credits {fmtMoney(d.totals.credit)} — {d.totals.balanced ? 'balanced' : 'OUT OF BALANCE'}</p></>}</QueryView></Card>;
}

function Periods() {
  const { can } = useAuth(); const q = useApi<{ data: { id: string; name: string; start_date: string; end_date: string; status: string }[] }>(['periods'], '/finance/periods');
  const close = useAction((id: string) => post(`/finance/periods/${id}/close`), { success: 'Period closed — posting into it is now blocked', invalidate: [['periods']] });
  const reopen = useAction((id: string) => post(`/finance/periods/${id}/reopen`, { reason: 'Re-opened from the UI for a late adjustment' }), { success: 'Period re-opened (audited)', invalidate: [['periods']] });
  return <Card title="Financial periods"><QueryView q={q} empty={(d) => d.data.length === 0}>{(d) => <DataTable caption="Financial periods" rows={d.data} cols={[{ key: 'name', header: 'Period' }, { key: 's', header: 'From', render: (r) => fmtDate(r.start_date) }, { key: 'e', header: 'To', render: (r) => fmtDate(r.end_date) }, { key: 'status', header: 'Status', render: (r) => <StatusBadge status={r.status} /> },
    { key: 'a', header: '', render: (r) => can('finance:post') ? (r.status === 'open' ? <Button variant="secondary" onClick={() => close.mutate(r.id)} aria-label={`Close ${r.name}`}>Close</Button> : <Button variant="ghost" onClick={() => reopen.mutate(r.id)} aria-label={`Reopen ${r.name}`}>Reopen</Button>) : null }]} />}</QueryView></Card>;
}

function Payments() {
  const inv = useApi<{ data: { id: string; number: string; vendor_id: string; vendor: string; status: string; total: string; amount_paid: string }[] }>(['inv', 'payable'], '/procurement/vendor-invoices?limit=100');
  const [sel, setSel] = useState<string | null>(null); const [amount, setAmount] = useState(''); const [date, setDate] = useState(today()); const [errors, setErrors] = useState<Record<string, string>>({}); const [key, setKey] = useState(newIdempotencyKey);
  const payable = useMemo(() => (inv.data?.data ?? []).filter((i) => ['posted', 'partially_paid'].includes(i.status)), [inv.data]);
  const cur = payable.find((i) => i.id === sel);
  const remaining = cur ? sumDecimal([cur.total, `-${cur.amount_paid}`]) : '';
  const pay = useAction((b: { vendorId: string; allocations: object[] }) => post<{ number: string }>('/procurement/vendor-payments', { ...b, date }, { idempotencyKey: key }), { success: (r) => `Payment ${r.number} posted (Dr Accounts payable / Cr Bank)`, invalidate: [['inv'], ['vpay'], ['tb'], ['gl']], onSuccess: () => { setSel(null); setAmount(''); setKey(newIdempotencyKey()); } });
  function go(e: FormEvent) { e.preventDefault(); if (!cur) return; const r = paymentSchema.safeParse({ date, amount }); if (!r.success) return setErrors(fieldErrors(r.error)); setErrors({}); pay.mutate({ vendorId: cur.vendor_id, allocations: [{ invoiceId: cur.id, amount }] }); }
  const vp = useApi<{ data: { id: string; number: string; vendor: string; amount: string; payment_date: string; status: string }[] }>(['vpay'], '/procurement/vendor-payments?limit=15');
  return (
    <div className="space-y-4">
      <Card title="Pay vendor invoices"><p className="mb-2 text-xs text-slate-500">Segregation of duties: you cannot pay a vendor, PO or invoice you created. Overpayment is refused by the server.</p>
        <QueryView q={inv} empty={() => payable.length === 0}>{() => <DataTable caption="Payable invoices" rows={payable} selectedId={sel} onRowClick={(r) => { setSel(r.id); setAmount(sumDecimal([r.total, `-${r.amount_paid}`])); }} cols={[{ key: 'number', header: 'Invoice' }, { key: 'vendor', header: 'Vendor' }, { key: 'status', header: 'Status', render: (r) => <StatusBadge status={r.status} /> }, { key: 'total', header: 'Total', numeric: true, render: (r) => fmtMoney(r.total) }, { key: 'paid', header: 'Paid', numeric: true, render: (r) => fmtMoney(r.amount_paid) }]} />}</QueryView>
        {cur && <form onSubmit={go} noValidate className="mt-3 flex flex-wrap items-end gap-3" aria-label="Pay invoice"><Field label={`Amount (outstanding ${fmtMoney(remaining)})`} error={errors.amount}>{(p) => <TextInput {...p} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />}</Field><Field label="Payment date" error={errors.date}>{(p) => <TextInput {...p} type="date" value={date} onChange={(e) => setDate(e.target.value)} />}</Field><Button type="submit" busy={pay.isPending}>Pay {cur.number}</Button></form>}
      </Card>
      <Card title="Recent vendor payments"><QueryView q={vp} empty={(d) => d.data.length === 0}>{(d) => <DataTable caption="Vendor payments" rows={d.data} cols={[{ key: 'number', header: 'Number' }, { key: 'vendor', header: 'Vendor' }, { key: 'amount', header: 'Amount', numeric: true, render: (r) => fmtMoney(r.amount) }, { key: 'payment_date', header: 'Date', render: (r) => fmtDate(r.payment_date) }, { key: 'status', header: 'Status', render: (r) => <StatusBadge status={r.status} /> }]} />}</QueryView></Card>
      <Receipts />
    </div>
  );
}
function Receipts() {
  const inv = useApi<{ data: { id: string; number: string; customer_id: string; customer: string; status: string; total: string; amount_paid: string }[] }>(['sinv', 'open'], '/sales/invoices?limit=100');
  const [sel, setSel] = useState<string | null>(null); const [amount, setAmount] = useState(''); const [key, setKey] = useState(newIdempotencyKey); const [errors, setErrors] = useState<Record<string, string>>({});
  const open = (inv.data?.data ?? []).filter((i) => ['posted', 'partially_paid'].includes(i.status)); const cur = open.find((i) => i.id === sel);
  const rec = useAction((b: object) => post<{ number: string }>('/sales/customer-receipts', b, { idempotencyKey: key }), { success: (r) => `Receipt ${r.number} posted (Dr Bank / Cr Receivables)`, invalidate: [['sinv'], ['crec'], ['tb']], onSuccess: () => { setSel(null); setKey(newIdempotencyKey()); } });
  function go(e: FormEvent) { e.preventDefault(); if (!cur) return; const r = paymentSchema.safeParse({ date: today(), amount }); if (!r.success) return setErrors(fieldErrors(r.error)); setErrors({}); rec.mutate({ customerId: cur.customer_id, date: today(), allocations: [{ invoiceId: cur.id, amount }] }); }
  return <Card title="Customer receipts"><QueryView q={inv} empty={() => open.length === 0}>{() => <DataTable caption="Open customer invoices" rows={open} selectedId={sel} onRowClick={(r) => { setSel(r.id); setAmount(sumDecimal([r.total, `-${r.amount_paid}`])); }} cols={[{ key: 'number', header: 'Invoice' }, { key: 'customer', header: 'Customer' }, { key: 'status', header: 'Status', render: (r) => <StatusBadge status={r.status} /> }, { key: 'total', header: 'Total', numeric: true, render: (r) => fmtMoney(r.total) }, { key: 'paid', header: 'Received', numeric: true, render: (r) => fmtMoney(r.amount_paid) }]} />}</QueryView>
    {cur && <form onSubmit={go} noValidate className="mt-3 flex flex-wrap items-end gap-3" aria-label="Receive payment"><Field label="Amount received" error={errors.amount}>{(p) => <TextInput {...p} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />}</Field><Button type="submit" busy={rec.isPending}>Receive for {cur.number}</Button></form>}</Card>;
}

function Reconciliation() {
  const toast = useToast(); const sub = useApi<Record<string, { subledger: string; gl: string; difference: string; reconciled: boolean }>>(['recon', 'sub'], '/integrations/reconcile/subledgers');
  const lines = useApi<{ data: { id: string; line_date: string; amount: string; reference: string; matched_doc_type: string | null; matched_rule: string | null }[] }>(['recon', 'lines'], '/integrations/bank-statement-lines?limit=50');
  const [csv, setCsv] = useState('date,amount,reference\n'); const [result, setResult] = useState<{ inserted: number; errors: { row: number; field: string; message: string }[] } | null>(null);
  const imp = useAction(async (text: string) => { try { return await api<{ inserted: number; errors: { row: number; field: string; message: string }[] }>('/integrations/import/bank-statement', { method: 'POST', body: { csv: text } }); } catch (e) { if (e instanceof ApiError && e.code !== 'VALIDATION' && e.status === 422) return { inserted: 0, errors: [{ row: 0, field: 'file', message: e.message }] }; throw e; } }, { invalidate: [['recon']], onSuccess: (r) => { setResult(r); toast.push(r.inserted ? 'success' : 'error', `${r.inserted} line(s) imported, ${r.errors.length} rejected`); } });
  const run = useAction(() => post<{ matched: number; ambiguous: unknown[]; unmatched_bank: string[] }>('/integrations/reconcile/bank'), { success: (r) => `Matched ${r.matched}; ${r.ambiguous.length} ambiguous; ${r.unmatched_bank.length} unmatched`, invalidate: [['recon']] });
  const label: Record<string, string> = { accounts_payable: 'Accounts payable', accounts_receivable: 'Accounts receivable', inventory: 'Inventory' };
  return (
    <div className="space-y-4">
      <Card title="Subledger ↔ general ledger"><QueryView q={sub}>{(d) => <DataTable caption="Subledger reconciliation" rows={Object.entries(d).map(([k, v]) => ({ id: k, k, ...v }))} cols={[{ key: 'k', header: 'Control account', render: (r) => label[r.k] ?? r.k }, { key: 'subledger', header: 'Subledger', numeric: true, render: (r) => fmtMoney(r.subledger) }, { key: 'gl', header: 'General ledger', numeric: true, render: (r) => fmtMoney(r.gl) }, { key: 'difference', header: 'Difference', numeric: true, render: (r) => fmtMoney(r.difference) }, { key: 'r', header: 'Status', render: (r) => <StatusBadge status={r.reconciled ? 'reconciled' : 'failed'} /> }]} />}</QueryView></Card>
      <Card title="Bank statement import" actions={<Button onClick={() => run.mutate()} busy={run.isPending} variant="secondary">Run reconciliation</Button>}>
        <Field label="Statement CSV (date,amount,reference) — synthetic data only" hint="Payments appear with negative amounts; reference should contain the payment number, e.g. VP-000001.">{(p) => <textarea {...p} className="h-28 w-full rounded-md border border-slate-300 p-2 font-mono text-xs" value={csv} onChange={(e) => setCsv(e.target.value)} />}</Field>
        <Button className="mt-2" onClick={() => imp.mutate(csv)} busy={imp.isPending}>Import statement</Button>
        {result && result.errors.length > 0 && <ul role="alert" className="mt-2 list-disc pl-5 text-sm text-red-800">{result.errors.map((e, i) => <li key={i}>Row {e.row}: {e.field} — {e.message}</li>)}</ul>}
        <div className="mt-4"><QueryView q={lines} empty={(d) => d.data.length === 0}>{(d) => <DataTable caption="Bank statement lines" rows={d.data} cols={[{ key: 'line_date', header: 'Date', render: (r) => fmtDate(r.line_date) }, { key: 'reference', header: 'Reference' }, { key: 'amount', header: 'Amount', numeric: true, render: (r) => fmtMoney(r.amount) }, { key: 'm', header: 'Matched to', render: (r) => (r.matched_doc_type ? `${r.matched_doc_type.replace(/_/g, ' ')} (${r.matched_rule})` : 'Unmatched') }]} />}</QueryView></div>
      </Card>
    </div>
  );
}

function Export() {
  const toast = useToast(); const [from, setFrom] = useState(today().slice(0, 8) + '01'); const [to, setTo] = useState(today());
  return <Card title="Accounting export"><p className="mb-3 text-sm text-slate-600">Deterministic journal export (CSV/JSON) produced by the finance service. Synthetic data; not a statutory format.</p>
    <div className="flex flex-wrap items-end gap-3"><Field label="From">{(p) => <TextInput {...p} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />}</Field><Field label="To">{(p) => <TextInput {...p} type="date" value={to} onChange={(e) => setTo(e.target.value)} />}</Field>
      {(['csv', 'json'] as const).map((f) => <Button key={f} variant="secondary" onClick={() => downloadFile(`/integrations/export/journal${qs({ from, to, format: f })}`, `journal-${from}-${to}.${f}`).catch((e) => toast.push('error', errorMessage(e)))}>Download {f.toUpperCase()}</Button>)}</div></Card>;
}

export default function FinancePage() {
  const [tab, setTab] = useState('tb');
  const { can } = useAuth();
  return (
    <div><h1 className="mb-3 text-2xl font-bold">Finance</h1>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'tb', label: 'Trial balance' }, { id: 'je', label: 'Journals' }, { id: 'gl', label: 'General ledger' }, { id: 'coa', label: 'Chart of accounts' }, { id: 'pay', label: 'Payments & receipts' }, { id: 'rec', label: 'Reconciliation' }, { id: 'per', label: 'Periods' }, { id: 'exp', label: 'Export' }]} />
      <TabPanel id="tb" value={tab}><TrialBalance /></TabPanel><TabPanel id="je" value={tab}><Journals /></TabPanel><TabPanel id="gl" value={tab}><Ledger /></TabPanel><TabPanel id="coa" value={tab}><Accounts /></TabPanel>
      <TabPanel id="pay" value={tab}>{can('procurement:pay') ? <Payments /> : <EmptyState title="Payments require the finance role" />}</TabPanel><TabPanel id="rec" value={tab}><Reconciliation /></TabPanel><TabPanel id="per" value={tab}><Periods /></TabPanel><TabPanel id="exp" value={tab}><Export /></TabPanel></div>
  );
}
