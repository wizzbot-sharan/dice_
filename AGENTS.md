# Repository Guidelines

## Overview and Architecture

This is a Node.js 20 service for Dice job automation, deployed with Docker on Railway. `worker.js` is the 3,282-line entry point for Express routes, PostgreSQL access, cron scheduling, queue processing, and Playwright browser work. `lib/` holds extracted queue and Microsoft Graph mail helpers; `tests/` tests those helpers. `dashboard/src/` contains the React UI; `dashboard/public/` contains source assets. Vite builds into root `public/`, which Express serves. `scripts/` contains screenshot maintenance utilities; `docs/superpowers/plans/` contains implementation plans. The service also integrates with an Azure PostgreSQL source, AWS S3, a Zoho reader service, and Microsoft Graph mail.

## Commands

Root `package.json` defines only `npm test`, a placeholder that exits with an error; it defines no run, lint, build, or start scripts. Use these verified direct commands instead:

- `npm install` and `cd dashboard && npm install`: install backend and frontend packages.
- `node --expose-gc worker.js`: start the backend, as in `Dockerfile`.
- `node --test tests/*.test.js`: run the backend's Node test suite.
- `cd dashboard && npm run dev`: run Vite locally on port 5173; `/api` proxies to port 3000.
- `cd dashboard && npm run lint`: run Oxlint.
- `cd dashboard && npm run build`: build the UI into root `public/`.
- `cd dashboard && npm run preview`: preview the built UI.

## Patterns and Conventions

Copy the small, documented functions in `lib/queueHelpers.js` and `lib/mailer.js`: dependencies can be injected or mocked, and behavior has focused `node:test` coverage. Avoid copying the broad, coupled structure of `worker.js` or the large `dashboard/src/App.jsx`; extract a focused helper when changing behavior. Backend code uses CommonJS, four-space indentation, camelCase functions, `async`/`await`, and localized `try`/`catch` with logging. Dashboard code uses ES modules, React function components in PascalCase, and mostly two-space indentation. Match the surrounding style; no root formatter or backend lint script is configured.

## Safe Changes and Karpathy Coding Rules

Before coding, state assumptions and the observable success criterion; surface uncertainty instead of guessing. Add a focused regression test before changing behavior, then verify it passes after the change. Make the smallest change that meets the request; avoid speculative features, single-use abstractions, and unrelated cleanup. Keep one concern per change and remove only code made unused by your change. Run the relevant test file, the full backend suite, and dashboard lint/build when UI code changes. Recent commits use short subjects such as `fix: ...`, `feat: ...`, `perf: ...`, and `docs: ...`; explain verification and deployment effects in pull requests.

## Railway and Configuration

`Dockerfile` installs and builds the dashboard in a Node 20 stage, installs backend packages in a Playwright image, copies the build to `public/`, and starts `node --expose-gc worker.js`. There is no `railway.json` or `Procfile` in the repo. `DATABASE_URL` is needed for database initialization. Other code-referenced names are `PORT`, `DB_POOL_MAX`, `AZURE_DATABASE_URL`, `CRON_SCHEDULE`, `ENABLE_MIDNIGHT_FLUSH`, `ENABLE_STATUS_POLLER`, `CLIENT_STATUS_API_URL`, `HEADLESS`, `DICE_PASSWORD`, `DASHBOARD_USERNAME`, `DASHBOARD_PASSWORD`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_BUCKET_NAME`, `AWS_S3_BASE_PATH`, `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `MAIL_SENDER`, and `MAIL_RECEIVERS`. Check the relevant code path to determine which optional integration needs which names.

## Known Problem Areas

`worker.js` and `dashboard/src/App.jsx` are large and combine many responsibilities. Backend tests cover extracted helpers, not the worker's integration paths. Root `npm test` is unusable, and `package.json` names `index.js` as `main` although the actual entry point is `worker.js`. `worker.js` runs `CREATE TABLE` and `ALTER TABLE` statements during initialization; treat these as deployed schema changes. Dashboard authentication has fallback credentials in `worker.js`; review that path carefully before deployment changes.

## Do Not

- Edit `.env` or secret files, or print or commit secret values.
- Modify shipped database migrations or existing deployed schema statements.
- Add dependencies without asking first.
- Refactor unrelated legacy code while fixing a focused issue.

## Open Questions

Railway service settings outside this repository, including configured variables and any start-command override, cannot be verified here. No separate migration directory or coverage threshold is documented.
