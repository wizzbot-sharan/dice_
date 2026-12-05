# Dice Operations Dashboard

React dashboard for the Dice automation service. The app coordinator is `src/App.jsx`; reusable API behavior is in `src/api/`, and the overview, client table, errors, logs, and analytics modal are in `src/features/`. Source images and other static source files belong in `public/`.

## Development

From this directory:

```bash
npm install
npm run dev
```

Vite serves the dashboard on port 5173 and proxies `/api` to the backend at port 3000. For a production build, run `npm run build`; Vite writes to `dashboard/dist/`. Docker builds the UI in its frontend stage and copies that output to root `public/`, where Express serves it.

Run `npm run lint` for Oxlint and `npm run preview` to preview a production build locally.

## Dashboard behavior

The dashboard supports run and stop controls, single-client runs, queue and client purging, blacklist/restore, client credential management, client sync, and old scraped-job archiving. Monitoring includes runs, queue/client history, application analytics, errors, logs, and screenshots. Manual client runs request only that client's new jobs. The server's completed count is authoritative for the shared 10-completion operational-run cap; **Extend Cap & Run** is the explicit override. Manual-only recurring new-job polling is scoped to the selected client and becomes global when a scheduled run starts or merges.
