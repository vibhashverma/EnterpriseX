'use client';
import { useAuth } from '@/lib/auth';
import { useApi, qs } from '@/lib/hooks';
import { fmtMoney, fmtQty, monthStart, today } from '@/lib/format';
import { Card, KPI, Loading, ErrorState, StatusBadge } from '@/components/ui';
import { ROLE_LABEL } from '@/lib/nav';
import Link from 'next/link';

type Analytics = { totals: Record<string, string | null> };
const dash = (v: string | null | undefined, f: (s: string) => string = (s) => fmtMoney(s)) => (v == null ? '—' : f(v));

function Executive() {
  const range = qs({ from: monthStart(), to: today() });
  const fin = useApi<Analytics>(['an', 'finance', range], `/finance/analytics/finance${range}`);
  const inv = useApi<Analytics>(['an', 'inventory', range], `/finance/analytics/inventory${range}`);
  const pro = useApi<Analytics>(['an', 'procurement', range], `/finance/analytics/procurement${range}`);
  const sal = useApi<Analytics>(['an', 'sales', range], `/finance/analytics/sales${range}`);
  const err = [fin, inv, pro, sal].find((q) => q.isError);
  if ([fin, inv, pro, sal].some((q) => q.isLoading)) return <Loading label="Loading consolidated KPIs…" />;
  if (err) return <ErrorState message={(err.error as Error).message} onRetry={() => [fin, inv, pro, sal].forEach((q) => q.refetch())} />;
  const f = fin.data!.totals, i = inv.data!.totals, p = pro.data!.totals, s = sal.data!.totals;
  const empty = f.revenue === '0.0000' && i.stock_value === '0.0000' && p.receipt_spend === '0.0000';
  return (
    <div className="space-y-4">
      {empty && <p className="rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">No consolidated branch-wide data is visible to your role (analytics are shown for branch-wide or organization-wide scopes only).</p>}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <KPI label="Revenue (month to date)" value={fmtMoney(f.revenue)} hint={`Gross margin ${dash(f.gross_margin_pct, (v) => v.slice(0, -2) + '%')}`} />
        <KPI label="Cost of goods sold" value={fmtMoney(f.cogs)} />
        <KPI label="Accounts receivable" value={fmtMoney(f.ar_outstanding)} hint={`DSO ${dash(s.dso_days, (v) => v.slice(0, -2))} days`} />
        <KPI label="Accounts payable" value={fmtMoney(f.ap_outstanding)} />
        <KPI label="Cash balance" value={dash(f.cash_balance)} hint="Organization-wide scope only" />
        <KPI label="Stock value" value={fmtMoney(i.stock_value)} hint={`Turnover ${dash(i.inventory_turnover, (v) => v.slice(0, -2))}×`} />
        <KPI label="Goods received, not invoiced" value={fmtMoney(p.grni_value)} hint={`Open POs ${fmtMoney(p.open_po_value)}`} />
        <KPI label="Invoice match exceptions" value={`${p.match_exceptions ?? 0} / ${p.invoices ?? 0}`} hint={`Order fill rate ${dash(s.fill_rate_pct, (v) => v.slice(0, -2) + '%')}`} />
      </div>
    </div>
  );
}

