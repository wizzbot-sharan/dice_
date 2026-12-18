# Clients & controls

The `Clients` workspace lets operators search clients, inspect per-client application history, trigger manual client runs (including the 10/day cap-extension confirmation), blacklist/restore clients, and edit custom Dice credentials.

## Sub-features

- `clients-search` filters the client table by `applywizz_id` or email.
- `clients-modal` opens a client's job history modal with status filters.
- `clients-run-cap` triggers `POST /api/run-client` and surfaces the cap-extension confirmation for `AWL_1001` (at 10/10).
- `clients-blacklist` blacklists a client and restores it via the Blacklisted Clients controls.

## How to get to it (user POV)

- Sign in and stay on the default `Clients` tab in `Workspace Sections`.

## Driving it with Playwright MCP

Preconditions:

- Authenticated on `http://127.0.0.1:3199` with `Clients` active.
- Seeded clients `AWL_1001` (10 completed), `AWL_1002` (1 completed), and `AWL_1003` (1 failed) are loaded.

- **Search client.** Type `AWL_1001` into the `Search ID or email...` input. Only `AWL_1001` remains visible in the client table; `AWL_1002` and `AWL_1003` are hidden. Clear the search box to restore all 3 rows.
- **Open client history.** Click on `AWL_1001` in the client table. The client modal opens showing `AWL_1001`, 10 completed jobs (`Senior Node Engineer 1`..`10`), and status filter tabs. Close the modal.
- **Trigger cap-extension prompt.** Click `More actions for AWL_1001` (or the `Run` action for `AWL_1001`). Because `AWL_1001` has 10 completed jobs, the cap-extension confirmation modal appears (`Extend Cap & Run`). Confirming sends `POST /api/run-client` with `extend_cap: true` and returns success.
- **Proof.** Capture `browser_snapshot` and `browser_take_screenshot` to `/tmp/dice-verify-$RUN_ID/artifacts/clients/cap-modal.png` and `/tmp/dice-verify-$RUN_ID/artifacts/clients/table.png`.

## Gotchas

- Never run `Run Client`, `Blacklist`, or `Purge` against a live production `DATABASE_URL`; use `verify-server.js` or an isolated test database.
- `AWL_1001` is intentionally seeded at 10 completed jobs to trigger the `409 requires_cap_extension` flow; `AWL_1002` (1 completed) runs without the cap modal.
