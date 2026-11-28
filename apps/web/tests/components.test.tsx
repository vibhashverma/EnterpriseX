import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { ToastProvider, DataTable, QueryView, Tabs, Field, TextInput, StatusBadge, Pager } from '@/components/ui';

const replace = vi.fn(); let pathname = '/dashboard';
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace, push: vi.fn() }), usePathname: () => pathname }));
const auth = { status: 'authenticated' as 'authenticated' | 'anonymous' | 'loading', me: null as any, can: (_: string) => true, login: vi.fn(), logout: vi.fn(async () => {}) };
vi.mock('@/lib/auth', () => ({ useAuth: () => auth, AuthProvider: ({ children }: { children: ReactNode }) => children }));

const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient()}><ToastProvider>{ui}</ToastProvider></QueryClientProvider>);
const me = (perms: string[], role = 'finance_officer') => ({ id: 'u', email: 'a@b.c', name: 'Fiona Finance', permissions: perms, scopes: [{ role, branchId: null, departmentId: null, warehouseId: null, approvalLimit: null }] });

describe('app shell: shared, permission-aware navigation (Assessment 01)', () => {
  it('renders only the permitted modules, marks the current page, and offers a skip link', async () => {
    const { default: AppShell } = await import('@/app/(app)/layout'); pathname = '/sales';
    auth.me = me(['sales:read', 'sales:write', 'inventory:read'], 'sales_user');
    wrap(<AppShell><p>page body</p></AppShell>);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getAllByRole('link').map((a) => a.textContent)).toEqual(['Dashboard', 'Inventory', 'Sales']);
    expect(within(nav).queryByRole('link', { name: 'Finance' })).toBeNull(); expect(within(nav).queryByRole('link', { name: 'Administration' })).toBeNull();
    expect(within(nav).getByRole('link', { name: 'Sales' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: /skip to main content/i })).toHaveAttribute('href', '#main');
    expect(screen.getByText('page body')).toBeInTheDocument(); expect(screen.getByText(/Sales User/)).toBeInTheDocument();
  });
  it('blocks direct navigation to a module the role lacks (the server enforces this as well)', async () => {
    const { default: AppShell } = await import('@/app/(app)/layout'); pathname = '/finance';
    auth.me = me(['sales:read'], 'sales_user'); wrap(<AppShell><p>secret finance page</p></AppShell>);
    expect(screen.queryByText('secret finance page')).toBeNull(); expect(screen.getByText(/do not have access/i)).toBeInTheDocument();
  });
  it('redirects anonymous visitors to the login page', async () => {
    const { default: AppShell } = await import('@/app/(app)/layout'); auth.status = 'anonymous'; auth.me = null; wrap(<AppShell><p>x</p></AppShell>);
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/login')); auth.status = 'authenticated';
  });
  it('signs out', async () => {
    const { default: AppShell } = await import('@/app/(app)/layout'); pathname = '/dashboard'; auth.me = me(['finance:read']); wrap(<AppShell><p>x</p></AppShell>);
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' })); expect(auth.logout).toHaveBeenCalled();
  });
});

describe('login form: validation and failure paths', () => {
  it('shows visible, associated validation errors and does not call the API for invalid input', async () => {
    const { default: Login } = await import('@/app/login/page'); auth.login = vi.fn(); wrap(<Login />);
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    const email = screen.getByLabelText('Email'); expect(email).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual(expect.arrayContaining(['Email is required', 'Password is required']));
    await userEvent.type(email, 'not-an-email'); await userEvent.type(screen.getByLabelText('Password'), 'x'); await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(screen.getByText('Enter a valid email address')).toBeInTheDocument(); expect(auth.login).not.toHaveBeenCalled();
  });
  it('shows a safe message when credentials are rejected, and submits valid input', async () => {
    const { ApiError } = await import('@/lib/api'); const { default: Login } = await import('@/app/login/page');
    auth.login = vi.fn().mockRejectedValueOnce(new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password')); wrap(<Login />);
    await userEvent.type(screen.getByLabelText('Email'), 'a@b.co'); await userEvent.type(screen.getByLabelText('Password'), 'wrong'); await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Invalid email or password')).toBeInTheDocument(); expect(auth.login).toHaveBeenCalledWith('a@b.co', 'wrong');
    auth.login = vi.fn().mockResolvedValueOnce(undefined); await userEvent.click(screen.getByRole('button', { name: 'Sign in' })); await waitFor(() => expect(replace).toHaveBeenCalledWith('/dashboard'));
  });
});

describe('shared UI states: loading, empty, error, success', () => {
  const base = { isLoading: false, isError: false, error: null, data: undefined as any, refetch: vi.fn() };
  it('loading → status role', () => { wrap(<QueryView q={{ ...base, isLoading: true }}>{() => null}</QueryView>); expect(screen.getByRole('status')).toHaveTextContent('Loading'); });
  it('error → alert with working retry', async () => { const refetch = vi.fn(); wrap(<QueryView q={{ ...base, isError: true, error: new Error('Network down'), refetch }}>{() => null}</QueryView>); expect(screen.getByRole('alert')).toHaveTextContent('Network down'); await userEvent.click(screen.getByRole('button', { name: 'Retry' })); expect(refetch).toHaveBeenCalled(); });
  it('empty → friendly empty state; data → children', () => {
    wrap(<QueryView q={{ ...base, data: [] }} empty={(d: any[]) => d.length === 0}>{() => <p>rows</p>}</QueryView>); expect(screen.getByText('Nothing here yet')).toBeInTheDocument(); expect(screen.queryByText('rows')).toBeNull();
  });
  it('data table is keyboard operable and labelled', async () => {
    const onRow = vi.fn(); wrap(<DataTable caption="Orders" rows={[{ id: '1', n: 'PO-1' }]} cols={[{ key: 'n', header: 'Number' }]} onRowClick={onRow} />);
    expect(screen.getByRole('table', { name: 'Orders' })).toBeInTheDocument(); const row = screen.getByText('PO-1').closest('tr')!; row.focus(); await userEvent.keyboard('{Enter}'); expect(onRow).toHaveBeenCalledWith({ id: '1', n: 'PO-1' });
  });
  it('tabs support arrow-key navigation and expose ARIA state', async () => {
    const onChange = vi.fn(); wrap(<Tabs value="a" onChange={onChange} tabs={[{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }]} />);
    expect(screen.getByRole('tab', { name: 'A' })).toHaveAttribute('aria-selected', 'true'); screen.getByRole('tab', { name: 'A' }).focus(); await userEvent.keyboard('{ArrowRight}'); expect(onChange).toHaveBeenCalledWith('b');
  });
  it('field links its error message for assistive technology', () => { wrap(<Field label="Qty" error="Quantity must be positive">{(p) => <TextInput {...p} />}</Field>); const i = screen.getByLabelText('Qty'); expect(i).toHaveAttribute('aria-invalid', 'true'); expect(i.getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id); });
  it('status badge and pager', async () => { const set = vi.fn(); wrap(<><StatusBadge status="match_exception" /><Pager page={2} setPage={set} hasMore={false} /></>); expect(screen.getByText('Match exception')).toHaveAttribute('data-status', 'match_exception'); expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled(); await userEvent.click(screen.getByRole('button', { name: 'Previous' })); expect(set).toHaveBeenCalledWith(1); });
});
