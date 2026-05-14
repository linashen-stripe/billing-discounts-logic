# Billing Discounts Logic

Developer tool for exploring how Stripe Billing discounts behave when a subscription upgrades.

## Local And Vercel

This repo now supports both:

- local development with `npm start`
- deployment as a Vercel project from the same repo

You do not need a separate “Vercel repo”. The normal setup is:

1. Keep this repo as your source of truth.
2. Create a new Vercel project that points at this repo.
3. Keep iterating locally on `localhost`.
4. Push changes to deploy them on Vercel.

## Quick Start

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

## Runtime Modes

The UI now supports three runtime targets:

- `Default Demo Account`: Uses the server-side `STRIPE_SECRET_KEY` and the demo catalog in `catalog.json`.
- `Bring Your Own Key`: A user can paste their own Stripe test secret key. The app can then:
  - inspect that account
  - verify whether preview service-period coupons can be created
  - run the idempotent demo catalog setup inside that account
- `Bundled Samples`: Loads built-in sample scenario summaries without making live Stripe calls.

Important behavior:

- Custom keys are sent per request over HTTPS and are not persisted on the server.
- Live scenario results are cached in the browser, scoped to the active runtime/account.
- Bundled sample summaries are checked into the repo at `public/data/bundled-scenarios.json`.

## Vercel Deployment

The Vercel-specific pieces are:

- `api/[...path].js`: serverless entrypoint for `/api/*`
- `vercel.json`: function config with a higher max duration for scenario runs
- `app.js`: shared Express app used by both Vercel and local `server.js`

### Recommended Vercel setup

1. Create a new Vercel project from this repo.
2. Set environment variables in Vercel:

```bash
STRIPE_SECRET_KEY=sk_test_...
STRIPE_PUBLISHABLE_KEY=pk_test_...
```

3. Deploy.

The static frontend is served from `public/`, and the API runs through the catch-all Vercel function.

## Notes

- `setup.js` is still idempotent and now reuses the same catalog helper logic as the runtime setup flow.
- `scenario-store.json` is no longer required by the deployed app runtime.
- Browser-side cache replaces the old server-side persisted scenario store for reload convenience.
- A live localhost verification was run against the refactored API after these changes.
