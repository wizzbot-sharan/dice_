# Dice Automation verification map

This directory is the maintained source for verifying user-facing behavior of Dice Automation. Read this index before driving the app, then follow the matching feature file.

## Baseline preconditions

- Start the isolated verification server on `http://127.0.0.1:3199`:
  `VERIFY_PORT=3199 node .agents/skills/verify/scripts/verify-server.js`
- Run the Doctor check from `../SKILL.md` and confirm `DOCTOR OK`.
- Seeded fixture clients:
  - `AWL_1001` (`alice.corp@applywizz.com`): 10 completed (9 clean + 1 Zoho skipped), at the daily cap of 10.
  - `AWL_1002` (`bob.corp@applywizz.com`): 1 completed, 1 preflight failed (`no_apply_button`), 1 pending queued job.
  - `AWL_1003` (`carol.corp@applywizz.com`): 1 mid-apply failed (`Stage: submit | Error: Timeout waiting for confirmation`).
  - `AWL_9999`: blacklisted client.
- Never drive an instance not started by this verification run.

## Driving conventions

- Prefer accessible names, button labels, and input placeholders over CSS classes or DOM depth.
- Use Playwright MCP (`browser_navigate`, `browser_snapshot`, `browser_type`, `browser_click`, `browser_take_screenshot`) for dashboard journeys and `curl` for HTTP API journeys.
- Restore any mutated fixture state (or restart `verify-server.js`) between independent runs, and never remove `/tmp/dice-verify-$RUN_ID/artifacts/` during cleanup.

## Proof and skip reporting

- Capture both the action and the resulting state (not just the final screen).
- UI proof includes an accessibility snapshot (`browser_snapshot`) and a PNG screenshot (`browser_take_screenshot`).
- API proof includes the exact `curl` command, HTTP status code, and response body.
- Mutation proof includes a second read-only view confirming the persisted change.

## Feature entry contract

Each feature file starts with an H1 title and one-paragraph summary, followed by four H2 sections:
1. `Sub-features`
2. `How to get to it (user POV)`
3. `Driving it with Playwright MCP` (or `curl`)
4. `Gotchas`

## Features

- [Login & session](./login.md) covers valid login, invalid credential rejection, session persistence, and logout.
- [Clients & controls](./clients-and-controls.md) covers client search, client job history modal, Run Client cap-extension flow, blacklist/restore, and custom credentials.
- [Failed Apps & Live Logs](./failed-apps-and-logs.md) covers failure filtering, CSV/JSON export, and live log filtering.
- [Analytics & Graphs](./analytics-graphs.md) covers the Graphs view, daily/hourly toggles, and graph data exports.
- [Public Applications API](./applications-api.md) covers `/api/applications/daywise`, `/api/applications/counts`, `/api/applications`, and 422 validation.
