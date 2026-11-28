// Display helpers. Inputs are decimal STRINGS from the API; Intl formats the string directly (no float arithmetic on money).
const money = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qty = new Intl.NumberFormat('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 4 });

export const fmtMoney = (v: string | null | undefined) => (v == null || v === '' ? '—' : money.format(v as unknown as number));
export const fmtQty = (v: string | null | undefined) => (v == null || v === '' ? '—' : qty.format(v as unknown as number));
export const fmtDate = (v: string | null | undefined) => (v ? String(v).slice(0, 10) : '—');
export const today = () => new Date().toISOString().slice(0, 10);
export const monthStart = () => today().slice(0, 8) + '01';
export const titleCase = (s: string) => s.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

/** Decimal-string comparison helpers for UI validation only (the server remains authoritative). */
export const isPositiveDecimal = (v: string, maxDp = 4) => new RegExp(`^\\d{1,16}(\\.\\d{1,${maxDp}})?$`).test(v) && Number(v) > 0;
export const isDecimal = (v: string, maxDp = 4) => new RegExp(`^\\d{1,16}(\\.\\d{1,${maxDp}})?$`).test(v);
