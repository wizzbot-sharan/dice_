# Dice Job Application Automation

Node.js and Playwright service that manages Dice job applications for multiple clients. PostgreSQL stores scraped jobs, application history, and queue snapshots. Microsoft Graph sends operational mail; Zoho checks application receipts; S3 stores screenshots. The React dashboard is served by the Express service.

## Operation

Normal automation is allowed during the **5:00 PM–2:00 AM IST** operating window on scheduled days. `CRON_SCHEDULE` supplies the node-cron trigger time using the runtime timezone; the service does not convert that expression to IST or promise that the trigger fires at 5:00 PM IST. The 2:00 AM IST hard stop ends the active run. Work continuing past midnight remains in the same operational run. Scheduled and manual work share a limit of 10 successful completions per client per operational run; dashboard counts and server-side checks enforce the cap. The dashboard's **Extend Cap & Run** control explicitly overrides it for a manual client run.

Manual **Run Client** loads only that client's unapplied scraped jobs from the last 24 hours. While a manual run is the only active run, its recurring 30-minute poll is scoped to that client. A scheduled run or merge makes subsequent polls global. A manual request during a global run does not narrow the poll scope.

The dashboard retains controls for starting or stopping runs, running a client, purging queues or a client, blacklisting and restoring clients, editing client credentials, syncing clients, and reviewing/archiving old scraped jobs. It also provides run and queue monitoring, analytics, errors, logs, application history, and screenshots. The public applications API remains available.

## Source layout

- `worker.js` is the service entry point and owns runtime wiring, queue state, schedules, and `app.listen()`.
- `src/db/` contains PostgreSQL pool (`pool.js`) and schema initialization (`schema.js`).
- `src/automation/` contains Playwright Dice runner (`diceRunner.js`), queue, schedule, polling-scope, polling-lifecycle, hard-cutoff, and fresh-job query helpers.
- `src/http/` contains the Express app factory, auth handler, control actions (`controlActions.js`), shared time filters, and route modules for applications, analytics, monitoring, and controls.
- `src/integrations/` contains Microsoft Graph mail (`graphMail.js`), Zoho mail/receipts (`zohoMail.js`, `zohoMailReader.js`), and failure diagnostics (`failureDiagnostics.js`).
- `dashboard/src/` contains the React app, API helpers, and feature components. `dashboard/public/` contains source assets.
- `tests/` contains the Node test suite. `scripts/` contains screenshot maintenance utilities.
- Vite builds the dashboard into `dashboard/dist/`; the Docker build copies that output to root `public/`, which Express serves.

PostgreSQL tables include `dice_scraped_jobs`, `dicev2_live_queue`, `dicev2_master_backlog`, `dicev2_applied_jobs`, `dicev2_client_counters`, `dicev2_blacklisted_clients`, `dicev2_client_credentials`, `dice_archived_jobs`, and `trigger_client`.

## Setup and development

Requirements: Node.js 20+, PostgreSQL access for live service operation, and Playwright's Chromium dependencies.

```bash
npm install
cd dashboard && npm install
cd ..
node --expose-gc worker.js
```

For dashboard development, run `cd dashboard && npm run dev`; Vite serves on port 5173 and proxies `/api` to port 3000. Build with `cd dashboard && npm run build`. Backend tests run with `npm test` (`node --test tests/*.test.js`); dashboard checks are `cd dashboard && npm run lint` and `cd dashboard && npm run build`.

## Docker and Railway

The multi-stage `Dockerfile` builds the dashboard, installs the backend in the Playwright image, copies the dashboard build to root `public/`, and starts `node --expose-gc worker.js`. Railway service settings are managed outside this repository.

`DATABASE_URL` is needed for database initialization. Other code-referenced configuration names are `PORT`, `DB_POOL_MAX`, `CRON_SCHEDULE`, `HEADLESS`, `DICE_PASSWORD`, `DASHBOARD_USERNAME`, `DASHBOARD_PASSWORD`, `ZOHO_MAIL_READER_URL`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_BUCKET_NAME`, `AWS_S3_BASE_PATH`, `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `MAIL_SENDER`, and `MAIL_RECEIVERS`. Azure credentials here are for Microsoft Graph mail. Configure optional integrations only when using their code paths. Never commit `.env` or secret values.

## HTTP API

The dashboard controls use these retained routes:

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/runs`, `/api/stats`, `/api/errors`, `/api/jobs/:applywizz_id`, `/api/logs` | Monitoring, analytics summary, errors, client history, and logs |
| `GET` | `/api/analytics/daily`, `/api/analytics/hourly`, `/api/analytics/graph-data`, `/api/analytics/graph-data.json`, `/api/analytics/graph-data.xml` | Dashboard analytics |
| `GET` | `/api/screenshot/:id` | Retrieve an application screenshot |
| `GET` | `/api/applications`, `/api/applications/counts`, `/api/applications/daywise` | Public applications API |
| `POST` | `/api/trigger` | Start a scheduled-style run |
| `POST` | `/api/run-client` | Queue unapplied jobs for one client; accepts `applywizz_id` and optional `extend_cap` |
| `POST` | `/api/purge-queue`, `/api/purge-client` | Purge queued work |
| `GET`, `POST`, `DELETE` | `/api/blacklisted-clients` and `/api/blacklisted-clients/:applywizz_id` | List, blacklist, or restore clients |
| `POST`, `DELETE` | `/api/client-credentials`, `/api/client-credentials/:applywizz_id` | Save or reset client credentials |
| `POST` | `/api/sync-clients` | Sync client records |
| `GET`, `POST` | `/api/archive-summary`, `/api/archive-scraped-jobs` | Review and archive old scraped jobs |

Authentication, request validation, and response shapes follow the existing route implementations in `src/http/routes/` and the dashboard API client.
