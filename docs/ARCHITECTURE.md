# Dice Automation Architecture and Operations

## Module Layout

- [`worker.js`](../worker.js): Service entrypoint, runtime state owner (`jobQueue`, `masterBacklog`, `activeUsers`, `activeWorkers`, `clientSuccessCounts`, `globalBrowser`), Express server startup (`app.listen`), `node-cron` triggers, and graceful shutdown.
- [`src/db/pool.js`](../src/db/pool.js): `createDbPool` configuring `pg.Pool` (TLS with `rejectUnauthorized: false` for non-localhost URLs) and `queryDB`.
- [`src/db/schema.js`](../src/db/schema.js): `createSchemaInitializer` running idempotent `CREATE TABLE` / `ALTER TABLE` / `CREATE INDEX` statements and hydrating `blacklistedClients`, `clientCredentialsMap`, and `purgedClientsToday`.
- [`src/automation/jobQueue.js`](../src/automation/jobQueue.js) and [`queueHelpers.js`](../src/automation/queueHelpers.js): Queue state transitions, per-client deduplication, 10/day cap enforcement, `extend_cap` overrides, and 20-30 minute cooldown scheduling.
- [`src/automation/diceRunner.js`](../src/automation/diceRunner.js): `createDiceRunner` owning Playwright Chromium launch/restart (`ensureBrowserOpen`, `performBrowserRestart`) and per-job Dice application execution (`runAutomation`).
- [`src/automation/pollScope.js`](../src/automation/pollScope.js), [`pollLifecycle.js`](../src/automation/pollLifecycle.js), [`jobSource.js`](../src/automation/jobSource.js), [`schedule.js`](../src/automation/schedule.js), [`hardCutoff.js`](../src/automation/hardCutoff.js): Operating window (5:00 PM-2:00 AM IST), 30-minute fresh-job polling scope (client-scoped for manual-only runs, global for scheduled/merged runs), and 2:00 AM IST hard cutoff.
- [`src/integrations/zohoMail.js`](../src/integrations/zohoMail.js) and [`zohoMailReader.js`](../src/integrations/zohoMailReader.js): `createZohoClient` for Zoho connection precheck and post-apply receipt polling via `ZOHO_MAIL_READER_URL`.
- [`src/integrations/graphMail.js`](../src/integrations/graphMail.js): Microsoft Graph operational start/stop report emails.
- [`src/integrations/failureDiagnostics.js`](../src/integrations/failureDiagnostics.js): Failure artifact S3 key formatting and debug payload builders.
- [`src/http/app.js`](../src/http/app.js), [`dashboardAuth.js`](../src/http/dashboardAuth.js), [`controlActions.js`](../src/http/controlActions.js), and `src/http/routes/`: Express app factory, login handler, injected control actions, and route modules (`applications`, `analytics`, `monitoring`, `controls`).
- [`dashboard/src/`](../dashboard/src/): React 19 + Vite UI built into `dashboard/dist/` and copied to `public/` for Express to serve.

## Runtime Flow

1. **Startup:** `worker.js` initializes Express immediately and runs `initializeDatabase()` to ensure PostgreSQL tables exist and load `blacklistedClients` and `clientCredentialsMap`.
2. **Scheduled or Triggered Run:** `CRON_SCHEDULE` (evaluated in the runtime timezone) or `POST /api/trigger` calls `startJobRun()`, which opens/reuses the daily run record in `dicev2_runs`, truncates live/backlog snapshot tables, fetches unapplied `< 24h` jobs from `dice_scraped_jobs`, runs Zoho precheck, enqueues jobs, and starts `checkQueue()` + the 30-minute poller.
3. **Manual Client Run:** `POST /api/run-client` loads unapplied `< 24h` jobs for one `applywizz_id`. If the client already has 10 completions in the current operational cycle and `extend_cap` is not set, it returns HTTP `409` (`requires_cap_extension`).
4. **Hard Cutoff:** At `02:00` IST (`Asia/Kolkata`), `terminateJobRun()` ends the active run, clears queues, closes `globalBrowser`, resets `clientSuccessCounts`, and sends the stop report mail.

## Environment Variables

- **Required:** `DATABASE_URL`
- **Server & Auth:** `PORT` (default `3000`), `DB_POOL_MAX` (default `15`), `DASHBOARD_USERNAME`, `DASHBOARD_PASSWORD`, `DASHBOARD_AUTH_SECRET`, `ALLOWED_ORIGINS`
- **Scheduling & Browser:** `CRON_SCHEDULE`, `HEADLESS`, `ENABLE_MIDNIGHT_FLUSH`, `DICE_PASSWORD`
- **Integrations (when used):** `ZOHO_MAIL_READER_URL`, `ACTIVE_CLIENTS_API_URL`, `CLIENT_DETAILS_API_URL`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_BUCKET_NAME`, `AWS_S3_BASE_PATH`, `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `MAIL_SENDER`, `MAIL_RECEIVERS`

## Verification Commands

- Backend unit and HTTP route tests: `npm test` (`node --test tests/*.test.js`)
- Dashboard lint & build: `cd dashboard && npm run lint && npm run build`
- Isolated UI/API verification: see [`.agents/skills/verify/SKILL.md`](../.agents/skills/verify/SKILL.md)
