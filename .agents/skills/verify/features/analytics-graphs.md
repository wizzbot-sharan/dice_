# Analytics & Graphs

The `Graphs` workspace renders daily and hourly application charts from `/api/analytics/daily`, `/api/analytics/hourly`, and `/api/analytics/graph-data`, with timezone-aware date filtering and JSON/XML exports.

## Sub-features

- `graphs-render` opens the inline `Graphs` view with daily/hourly breakdown.
- `graphs-mode-switch` switches between Daily and Hourly chart modes.
- `graphs-export` serves `/api/analytics/graph-data.json` and `/api/analytics/graph-data.xml` with matching totals.

## How to get to it (user POV)

- Click `Graphs` in the `Workspace Sections` nav bar.

## Driving it with Playwright MCP

Preconditions:

- Authenticated on `http://127.0.0.1:3199`.
- Seeded fixture contains 11 completed and 2 failed jobs for today.

- **Open Graphs.** Click `Graphs` in `Workspace Sections`. The analytics view renders with chart controls and non-zero totals.
- **Switch chart mode.** Toggle between Daily and Hourly views and confirm the chart updates without console or network errors.
- **Verify export endpoints.** Run `curl -sf http://127.0.0.1:3199/api/analytics/graph-data.json` and `curl -sf http://127.0.0.1:3199/api/analytics/graph-data.xml`. Both return HTTP `200` with `application/json` and `application/xml` content types.
- **Proof.** Capture `browser_snapshot` and `browser_take_screenshot` to `/tmp/dice-verify-$RUN_ID/artifacts/graphs/overview.png`.

## Gotchas

- `GraphsModal` resets its internal `fromDate`/`toDate` on mount; verify requests include `tz` (`IST` by default).
- Empty date ranges render zeroed series rather than an error state.
