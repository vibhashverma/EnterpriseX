import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from '../src/app';
import { createPool } from '../src/db/pool';
import { CATALOG } from '../src/docs/catalog';
import { buildOpenApi, buildPostman, buildStateDocs } from '../src/docs/openapi';
import { listRoutes } from '../src/docs/routes';

const pool = createPool();
const routes = listRoutes(createApp(pool));
const docs = join(__dirname, '../../../docs/api');
const read = (f: string) => readFileSync(join(docs, f), 'utf8');

describe('API documentation stays in sync with the code (Assessment 13)', () => {
  it('every mounted route has a catalog entry (an undocumented route fails this test)', () => {
    const missing = routes.map((r) => `${r.method} ${r.path}`).filter((k) => !CATALOG[k]);
    expect(missing).toEqual([]);
    expect(() => buildOpenApi(routes)).not.toThrow();
  });
  it('the catalog has no stale entries for routes that no longer exist', () => {
    const live = new Set(routes.map((r) => `${r.method} ${r.path}`));
    expect(Object.keys(CATALOG).filter((k) => !live.has(k))).toEqual([]);
  });
  it('committed openapi.json, Postman collection and state docs equal a fresh generation (run `npm run docs:api`)', () => {
    expect(JSON.parse(read('openapi.json'))).toEqual(JSON.parse(JSON.stringify(buildOpenApi(routes))));
    expect(JSON.parse(read('EnterpriseX.postman_collection.json'))).toEqual(JSON.parse(JSON.stringify(buildPostman(routes))));
    expect(read('STATE_MACHINES_AND_POSTING.md')).toBe(buildStateDocs());
  });
  it('the spec is structurally sound', () => {
    const spec: any = buildOpenApi(routes); const ids = new Set<string>(); let ops = 0;
    for (const [path, item] of Object.entries<any>(spec.paths)) for (const [method, op] of Object.entries<any>(item)) {
      ops++; expect(ids.has(op.operationId)).toBe(false); ids.add(op.operationId);
      const declared = (op.parameters ?? []).filter((p: any) => p.in === 'path').map((p: any) => p.name);
      expect((path.match(/\{(\w+)\}/g) ?? []).map((p) => p.slice(1, -1)).sort()).toEqual(declared.sort());
      const codes = Object.keys(op.responses); expect(codes.some((c) => /^2/.test(c))).toBe(true);
      if (op.security.length) expect(codes).toContain('401'); if (op['x-permission']) expect(codes).toContain('403');
      if (['post', 'put'].includes(method) && op.requestBody) expect(op.requestBody.content['application/json'].example).toBeTruthy();
    }
    expect(ops).toBe(routes.length);
    expect(Object.keys(spec['x-state-machines']).length).toBeGreaterThanOrEqual(8);
    expect(spec['x-posting-rules'].some((r: any) => r.event === 'Goods receipt' && /GRNI/.test(r.credit))).toBe(true);
  });
  it('Postman collection contains one request per route and a login that stores the token', () => {
    const c: any = JSON.parse(read('EnterpriseX.postman_collection.json'));
    const items = c.item.flatMap((f: any) => f.item);
    expect(items).toHaveLength(routes.length);
    expect(JSON.stringify(items.find((i: any) => /auth\/login/.test(i.request.url.raw)))).toContain('collectionVariables.set');
    expect(items.filter((i: any) => i.request.header.some((h: any) => h.key === 'Idempotency-Key')).length).toBeGreaterThanOrEqual(4);
  });
  it('every state-changing money endpoint documents its posting effect and idempotency', () => {
    for (const k of ['POST /api/v1/procurement/vendor-payments', 'POST /api/v1/sales/customer-receipts', 'POST /api/v1/procurement/purchase-orders/:id/receipts', 'POST /api/v1/sales/orders/:id/shipments'])
      expect(CATALOG[k].idempotent).toBe(true);
    for (const k of Object.keys(CATALOG).filter((x) => /(receipts|shipments|invoices|payments|adjustments\/:id\/approve)$/.test(x) && x.startsWith('POST')))
      expect(CATALOG[k].posting, k).toBeTruthy();
  });

  it('Swagger UI and the generated OpenAPI document are served by the API itself (works offline)', async () => {
    const app = createApp(pool);
    const ui = await request(app).get('/api/docs'); expect(ui.status).toBe(200); expect(ui.text).toContain('swagger-ui-bundle.js');
    expect((await request(app).get('/api/docs/assets/swagger-ui-bundle.js')).status).toBe(200);
    const spec = (await request(app).get('/api/docs/openapi.json')).body;
    expect(spec.openapi).toBe('3.0.3'); expect(Object.keys(spec.paths).length).toBeGreaterThan(60); expect(spec.paths['/api/v1/procurement/vendor-payments'].post['x-posting-effects']).toMatch(/Dr Accounts payable/);
    expect(JSON.stringify(spec)).not.toMatch(/swagger-ui|\/api\/docs/);   // the served spec documents the business API, not itself
  });
});
