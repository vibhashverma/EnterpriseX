import { z } from 'zod';

// Client-side validation gives fast feedback only. The API re-validates everything (and enforces business rules) server-side.
const dec = (dp: number, label: string) => z.string().trim().regex(new RegExp(`^\\d{1,16}(\\.\\d{1,${dp}})?$`), `${label} must be a decimal number (max ${dp} decimals)`);
const pos = (dp: number, label: string) => dec(dp, label).refine((v) => Number(v) > 0, `${label} must be greater than zero`);
const id = (label: string) => z.string().min(1, `${label} is required`);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a valid date (yyyy-mm-dd)');

export const loginSchema = z.object({ email: z.string().trim().min(1, 'Email is required').email('Enter a valid email address'), password: z.string().min(1, 'Password is required') });

export const poLine = z.object({ itemId: id('Item'), qty: pos(4, 'Quantity'), unitPrice: dec(6, 'Unit price'), taxCodeId: z.string().optional() });
export const poSchema = z.object({ vendorId: id('Vendor'), branchId: id('Branch'), departmentId: id('Department'), warehouseId: id('Warehouse'), lines: z.array(poLine).min(1, 'Add at least one line') });

export const requisitionSchema = z.object({ departmentId: id('Department'), lines: z.array(z.object({ itemId: id('Item'), qty: pos(4, 'Quantity'), estUnitPrice: dec(6, 'Estimated price') })).min(1, 'Add at least one line') });
export const soLine = poLine;
export const soSchema = z.object({ customerId: id('Customer'), branchId: id('Branch'), departmentId: id('Department'), warehouseId: id('Warehouse'), lines: z.array(soLine).min(1, 'Add at least one line') });

export const vendorSchema = z.object({ code: z.string().trim().min(1, 'Code is required').max(20), name: z.string().trim().min(1, 'Name is required').max(200), email: z.string().trim().email('Enter a valid email').or(z.literal('')).optional() });
export const customerSchema = z.object({ code: z.string().trim().min(1, 'Code is required').max(20), name: z.string().trim().min(1, 'Name is required').max(200), creditLimit: dec(4, 'Credit limit') });

export const receiptSchema = z.object({ date, lines: z.array(z.object({ poLineId: id('Line'), qty: pos(4, 'Quantity') })).min(1, 'Enter a quantity for at least one line') });
export const vendorInvoiceSchema = z.object({ vendorInvoiceNo: z.string().trim().min(1, 'Vendor invoice number is required').max(60), invoiceDate: date, lines: z.array(z.object({ poLineId: id('Line'), qty: pos(4, 'Quantity'), unitPrice: dec(6, 'Unit price') })).min(1, 'Add at least one line') });
export const paymentSchema = z.object({ date, amount: pos(4, 'Amount') });

export const journalSchema = z.object({
  date, description: z.string().trim().min(3, 'Description is required (min 3 characters)').max(200),
  lines: z.array(z.object({ account: id('Account'), debit: dec(4, 'Debit'), credit: dec(4, 'Credit') })).min(2, 'A journal needs at least two lines'),
}).superRefine((v, ctx) => {
  v.lines.forEach((l, i) => { const d = Number(l.debit) > 0, c = Number(l.credit) > 0; if (d === c) ctx.addIssue({ code: 'custom', path: ['lines', i, 'debit'], message: 'Enter either a debit or a credit' }); });
});
export const adjustmentSchema = z.object({
  itemId: id('Item'), warehouseId: id('Warehouse'), qty: z.string().trim().regex(/^-?\d{1,16}(\.\d{1,4})?$/, 'Quantity must be a number, negative to remove stock').refine((v) => Number(v) !== 0, 'Quantity must not be zero'),
  reason: z.string().trim().min(5, 'Reason is required (min 5 characters)').max(300),
});

/** zod issues → { "lines.0.qty": "message" } (first message per path). */
export function fieldErrors(e: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of e.issues) { const k = i.path.join('.'); if (!(k in out)) out[k] = i.message; }
  return out;
}

/** Sum of decimal strings WITHOUT floats (BigInt scaled by 1e6), for display of running totals only. */
export function sumDecimal(values: string[], dp = 4): string {
  const S = 10n ** 6n; let total = 0n;
  for (const v of values) { if (!/^-?\d+(\.\d+)?$/.test(v)) continue; const neg = v.startsWith('-'); const [i, f = ''] = v.replace('-', '').split('.'); const n = BigInt(i) * S + BigInt((f + '000000').slice(0, 6)); total += neg ? -n : n; }
  const neg = total < 0n; const abs = neg ? -total : total; const frac = (abs % S).toString().padStart(6, '0').slice(0, dp);
  return `${neg ? '-' : ''}${abs / S}.${frac}`;
}
/** qty × price for display, exact (BigInt), rounded half-up at `dp`. */
export function mulDecimal(a: string, b: string, dp = 4): string {
  if (!/^\d+(\.\d+)?$/.test(a) || !/^\d+(\.\d+)?$/.test(b)) return '0.0000';
  const [ai, af = ''] = a.split('.'); const [bi, bf = ''] = b.split('.');
  const x = BigInt(ai + af) * BigInt(bi + bf); const scale = af.length + bf.length;
  const div = 10n ** BigInt(Math.max(scale - dp, 0)); let q = x / div; if (scale > dp && (x % div) * 2n >= div) q += 1n;
  const s = q.toString().padStart(dp + 1, '0');
  return `${s.slice(0, s.length - dp)}.${s.slice(s.length - dp)}`;
}
