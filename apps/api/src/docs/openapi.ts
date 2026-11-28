import { CATALOG, Doc, POSTING_RULES, STATE_MACHINES } from './catalog';
import type { RouteInfo } from './routes';

const ERR: Record<number, string> = {
  400: 'Malformed JSON', 401: 'Unauthenticated / invalid or expired token', 403: 'Forbidden: missing permission, out of scope, approval limit, segregation of duties',
  404: 'Not found (also returned for out-of-scope resources)', 409: 'State conflict, duplicate, or business rule violated', 413: 'Payload too large', 415: 'Unsupported media type',
  422: 'Validation failed (details in error.details)', 429: 'Too many failed logins', 500: 'Unexpected error (no internals exposed)', 502: 'Upstream service error', 503: 'Dependency unavailable',
};
const oaPath = (p: string) => p.replace(/:(\w+)/g, '{$1}');
const key = (r: RouteInfo) => `${r.method} ${r.path}`;
const opId = (r: RouteInfo) => (r.method.toLowerCase() + r.path.replace(/[^A-Za-z0-9]+(\w)/g, (_m, c) => c.toUpperCase())).replace(/^(\w)/, (c) => c.toLowerCase());

export function buildOpenApi(routes: RouteInfo[]) {
  const paths: Record<string, any> = {};
  for (const r of routes) {
    const d: Doc | undefined = CATALOG[key(r)];
    if (!d) throw new Error(`undocumented route: ${key(r)}`);
    const status = d.status ?? 200;
    const params: any[] = [...(r.path.match(/:(\w+)/g) ?? []).map((p) => ({ name: p.slice(1), in: 'path', required: true, schema: { type: p.slice(1) === 'name' || p.slice(1) === 'domain' ? 'string' : 'string', ...(p.slice(1).endsWith('Id') || p.slice(1) === 'id' ? { format: 'uuid' } : {}) } }))];
    if (d.list) params.push({ name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 25 } }, { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, default: 1 } });
    for (const [n, desc] of Object.entries(d.query ?? {})) params.push({ name: n, in: 'query', description: desc, schema: { type: 'string' } });
    if (d.idempotent) params.push({ name: 'Idempotency-Key', in: 'header', description: 'Replaying the same key returns the original result (200) instead of acting twice', schema: { type: 'string', pattern: '^[\\w-]{8,100}$' } });
    if (d.auth === 'hmac') params.push({ name: 'x-timestamp', in: 'header', required: true, schema: { type: 'string' } }, { name: 'x-signature', in: 'header', required: true, schema: { type: 'string' } });
    const errs = [...new Set([...(d.auth === 'none' ? [] : [401]), ...(d.perm ? [403] : []), ...(d.request ? [422] : []), 500, ...(d.errors ?? [])])].sort();
    const desc = [d.perm ? `**Permission:** \`${d.perm}\` (scope rules apply: branch / department / warehouse).` : '', d.transition ? `**State transition:** ${d.transition}` : '', d.posting ? `**Posting effects:** ${d.posting}` : '', d.notes ?? ''].filter(Boolean).join('\n\n');
    (paths[oaPath(r.path)] ??= {})[r.method.toLowerCase()] = {
      tags: [d.tag], summary: d.summary, description: desc || undefined, operationId: opId(r),
      security: d.auth === 'none' ? [] : d.auth === 'hmac' ? [{ hmacSignature: [] }] : d.auth === 'service-token' ? [{ serviceToken: [] }] : [{ bearerAuth: [] }],
      parameters: params.length ? params : undefined,
      requestBody: d.request ? { required: true, content: { 'application/json': { schema: { type: 'object' }, example: d.request } } } : undefined,
      responses: {
        [status]: { description: 'Success', ...(d.response ? { content: { 'application/json': { example: d.response } } } : {}) },
        ...Object.fromEntries(errs.map((e) => [e, { description: ERR[e] ?? 'Error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } }])),
      },
      ...(d.transition ? { 'x-state-transition': d.transition } : {}), ...(d.posting ? { 'x-posting-effects': d.posting } : {}), ...(d.perm ? { 'x-permission': d.perm } : {}),
    };
  }
  return {
    openapi: '3.0.3',
    info: { title: 'EnterpriseX ERP API', version: '1.0.0', description: 'Integrated finance, procurement, inventory and sales API. All amounts and quantities are **decimal strings** (never JSON numbers). Errors use one envelope: `{error:{code,message,details?,requestId}}`. Integrations marked MOCK/sandbox never reach real third parties. Synthetic data only; not accounting or tax advice.' },
    servers: [{ url: 'http://127.0.0.1:4100', description: 'local development' }],
    tags: [...new Set(routes.map((r) => CATALOG[key(r)].tag))].map((name) => ({ name })),
    paths,
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' }, hmacSignature: { type: 'apiKey', in: 'header', name: 'x-signature' }, serviceToken: { type: 'apiKey', in: 'header', name: 'x-service-token' } },
      schemas: { Error: { type: 'object', properties: { error: { type: 'object', required: ['code', 'message', 'requestId'], properties: { code: { type: 'string' }, message: { type: 'string' }, details: {}, requestId: { type: 'string' } } } } } },
    },
    'x-state-machines': STATE_MACHINES, 'x-posting-rules': POSTING_RULES.map(([event, debit, credit]) => ({ event, debit, credit })),
  };
}

export function buildPostman(routes: RouteInfo[]) {
  const folders = new Map<string, any[]>();
  for (const r of routes) {
    const d = CATALOG[key(r)]; const url = r.path.replace(/:(\w+)/g, '{{$1}}');
    const q = [...(d.list ? [{ key: 'limit', value: '25' }] : []), ...Object.keys(d.query ?? {}).map((k) => ({ key: k, value: '', disabled: true }))];
    const headers = [{ key: 'Content-Type', value: 'application/json' }, ...(d.idempotent ? [{ key: 'Idempotency-Key', value: '{{$guid}}' }] : []),
      ...(d.auth === 'hmac' ? [{ key: 'x-timestamp', value: '{{timestamp}}' }, { key: 'x-signature', value: '{{signature}}' }] : []), ...(d.auth === 'service-token' ? [{ key: 'x-service-token', value: '{{serviceToken}}' }] : [])];
    const item: any = {
      name: `${r.method} ${r.path.replace('/api/v1', '')} — ${d.summary}`.slice(0, 120),
      request: { method: r.method, header: headers, url: { raw: `{{baseUrl}}${url}`, host: ['{{baseUrl}}'], path: url.split('/').filter(Boolean), query: q },
        ...(d.auth === 'none' || d.auth === 'hmac' || d.auth === 'service-token' ? { auth: { type: 'noauth' } } : {}),
        ...(d.request ? { body: { mode: 'raw', raw: JSON.stringify(d.request, null, 2), options: { raw: { language: 'json' } } } } : {}), description: [d.perm ? `Permission: ${d.perm}` : '', d.transition ? `Transition: ${d.transition}` : '', d.posting ? `Posting: ${d.posting}` : '', d.notes ?? ''].filter(Boolean).join('\n') },
    };
    if (r.path.endsWith('/auth/login')) item.event = [{ listen: 'test', script: { type: 'text/javascript', exec: ['const j = pm.response.json(); if (j.accessToken) pm.collectionVariables.set("token", j.accessToken);'] } }];
    (folders.get(d.tag) ?? folders.set(d.tag, []).get(d.tag)!).push(item);
  }
  return {
    info: { name: 'EnterpriseX ERP API', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json', description: 'Generated from the live route table. Run "Auth → POST login" first; it stores {{token}}.' },
    auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{token}}', type: 'string' }] },
    variable: [{ key: 'baseUrl', value: 'http://127.0.0.1:4100' }, { key: 'token', value: '' }, { key: 'serviceToken', value: 'change-me-service-to-service-token' }, ...['id', 'vendorId', 'domain', 'name'].map((k) => ({ key: k, value: '' }))],
    item: [...folders.entries()].map(([name, item]) => ({ name, item })),
  };
}

export function buildStateDocs(): string {
  const md: string[] = ['# State machines and posting rules', '', 'Generated from `apps/api/src/docs/catalog.ts` by `npm run docs:api`. Do not edit by hand.', ''];
  for (const [name, m] of Object.entries(STATE_MACHINES)) {
    md.push(`## ${name}`, '', '```mermaid', 'stateDiagram-v2');
    for (const [from, to, why] of m.transitions) md.push(`  ${from === '∅' ? '[*]' : from} --> ${to}: ${why}`);
    md.push('```', '', '| From | To | Trigger |', '|---|---|---|', ...m.transitions.map(([a, b, c]) => `| ${a} | ${b} | ${c} |`), '');
  }
  md.push('## Posting rules (journal effects)', '', '| Business event | Debit | Credit |', '|---|---|---|', ...POSTING_RULES.map(([e, d, c]) => `| ${e} | ${d} | ${c} |`), '');
  return md.join('\n');
}
