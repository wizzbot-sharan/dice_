# Dice Service Cleanup Specification

## Purpose

Keep the existing multi-client Dice application engine working while removing confirmed obsolete paths and organizing the backend and dashboard for maintenance. This specification records the decisions made during the architect-grill discussion on 2026-12-04.

## Behavior to preserve

- One Railway project and one service run the HTTP server, scheduler, and up to 10 Playwright workers. Keep `worker.js` as Docker's entry point.
- The normal operational run is 5:00 PM through 2:00 AM IST on the days configured by `CRON_SCHEDULE`. Work in progress is cut off at 2:00 AM IST. Do not reinterpret the Railway cron expression or change its timezone convention.
- `ENABLE_MIDNIGHT_FLUSH=false` must no longer bypass the operating window or 2:00 AM cutoff; that override conflicts with the required window.
- A client can complete at most 10 jobs per operational run, including jobs started by manual client runs before and after midnight. The limit uses completed records in `dicev2_applied_jobs` plus live memory state, so it survives a service restart. Keep the existing explicit `Extend Cap & Run` override.
- A manual client run loads that client's unapplied scraped jobs from the previous 24 hours. When it starts while no scheduled run is active, later 30-minute new-job polls must be scoped to that client. A scheduled run remains global, including when it merges into an existing manual run.
- A Failed record followed by a Completed record for the same client and URL is valid retry history. Do not deduplicate or delete historical rows.
- Do not introduce duplicate Dice submissions, completed records, start/stop mail, or screenshots for a client and job. Preserve the existing retry behavior when a submission succeeds but its database write fails; this plan does not attempt to reconstruct an unrecorded submission.
- Keep client sync, scraped-job archiving, Graph start/stop mail, S3 screenshot saving, Zoho initial precheck and receipt polling, public applications API, all dashboard controls except Azure job sync, and the live queue and master backlog database snapshots.
- Keep the current API access model. Do not add authentication or authorization requirements.

## Changes authorized for planning

- Remove the obsolete client-status polling feature, including its queue intake mode, startup interval, configuration references, and feature-specific tests.
- Remove Azure scraped-job synchronization completely, including the dashboard button, API route, import function, and configuration/documentation references. Do not remove the separate Azure credentials used by Microsoft Graph mail.
- Remove the three-hour Zoho reconnection check. Keep all other Zoho behavior.
- Correct user-facing and repository documentation to state the 5:00 PM–2:00 AM IST run window. Make the manual-run cap prompt reflect the operational run after midnight.
- Organize the backend under `src/automation/`, `src/http/`, and `src/integrations/`; organize the dashboard under `dashboard/src/api/` and `dashboard/src/features/`. Create files only when code moves into them.
- Remove proven unused code, dependencies, and starter assets when their references have been checked. Retain uncertain data and functionality.

## Non-goals and constraints

- Do not change database schema, shipped `CREATE TABLE`/`ALTER TABLE` statements, or existing database data. Do not remove or stop writing `dicev2_client_counters` without separate confirmation of external readers.
- Do not add dependencies without asking. Stay on CommonJS for the backend and JavaScript/React for the dashboard.
- Do not edit `.env` or print secret values. Railway variables and settings outside the repository are not verifiable here.
- Do not remove other dashboard controls or change the dark visual theme. Preserve API response shapes used by the dashboard and Ticketing applications API; additive fields are acceptable.
- Keep the existing `scripts/`, `tests/`, `docs/`, and root `public/` roles. Root `public/` is the deployed build output; `dashboard/public/` is source assets.
- Make changes in small commits with characterization or regression tests before behavior changes. Verify the focused tests, full backend suite, and dashboard lint/build when UI code changes.

## Acceptance criteria

1. A scheduled run and a manual run share the same 10-completion cap from 5:00 PM to 2:00 AM IST, including after midnight and after restart; the explicit extension still works.
2. A manual-only run polls only its selected client's new jobs. If the scheduled cron starts during that run, future polls become global.
3. No client-status, Azure scraped-job-sync, or three-hour Zoho-reconnection path remains reachable. Graph mail, client sync, archiving, and other controls still work.
4. The dashboard accurately explains the operational window and cap and reports loading or fetch failures without hiding used controls.
5. Backend and dashboard code are split into focused files under the agreed layout, with `worker.js` still starting the service.
6. No schema or existing data changes occur. All tests and build checks pass; an isolated startup smoke check succeeds without production credentials.
