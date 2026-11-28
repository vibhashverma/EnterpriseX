import { defineConfig } from '@playwright/test';

// End-to-end tests drive a real browser against the real stack: Next.js (3310) -> Express (4310) -> FastAPI (8311) -> PostgreSQL (5442).
// A fresh synthetic database (enterprisex_e2e) is rebuilt before every run. Ports were verified free; the run refuses to reuse servers.
const DB = 'postgres://erp_admin@127.0.0.1:5442/enterprisex_e2e';
const common = { SERVICE_TOKEN: 'e2e-service-token', NODE_ENV: 'development' };

export default defineConfig({
  testDir: './e2e', timeout: 180_000, workers: 1, fullyParallel: false, retries: 0, reporter: [['list'], ['json', { outputFile: 'e2e-results.json' }]],
  globalSetup: './e2e/global-setup.ts',
  expect: { timeout: 15_000 },
  use: { baseURL: 'http://127.0.0.1:3310', trace: 'retain-on-failure', screenshot: 'only-on-failure', video: process.env.E2E_VIDEO ? { mode: 'on', size: { width: 1280, height: 720 } } : 'off', viewport: { width: 1280, height: 720 } },
  webServer: [
    { command: 'npx tsx src/server.ts', cwd: '../api', port: 4310, reuseExistingServer: false, timeout: 60_000, env: { ...common, DATABASE_URL: DB, API_PORT: '4310', FINANCE_SERVICE_URL: 'http://127.0.0.1:8311' } },
    { command: 'python -m uvicorn app.main:app --host 127.0.0.1 --port 8311', cwd: '../finance-service', port: 8311, reuseExistingServer: false, timeout: 60_000, env: { ...common, ANALYTICS_DATABASE_URL: DB.replace('postgres://', 'postgresql://') } },
    { command: 'npx next start -H 127.0.0.1 -p 3310', port: 3310, reuseExistingServer: false, timeout: 60_000, env: { NEXT_TELEMETRY_DISABLED: '1' } },
  ],
});
