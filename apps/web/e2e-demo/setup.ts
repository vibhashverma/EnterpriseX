import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '../../..');
const read = (p: string) => (existsSync(join(root, p)) ? readFileSync(join(root, p), 'utf8') : '');
const num = (s: string, re: RegExp) => (s.match(re)?.[1] ?? '?');

export default async function setup() {
  const api = join(root, 'apps/api');
  execSync('npx tsx src/db/demo.ts enterprisex_demo --reset', { cwd: api, stdio: 'inherit' });
  execSync('npx tsx src/db/demo-workflows.ts enterprisex_demo', { cwd: api, stdio: 'inherit' });

  // Test summary page shown in the video: numbers are parsed from the real result files in evidence/ (not typed in).
  const rows = [
    ['API: unit, integration, authorization, concurrency, failure-injection, incidents, docs-drift (Vitest + Supertest)', num(read('evidence/assessment-02-backend/full-test-run.txt'), /Tests\s+(\d+ passed)/)],
    ['Finance service: engine, API, analytics, OpenAPI contract (pytest + HTTPX)', num(read('evidence/assessment-06-reporting/pytest-results.txt'), /(\d+ passed)/)],
    ['Frontend: logic, API client, components (Vitest + Testing Library)', num(read('evidence/assessment-01-frontend/vitest-output.txt'), /Tests\s+(\d+ passed)/)],
    ['End-to-end in a real browser (Playwright)', `${(read('evidence/assessment-12-e2e/playwright-e2e-results.txt').match(/^passed/gm) ?? []).length} passed`],
    ['Incident simulations with RCA (A15)', num(read('evidence/assessment-15-incidents/incident-test-run.txt'), /Tests\s+(\d+ passed)/)],
  ];
  const html = `<!doctype html><meta charset="utf-8"><title>Test results</title><body style="font:20px system-ui;margin:60px;background:#f8fafc;color:#0f172a"><h1>Automated test results (captured from real runs)</h1>
<table style="border-collapse:collapse;font-size:20px">${rows.map(([a, b]) => `<tr><td style="padding:10px 18px;border-bottom:1px solid #cbd5e1">${a}</td><td style="padding:10px 18px;border-bottom:1px solid #cbd5e1;color:#15803d;font-weight:700">${b}</td></tr>`).join('')}</table>
<p style="margin-top:30px;color:#475569">Not executed in this environment: Docker, Redis/BullMQ, GitHub Actions runs, cloud deployment (see FINAL_PROJECT_REPORT.md).</p></body>`;
  mkdirSync(join(root, 'videos/final-demo'), { recursive: true });
  writeFileSync(join(root, 'videos/final-demo/test-summary.html'), html);
}
