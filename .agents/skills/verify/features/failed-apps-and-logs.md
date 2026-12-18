# Failed Apps & Live Logs

Operators inspect failed job applications in `Failed Apps` (filtering between mid-apply errors and `no_apply_button` preflight skips, or exporting failures) and monitor real-time worker activity in `Live Logs`.

## Sub-features

- `errors-list` displays failed jobs from `/api/errors` with reason classification.
- `errors-filter` switches between all failures, app errors, and preflight (`no_apply_button`) skips.
- `logs-view` polls `/api/logs` and filters log lines by text.

## How to get to it (user POV)

- Click `Failed Apps` in the `Workspace Sections` nav bar.
- Click `Live Logs` in the `Workspace Sections` nav bar.

## Driving it with Playwright MCP

Preconditions:

- Authenticated on `http://127.0.0.1:3199`.
- Seeded fixture has `AWL_1002` (`no_apply_button`) and `AWL_1003` (`Stage: submit | Error: Timeout waiting for confirmation`).

- **Open Failed Apps.** Click `Failed Apps` in `Workspace Sections`. Both `AWL_1002` (`Backend Developer`) and `AWL_1003` (`Staff SRE`) appear.
- **Filter failures.** Toggle the preflight / app-error filter buttons and confirm `AWL_1003` appears under app errors while `AWL_1002` appears under preflight skips.
- **Open Live Logs.** Click `Live Logs` in `Workspace Sections`. Seeded log lines (`[SYSTEM] Seeded verification run...`, `[AWL_1001] Completed 10 applications...`) appear.
- **Filter logs.** Type `AWL_1003` into `Filter logs...`. Only the `[AWL_1003] Application failed at submit stage` line remains visible.
- **Proof.** Capture `browser_snapshot` and `browser_take_screenshot` to `/tmp/dice-verify-$RUN_ID/artifacts/logs/filtered-logs.png`.

## Gotchas

- `Live Logs` polls `/api/logs` every 4 seconds while authenticated; wait for the initial render before asserting log lines.
- `GET /api/failures/export` excludes `no_apply_button` preflight skips by design.
