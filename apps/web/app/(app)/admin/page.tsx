'use client';
import { useState } from 'react';
import { post, qs, useAction, useApi, useLookups } from '@/lib/hooks';
import { fmtMoney } from '@/lib/format';
import { Button, Card, DataTable, Field, KPI, Pager, QueryView, SelectInput, StatusBadge, TabPanel, Tabs, TextInput } from '@/components/ui';

const PAGE = 15;
const when = (v: string) => String(v).replace('T', ' ').slice(0, 19);

function Integrity() {
  const q = useApi<{ healthy: boolean; failing: number; checks: { id: string; name: string; ok: boolean; count: number; sample: unknown[] }[] }>(['admin', 'integrity'], '/admin/integrity');
  return (
    <Card title="Integrity checks (cross-module invariants)" actions={q.data && <StatusBadge status={q.data.healthy ? 'passed' : 'failed'} />}>
      <p className="mb-2 text-xs text-slate-500">Read-only. Any failing check is critical: ledger balance, stock vs GL, AP/AR subledgers, GRNI, duplicate invoices, document quantities, journals per document, stuck workflows, stock valuation.</p>
      <QueryView q={q}>{(d) => <DataTable caption="Integrity checks" rows={d.checks.map((c) => ({ ...c, id: c.id }))} cols={[{ key: 'id', header: 'Check' }, { key: 'name', header: 'Invariant' }, { key: 'ok', header: 'Result', render: (c) => <StatusBadge status={c.ok ? 'passed' : 'failed'} /> }, { key: 'count', header: 'Violations', numeric: true }]} />}</QueryView>
    </Card>
  );
}

