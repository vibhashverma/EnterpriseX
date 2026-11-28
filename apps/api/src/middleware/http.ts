import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { Pool } from 'pg';
import { ZodError, ZodTypeAny, z } from 'zod';
import { AppError, translate } from '../db/pool';
import { Principal, loadPrincipal, verifyJwt } from '../auth/security';

declare module 'express-serve-static-core' { interface Request { id: string; principal: Principal } }

export const decimal = (max = 4) => z.string().regex(new RegExp(`^\\d{1,16}(\\.\\d{1,${max}})?$`), 'must be a non-negative decimal string (no floats)');
export const positive = (max = 4) => decimal(max).refine((v) => Number(v) > 0, 'must be greater than zero');
export const uuid = z.string().uuid();
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export function requestId(req: Request, res: Response, next: NextFunction) {
  const inbound = req.header('x-request-id');
  req.id = inbound && /^[\w-]{8,64}$/.test(inbound) ? inbound : randomUUID();
  res.setHeader('x-request-id', req.id);
  const t = Date.now();
  if (!process.env.VITEST) res.on('finish', () => console.log(JSON.stringify({ level: 'info', msg: 'request', requestId: req.id, method: req.method, path: req.path, status: res.statusCode, ms: Date.now() - t })));
  next();
}

export const authenticate = (pool: Pool) => async (req: Request, _res: Response, next: NextFunction) => {
  try {
    const h = req.header('authorization');
    if (!h?.startsWith('Bearer ')) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
    const claims = verifyJwt(h.slice(7));
    req.principal = await loadPrincipal(pool, String(claims.sub));
    next();
  } catch (e) { next(e); }
};

export const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };

export function parse<T extends ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) throw new AppError(422, 'VALIDATION', 'Invalid input', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  return r.data;
}

export function pageParams(q: Request['query']) {
  const limit = Math.min(Math.max(parseInt(String(q.limit ?? '25'), 10) || 25, 1), 100);
  const page = Math.max(parseInt(String(q.page ?? '1'), 10) || 1, 1);
  return { limit, offset: (page - 1) * limit, page };
}

// Consistent error envelope. Never leaks stack traces, SQL, or internals.
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  const e = translate(err);
  if (e instanceof AppError) {
    return void res.status(e.status).json({ error: { code: e.code, message: e.message, details: e.details, requestId: req.id } });
  }
  if (e instanceof ZodError) return void res.status(422).json({ error: { code: 'VALIDATION', message: 'Invalid input', requestId: req.id } });
  if ((e as { type?: string }).type === 'entity.parse.failed') return void res.status(400).json({ error: { code: 'BAD_JSON', message: 'Malformed JSON', requestId: req.id } });
  console.error(JSON.stringify({ level: 'error', msg: 'unhandled', requestId: req.id, error: (e as Error).message }));
  res.status(500).json({ error: { code: 'INTERNAL', message: 'Unexpected error', requestId: req.id } });
}
