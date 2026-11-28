'use client';
import { useState, type FormEvent } from 'react';
import { useAuth } from '@/lib/auth';
import { post, qs, useAction, useApi, useLookups } from '@/lib/hooks';
import { fmtDate, fmtMoney, fmtQty } from '@/lib/format';
import { adjustmentSchema, fieldErrors } from '@/lib/schemas';
import { Button, Card, DataTable, ErrorState, Field, Loading, Pager, QueryView, SelectInput, StatusBadge, TabPanel, Tabs, TextInput } from '@/components/ui';

const PAGE = 20;
function Levels() {
  const q = useApi<{ data: { sku: string; name: string; warehouse: string; qty: string; available: string; value: string }[] }>(['stock'], '/inventory/stock-levels');
  return <Card title="Stock levels by warehouse"><QueryView q={q} empty={(d) => d.data.length === 0}>{(d) => <DataTable caption="Stock levels" rows={d.data.map((r, i) => ({ ...r, id: String(i) }))} cols={[
    { key: 'sku', header: 'SKU' }, { key: 'name', header: 'Item' }, { key: 'warehouse', header: 'Warehouse' }, { key: 'qty', header: 'On hand', numeric: true, render: (r) => fmtQty(r.qty) },
    { key: 'available', header: 'Available', numeric: true, render: (r) => fmtQty(r.available) }, { key: 'value', header: 'Value (weighted avg.)', numeric: true, render: (r) => fmtMoney(r.value) }]} />}</QueryView></Card>;
}
function Ledger() {
  const [page, setPage] = useState(1); const q = useApi<{ data: { id: string; created_at: string; sku: string; warehouse: string; movement_type: string; qty: string; unit_cost: string; value: string; source_type: string }[] }>(['ledger', page], `/inventory/stock-ledger${qs({ limit: PAGE, page })}`);
  return <Card title="Stock ledger (append-only)"><QueryView q={q} empty={(d) => d.data.length === 0}>{(d) => <><DataTable caption="Stock ledger" rows={d.data} cols={[
    { key: 'created_at', header: 'When', render: (r) => fmtDate(r.created_at) }, { key: 'sku', header: 'SKU' }, { key: 'warehouse', header: 'Warehouse' }, { key: 'movement_type', header: 'Type', render: (r) => r.movement_type.replace(/_/g, ' ') },
    { key: 'qty', header: 'Qty', numeric: true, render: (r) => fmtQty(r.qty) }, { key: 'unit_cost', header: 'Unit cost', numeric: true, render: (r) => fmtMoney(r.unit_cost) }, { key: 'value', header: 'Value', numeric: true, render: (r) => fmtMoney(r.value) }, { key: 'source_type', header: 'Source', render: (r) => r.source_type.replace(/_/g, ' ') }]} /><Pager page={page} setPage={setPage} hasMore={d.data.length === PAGE} /></>}</QueryView></Card>;
}

function Adjustments() {
  const { can } = useAuth(); const lk = useLookups(); const [page, setPage] = useState(1);
  const q = useApi<{ data: { id: string; number: string; status: string; qty: string; reason: string; sku: string; warehouse: string }[] }>(['adj', page], `/inventory/adjustments${qs({ limit: PAGE, page })}`);
  const [f, setF] = useState({ itemId: '', warehouseId: '', qty: '', reason: '' }); const [errors, setErrors] = useState<Record<string, string>>({});
  const create = useAction((b: object) => post('/inventory/adjustments', b), { success: 'Adjustment requested — it moves no stock until a finance officer approves it', invalidate: [['adj']], onSuccess: () => setF({ itemId: '', warehouseId: '', qty: '', reason: '' }) });
  const decide = useAction(({ id, ok }: { id: string; ok: boolean }) => post(`/inventory/adjustments/${id}/${ok ? 'approve' : 'reject'}`, {}), { success: 'Decision recorded', invalidate: [['adj'], ['stock'], ['ledger'], ['tb']] });
  function go(e: FormEvent) { e.preventDefault(); const r = adjustmentSchema.safeParse(f); if (!r.success) return setErrors(fieldErrors(r.error)); setErrors({}); create.mutate(f); }
  if (lk.isLoading) return <Loading />; if (lk.isError) return <ErrorState message="Could not load reference data" />;
  return (
    <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
      <Card title="Stock adjustments"><QueryView q={q} empty={(d) => d.data.length === 0}>{(d) => <><DataTable caption="Stock adjustments" rows={d.data} cols={[
        { key: 'number', header: 'Number' }, { key: 'sku', header: 'SKU' }, { key: 'warehouse', header: 'Warehouse' }, { key: 'qty', header: 'Qty', numeric: true, render: (r) => fmtQty(r.qty) }, { key: 'reason', header: 'Reason' }, { key: 'status', header: 'Status', render: (r) => <StatusBadge status={r.status} /> },
        { key: 'a', header: '', render: (r) => r.status === 'pending' && can('finance:post') ? <div className="flex gap-1"><Button onClick={() => decide.mutate({ id: r.id, ok: true })} aria-label={`Approve ${r.number}`}>Approve</Button><Button variant="danger" onClick={() => decide.mutate({ id: r.id, ok: false })} aria-label={`Reject ${r.number}`}>Reject</Button></div> : null }]} /><Pager page={page} setPage={setPage} hasMore={d.data.length === PAGE} /></>}</QueryView></Card>
      {can('inventory:write') && (
        <Card title="Request adjustment"><form onSubmit={go} noValidate className="space-y-3" aria-label="Request stock adjustment">
          <Field label="Item" error={errors.itemId}>{(p) => <SelectInput {...p} value={f.itemId} onChange={(e) => setF({ ...f, itemId: e.target.value })}><option value="">Select…</option>{lk.data!.items.map((i) => <option key={i.id} value={i.id}>{i.sku} — {i.name}</option>)}</SelectInput>}</Field>
          <Field label="Warehouse" error={errors.warehouseId}>{(p) => <SelectInput {...p} value={f.warehouseId} onChange={(e) => setF({ ...f, warehouseId: e.target.value })}><option value="">Select…</option>{lk.data!.warehouses.map((w) => <option key={w.id} value={w.id}>{w.code}</option>)}</SelectInput>}</Field>
          <Field label="Quantity (negative removes stock)" error={errors.qty}>{(p) => <TextInput {...p} inputMode="decimal" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} />}</Field>
          <Field label="Reason" error={errors.reason}>{(p) => <TextInput {...p} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} />}</Field>
          <Button type="submit" busy={create.isPending}>Request</Button>
        </form></Card>
      )}
    </div>
  );
}

export default function InventoryPage() {
  const [tab, setTab] = useState('levels');
  return (
    <div><h1 className="mb-3 text-2xl font-bold">Inventory</h1>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'levels', label: 'Stock levels' }, { id: 'ledger', label: 'Stock ledger' }, { id: 'adj', label: 'Adjustments' }]} />
      <TabPanel id="levels" value={tab}><Levels /></TabPanel><TabPanel id="ledger" value={tab}><Ledger /></TabPanel><TabPanel id="adj" value={tab}><Adjustments /></TabPanel></div>
  );
}
