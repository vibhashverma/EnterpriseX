'use client';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, api, refreshSession, setAccessToken } from './api';

export interface Me { id: string; email: string; name: string; permissions: string[]; scopes: { role: string; branchId: string | null; departmentId: string | null; warehouseId: string | null; approvalLimit: string | null }[] }
interface AuthState { status: 'loading' | 'authenticated' | 'anonymous'; me: Me | null; can: (perm: string) => boolean; login: (email: string, password: string) => Promise<void>; logout: () => Promise<void> }

const Ctx = createContext<AuthState | null>(null);
export const useAuth = () => { const c = useContext(Ctx); if (!c) throw new Error('useAuth outside AuthProvider'); return c; };

/** UI hint only: the server enforces every permission again. Hiding a button never replaces a server check. */
export const hasPermission = (me: Me | null, perm: string) => !!me?.permissions.includes(perm);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ status: AuthState['status']; me: Me | null }>({ status: 'loading', me: null });
  const qc = useQueryClient();

  const load = useCallback(async () => {
    try { setState({ status: 'authenticated', me: await api<Me>('/auth/me') }); }
    catch { setAccessToken(null); setState({ status: 'anonymous', me: null }); }
  }, []);

  useEffect(() => { (async () => { (await refreshSession()) ? await load() : setState({ status: 'anonymous', me: null }); })(); }, [load]);

  const login = useCallback(async (email: string, password: string) => {
    const r = await api<{ accessToken: string }>('/auth/login', { body: { email, password } });
    setAccessToken(r.accessToken); qc.clear(); await load();
  }, [load, qc]);

  const logout = useCallback(async () => {
    try { await api('/auth/logout', { method: 'POST' }); } catch (e) { if (!(e instanceof ApiError)) throw e; }
    setAccessToken(null); qc.clear(); setState({ status: 'anonymous', me: null });
  }, [qc]);

  const value = useMemo<AuthState>(() => ({ ...state, can: (p) => hasPermission(state.me, p), login, logout }), [state, login, logout]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
