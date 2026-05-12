# Handoff

Use this file to resume work in a fresh Codex session without depending on prior chat history.

## First step in the next session

Ask Codex to:

1. Read `AGENTS.md`
2. Read this `HANDOFF.md`
3. Inspect the current implementation in `server.js`, `config.js`, `routes/api.js`, and `public/*`
4. Continue from the remaining testing / polish work

## Current implementation state

The original phase-1 skeleton has been replaced with a working scenario-runner app.

Backend:

- `routes/api.js` now supports:
  - `GET /api/config`
  - `POST /api/scenarios/run`
  - `GET /api/scenarios/:id`
  - `GET /api/scenarios/:id/invoices`
  - `GET /api/scenarios/:id/upcoming-invoice`
  - `DELETE /api/scenarios/:id`
- Single-scenario execution is implemented with Stripe Test Clocks, customer creation, payment method attachment, subscription creation, Day 10 clock advance, upgrade execution, upcoming invoice preview, step recording, summary generation, and cleanup support.
- The API also returns the full 32-scenario matrix definition for the frontend.
- Scenario state is stored in memory only.

Frontend:

- `public/index.html` is now a real two-panel app, not a placeholder form.
- `public/js/app.js` supports:
  - single-scenario runs with polling
  - live timeline rendering
  - summary card rendering
  - run-all 32 scenarios sequentially
  - matrix table rendering
  - CSV copy
  - cleanup of the selected scenario
- `public/css/styles.css` now provides the full UI styling.

Config and setup:

- `config.js` now:
  - loads `.env`
  - initializes Stripe
  - reads `catalog.json`
  - ignores incomplete `catalog.json`
  - refreshes from Stripe if needed
- `setup.js` is now idempotent and writes `catalog.json`.
- `.env.example`, `.gitignore`, and `README.md` were added/updated.

## Verified during this session

- `node --check` passed for:
  - `server.js`
  - `config.js`
  - `setup.js`
  - `routes/api.js`
  - `public/js/app.js`
- `node setup.js` succeeded and created:
  - product `prod_UVHuLN2utwHlKH`
  - price `price_1TWHKHJciXIpdrUOpYUEZGIL` for `basic-monthly`
  - price `price_1TWHKIJciXIpdrUOeIHhLJt2` for `pro-monthly`
  - price `price_1TWHKIJciXIpdrUOGEgs5Orr` for `basic-yearly`
  - coupon `7mRqj08d` for `D1`
  - coupon `po61MsKU` for `D2`
  - coupon `X8RdcoRb` for `D3`
  - coupon `S6KoxhxI` for `D4`
- `GET /api/config` returned `can_run: true`.
- One live scenario ran successfully:
  - `A-D1-1`
  - response status was completed
  - the returned payload included all recorded steps, invoice summaries, and verdict output

## Important runtime caveat

The cleanup request for the live verification scenario was interrupted by the user.

Scenario metadata:

- scenario id: `sc_mp2qgc09_e1fd70c5`
- scenario code: `A-D1-1`
- test clock: `clock_1TWHPFJciXIpdrUOQifufk8M`
- customer: `cus_UVHz551dW6Tg3I`
- subscription: `sub_1TWHPHJciXIpdrUOJD0ah4XZ`

Because scenario state is in memory, app-level cleanup only works while the server process that created this scenario still has the record loaded.

If the same server process is still running, cleanup command:

```bash
curl -sSf -X DELETE http://127.0.0.1:3000/api/scenarios/sc_mp2qgc09_e1fd70c5
```

If the server has been restarted and the scenario record is gone, clean up those Stripe objects manually.

## Recommended resume commands

```bash
cd /Users/linashen/git/billing-discounts-logic
git status
lsof -nP -iTCP:3000 -sTCP:LISTEN
```

If nothing is listening on `3000`:

```bash
node server.js
```

If something is already listening on `3000`, inspect it before restarting:

```bash
lsof -nP -iTCP:3000 -sTCP:LISTEN
```

Useful checks:

```bash
curl -sSf http://127.0.0.1:3000/api/config
curl -sSf http://127.0.0.1:3000/health
```

Example single-scenario run:

```bash
curl -sSf -X POST http://127.0.0.1:3000/api/scenarios/run \
  -H 'Content-Type: application/json' \
  -d '{"scenario_code":"A-D1-1","initial_discount":"D1","upgrade_path":"A","discount_action":"inherit"}'
```

## Main remaining work

- Manual browser testing of the full UI
- Manual validation of run-all behavior in the browser
- Additional verification of cleanup flows after app restarts
- Product polish based on real usage
- Optional hardening of scenario persistence if you want cleanup and history to survive server restarts

## Key files to inspect next

- `AGENTS.md`
- `HANDOFF.md`
- `server.js`
- `config.js`
- `setup.js`
- `routes/api.js`
- `public/index.html`
- `public/js/app.js`
- `public/css/styles.css`
