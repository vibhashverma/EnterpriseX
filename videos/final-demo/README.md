# Final demo video

`EnterpriseX_Project_Demo.mp4`: 7 min 33 s, 1280×720, H.264, with on-screen captions (no audio narration).

**This is a real recording of the running application**, produced by `apps/web/e2e-demo/demo.spec.ts` (Playwright + Chromium video), not a mock-up: Next.js UI → Express API → FastAPI → PostgreSQL, on a freshly rebuilt synthetic database (`enterprisex_demo`). The WebM recording was converted to MP4 with a bundled ffmpeg (`imageio-ffmpeg`).

It is slightly **shorter than the 8–15 minutes** the brief suggests.

**Contents:** login and validation · role-based dashboards and navigation · vendors · purchase order and requisition with approval limits and escalation · goods receipt, stock levels, stock ledger · three-way match exception, corrected invoice, duplicate invoice rejected · payment, journals with drill-down, general ledger, trial balance, chart of accounts · order-to-cash across sales, warehouse and finance · reconciliation and bank import · period close and a blocked posting · reports · document attachment · administration (integrity checks, organization, workflow monitor with a compensated run and a stuck run resumed, audit trail, users and limits, integrations) · Swagger UI · test results · final status.

**Not shown in the video:** the failure-injection tests themselves (only their effects in the workflow monitor), Docker, CI and deployment (not executed when the video was recorded, as the closing card says; the Azure deployment came later: `evidence/assessment-14-deployment/`).

`test-summary.html` is the results page shown near the end; its numbers are parsed from the real result files in `evidence/`.

To re-record: `cd apps/web && npm run build && npx playwright test -c playwright.demo.config.ts` (rebuilds the demo database; check that ports 3310/4310/8311 are free), then convert `test-results/**/video.webm` to MP4.
