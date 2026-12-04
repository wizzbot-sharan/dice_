# Job Queue Lifecycle Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put all in-memory job queue transitions behind one testable module while preserving current behavior across every intake and mutation path.

**Architecture:** Add `lib/jobQueue.js` as the owner of `jobQueue`, `masterBacklog`, and queue-related client flags. Its interface performs state transitions; `worker.js` continues to fetch data, check Zoho, persist queues, manage timers, run Playwright, and serve HTTP. Move one caller at a time, with behavior tests before each move.

**Tech Stack:** Node.js CommonJS, `node:test`, `node:assert/strict`, existing PostgreSQL and Playwright integrations.

**Spec:** `context.md`, section “Agreed direction”; current behavior in `worker.js` is the compatibility source.

## Global Constraints

- Preserve observed behavior, including queue order, per-client URL deduplication, one live queued job per client, the ten-completion cap, fatal-login handling, and cooldown timing.
- Keep database, browser, Zoho, mail, timer, and HTTP effects in `worker.js`; no new dependencies or schema changes.
- Do not edit `.env`, secrets, shipped schema statements, or unrelated code.
- Respect existing uncommitted work; inspect `git status` before changes and stage only task-owned files.

## File Map

- Create `lib/jobQueue.js`: queue state and transitions, with a small interface used by production and tests.
- Create `tests/jobQueue.test.js`: behavior tests through that interface.
- Modify `worker.js`: replace queue mutations incrementally; retain external orchestration.
- Retire obsolete exports from `lib/queueHelpers.js` and their old tests only after the new interface tests cover the same behavior. Keep unrelated helper behavior until replaced.

## Review Focus

- Same URL for two clients: both remain eligible; repeated URL for one client is dropped (Task 1).
- A client already holding a live job gets new jobs only in backlog, in original order (Task 2).
- Ten completed jobs or fatal login removes remaining backlog; `no_apply_button` skips cooldown (Task 4).
- Purge or blacklist preserves a `PROCESSING` job while removing pending/cooldown jobs (Task 5).
- Credential edits change queued jobs for only the selected client and clear the fatal-login flag as today (Task 5).

---

### Task 1: Establish the queue state seam

**Files:** Create `lib/jobQueue.js`, `tests/jobQueue.test.js`; inspect `worker.js:80-115, 820-879, 1420-1425` for state definitions.

**Interface:** `createJobQueueState({live = [], backlog = [], successCounts = {}, fatalLoginClients = new Set(), purgedClients = new Set(), blacklistedClients = new Set()})` returns an object with read-only `snapshot()` and transition methods added in later tasks. Keep job objects and ordering compatible with `worker.js`; do not clone credentials into logs or test output.

- [ ] Write a failing test that creates state and observes separate ordered live/backlog arrays through `snapshot()`.
- [ ] Run `node --test tests/jobQueue.test.js`; confirm the missing interface failure.
- [ ] Implement only state creation and `snapshot()`. Run the file and full backend suite; expect passes.
- [ ] Commit only this task's files as `test: establish job queue state seam`.

### Task 2: Move ingestion and promotion decisions

**Files:** Modify `lib/jobQueue.js`, `tests/jobQueue.test.js`, `worker.js:1180-1288, 1462-1657, 1657-1805, 2682-2810`.

**Interface:** `state.ingest(rows, {successCounts, precheckedClients, credentials, defaultPassword, quotaByClient})` returns accepted count and updates live/backlog; callers supply already-fetched and prechecked data. The module assigns the next ID from current queues, deduplicates by `(applywizz_id, url)`, retains input order, and promotes at most one job per client lacking a live job. Keep each caller's current eligibility and quota policy; do not silently unify policies that differ.

- [ ] Add failing tests for shared URLs, same-client duplicates, queue order, one-live-job promotion, and quota differences observed in each path.
- [ ] Implement the minimal transition and get `node --test tests/jobQueue.test.js` green.
- [ ] Wire one caller per commit: background poll, scheduled merge, fresh run, client-status poller, then manual run. For each, compare the old branch's accepted rows and side-effect order, run the queue tests and full suite, then commit the one caller.
- [ ] Keep database queries, Zoho prechecks, `syncLiveQueue()`/`syncMasterBacklog()`, browser start, and timers at their existing call sites.

### Task 3: Move dispatch and cooldown expiry

**Files:** Modify `lib/jobQueue.js`, `tests/jobQueue.test.js`, `worker.js:917-1008`.

**Interface:** `state.nextDispatchable({activeUsers, maxWorkers, activeWorkers})` returns the next eligible job without starting it; `state.expireCooldowns(nowMs)` returns whether queue state changed.

- [ ] Add failing tests for busy-client exclusion, ten-completion exclusion, input order, and cooldown expiry at the exact deadline.
- [ ] Implement transitions; keep schedule gate, browser restart, Playwright launch, timers, logging, and persistence in `worker.js`.
- [ ] Wire the two call sites and run `node --test tests/*.test.js` plus `node --check worker.js`; commit this stage.

### Task 4: Move completion decisions

**Files:** Modify `lib/jobQueue.js`, `tests/jobQueue.test.js`, `worker.js:820-879`.

**Interface:** `state.complete(job, {status, reason, fatalLoginError, isRunActive, nowMs, randomFn})` updates the in-memory success count, removes the finished live job, and returns whether a successor was promoted, dropped, or placed on cooldown. The worker still records results and counters in PostgreSQL before calling this transition and still persists both queues afterward.

- [ ] Add failing tests for normal 20–30 minute cooldown, immediate `no_apply_button` successor, ten-completion cap, fatal login, and inactive run.
- [ ] Implement and wire the transition, preserving completion and persistence order; run the full suite and syntax check, then commit.

### Task 5: Move administrative queue mutations

**Files:** Modify `lib/jobQueue.js`, `tests/jobQueue.test.js`, `worker.js:2320-2470, 2550-2670, 3188-3189`.

**Interface:** Add `state.purgeClient(id)`, `state.blacklistClient(id)`, `state.updateClientCredentials(id, fields)`, `state.clear()`; return counts needed by the existing HTTP responses. `PROCESSING` jobs remain live on purge/blacklist. Database changes and session invalidation stay in `worker.js`.

- [ ] Add failing tests for selected-client removal, processing-job retention, credential changes to both queues, and full clear.
- [ ] Implement one mutation at a time, wire its existing call sites, verify HTTP response counts and database-effect order, and commit each independently.

### Task 6: Finish the migration

**Files:** Modify `lib/queueHelpers.js`, `tests/queueHelpers.test.js`, `worker.js`, `context.md` only where the completed migration requires it.

- [ ] Search `worker.js` for direct writes to `jobQueue`, `masterBacklog`, and queue client flags; route remaining lifecycle writes through the new module or document why an external effect must remain.
- [ ] Remove only helper exports and tests superseded by `tests/jobQueue.test.js` interface tests; keep mail and login tests intact.
- [ ] Run `node --test tests/*.test.js`, `node --check worker.js`, and `git diff --check`; expect all to pass. Review the diff for behavior changes and secret exposure. Commit the cleanup separately.

## Execution note

This plan describes the target interface; Task 2 must first record any caller-specific eligibility or quota differences as tests. If a difference cannot be preserved through the proposed `ingest` options without a sprawling interface, stop and revise the seam before migrating callers.
