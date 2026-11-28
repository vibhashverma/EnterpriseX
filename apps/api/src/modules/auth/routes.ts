import { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { AppError, audit, tx } from '../../db/pool';
import { verifyPassword } from '../../db/seed';
import { authenticate, parse, wrap } from '../../middleware/http';
import { cfg, newRefreshToken, permissionList, sha256, signJwt } from '../../auth/security';
import { randomUUID } from 'node:crypto';

const COOKIE = 'erp_rt';
// Path must be what the browser sees through the Next.js proxy (/api/v1/auth/*), or the cookie is silently not sent.
const COOKIE_PATH = '/api/v1/auth';
const readCookie = (h: string | undefined, n: string) => h?.split(';').map((s) => s.trim()).find((s) => s.startsWith(`${n}=`))?.slice(n.length + 1);

export function authRoutes(pool: Pool) {
  const r = Router();
  const setCookie = (res: import('express').Response, tok: string, maxAge: number) =>
    res.setHeader('Set-Cookie', `${COOKIE}=${tok}; HttpOnly; SameSite=Strict; Path=${COOKIE_PATH}; Max-Age=${maxAge}${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`);

  async function issue(c: import('../../db/pool').Db, userId: string, family: string) {
    const raw = newRefreshToken();
    await c.query("INSERT INTO platform.refresh_tokens (user_id, token_hash, family_id, expires_at) VALUES ($1,$2,$3, now() + ($4 || ' seconds')::interval)", [userId, sha256(raw), family, String(cfg().refreshTtl)]);
    return raw;
  }

  r.post('/login', wrap(async (req, res) => {
    const b = parse(z.object({ email: z.string().email().max(200), password: z.string().min(1).max(200) }), req.body);
    const out = await tx(pool, async (c) => {
      const u = (await c.query('SELECT * FROM platform.users WHERE lower(email)=lower($1) FOR UPDATE', [b.email])).rows[0];
      const bad = new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');   // same message for unknown user / wrong password / lock
      if (!u || !u.active) throw bad;
      if (u.locked_until && new Date(u.locked_until) > new Date()) throw new AppError(429, 'ACCOUNT_LOCKED', 'Too many failed attempts; try again later');
      if (!verifyPassword(b.password, u.password_hash)) {
        await c.query('UPDATE platform.users SET failed_logins = failed_logins + 1, locked_until = CASE WHEN failed_logins + 1 >= 5 THEN now() + interval \'15 minutes\' ELSE locked_until END WHERE id=$1', [u.id]);
        await audit(c, { actor: u.id, requestId: req.id, action: 'auth.login_failed', entity: 'user', entityId: u.id });
        await c.query('COMMIT'); await c.query('BEGIN');   // persist the failure counter even though we throw
        throw bad;
      }
      await c.query('UPDATE platform.users SET failed_logins = 0, locked_until = NULL WHERE id=$1', [u.id]);
      await audit(c, { actor: u.id, requestId: req.id, action: 'auth.login', entity: 'user', entityId: u.id });
      return { userId: u.id as string, refresh: await issue(c, u.id, randomUUID()) };
    });
    setCookie(res, out.refresh, cfg().refreshTtl);
    res.json({ accessToken: signJwt({ sub: out.userId }), expiresIn: cfg().accessTtl });
  }));

  r.post('/refresh', wrap(async (req, res) => {
    const raw = readCookie(req.header('cookie'), COOKIE);
    if (!raw) throw new AppError(401, 'UNAUTHENTICATED', 'No refresh token');
    const out = await tx(pool, async (c) => {
      const t = (await c.query('SELECT * FROM platform.refresh_tokens WHERE token_hash=$1 FOR UPDATE', [sha256(raw)])).rows[0];
      if (!t) throw new AppError(401, 'UNAUTHENTICATED', 'Invalid refresh token');
      if (t.revoked_at) {   // reuse of a rotated token => assume theft, revoke the whole family
        await c.query('UPDATE platform.refresh_tokens SET revoked_at = coalesce(revoked_at, now()) WHERE family_id=$1', [t.family_id]);
        await audit(c, { actor: t.user_id, requestId: req.id, action: 'auth.refresh_reuse_detected', entity: 'user', entityId: t.user_id });
        await c.query('COMMIT'); await c.query('BEGIN');
        throw new AppError(401, 'UNAUTHENTICATED', 'Invalid refresh token');
      }
      if (new Date(t.expires_at) < new Date()) throw new AppError(401, 'UNAUTHENTICATED', 'Refresh token expired');
      await c.query('UPDATE platform.refresh_tokens SET revoked_at = now() WHERE id=$1', [t.id]);
      return { userId: t.user_id as string, refresh: await issue(c, t.user_id, t.family_id) };
    });
    setCookie(res, out.refresh, cfg().refreshTtl);
    res.json({ accessToken: signJwt({ sub: out.userId }), expiresIn: cfg().accessTtl });
  }));

  r.post('/logout', wrap(async (req, res) => {
    const raw = readCookie(req.header('cookie'), COOKIE);
    if (raw) await pool.query('UPDATE platform.refresh_tokens SET revoked_at = now() WHERE family_id = (SELECT family_id FROM platform.refresh_tokens WHERE token_hash=$1) AND revoked_at IS NULL', [sha256(raw)]);
    setCookie(res, '', 0);
    res.status(204).end();
  }));

  r.get('/me', authenticate(pool), wrap(async (req, res) => {
    const p = req.principal;
    res.json({ id: p.id, email: p.email, name: p.name, permissions: permissionList(p), scopes: p.scopes.map((s) => ({ role: s.role, branchId: s.branch, departmentId: s.dept, warehouseId: s.wh, approvalLimit: s.limit })) });
  }));
  return r;
}
