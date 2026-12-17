# Project Context

Updated 2026-12-18. Read `AGENTS.md` for contribution rules, `README.md` for API and setup details, and `docs/ARCHITECTURE.md` for module boundaries and runtime flow.

## Repository at a glance

This Node.js/CommonJS Dice automation service runs through the root `Dockerfile` and starts at `worker.js`. `worker.js` wires runtime dependencies, owns mutable queue/run state, starts `app.listen()`, and registers `node-cron` schedules. Extracted modules live under `src/`:
- `src/db/`: PostgreSQL pool (`pool.js`) and schema initialization (`schema.js`).
- `src/automation/`: Queue state (`jobQueue.js`, `queueHelpers.js`), Playwright Dice runner (`diceRunner.js`), fresh-job queries (`jobSource.js`), polling (`pollScope.js`, `pollLifecycle.js`), and schedule/cutoff (`schedule.js`, `hardCutoff.js`).
- `src/http/`: Express app factory (`app.js`), login handler (`dashboardAuth.js`), control actions (`controlActions.js`), time filter (`timeFilter.js`), and route modules (`routes/`).
- `src/integrations/`: Zoho mail precheck/receipts (`zohoMail.js`, `zohoMailReader.js`), Microsoft Graph mail (`graphMail.js`), and failure diagnostics (`failureDiagnostics.js`).

The React dashboard is in `dashboard/src/`. Vite builds to `dashboard/dist/`; Docker copies it into root `public/` (which is also synced locally so `tests/servedDashboard.test.js` passes).

Backend tests run with `npm test` (`node --test tests/*.test.js`). Dashboard commands are `cd dashboard && npm run lint`, `npm run build`, and `npm run dev`.

## Current operational behavior

Normal automation is gated to 5:00 PM–2:00 AM IST on scheduled days. `CRON_SCHEDULE` supplies the node-cron trigger using the runtime timezone, without an IST override. A run spanning midnight stays within the same operational cycle. Scheduled and manual application completions share a per-client limit of 10 for that run; **Extend Cap & Run** is the explicit manual override. A manual client run queues only that client's unapplied scraped jobs. Its recurring 30-minute fresh-job poll is scoped to that client until scheduled work starts or merges, which switches later polls to global scope.

Do not change shipped schema SQL, `.env` or secrets, or add dependencies without approval. Railway settings and live database/browser behavior are not verifiable from this repository alone.
