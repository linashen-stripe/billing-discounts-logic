# Billing Discounts Logic

Developer tool for exploring how Stripe Billing discounts behave when a subscription upgrades.

## What it does

- Runs a single upgrade scenario end-to-end with Stripe Test Clocks
- Shows every major API call, invoice summary, and discount state transition
- Runs the full 32-scenario matrix sequentially and builds a comparison table
- Supports cleanup for the currently selected scenario and optional auto-cleanup during matrix runs

## Quick start

1. Create `.env` from `.env.example`
2. Install dependencies
3. Create or refresh the demo catalog
4. Start the server

```bash
npm install
npm run setup:dry-run
npm run setup
npm start
```

Open `http://127.0.0.1:3000`.

## Notes

- `setup.js` is idempotent and writes a versioned `catalog.json`
- The app loads catalog IDs from `catalog.json` first, then falls back to a live Stripe fetch
- Scenario records are persisted to `scenario-store.json`, so cleanup and history endpoints still work after a server restart
- Scenario definitions live in `scenarios/`; add Bob-generated JSON scenarios under `scenarios/bob/`
- Service-period coupons use the preview API shape and require Stripe API version `2026-03-25.preview`
- After pulling a coupon-schema change, rerun `npm run setup` so the preview-versioned coupons are created and `catalog.json` is refreshed
