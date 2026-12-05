import { createApp } from './app';
import { createPool } from './db/pool';

const pool = createPool();
const port = Number(process.env.API_PORT ?? 4310);
// Local runs stay on loopback; inside a container (API_HOST=0.0.0.0) the private Docker network must be able to reach it.
const host = process.env.API_HOST ?? '127.0.0.1';
const server = createApp(pool).listen(port, host, () => console.log(JSON.stringify({ level: 'info', msg: 'api listening', host, port })));

// Graceful shutdown: stop accepting, let in-flight requests (and their transactions) finish, then close the pool.
let closing = false;
async function shutdown(sig: string) {
  if (closing) return; closing = true;
  console.log(JSON.stringify({ level: 'info', msg: 'shutdown', sig }));
  const t = setTimeout(() => process.exit(1), 15000); t.unref();
  server.close(async () => { await pool.end(); process.exit(0); });
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
