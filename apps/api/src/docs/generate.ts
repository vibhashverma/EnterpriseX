import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../app';
import { createPool } from '../db/pool';
import { buildOpenApi, buildPostman, buildStateDocs } from './openapi';
import { listRoutes } from './routes';

export function generateDocs() {
  const pool = createPool();
  const routes = listRoutes(createApp(pool));
  void pool.end();
  return { routes, openapi: buildOpenApi(routes), postman: buildPostman(routes), states: buildStateDocs() };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const out = join(dirname(fileURLToPath(import.meta.url)), '../../../../docs/api');
  mkdirSync(out, { recursive: true });
  const g = generateDocs();
  writeFileSync(join(out, 'openapi.json'), JSON.stringify(g.openapi, null, 2) + '\n');
  writeFileSync(join(out, 'EnterpriseX.postman_collection.json'), JSON.stringify(g.postman, null, 2) + '\n');
  writeFileSync(join(out, 'STATE_MACHINES_AND_POSTING.md'), g.states);
  console.log(`documented ${g.routes.length} routes -> docs/api/`);
}
