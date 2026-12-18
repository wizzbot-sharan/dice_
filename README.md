# Dice Job Application Automation

Node.js and Playwright service that automates Dice job applications across clients, paired with a React monitoring dashboard served by Express.

- **Operating window:** 5:00 PM–2:00 AM IST (`CRON_SCHEDULE` runs in runtime timezone; 2:00 AM IST hard stop)
- **Per-client cap:** 10 completions per operational run (overridable manually via **Extend Cap & Run**)

## Quick Start

Requires **Node.js 20+**, **PostgreSQL**, and **Playwright Chromium** (`npx playwright install chromium` outside Docker).

```bash
npm install
cd dashboard && npm install && npm run build && cd ..
DATABASE_URL=postgres://... node --expose-gc worker.js
```

For frontend development with hot reload (`/api` proxies to port `3000`):

```bash
cd dashboard && npm run dev
```

## Verification

```bash
npm test                     # Backend unit & HTTP route tests
npm run verify:smoke         # In-memory Playwright UI/API smoke suite (no DB required)
cd dashboard && npm run lint # Oxlint check
```

## Configuration & Deployment

Built and run via [Dockerfile](Dockerfile) (`node --expose-gc worker.js`).

- **Required:** `DATABASE_URL`
- **Core:** `PORT` (default `3000`), `DASHBOARD_USERNAME`, `DASHBOARD_PASSWORD`, `DASHBOARD_AUTH_SECRET`, `ALLOWED_ORIGINS`, `CRON_SCHEDULE`, `HEADLESS`
- **Optional integrations (S3, Zoho, Microsoft Graph):** see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#environment-variables)

## More Documentation

- Architecture, runtime flow & DB schema: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Contributor & git workflow: [AGENTS.md](AGENTS.md)
- HTTP API routes: [src/http/app.js](src/http/app.js) (`/api/auth/login` and `/api/applications*` are public; all other `/api/*` routes require Bearer auth)

## License

ISC
