'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage, type Opts } from './api';
import { useToast } from '@/components/ui';

export const useApi = <T = any>(key: unknown[], path: string, enabled = true) => useQuery<T>({ queryKey: key, queryFn: () => api<T>(path), enabled, retry: (n, e) => n < 1 && !(e as { status?: number }).status });

/** Mutation with toast feedback and cache invalidation. */
export function useAction<V = void, R = any>(fn: (v: V) => Promise<R>, o: { success?: string | ((r: R) => string); invalidate?: unknown[][]; onSuccess?: (r: R) => void } = {}) {
  const qc = useQueryClient(); const toast = useToast();
  return useMutation<R, Error, V>({
    mutationFn: fn,
    onSuccess: (r) => { for (const k of o.invalidate ?? []) qc.invalidateQueries({ queryKey: k }); if (o.success) toast.push('success', typeof o.success === 'function' ? o.success(r) : o.success); o.onSuccess?.(r); },
    onError: (e) => toast.push('error', errorMessage(e)),
  });
}
export const post = <R = any>(path: string, body?: unknown, o: Opts = {}) => api<R>(path, { method: 'POST', body: body ?? {}, ...o });

export interface Lookups { branches: { id: string; code: string; name: string }[]; departments: { id: string; branch_id: string; code: string; name: string }[]; warehouses: { id: string; branch_id: string; code: string; name: string }[]; items: { id: string; sku: string; name: string; uom: string; standard_price: string }[]; taxCodes: { id: string; code: string; name: string; rate: string }[] }
export const useLookups = () => useApi<Lookups>(['lookups'], '/lookups');
export const qs = (o: Record<string, string | number | undefined | null>) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v)); const s = p.toString(); return s ? `?${s}` : ''; };
