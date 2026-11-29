'use client';
import { createContext, useCallback, useContext, useId, useState, type ButtonHTMLAttributes, type ReactNode, type InputHTMLAttributes, type SelectHTMLAttributes } from 'react';
import { titleCase } from '@/lib/format';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

export function Button({ variant = 'primary', busy, className, children, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'danger' | 'ghost'; busy?: boolean }) {
  const v = { primary: 'bg-blue-700 text-white hover:bg-blue-800', secondary: 'bg-white text-slate-800 border border-slate-300 hover:bg-slate-100', danger: 'bg-red-700 text-white hover:bg-red-800', ghost: 'text-blue-700 hover:bg-blue-50' }[variant];
  return <button {...p} disabled={p.disabled || busy} aria-busy={busy || undefined} className={cx('rounded-md px-3 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50', v, className)}>{busy ? 'Working…' : children}</button>;
}

export const Card = ({ title, actions, children, className }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) => (
  <section className={cx('rounded-lg border border-slate-200 bg-white p-4 shadow-sm', className)}>
    {(title || actions) && <header className="mb-3 flex flex-wrap items-center justify-between gap-2">{title && <h2 className="text-base font-semibold">{title}</h2>}<div className="flex gap-2">{actions}</div></header>}
    {children}
  </section>
);

export const KPI = ({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) => (
  <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm" role="group" aria-label={label}>
    <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</div>
    <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
    {hint && <div className="mt-1 text-xs text-slate-500">{hint}</div>}
  </div>
);

const TONE: Record<string, string> = {
  draft: 'slate', pending: 'amber', pending_approval: 'amber', approved: 'blue', partially_received: 'blue', received: 'green', posted: 'green', paid: 'green', completed: 'green', shipped: 'green', invoiced: 'green', acknowledged: 'green', open: 'green',
  passed: 'green', balanced: 'green', reconciled: 'green', out_of_balance: 'red',
  partially_paid: 'blue', confirmed: 'blue', partially_shipped: 'blue', running: 'blue', queued: 'slate', done: 'green',
  match_exception: 'red', rejected: 'red', reversed: 'red', cancelled: 'slate', stuck: 'red', failed: 'red', dead: 'red', closed: 'slate', compensated: 'amber', compensating: 'amber',
};
export function StatusBadge({ status }: { status: string }) {
  const t = TONE[status] ?? 'slate';
  const c = { slate: 'bg-slate-100 text-slate-700', amber: 'bg-amber-100 text-amber-900', blue: 'bg-blue-100 text-blue-900', green: 'bg-green-100 text-green-900', red: 'bg-red-100 text-red-900' }[t];
  return <span className={cx('inline-block rounded-full px-2 py-0.5 text-xs font-medium', c)} data-status={status}>{titleCase(status)}</span>;
}

export const Loading = ({ label = 'Loading…' }: { label?: string }) => <div role="status" aria-live="polite" className="p-6 text-sm text-slate-500">{label}</div>;
export const EmptyState = ({ title = 'Nothing here yet', hint }: { title?: string; hint?: string }) => <div className="p-6 text-center text-sm text-slate-500"><p className="font-medium text-slate-700">{title}</p>{hint && <p>{hint}</p>}</div>;
export const ErrorState = ({ message, onRetry }: { message: string; onRetry?: () => void }) => (
  <div role="alert" className="m-2 rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-900">
    <p>{message}</p>{onRetry && <Button variant="secondary" className="mt-2" onClick={onRetry}>Retry</Button>}
  </div>
);

/** Renders loading / error / empty / data states for a query consistently. */
export function QueryView<T>({ q, empty, children }: { q: { isLoading: boolean; isError: boolean; error: unknown; data: T | undefined; refetch: () => void }; empty?: (d: T) => boolean; children: (d: T) => ReactNode }) {
  if (q.isLoading) return <Loading />;
  if (q.isError) return <ErrorState message={(q.error as Error)?.message ?? 'Failed to load'} onRetry={() => q.refetch()} />;
  if (q.data === undefined) return null;
  if (empty?.(q.data)) return <EmptyState />;
  return <>{children(q.data)}</>;
}

export function Field({ label, error, hint, children }: { label: string; error?: string | null; hint?: string; children: (p: { id: string; 'aria-invalid'?: boolean; 'aria-describedby'?: string }) => ReactNode }) {
  const id = useId(); const eid = `${id}-e`;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium text-slate-700">{label}</label>
      {children({ id, 'aria-invalid': error ? true : undefined, 'aria-describedby': error ? eid : undefined })}
      {hint && !error && <span className="text-xs text-slate-500">{hint}</span>}
      {error && <span id={eid} role="alert" className="text-xs text-red-700">{error}</span>}
    </div>
  );
}
const inputCls = 'w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm aria-[invalid=true]:border-red-600';
export const TextInput = (p: InputHTMLAttributes<HTMLInputElement>) => <input {...p} className={cx(inputCls, p.className)} />;
export const SelectInput = (p: SelectHTMLAttributes<HTMLSelectElement>) => <select {...p} className={cx(inputCls, p.className)} />;

