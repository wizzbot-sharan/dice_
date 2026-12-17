# Public Applications API

The public applications API exposes daywise counts, per-client daily counts, and application task details for external consumers without dashboard login.

## Sub-features

- `api-daywise` returns completed application counts grouped by `submitted_date` for an `applywizz_id`.
- `api-counts` returns per-client completed counts for a `YYYY-MM-DD` `date`.
- `api-list` returns task objects (`id`, `title`, `company`, `url`, `time`, `screenshot`, `reason`, `email_received`) for `applywizz_id` + `date`.
- `api-validation` returns HTTP `422` when required query parameters are missing or malformed.

## How to get to it (user POV)

- Send HTTP `GET` requests to `/api/applications/daywise`, `/api/applications/counts`, and `/api/applications`.

## Driving it with curl

Preconditions:

- `verify-server.js` is running on `http://127.0.0.1:3199` and Doctor passes.
- `TODAY=$(date -u +%Y-%m-%d)` matches the seeded `submitted_date`.

- **Daywise counts.** Run `curl -sS "http://127.0.0.1:3199/api/applications/daywise?applywizz_id=AWL_1001"`. Exit code `0`, HTTP `200`, JSON contains `AWL_1001` daywise count `10`.
- **Daily client counts.** Run `curl -sS "http://127.0.0.1:3199/api/applications/counts?date=$TODAY"`. HTTP `200`, JSON contains counts for `AWL_1001` (`10`) and `AWL_1002` (`1`).
- **Task list.** Run `curl -sS "http://127.0.0.1:3199/api/applications?applywizz_id=AWL_1001&date=$TODAY"`. HTTP `200`, JSON array contains 10 completed items with `title`, `company`, `url`, and `email_received`.
- **Validation error.** Run `curl -sS -o /dev/null -w "%{http_code}\n" "http://127.0.0.1:3199/api/applications?applywizz_id=AWL_1001&date=not-a-date"`. Prints `422`.
- **Proof.** Save the `curl` outputs to `/tmp/dice-verify-$RUN_ID/artifacts/applications-api/responses.txt`.

## Gotchas

- `verify-server.js` seeds `submitted_date` using UTC `new Date().toISOString().slice(0, 10)`; use `date -u +%Y-%m-%d` when querying from non-UTC timezones.
- Invalid `date` strings (e.g. `2026-02-30` or `not-a-date`) must return `422` without querying the database.