function Overview() {
  const q = useApi<Record<string, number>>(['admin', 'overview'], '/admin/overview');
  return (
    <div className="space-y-4">
      <QueryView q={q}>{(o) => <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"><KPI label="Stuck workflows" value={o.stuck_workflows} hint="Need a human decision" /><KPI label="Active workflows" value={o.active_workflows} /><KPI label="Dead jobs" value={o.dead_jobs} hint="Retries exhausted" /><KPI label="Queued jobs" value={o.queued_jobs} /><KPI label="Outbox pending" value={o.outbox_pending} /><KPI label="Active users" value={o.active_users} /><KPI label="Invoice match exceptions" value={o.match_exceptions} /></div>}</QueryView>
      <Integrity />
    </div>
  );
}

function Organization() {
  const q = useLookups();
  return (
    <Card title="Organization structure: branches, departments, warehouses">
      <QueryView q={q}>{(d) => (
        <div className="grid gap-4 md:grid-cols-2">
          {d.branches.map((b) => (
            <section key={b.id} aria-label={`Branch ${b.code}`} className="rounded-md border border-slate-200 p-3">
              <h3 className="font-semibold">{b.code} — {b.name}</h3>
              <p className="mt-2 text-xs uppercase tracking-wide text-slate-500">Departments</p>
              <ul className="text-sm">{d.departments.filter((x) => x.branch_id === b.id).map((x) => <li key={x.id}>{x.code} — {x.name}</li>)}</ul>
              <p className="mt-2 text-xs uppercase tracking-wide text-slate-500">Warehouses</p>
              <ul className="text-sm">{d.warehouses.filter((x) => x.branch_id === b.id).map((x) => <li key={x.id}>{x.code} — {x.name}</li>)}</ul>
            </section>
          ))}
        </div>
      )}</QueryView>
      <p className="mt-3 text-xs text-slate-500">Access is granted per role at organization, branch, department, warehouse and module level (see Users &amp; limits). Editing the structure is not implemented in this version.</p>
    </Card>
  );
}

function Workflows() {
  const [state, setState] = useState(''); const [sel, setSel] = useState<string | null>(null);
  const q = useApi<{ data: { id: string; type: string; subject_id: string; state: string; step: string; attempts: number; last_error: string | null; correlation_id: string; updated_at: string }[] }>(['wf', state], `/admin/workflows${qs({ state, limit: 50 })}`);
  const det = useApi<{ steps: { step: string; outcome: string; at: string; detail: unknown }[]; last_error: string | null }>(['wf', 'detail', sel], `/admin/workflows/${sel}`, !!sel);
  const resume = useAction((id: string) => post<{ state: string }>(`/admin/workflows/${id}/resume`), { success: (r) => `Workflow is now ${r.state}`, invalidate: [['wf'], ['admin']] });
  return (
    <div className="space-y-4">
      <Card title="Workflow monitor (purchase-to-pay saga)" actions={<><label className="sr-only" htmlFor="wf-state">State</label><SelectInput id="wf-state" value={state} onChange={(e) => setState(e.target.value)}><option value="">All states</option>{['running', 'completed', 'compensating', 'compensated', 'stuck'].map((s) => <option key={s} value={s}>{s}</option>)}</SelectInput></>}>
        <QueryView q={q} empty={(d) => d.data.length === 0}>{(d) => <DataTable caption="Workflows" rows={d.data} selectedId={sel} onRowClick={(r) => setSel(r.id)} cols={[{ key: 'type', header: 'Type', render: (r) => r.type.replace(/_/g, ' ') }, { key: 'state', header: 'State', render: (r) => <StatusBadge status={r.state} /> }, { key: 'step', header: 'Step' }, { key: 'attempts', header: 'Attempts', numeric: true }, { key: 'last_error', header: 'Last error', render: (r) => r.last_error ?? '—' }, { key: 'updated_at', header: 'Updated', render: (r) => when(r.updated_at) },
          { key: 'a', header: '', render: (r) => r.state === 'stuck' ? <Button onClick={() => resume.mutate(r.id)} busy={resume.isPending} aria-label={`Resume workflow ${r.id}`}>Resume</Button> : null }]} />}</QueryView>
      </Card>
      {sel && <Card title="Step history (compensation shows as 'compensated')"><QueryView q={det}>{(d) => <DataTable caption="Workflow steps" rows={d.steps.map((s, i) => ({ ...s, id: String(i) }))} cols={[{ key: 'step', header: 'Step' }, { key: 'outcome', header: 'Outcome', render: (s) => <StatusBadge status={s.outcome} /> }, { key: 'at', header: 'At', render: (s) => when(s.at) }]} />}</QueryView></Card>}
    </div>
  );
}

function Jobs() {
  const [status, setStatus] = useState(''); const q = useApi<{ data: { id: number; queue: string; status: string; attempts: number; max_attempts: number; last_error: string | null; updated_at: string }[] }>(['jobs', status], `/admin/jobs${qs({ status, limit: 50 })}`);
  const retry = useAction((id: number) => post(`/admin/jobs/${id}/retry`), { success: 'Job re-queued', invalidate: [['jobs'], ['admin']] });
  return <Card title="Background jobs (Postgres-backed queue)" actions={<><label className="sr-only" htmlFor="job-status">Status</label><SelectInput id="job-status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All</option>{['queued', 'running', 'done', 'dead'].map((s) => <option key={s}>{s}</option>)}</SelectInput></>}>
    <QueryView q={q} empty={(d) => d.data.length === 0}>{(d) => <DataTable caption="Jobs" rows={d.data.map((j) => ({ ...j, id: String(j.id) }))} cols={[{ key: 'id', header: '#' }, { key: 'queue', header: 'Queue' }, { key: 'status', header: 'Status', render: (j) => <StatusBadge status={j.status} /> }, { key: 'attempts', header: 'Attempts', render: (j) => `${j.attempts}/${j.max_attempts}` }, { key: 'last_error', header: 'Last error', render: (j) => j.last_error ?? '—' }, { key: 'a', header: '', render: (j) => j.status === 'dead' ? <Button onClick={() => retry.mutate(Number(j.id))}>Retry</Button> : null }]} />}</QueryView></Card>;
}

function Audit() {
  const [page, setPage] = useState(1); const [entity, setEntity] = useState(''); const [action, setAction] = useState('');
  const q = useApi<{ data: { id: number; at: string; actor: string | null; action: string; entity: string; entity_id: string | null; request_id: string | null }[] }>(['audit', page, entity, action], `/admin/audit-logs${qs({ limit: PAGE, page, entity, action })}`);
  return <Card title="Audit trail (append-only)" actions={<div className="flex flex-wrap items-end gap-2"><Field label="Entity">{(p) => <TextInput {...p} value={entity} onChange={(e) => { setEntity(e.target.value); setPage(1); }} placeholder="e.g. purchase_order" />}</Field><Field label="Action">{(p) => <TextInput {...p} value={action} onChange={(e) => { setAction(e.target.value); setPage(1); }} placeholder="e.g. approval.approved" />}</Field></div>}>
    <QueryView q={q} empty={(d) => d.data.length === 0}>{(d) => <><DataTable caption="Audit log" rows={d.data.map((a) => ({ ...a, id: String(a.id) }))} cols={[{ key: 'at', header: 'When', render: (a) => when(a.at) }, { key: 'actor', header: 'Actor', render: (a) => a.actor ?? 'system' }, { key: 'action', header: 'Action' }, { key: 'entity', header: 'Entity' }, { key: 'entity_id', header: 'Entity id', render: (a) => (a.entity_id ? `${a.entity_id.slice(0, 8)}…` : '—') }, { key: 'request_id', header: 'Request id', render: (a) => (a.request_id ? `${a.request_id.slice(0, 8)}…` : '—') }]} /><Pager page={page} setPage={setPage} hasMore={d.data.length === PAGE} /></>}</QueryView></Card>;
}

function Users() {
  const q = useApi<{ data: { id: string; email: string; full_name: string; active: boolean; scopes: { role: string; approvalLimit: string | null }[] }[] }>(['users'], '/admin/users');
  const toggle = useAction(({ id, active }: { id: string; active: boolean }) => post(`/admin/users/${id}/active`, { active }), { success: 'User updated', invalidate: [['users'], ['admin']] });
  return <Card title="Users, roles and approval limits"><QueryView q={q} empty={(d) => d.data.length === 0}>{(d) => <DataTable caption="Users" rows={d.data} cols={[{ key: 'email', header: 'Email' }, { key: 'full_name', header: 'Name' }, { key: 'roles', header: 'Roles', render: (u) => u.scopes.map((s) => s.role.replace(/_/g, ' ')).join(', ') }, { key: 'lim', header: 'Approval limit', numeric: true, render: (u) => { const l = u.scopes.find((s) => s.approvalLimit)?.approvalLimit; return l ? fmtMoney(l) : '—'; } }, { key: 'active', header: 'Status', render: (u) => <StatusBadge status={u.active ? 'open' : 'closed'} /> },
    { key: 'a', header: '', render: (u) => <Button variant="secondary" onClick={() => toggle.mutate({ id: u.id, active: !u.active })} aria-label={`${u.active ? 'Deactivate' : 'Activate'} ${u.email}`}>{u.active ? 'Deactivate' : 'Activate'}</Button> }]} />}</QueryView></Card>;
}

function Integrations() {
  const q = useApi<{ data: { id: number; integration: string; direction: string; status: string; external_id: string | null; at: string }[] }>(['intlog'], '/integrations/logs?limit=30');
  return <Card title="Integrations log"><p className="mb-2 rounded border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">All integrations here are sandbox/MOCK adapters: email is recorded not sent, the vendor API and bank export are simulated. Nothing reaches a real third party.</p>
    <QueryView q={q} empty={(d) => d.data.length === 0}>{(d) => <DataTable caption="Integration log" rows={d.data.map((l) => ({ ...l, id: String(l.id) }))} cols={[{ key: 'at', header: 'When', render: (l) => when(l.at) }, { key: 'integration', header: 'Integration' }, { key: 'direction', header: 'Direction' }, { key: 'status', header: 'Status' }, { key: 'external_id', header: 'Reference', render: (l) => l.external_id ?? '—' }]} />}</QueryView></Card>;
}

export default function AdminPage() {
  const [tab, setTab] = useState('ov');
  return (
    <div><h1 className="mb-3 text-2xl font-bold">Administration</h1>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'ov', label: 'System overview' }, { id: 'wf', label: 'Workflow monitor' }, { id: 'jobs', label: 'Jobs' }, { id: 'org', label: 'Organization' }, { id: 'users', label: 'Users & limits' }, { id: 'audit', label: 'Audit trail' }, { id: 'int', label: 'Integrations' }]} />
      <TabPanel id="ov" value={tab}><Overview /></TabPanel><TabPanel id="wf" value={tab}><Workflows /></TabPanel><TabPanel id="jobs" value={tab}><Jobs /></TabPanel><TabPanel id="org" value={tab}><Organization /></TabPanel><TabPanel id="users" value={tab}><Users /></TabPanel><TabPanel id="audit" value={tab}><Audit /></TabPanel><TabPanel id="int" value={tab}><Integrations /></TabPanel></div>
  );
}
