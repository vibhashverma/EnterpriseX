import { defineConfig } from '@playwright/test';

// Records the final demo video: one continuous run of the real application (browser -> Next.js -> Express -> FastAPI -> PostgreSQL).
// Synthetic data only; the database `enterprisex_demo` is rebuilt first. Output: test-results/**/video.webm (converted to MP4 afterwards).
const DB = 'postgres://erp_admin@127.0.0.1:5442/enterprisex_demo';
const common = { SERVICE_TOKEN: 'demo-service-token', NODE_ENV: 'development' };

export default defineConfig({
  testDir: './e2e-demo', timeout: 1_800_000, workers: 1, fullyParallel: false, retries: 0, reporter: 'list',
  globalSetup: './e2e-demo/setup.ts',
  expect: { timeout: 20_000 },
  use: { baseURL: 'http://127.0.0.1:3310', video: { mode: 'on', size: { width: 1280, height: 720 } }, viewport: { width: 1280, height: 720 }, launchOptions: { slowMo: 350 } },
  webServer: [
    { command: 'npx tsx src/server.ts', cwd: '../api', port: 4310, reuseExistingServer: false, timeout: 60_000, env: { ...common, DATABASE_URL: DB, API_PORT: '4310', FINANCE_SERVICE_URL: 'http://127.0.0.1:8311' } },
    { command: 'python -m uvicorn app.main:app --host 127.0.0.1 --port 8311', cwd: '../finance-service', port: 8311, reuseExistingServer: false, timeout: 60_000, env: { ...common, ANALYTICS_DATABASE_URL: DB.replace('postgres://', 'postgresql://') } },
    { command: 'npx next start -H 127.0.0.1 -p 3310', port: 3310, reuseExistingServer: false, timeout: 60_000, env: { NEXT_TELEMETRY_DISABLED: '1' } },
  ],
});
