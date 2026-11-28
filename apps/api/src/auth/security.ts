import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Pool } from 'pg';
import { AppError } from '../db/pool';

export const cfg = () => ({
  accessSecret: process.env.JWT_ACCESS_SECRET ?? 'dev-only-access-secret-change-me-32chars!!',
  accessTtl: 15 * 60, refreshTtl: 7 * 24 * 3600,
});

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');
export function signJwt(payload: Record<string, unknown>, secret = cfg().accessSecret, ttl = cfg().accessTtl): string {
  const h = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const p = b64(JSON.stringify({ ...payload, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + ttl }));
  return `${h}.${p}.${createHmac('sha256', secret).update(`${h}.${p}`).digest('base64url')}`;
}
export function verifyJwt(token: string, secret = cfg().accessSecret): Record<string, unknown> {
  const [h, p, s] = token.split('.');
  if (!h || !p || !s) throw new AppError(401, 'UNAUTHENTICATED', 'Invalid token');
  const want = createHmac('sha256', secret).update(`${h}.${p}`).digest();
  const got = Buffer.from(s, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) throw new AppError(401, 'UNAUTHENTICATED', 'Invalid token');
  if (JSON.parse(Buffer.from(h, 'base64url').toString()).alg !== 'HS256') throw new AppError(401, 'UNAUTHENTICATED', 'Invalid token');
  const body = JSON.parse(Buffer.from(p, 'base64url').toString());
  if (typeof body.exp !== 'number' || body.exp < Date.now() / 1000) throw new AppError(401, 'TOKEN_EXPIRED', 'Token expired');
  return body;
}
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const newRefreshToken = () => randomBytes(32).toString('base64url');

export interface Scope { role: string; branch: string | null; dept: string | null; wh: string | null; limit: string | null; perms: string[] }
export interface Principal { id: string; orgId: string; email: string; name: string; scopes: Scope[] }
export interface Resource { branchId?: string | null; departmentId?: string | null; warehouseId?: string | null }

export async function loadPrincipal(pool: Pool, userId: string): Promise<Principal> {
  const u = (await pool.query('SELECT id, org_id, email, full_name FROM platform.users WHERE id=$1 AND active', [userId])).rows[0];
  if (!u) throw new AppError(401, 'UNAUTHENTICATED', 'Account is inactive or does not exist');   // immediate revocation on deactivation
  const rows = (await pool.query(
    `SELECT s.role_code, s.branch_id, s.department_id, s.warehouse_id, s.approval_limit::text AS lim,
            coalesce(array_agg(rp.permission) FILTER (WHERE rp.permission IS NOT NULL), '{}') AS perms
       FROM platform.user_scopes s LEFT JOIN platform.role_permissions rp ON rp.role_code = s.role_code
      WHERE s.user_id=$1 GROUP BY s.id`, [userId])).rows;
  return { id: u.id, orgId: u.org_id, email: u.email, name: u.full_name,
    scopes: rows.map((r) => ({ role: r.role_code, branch: r.branch_id, dept: r.department_id, wh: r.warehouse_id, limit: r.lim, perms: r.perms })) };
}

const covers = (s: Scope, r: Resource) =>
  (s.branch === null || s.branch === (r.branchId ?? undefined)) &&
  (s.dept === null || s.dept === (r.departmentId ?? undefined)) &&
  (s.wh === null || s.wh === (r.warehouseId ?? undefined));

/** Resource-level check: some scope grants `perm` and covers the resource. */
export const can = (p: Principal, perm: string, r: Resource = {}) => p.scopes.some((s) => s.perms.includes(perm) && covers(s, r));
export const hasModule = (p: Principal, perm: string) => p.scopes.some((s) => s.perms.includes(perm));
export function require(p: Principal, perm: string, r: Resource = {}) {
  if (!can(p, perm, r)) throw new AppError(403, 'FORBIDDEN', 'You do not have permission for this action or resource');
}
/** Module-level gate: the user holds `perm` in at least one scope. Row/resource visibility is enforced separately by scope predicates or `require(..., resource)`. */
export function needModule(p: Principal, perm: string) {
  if (!hasModule(p, perm)) throw new AppError(403, 'FORBIDDEN', 'You do not have permission for this action or resource');
}
export function permissionList(p: Principal) { return [...new Set(p.scopes.flatMap((s) => s.perms))].sort(); }

/** Highest approval limit among scopes that grant approvals:decide and cover the resource (null = none). */
export function approvalLimit(p: Principal, r: Resource): string | null {
  const l = p.scopes.filter((s) => s.perms.includes('approvals:decide') && covers(s, r) && s.limit !== null).map((s) => s.limit as string);
  return l.length ? l.reduce((a, b) => (Number(a) >= Number(b) ? a : b)) : null;
}

/** SQL predicate restricting rows to what the principal may see. Applied on every list/search/export path. */
export function scopePredicate(p: Principal, perm: string, cols: { branch?: string; dept?: string; wh?: string }, startAt: number) {
  const params: unknown[] = []; const ors: string[] = [];
  for (const s of p.scopes.filter((x) => x.perms.includes(perm))) {
    const and: string[] = [];
    if (s.branch && cols.branch) { params.push(s.branch); and.push(`${cols.branch} = $${startAt + params.length - 1}`); }
    if (s.dept && cols.dept) { params.push(s.dept); and.push(`${cols.dept} = $${startAt + params.length - 1}`); }
    if (s.wh && cols.wh) { params.push(s.wh); and.push(`${cols.wh} = $${startAt + params.length - 1}`); }
    ors.push(and.length ? `(${and.join(' AND ')})` : 'true');
  }
  return { sql: ors.length ? `(${ors.join(' OR ')})` : 'false', params };
}
export type { Pool };
