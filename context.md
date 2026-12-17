# Project Context

Updated 2026-12-05. Read `AGENTS.md` for contribution rules and `README.md` for current operation and API details.

## Repository at a glance

This Node.js/CommonJS Dice automation service runs through the root `Dockerfile` and starts at `worker.js`. That file owns service startup, database initialization and queries, the shared queue runtime, Playwright automation, schedule wiring, and `app.listen()`. Focused helpers live in `src/automation/`; Express setup and route groups live in `src/http/`; Microsoft Graph mail is in `src/integrations/graphMail.js`. The React dashboard is in `dashboard/src/`, including API helpers and feature components. Vite builds to `dashboard/dist/`; Docker copies it into root `public/`. `dashboard/public/` contains source assets.

Backend tests use `node:test` in `tests/`; run them with `node --test tests/*.test.js`. Root `npm test` is a failing placeholder. Dashboard commands are `cd dashboard && npm run lint`, `npm run build`, and `npm run dev`.

## Current operational behavior

Normal automation is gated to 5:00 PM–2:00 AM IST on scheduled days. `CRON_SCHEDULE` supplies the node-cron trigger using the runtime timezone, without an IST override, so the trigger time is not guaranteed to be 5:00 PM IST. A run spanning midnight stays within the same operational cycle. Scheduled and manual application completions share a per-client limit of 10 for that run; **Extend Cap & Run** is the explicit manual override. A manual client run queues only that client's unapplied scraped jobs. Its recurring 30-minute fresh-job poll is scoped to that client until scheduled work starts or merges, which switches later polls to global scope. Manual requests do not narrow an already global poll.

The dashboard retains run controls, client runs, queue and client purging, blacklist/restore, credential edits, client sync, scraped-job archiving, analytics, logs, errors, application history, and screenshot views. Microsoft Graph mail, initial Zoho prechecks, detached receipt polling, S3 screenshots, and the public applications API remain in the service.

## Source map and data

- `src/automation/jobQueue.js` and `queueHelpers.js` implement queue transitions and deduplication; `jobSource.js`, `pollScope.js`, `pollLifecycle.js`, and `schedule.js` handle fresh-job queries and run/poll timing.
- `src/http/app.js` mounts the app; route modules under `src/http/routes/` serve applications, analytics, monitoring, and retained controls. `src/http/dashboardAuth.js` contains the login handler.
- `worker.js` remains the sole runtime owner of mutable queue state and the only application listener.
- Queue and history tables include `dicev2_live_queue`, `dicev2_master_backlog`, `dicev2_applied_jobs`, and `dicev2_client_counters`. Other retained tables include `dice_scraped_jobs`, `dice_archived_jobs`, `dicev2_blacklisted_clients`, `dicev2_client_credentials`, and `trigger_client`.

Do not change shipped schema SQL, `.env` or secrets, or add dependencies without approval. Railway settings and live database/browser behavior are not verifiable from this repository alone.
