import { describe, expect, it } from 'vitest';
import { NAV, canOpen, visibleNav } from '@/lib/nav';
import { adjustmentSchema, fieldErrors, journalSchema, mulDecimal, poSchema, receiptSchema, sumDecimal, vendorInvoiceSchema } from '@/lib/schemas';
import { fmtMoney, isPositiveDecimal } from '@/lib/format';
import { ApiError, errorMessage } from '@/lib/api';

// permissions as the server grants them per demo role (see apps/api/src/db/seed.ts)
const PERMS = {
  procurement: ['procurement:read', 'procurement:write', 'inventory:read', 'reporting:read'],
  warehouse: ['inventory:read', 'inventory:write', 'procurement:read', 'sales:read'],
  sales: ['sales:read', 'sales:write', 'inventory:read'],
  finance: ['finance:read', 'finance:post', 'procurement:read', 'sales:read', 'inventory:read', 'reporting:read', 'procurement:pay'],
  manager: ['approvals:decide', 'procurement:read', 'reporting:read'],
  admin: ['admin:manage', 'procurement:read', 'inventory:read', 'sales:read', 'finance:read', 'reporting:read'],
};
const labels = (p: string[]) => visibleNav(p).map((n) => n.label);

describe('permission-aware navigation (Assessment 01)', () => {
  it('shows each role only the modules it may use', () => {
    expect(labels(PERMS.procurement)).toEqual(['Dashboard', 'Procurement', 'Inventory', 'Reports']);
    expect(labels(PERMS.warehouse)).toEqual(['Dashboard', 'Procurement', 'Inventory', 'Sales']);
    expect(labels(PERMS.sales)).toEqual(['Dashboard', 'Inventory', 'Sales']);
    expect(labels(PERMS.finance)).toEqual(['Dashboard', 'Procurement', 'Inventory', 'Sales', 'Finance', 'Reports']);
    expect(labels(PERMS.manager)).toEqual(['Dashboard', 'Procurement', 'Approvals', 'Reports']);
    expect(labels(PERMS.admin)).toContain('Administration');
  });
  it('never exposes admin, finance or approvals to roles without the permission', () => {
    for (const [role, p] of Object.entries(PERMS)) {
      if (role !== 'admin') expect(labels(p)).not.toContain('Administration');
      if (role !== 'finance' && role !== 'admin') expect(labels(p)).not.toContain('Finance');
      if (role !== 'manager') expect(labels(p)).not.toContain('Approvals');
    }
  });
  it('route guard blocks direct navigation to hidden modules (UI hint only; server enforces too)', () => {
    expect(canOpen('/finance', PERMS.sales)).toBe(false); expect(canOpen('/finance/anything', PERMS.sales)).toBe(false);
    expect(canOpen('/sales', PERMS.sales)).toBe(true); expect(canOpen('/dashboard', [])).toBe(true); expect(canOpen('/admin', PERMS.finance)).toBe(false);
    expect(NAV.every((n) => n.href.startsWith('/'))).toBe(true);
  });
});

describe('exact decimal arithmetic (no floats for money)', () => {
  it('sums and multiplies exactly', () => {
    expect(sumDecimal(['0.1', '0.2'])).toBe('0.3000');                    // 0.1 + 0.2 !== 0.3 with floats
    expect(sumDecimal(['1000000000000.0001', '0.0001'])).toBe('1000000000000.0002');
    expect(sumDecimal(['5', '-7.25'])).toBe('-2.2500');
    expect(mulDecimal('3', '3.3333')).toBe('9.9999');
    expect(mulDecimal('0.33335', '3', 4)).toBe('1.0001');                  // half-up at 4dp
    expect(mulDecimal('abc', '1')).toBe('0.0000');
  });
  it('formats decimal strings without parsing arithmetic', () => { expect(fmtMoney('1234.5000')).toBe('1,234.50'); expect(fmtMoney(null)).toBe('—'); });
  it('validates positive decimals', () => { expect(isPositiveDecimal('1.5')).toBe(true); expect(isPositiveDecimal('0')).toBe(false); expect(isPositiveDecimal('-1')).toBe(false); expect(isPositiveDecimal('1e3')).toBe(false); expect(isPositiveDecimal('1.12345')).toBe(false); });
});

