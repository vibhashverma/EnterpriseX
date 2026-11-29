'use client';
import { useState } from 'react';
import { qs, useApi, useLookups } from '@/lib/hooks';
import { fmtMoney, monthStart, titleCase, today } from '@/lib/format';
import { Card, DataTable, Field, KPI, QueryView, SelectInput, StatusBadge, TabPanel, Tabs, TextInput } from '@/components/ui';

type Domain = 'finance' | 'inventory' | 'procurement' | 'sales';
const DEF: Record<string, string> = {
  revenue: 'Credits − debits on revenue accounts in the period', cogs: 'Debits − credits on the COGS account', gross_margin_pct: '(revenue − COGS) / revenue × 100', ar_outstanding: 'Open customer invoices (total − paid)', ap_outstanding: 'Open vendor invoices (total − paid)', cash_balance: 'Bank account balance (organization-wide scope only)',
  stock_value: 'Weighted-average value of stock on hand', inventory_turnover: 'COGS ÷ stock value (period, not annualised)', receipt_spend: 'Value of goods received in the period', open_po_value: 'Unreceived value on approved POs', grni_value: 'Received but not yet invoiced', match_exception_rate: 'Exception invoices ÷ all invoices', avg_days_to_pay: 'Average payment date − invoice date',
  customer_revenue: 'Invoice subtotals in the period', fill_rate_pct: 'Shipped ÷ ordered quantity', dso_days: 'Receivables ÷ period revenue × days',
};
const isPct = (k: string) => k.endsWith('_pct');

function Analytics() {
  const [domain, setDomain] = useState<Domain>('finance'); const [from, setFrom] = useState(monthStart()); const [to, setTo] = useState(today());
  const lk = useLookups(); const branchName = (id: string) => (id === 'unassigned' ? 'Unassigned (no branch)' : (lk.data?.branches.find((b) => b.id === id)?.code ?? id.slice(0, 8)));
  const q = useApi<{ totals: Record<string, string | number | null>; by_branch?: Record<string, string>[]; by_warehouse?: Record<string, string>[]; spend_by_vendor?: Record<string, string>[]; revenue_by_customer?: Record<string, string>[]; top_items?: Record<string, string>[] }>(['an', domain, from, to], `/finance/analytics/${domain}${qs({ from, to })}`);
  const tables: [string, Record<string, string>[] | undefined][] = q.data ? [['By branch', q.data.by_branch], ['By warehouse', q.data.by_warehouse], ['Spend by vendor', q.data.spend_by_vendor], ['Revenue by customer', q.data.revenue_by_customer], ['Top items by shipped value', q.data.top_items]] : [];
  return (
    <div className="space-y-4">
      <Card title="Consolidated analytics" actions={<div className="flex flex-wrap items-end gap-2">
        <Field label="Domain">{(p) => <SelectInput {...p} value={domain} onChange={(e) => setDomain(e.target.value as Domain)}>{['finance', 'inventory', 'procurement', 'sales'].map((d) => <option key={d} value={d}>{titleCase(d)}</option>)}</SelectInput>}</Field>
        <Field label="From">{(p) => <TextInput {...p} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />}</Field><Field label="To">{(p) => <TextInput {...p} type="date" value={to} onChange={(e) => setTo(e.target.value)} />}</Field></div>}>
        <p className="mb-3 text-xs text-slate-500">Scope is applied by the server from your role: only branches you are authorized for are included.</p>
        <QueryView q={q}>{(d) => <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{Object.entries(d.totals).map(([k, v]) => <KPI key={k} label={titleCase(k)} value={v == null ? '—' : typeof v === 'number' ? v : isPct(k) ? `${fmtMoney(v)}%` : fmtMoney(v)} hint={DEF[k]} />)}</div>}</QueryView>
      </Card>
      {tables.filter(([, rows]) => rows && rows.length).map(([title, rows]) => {
        const keys = Object.keys(rows![0]).filter((k) => !k.endsWith('_id') || k === 'branch_id');
        return <Card key={title} title={title}><DataTable caption={title} rows={rows!.map((r, i) => ({ ...r, id: String(i) }))} cols={keys.map((k) => ({ key: k, header: k === 'branch_id' ? 'Branch' : titleCase(k).replace(/^Cogs$/, 'COGS'), numeric: /^-?\d+(\.\d+)?$/.test(String(rows![0][k] ?? '')) && k !== 'sku', render: (r: Record<string, string>) => (k === 'branch_id' ? branchName(r[k]) : /^-?\d+\.\d{2,}$/.test(String(r[k])) ? fmtMoney(r[k]) : String(r[k] ?? '—')) }))} /></Card>;
      })}
    </div>
  );
}

