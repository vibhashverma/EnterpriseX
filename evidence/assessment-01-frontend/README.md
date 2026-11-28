# Assessment 01: ERP frontend architecture

**Objective:** modular finance, procurement, inventory, sales, vendor and executive dashboards with shared navigation and permission-aware modules.
**Status:** completed and verified.

## Implemented (`apps/web`)
- Next.js App Router + TypeScript + Tailwind; TanStack Query; Zod form schemas (`lib/schemas.ts`).
- Feature modules: `app/(app)/{dashboard,procurement (incl. requisitions),approvals,inventory,sales,finance,reports,admin}`; shared UI kit `components/ui.tsx`; typed API client with single-flight refresh `lib/api.ts`.
- Shared navigation derived from **server-provided permissions** (`lib/nav.ts`); route guard; role dashboards; executive KPIs.
- Accessibility: skip link, landmarks, labelled inputs with `aria-invalid`/`aria-describedby`, keyboard-operable tables and tabs, visible focus, loading/empty/error states, responsive layout with mobile menu.
- Money and quantities are decimal strings; totals use BigInt arithmetic (no floats).

## Evidence
| File | What it shows |
|---|---|
| `vitest-output.txt` | component/unit tests (nav per role, schemas, exact decimals, safe errors, API client refresh, login failures, a11y) |
| `web-test-runs.txt` | summary of unit and E2E runs |
| `../assessment-12-e2e/playwright-e2e-results.txt` | real-browser results |
| `../screenshots/` | 26 screenshots (e.g. `02-dashboard-procurement-officer.png`, `03-dashboard-department-manager.png`, `04-dashboard-administrator.png`, `22-mobile-navigation.png`) |

## Limitations
- Organization structure is read-only in Administration; roles, scopes and limits are seeded, not editable in the UI.
- No automated axe/WCAG audit was run; accessibility was checked with role-based locators and keyboard tests only.
- Only Chromium was tested.
