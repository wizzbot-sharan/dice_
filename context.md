# Project Context

Updated 2026-12-04. This is a handoff note for the current repository and the queue architecture discussion. Read `AGENTS.md` for contributor rules and `README.md` for operational background.

## Repository at a glance

This is a Node.js/CommonJS Dice job automation backend deployed on Railway through `Dockerfile`. `worker.js` owns Express routes, PostgreSQL queries, cron jobs, in-memory queues, Playwright automation, Zoho checks, and run lifecycle. `lib/queueHelpers.js` contains per-client URL deduplication and cooldown calculations; `lib/mailer.js` contains Microsoft Graph mail formatting and sending. `dashboard/src/App.jsx` is the large React UI. Vite builds it to root `public/`. `scripts/` contains screenshot maintenance commands. Backend tests use `node:test` in `tests/`; `node --test tests/*.test.js` is the real test command. Root `npm test` is a failing placeholder.

The queue has a live `jobQueue` and `masterBacklog`. Fresh runs, scheduled merges, 30-minute background polls, the client-status poller, and manual client runs ingest jobs. Completion promotes or drops subsequent jobs. Purge, blacklist, and credential updates also mutate both queues. The same rules are repeated across `worker.js`; `lib/queueHelpers.js` covers only fragments. Key current behavior: deduplicate by `(applywizz_id, url)`; at most one live queued job per client; cap at ten completed jobs per day; remove a client's backlog after fatal login; skip cooldown after `no_apply_button`; otherwise use a 20–30 minute cooldown. Processing jobs are allowed to finish after purge or blacklist.

## Work completed in this conversation

- Created root `AGENTS.md` with verified commands, Railway notes, legacy-change rules, and Karpathy coding guidance. It is currently untracked.
- Added queue deduplication and mail token-rejection tests, plus an HTTP login test. Extracted the login handler from `worker.js` to `lib/dashboardAuth.js` so it can be tested without worker startup. These changes are currently uncommitted. The last full run of `node --test tests/*.test.js` passed 15 tests; the HTTP test needs loopback-port permission in the sandbox.
- Reviewed architecture and ranked the job queue lifecycle as the top deepening opportunity. A visual report was written to the OS temp directory on 2026-12-04; treat it as an ephemeral artifact.
- Added intake characterization tests and connected all five intake paths to `lib/jobQueue.js`. Dispatch, cooldown expiry, completion, purge, blacklist, credential updates, and queue clearing now use its transitions. The last full suite run passed 42 tests. A separate code review found no confirmed behavior regression; its backlog-copy performance concern was fixed. The worker still stores the queue arrays and client flags between transitions; live database and browser behavior has not been exercised.

## Agreed direction

Preserve all current behavior while deepening the queue lifecycle in staged, testable changes. Include all five intake paths, job completion, and later purge, blacklist, and credential updates. The queue module should own in-memory queue state and transition decisions. `worker.js` retains database writes, browser work, timers, HTTP handling, and other external effects. Add characterization tests before each move; review and verify each stage. No implementation of this queue refactor has begun.

## Guardrails and unknowns

Never edit `.env` or secrets, never alter shipped schema statements/migrations, and ask before adding dependencies. Avoid unrelated cleanup in `worker.js`. Railway configuration outside this repository and live database behavior have not been verified. The implementation plan is `docs/superpowers/plans/2026-12-04-job-queue-lifecycle.md`.
