'use client';
import { useState, type FormEvent } from 'react';
import { Button, Card, ErrorState, Field, Loading, SelectInput } from '@/components/ui';
import { post, useAction, useLookups, useApi } from '@/lib/hooks';
import { fieldErrors, poSchema } from '@/lib/schemas';
import { emptyLine, LinesEditor, type LineDraft } from '../shared/LinesEditor';

export function PoForm({ onCreated, onCancel }: { onCreated: (id: string) => void; onCancel: () => void }) {
  const lk = useLookups(); const vendors = useApi<{ data: { id: string; code: string; name: string }[] }>(['vendors', 'all'], '/procurement/vendors?limit=100');
  const [v, setV] = useState({ vendorId: '', branchId: '', departmentId: '', warehouseId: '' }); const [lines, setLines] = useState<LineDraft[]>([emptyLine()]); const [errors, setErrors] = useState<Record<string, string>>({});
  const create = useAction((body: object) => post<{ id: string; number: string }>('/procurement/purchase-orders', body), { success: (r) => `Purchase order ${r.number} created`, invalidate: [['po']], onSuccess: (r) => onCreated(r.id) });
  if (lk.isLoading || vendors.isLoading) return <Loading />;
  if (lk.isError || vendors.isError) return <ErrorState message="Could not load reference data" />;
  const L = lk.data!;

  function submit(e: FormEvent) {
    e.preventDefault();
    const body = { ...v, lines: lines.map((l) => ({ itemId: l.itemId, qty: l.qty.trim(), unitPrice: l.unitPrice.trim(), ...(l.taxCodeId ? { taxCodeId: l.taxCodeId } : {}) })) };
    const r = poSchema.safeParse(body); if (!r.success) return setErrors(fieldErrors(r.error));
    setErrors({}); create.mutate(body);
  }
  return (
    <Card title="New purchase order">
      <form onSubmit={submit} noValidate className="space-y-4" aria-label="New purchase order">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Vendor" error={errors.vendorId}>{(p) => <SelectInput {...p} value={v.vendorId} onChange={(e) => setV({ ...v, vendorId: e.target.value })}><option value="">Select…</option>{vendors.data!.data.map((x) => <option key={x.id} value={x.id}>{x.code} — {x.name}</option>)}</SelectInput>}</Field>
          <Field label="Branch" error={errors.branchId}>{(p) => <SelectInput {...p} value={v.branchId} onChange={(e) => setV({ ...v, branchId: e.target.value, departmentId: '', warehouseId: '' })}><option value="">Select…</option>{L.branches.map((b) => <option key={b.id} value={b.id}>{b.code} — {b.name}</option>)}</SelectInput>}</Field>
          <Field label="Department" error={errors.departmentId}>{(p) => <SelectInput {...p} value={v.departmentId} onChange={(e) => setV({ ...v, departmentId: e.target.value })}><option value="">Select…</option>{L.departments.filter((d) => d.branch_id === v.branchId).map((d) => <option key={d.id} value={d.id}>{d.code} — {d.name}</option>)}</SelectInput>}</Field>
          <Field label="Receiving warehouse" error={errors.warehouseId}>{(p) => <SelectInput {...p} value={v.warehouseId} onChange={(e) => setV({ ...v, warehouseId: e.target.value })}><option value="">Select…</option>{L.warehouses.filter((w) => w.branch_id === v.branchId).map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}</SelectInput>}</Field>
        </div>
        <LinesEditor lines={lines} setLines={setLines} lookups={L} errors={errors} />
        <div className="flex gap-2"><Button type="submit" busy={create.isPending}>Create draft</Button><Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button></div>
      </form>
    </Card>
  );
}
