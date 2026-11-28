'use client';
import { Button, Field, SelectInput, TextInput } from '@/components/ui';
import { fmtMoney } from '@/lib/format';
import { mulDecimal, sumDecimal } from '@/lib/schemas';
import type { Lookups } from '@/lib/hooks';

export interface LineDraft { itemId: string; qty: string; unitPrice: string; taxCodeId: string }
export const emptyLine = (): LineDraft => ({ itemId: '', qty: '', unitPrice: '', taxCodeId: '' });

/** Order-line grid shared by purchase orders and sales orders. Totals are computed with exact BigInt decimals. */
export function LinesEditor({ lines, setLines, lookups, errors, showTax = true, priceLabel = 'Unit price' }: { lines: LineDraft[]; setLines: (l: LineDraft[]) => void; lookups: Lookups; errors: Record<string, string>; showTax?: boolean; priceLabel?: string }) {
  const set = (i: number, patch: Partial<LineDraft>) => setLines(lines.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  const pick = (i: number, itemId: string) => { const it = lookups.items.find((x) => x.id === itemId); set(i, { itemId, unitPrice: lines[i].unitPrice || (it ? it.standard_price.replace(/0+$/, '').replace(/\.$/, '') : '') }); };
  const sub = sumDecimal(lines.map((l) => mulDecimal(l.qty || '0', l.unitPrice || '0')));
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-semibold">Lines</legend>
      {errors.lines && <p role="alert" className="text-xs text-red-700">{errors.lines}</p>}
      {lines.map((l, i) => (
        <div key={i} className={`grid grid-cols-2 items-end gap-2 ${showTax ? 'sm:grid-cols-[2fr_1fr_1fr_1fr_auto]' : 'sm:grid-cols-[2fr_1fr_1fr_auto]'}`}>
          <Field label={`Item (line ${i + 1})`} error={errors[`lines.${i}.itemId`]}>{(p) => <SelectInput {...p} value={l.itemId} onChange={(e) => pick(i, e.target.value)}><option value="">Select…</option>{lookups.items.map((it) => <option key={it.id} value={it.id}>{it.sku} — {it.name}</option>)}</SelectInput>}</Field>
          <Field label="Quantity" error={errors[`lines.${i}.qty`]}>{(p) => <TextInput {...p} inputMode="decimal" value={l.qty} onChange={(e) => set(i, { qty: e.target.value })} />}</Field>
          <Field label={priceLabel} error={errors[`lines.${i}.unitPrice`]}>{(p) => <TextInput {...p} inputMode="decimal" value={l.unitPrice} onChange={(e) => set(i, { unitPrice: e.target.value })} />}</Field>
          {showTax && <Field label="Tax">{(p) => <SelectInput {...p} value={l.taxCodeId} onChange={(e) => set(i, { taxCodeId: e.target.value })}><option value="">None</option>{lookups.taxCodes.map((t) => <option key={t.id} value={t.id}>{t.code} ({Number(t.rate)}%)</option>)}</SelectInput>}</Field>}
          <Button type="button" variant="ghost" aria-label={`Remove line ${i + 1}`} disabled={lines.length === 1} onClick={() => setLines(lines.filter((_, k) => k !== i))}>Remove</Button>
        </div>
      ))}
      <div className="flex items-center justify-between"><Button type="button" variant="secondary" onClick={() => setLines([...lines, emptyLine()])}>Add line</Button><span className="text-sm">Subtotal (before tax): <strong className="tabular-nums">{fmtMoney(sub)}</strong></span></div>
    </fieldset>
  );
}