function Statements() {
  const [name, setName] = useState('trial-balance'); const [from, setFrom] = useState(monthStart()); const [to, setTo] = useState(today());
  const q = useApi<any>(['stmt', name, from, to], `/finance/reports/${name}${qs({ asOf: to, from, to })}`);
  const rowsOf = (d: any): { account: string; name: string; v1: string; v2?: string }[] => {
    if (name === 'trial-balance') return d.rows.map((r: any) => ({ account: r.account, name: r.name, v1: r.debit, v2: r.credit }));
    if (name === 'profit-loss') return [...d.revenue.map((r: any) => ({ ...r, name: `Revenue — ${r.name}`, v1: r.amount })), ...d.expenses.map((r: any) => ({ ...r, name: `Expense — ${r.name}`, v1: r.amount }))];
    return [...d.assets.map((r: any) => ({ ...r, name: `Asset — ${r.name}`, v1: r.amount })), ...d.liabilities.map((r: any) => ({ ...r, name: `Liability — ${r.name}`, v1: r.amount })), ...d.equity.map((r: any) => ({ ...r, name: `Equity — ${r.name}`, v1: r.amount }))];
  };
  return (
    <Card title="Financial statements (deterministic, generated by the finance service)" actions={<div className="flex flex-wrap items-end gap-2">
      <Field label="Statement">{(p) => <SelectInput {...p} value={name} onChange={(e) => setName(e.target.value)}><option value="trial-balance">Trial balance</option><option value="profit-loss">Profit &amp; loss</option><option value="balance-sheet">Balance sheet</option></SelectInput>}</Field>
      <Field label="From (P&L)">{(p) => <TextInput {...p} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />}</Field><Field label="As of / to">{(p) => <TextInput {...p} type="date" value={to} onChange={(e) => setTo(e.target.value)} />}</Field></div>}>
      <QueryView q={q} empty={(d) => rowsOf(d).length === 0}>{(d) => <>
        <DataTable caption={name} rows={rowsOf(d).map((r, i) => ({ ...r, id: String(i) }))} cols={[{ key: 'account', header: 'Account' }, { key: 'name', header: 'Name' }, { key: 'v1', header: name === 'trial-balance' ? 'Debit' : 'Amount', numeric: true, render: (r) => fmtMoney(r.v1) }, ...(name === 'trial-balance' ? [{ key: 'v2', header: 'Credit', numeric: true, render: (r: any) => fmtMoney(r.v2) }] : [])]} />
        <p className="mt-3 flex flex-wrap items-center gap-3 text-sm">
          {name === 'profit-loss' ? <strong>Net income {fmtMoney(d.net_income)}</strong> : <StatusBadge status={d.balanced ? 'balanced' : 'out_of_balance'} />}
          {name === 'balance-sheet' && <span>Assets {fmtMoney(d.total_assets)} = Liabilities + equity {fmtMoney(d.total_liabilities_and_equity)}</span>}
          <span className="font-mono text-xs text-slate-500" title="SHA-256 of the report: identical input always gives the same value">checksum {String(d.checksum).slice(0, 16)}…</span></p></>}</QueryView>
    </Card>
  );
}

export default function ReportsPage() {
  const [tab, setTab] = useState('an');
  return <div><h1 className="mb-3 text-2xl font-bold">Reports</h1><Tabs value={tab} onChange={setTab} tabs={[{ id: 'an', label: 'Business analytics' }, { id: 'st', label: 'Financial statements' }]} /><TabPanel id="an" value={tab}><Analytics /></TabPanel><TabPanel id="st" value={tab}><Statements /></TabPanel></div>;
}
