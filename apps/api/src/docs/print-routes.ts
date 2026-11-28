import { createApp } from '../app';
import { createPool } from '../db/pool';
import { listRoutes } from './routes';

const pool = createPool();
const routes = listRoutes(createApp(pool));
console.log(routes.length);
console.log(routes.map((r) => `${r.method} ${r.path}`).join('\n'));
await pool.end();