function ProcurementWidget() {
  const q = useApi<{ data: { status: string }[] }>(['po', 'dash'], '/procurement/purchase-orders?limit=100');
  if (q.isLoading) return <Loading />; if (q.isError) return <ErrorState message={(q.error as Error).message} />;
  const n = (st: string) => q.data!.data.filter((p) => p.status === st).length;
  return <div className="grid grid-cols-2 gap-3 sm:grid-cols-4"><KPI label="Draft POs" value={n('draft')} /><KPI label="Awaiting approval" value={n('pending_approval')} /><KPI label="Approved / open" value={n('approved') + n('partially_received')} /><KPI label="Received" value={n('received')} /></div>;
}
function InventoryWidget() {
  const q = useApi<{ data: { sku: string; warehouse: string; qty: string; available: string; value: string }[] }>(['stock', 'dash'], '/inventory/stock-levels');
  if (q.isLoading) return <Loading />; if (q.isError) return <ErrorState message={(q.error as Error).message} />;
  return <ul className="divide-y text-sm">{q.data!.data.length === 0 ? <li className="py-2 text-slate-500">No stock in your warehouses.</li> : q.data!.data.map((r) => <li key={r.sku + r.warehouse} className="flex justify-between py-2"><span>{r.sku} @ {r.warehouse}</span><span className="tabular-nums">{fmtQty(r.qty)} on hand · {fmtQty(r.available)} available</span></li>)}</ul>;
}
function SalesWidget() {
  const q = useApi<{ data: { status: string; total: string }[] }>(['so', 'dash'], '/sales/orders?limit=100');
  if (q.isLoading) return <Loading />; if (q.isError) return <ErrorState message={(q.error as Error).message} />;
  const n = (st: string) => q.data!.data.filter((p) => p.status === st).length;
  return <div className="grid grid-cols-2 gap-3 sm:grid-cols-4"><KPI label="Draft orders" value={n('draft')} /><KPI label="Confirmed (reserved)" value={n('confirmed')} /><KPI label="Partially shipped" value={n('partially_shipped')} /><KPI label="Shipped / invoiced" value={n('shipped') + n('invoiced')} /></div>;
}
function ApprovalsWidget() {
  const q = useApi<{ data: unknown[] }>(['appr', 'dash'], '/procurement/approvals');
  if (q.isLoading) return <Loading />; if (q.isError) return <ErrorState message={(q.error as Error).message} />;
  return <p className="text-sm">You have <strong>{q.data!.data.length}</strong> document(s) waiting for your decision. <Link className="text-blue-700 underline" href="/approvals">Open inbox</Link></p>;
}
function FinanceWidget() {
  const p = useApi<{ data: { name: string; status: string }[] }>(['periods'], '/finance/periods');
  const tb = useApi<{ totals: { balanced: boolean; debit: string } }>(['tb', 'dash'], '/finance/trial-balance');
  if (p.isLoading || tb.isLoading) return <Loading />; if (p.isError || tb.isError) return <ErrorState message="Could not load finance status" />;
  return <div className="space-y-2 text-sm"><p>Trial balance: <strong className={tb.data!.totals.balanced ? 'text-green-700' : 'text-red-700'}>{tb.data!.totals.balanced ? 'balanced' : 'OUT OF BALANCE'}</strong> (total debits {fmtMoney(tb.data!.totals.debit)})</p>
    <ul className="flex flex-wrap gap-2">{p.data!.data.map((x) => <li key={x.name} className="rounded border px-2 py-1">{x.name} <StatusBadge status={x.status} /></li>)}</ul></div>;
}
function AdminWidget() {
  const q = useApi<Record<string, number>>(['admin', 'overview'], '/admin/overview');
  if (q.isLoading) return <Loading />; if (q.isError) return <ErrorState message={(q.error as Error).message} />;
  const o = q.data!;
  return <div className="grid grid-cols-2 gap-3 sm:grid-cols-4"><KPI label="Stuck workflows" value={o.stuck_workflows} /><KPI label="Dead jobs" value={o.dead_jobs} /><KPI label="Outbox pending" value={o.outbox_pending} /><KPI label="Match exceptions" value={o.match_exceptions} /></div>;
}

export default function DashboardPage() {
  const { me, can } = useAuth(); if (!me) return null;
  const roles = [...new Set(me.scopes.map((s) => ROLE_LABEL[s.role] ?? s.role))];
  return (
    <div className="space-y-4">
      <div><h1 className="text-2xl font-bold">Welcome, {me.name.split(' ')[0]}</h1><p className="text-sm text-slate-600">{roles.join(' · ')}{me.scopes.some((s) => s.approvalLimit) && ` · approval limit ${fmtMoney(me.scopes.find((s) => s.approvalLimit)?.approvalLimit)}`}</p></div>
      {can('reporting:read') && <Card title="Executive overview — consolidated across your branches"><Executive /></Card>}
      {can('approvals:decide') && <Card title="Approvals"><ApprovalsWidget /></Card>}
      {can('procurement:read') && <Card title="Procurement" actions={<Link className="text-sm text-blue-700 underline" href="/procurement">Open</Link>}><ProcurementWidget /></Card>}
      {can('inventory:read') && <Card title="Inventory by warehouse" actions={<Link className="text-sm text-blue-700 underline" href="/inventory">Open</Link>}><InventoryWidget /></Card>}
      {can('sales:read') && <Card title="Sales" actions={<Link className="text-sm text-blue-700 underline" href="/sales">Open</Link>}><SalesWidget /></Card>}
      {can('finance:read') && <Card title="Finance status" actions={<Link className="text-sm text-blue-700 underline" href="/finance">Open</Link>}><FinanceWidget /></Card>}
      {can('admin:manage') && <Card title="System health" actions={<Link className="text-sm text-blue-700 underline" href="/admin">Open</Link>}><AdminWidget /></Card>}
    </div>
  );
}
