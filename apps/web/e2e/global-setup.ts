import { execSync } from 'node:child_process';
import { join } from 'node:path';

export default async function globalSetup() {
  if (process.env.E2E_NO_RESET) return;   // debugging only: inspect the state left by the previous run
  // Rebuild the synthetic demo database from scratch (migrations + seed + demo activity). Never touches any other database.
  execSync('npx tsx src/db/demo.ts enterprisex_e2e --reset', { cwd: join(__dirname, '../../api'), stdio: 'inherit' });
}
