---
name: verify
description: Launch, doctor-check, drive, and capture proof for the Dice Job Application Automation web dashboard and HTTP API. Reach for this skill when verifying UI flows, dashboard auth, client controls, analytics, logs, or public applications endpoints end-to-end.
---

# Verify Dice Automation

Drives the real Express HTTP app (`src/http/app.js`) and built React dashboard (`public/`) using Playwright MCP (`browser_*`) and `curl`.

- **Primary surface:** Web UI (`Dice Login` / `Dice Automation` React dashboard served at `http://127.0.0.1:3199`).
- **Secondary surface:** HTTP REST API (`/api/auth/login`, `/api/stats`, `/api/runs`, `/api/errors`, `/api/logs`, `/api/analytics/*`, `/api/applications*`, `/api/run-client`, `/api/blacklisted-clients`, `/api/client-credentials`, `/api/purge-client`).
- **Isolation rule:** Never drive an already-running or production instance. Always start a dedicated instance on an isolated port (`VERIFY_PORT=3199`). Never run mutating controls (`POST /api/trigger`, `POST /api/run-client`, `POST /api/purge-*`, `POST /api/blacklisted-clients`, `POST /api/archive-scraped-jobs`) against a live/production `DATABASE_URL`.

## Launch

### 1. Isolated verification server (default, safe for all journeys)

Starts the real Express app, auth handler, and all route modules wired to a deterministic in-memory seeded store (`AWL_1001` at 10/10 cap, `AWL_1002` with 1 completed + 1 preflight failure, `AWL_1003` with 1 submit failure, `AWL_9999` blacklisted):

```bash
VERIFY_PORT=3199 node .agents/skills/verify/scripts/verify-server.js
```

Wait for stdout:
```
[VERIFY] Dice verification server listening on http://127.0.0.1:3199 (publicDir=...)
```

If `public/` is missing or stale after dashboard edits, rebuild first:
```bash
cd dashboard && npm run build && cd ..
VERIFY_PUBLIC_DIR=dashboard/dist VERIFY_PORT=3199 node .agents/skills/verify/scripts/verify-server.js
```

### 2. Live worker mode (only with an isolated test PostgreSQL `DATABASE_URL`)

If verifying real PostgreSQL SQL queries, migrations, or `worker.js` wiring against a disposable database:

```bash
PORT=3199 CRON_SCHEDULE="" HEADLESS=true DATABASE_URL="<isolated-postgres-url>" node --expose-gc worker.js
```

Wait for stdout:
```
[SYSTEM] Dashboard server running on port 3199
```

## Doctor

Run this read-only check before driving any feature to confirm our instance owns the port, serves the dashboard HTML, and accepts configured auth:

```bash
RUN_ID="dice-verify-$(date +%s)"
curl -sf http://127.0.0.1:3199/ | grep -q '<div id="root">' && \
curl -sf -X POST http://127.0.0.1:3199/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"applywizz2026"}' | grep -q '"success":true' && \
echo "DOCTOR OK ($RUN_ID)"
```

If login fails with custom credentials, pass `DASHBOARD_USERNAME` and `DASHBOARD_PASSWORD` matching the launched process.

## Drive

Read [`features/README.md`](./features/README.md) first, then follow the matching feature file in [`features/`](./features/):

- **Browser actions (Node Playwright — recommended, or Playwright MCP):**
  - Drive headless Chromium directly with the repo's `playwright` package (`require('playwright').chromium`) or via Playwright MCP (`browser_navigate`, `browser_snapshot`, `browser_click`, `browser_take_screenshot`).
  - Use stable handles: `input[placeholder="admin"]`, `input[placeholder="••••••••••••"]`, `button:has-text("Sign In")`, `button[title="Sign Out"]`, `nav[aria-label="Workspace Sections"]`, `input[placeholder="Search ID or email..."]`, `input[placeholder="Filter logs..."]`.
- **HTTP API actions:** `curl -sS` against `http://127.0.0.1:3199/api/...`

## Evidence

Store all proof artifacts outside the repo under `/tmp/dice-verify-$RUN_ID/artifacts/<feature>/` (never inside the git working tree unless requested):

- **UI proof:** `browser_snapshot` saved/recorded + `browser_take_screenshot` saved to `/tmp/dice-verify-$RUN_ID/artifacts/<feature>/<step>.png`. Capture both the user action and the resulting state (e.g., login screen + authenticated dashboard, or action + refreshed table/toast).
- **API proof:** Exact `curl` command, HTTP status code, and JSON/XML response body.
- **Proof standards:**
  - Exercise the real UI/HTTP path, not internal helpers.
  - For mutations (blacklist/restore, credential save/reset, run-client), verify the resulting state in a second read-only view (e.g., re-query `/api/stats` or reload the `Clients` table).
  - Never weaken a journey when a precondition is missing; report the failure and document the gap in the feature's `Gotchas`.

## Cleanup

Kill only the server process started by this verification run (using its recorded PID or background task ID — never `pkill -f node`), and close the Playwright browser (`browser_close`).

```bash
kill "$VERIFY_PID" 2>/dev/null || true
```

**Never delete `/tmp/dice-verify-$RUN_ID/artifacts/` during cleanup.** Proof artifacts must survive teardown.

## Helpers

- [`scripts/verify-server.js`](./scripts/verify-server.js): Executable Node.js server wrapping the real `createApp()` and route modules with a seeded in-memory store.
  - Invocation: `VERIFY_PORT=3199 node .agents/skills/verify/scripts/verify-server.js`
  - Env vars: `VERIFY_PORT` (default `3199`), `VERIFY_HOST` (default `127.0.0.1`), `VERIFY_PUBLIC_DIR` (default `public/`), `DASHBOARD_USERNAME` (default `admin`), `DASHBOARD_PASSWORD` (default `applywizz2026`).