describe('form schemas: invalid input is rejected with field-level messages', () => {
  const line = { itemId: 'i', qty: '10', unitPrice: '5' };
  const po = { vendorId: 'v', branchId: 'b', departmentId: 'd', warehouseId: 'w', lines: [line] };
  it('purchase order', () => {
    expect(poSchema.safeParse(po).success).toBe(true);
    for (const bad of [{ ...po, vendorId: '' }, { ...po, lines: [] }, { ...po, lines: [{ ...line, qty: '-1' }] }, { ...po, lines: [{ ...line, qty: '0' }] }, { ...po, lines: [{ ...line, qty: '1e3' }] }, { ...po, lines: [{ ...line, unitPrice: '1.1234567' }] }]) expect(poSchema.safeParse(bad).success).toBe(false);
    const r = poSchema.safeParse({ ...po, lines: [{ ...line, qty: 'abc' }], vendorId: '' }); if (!r.success) { const e = fieldErrors(r.error); expect(e.vendorId).toMatch(/required/i); expect(e['lines.0.qty']).toMatch(/decimal/); }
  });
  it('journal needs two lines, each debit XOR credit', () => {
    const j = { date: '2026-11-20', description: 'Bank fee', lines: [{ account: '5200', debit: '25', credit: '0' }, { account: '1000', debit: '0', credit: '25' }] };
    expect(journalSchema.safeParse(j).success).toBe(true);
    expect(journalSchema.safeParse({ ...j, lines: [j.lines[0]] }).success).toBe(false);
    expect(journalSchema.safeParse({ ...j, lines: [{ account: '5200', debit: '5', credit: '5' }, j.lines[1]] }).success).toBe(false);
    expect(journalSchema.safeParse({ ...j, lines: [{ account: '5200', debit: '0', credit: '0' }, j.lines[1]] }).success).toBe(false);
    expect(journalSchema.safeParse({ ...j, date: '20/11/2026' }).success).toBe(false);
  });
  it('receipt, invoice and adjustment', () => {
    expect(receiptSchema.safeParse({ date: '2026-11-10', lines: [] }).success).toBe(false);
    expect(vendorInvoiceSchema.safeParse({ vendorInvoiceNo: '  ', invoiceDate: '2026-11-10', lines: [{ poLineId: 'x', qty: '1', unitPrice: '1' }] }).success).toBe(false);
    expect(adjustmentSchema.safeParse({ itemId: 'i', warehouseId: 'w', qty: '-3', reason: 'cycle count' }).success).toBe(true);
    for (const qty of ['0', '1.5e3', 'abc', '']) expect(adjustmentSchema.safeParse({ itemId: 'i', warehouseId: 'w', qty, reason: 'cycle count' }).success).toBe(false);
  });
});

describe('error messages are safe for end users', () => {
  it('shows server messages and validation details, never raw internals', () => {
    expect(errorMessage(new ApiError(409, 'DUPLICATE_INVOICE', 'This vendor invoice number has already been recorded'))).toBe('This vendor invoice number has already been recorded');
    expect(errorMessage(new ApiError(422, 'VALIDATION', 'Invalid input', [{ path: 'qty', message: 'Required' }]))).toBe('Please fix: Required');
    expect(errorMessage(new ApiError(422, 'JOURNAL_INVALID', 'x', [{ message: 'debits 10 != credits 9' }]))).toContain('debits 10 != credits 9');
    expect(errorMessage(new TypeError('Cannot read properties of undefined (reading "x") at /src/secret.ts:12'))).toBe('Something went wrong. Please try again.');
  });
});