export interface Col<R> { key: string; header: string; render?: (r: R) => ReactNode; numeric?: boolean }
export function DataTable<R extends { id?: string }>({ cols, rows, onRowClick, caption, selectedId }: { cols: Col<R>[]; rows: R[]; onRowClick?: (r: R) => void; caption: string; selectedId?: string | null }) {
  return (
    <div className="overflow-x-auto">
      <table>
        <caption className="sr-only">{caption}</caption>
        <thead><tr>{cols.map((c) => <th key={c.key} scope="col" className={c.numeric ? 'num' : ''}>{c.header}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.id ?? i} className={cx(onRowClick && 'cursor-pointer hover:bg-blue-50', selectedId && r.id === selectedId && 'bg-blue-50')} aria-selected={selectedId ? r.id === selectedId : undefined}
              onClick={onRowClick ? () => onRowClick(r) : undefined} tabIndex={onRowClick ? 0 : undefined} onKeyDown={onRowClick ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onRowClick(r); } } : undefined}>
              {cols.map((c) => <td key={c.key} className={c.numeric ? 'num' : ''}>{c.render ? c.render(r) : String((r as Record<string, unknown>)[c.key] ?? '—')}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Pager({ page, setPage, hasMore }: { page: number; setPage: (n: number) => void; hasMore: boolean }) {
  return (
    <nav aria-label="Pagination" className="mt-3 flex items-center justify-end gap-2 text-sm">
      <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
      <span aria-live="polite">Page {page}</span>
      <Button variant="secondary" disabled={!hasMore} onClick={() => setPage(page + 1)}>Next</Button>
    </nav>
  );
}

export function Tabs({ tabs, value, onChange }: { tabs: { id: string; label: string }[]; value: string; onChange: (id: string) => void }) {
  return (
    <div role="tablist" aria-label="Sections" className="mb-4 flex flex-wrap gap-1 border-b border-slate-200">
      {tabs.map((t, i) => (
        <button key={t.id} role="tab" id={`tab-${t.id}`} aria-selected={value === t.id} aria-controls={`panel-${t.id}`} tabIndex={value === t.id ? 0 : -1} onClick={() => onChange(t.id)}
          onKeyDown={(e) => { const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (d) onChange(tabs[(i + d + tabs.length) % tabs.length].id); }}
          className={cx('-mb-px border-b-2 px-3 py-2 text-sm font-medium', value === t.id ? 'border-blue-700 text-blue-800' : 'border-transparent text-slate-600 hover:text-slate-900')}>{t.label}</button>
      ))}
    </div>
  );
}
export const TabPanel = ({ id, value, children }: { id: string; value: string; children: ReactNode }) => value === id ? <div role="tabpanel" id={`panel-${id}`} aria-labelledby={`tab-${id}`}>{children}</div> : null;

// ---- toasts ----
interface Toast { id: number; kind: 'success' | 'error'; text: string }
const ToastCtx = createContext<{ push: (kind: Toast['kind'], text: string) => void } | null>(null);
export const useToast = () => { const c = useContext(ToastCtx); if (!c) throw new Error('useToast outside ToastProvider'); return c; };
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((kind: Toast['kind'], text: string) => {
    const id = Date.now() + Math.random(); setItems((s) => [...s, { id, kind, text }]); setTimeout(() => setItems((s) => s.filter((t) => t.id !== id)), 6000);
  }, []);
  return (
    <ToastCtx.Provider value={{ push }}>
      {children}
      <div aria-live="polite" className="fixed bottom-4 right-4 z-50 flex max-w-sm flex-col gap-2">
        {items.map((t) => <div key={t.id} role={t.kind === 'error' ? 'alert' : 'status'} className={cx('rounded-md border px-3 py-2 text-sm shadow', t.kind === 'error' ? 'border-red-300 bg-red-50 text-red-900' : 'border-green-300 bg-green-50 text-green-900')}>{t.text}</div>)}
      </div>
    </ToastCtx.Provider>
  );
}
