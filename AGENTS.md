# AGENTS.md — Billing Discounts Logic Demo

This is the master context file for AI coding agents (Claude Code / Codex) working on this project.
Read this file in full before making any changes.

---

## Project Overview

**What we're building:** A developer testing tool that demonstrates how Stripe Billing handles
discounts during subscription upgrades — specifically what happens to an active discount when you
upgrade a subscription, and how to explicitly control whether the discount continues, stops, or
is replaced.

**Who it's for:** Stripe SAs and developers evaluating Billing upgrade flows who need to understand
discount continuity behaviour before implementing it in production.

**Core question answered:** When a customer on a discounted plan upgrades, does the discount carry
over? Does the countdown reset? How do you explicitly keep, replace, or remove it?

**App concept:** A single-page scenario runner. The user selects an initial discount type, an upgrade
path, and a discount action on upgrade, then runs the scenario end-to-end using Stripe Test Clocks.
The app shows every API call, every invoice, and the discount state before and after the upgrade.

---

## Key Stripe Concepts

### Coupon duration types

| Type | Stripe params | How the countdown works |
|------|--------------|------------------------|
| **Duration-in-months** | `duration: 'repeating', duration_in_months: 3` | Calendar-month counter starts from the date the discount was first applied to the customer. Applies to all invoices within those 3 calendar months regardless of billing cycle resets. |
| **Service-period (preview)** | `duration: 'service_period', service_period: { interval, interval_count, iterations }` | The coupon itself defines the cadence. Example: `interval: 'month', interval_count: 1, iterations: { count: 3, type: 'count' }` means 3 one-month service periods. Do not translate this to `duration_in_months`, raw invoice counts, or "1 yearly invoice = 1 SPC cycle". Inspect actual invoice/discount output to see how Stripe applies it. |

> **Important**: Preview service-period coupons require Stripe API version
> `2026-03-25.preview`. This app pins that version in both runtime config and `setup.js`.

### Discount behaviour during subscription updates

When calling `stripe.subscriptions.update()`:

| `discounts` param | Result |
|-------------------|--------|
| Not specified (omitted) | Existing discount is **inherited** — it stays on the subscription unchanged. The countdown continues from when it was originally applied. |
| `[{ coupon: same_coupon_id }]` | Discount is **re-applied** — the countdown may reset depending on how Stripe treats re-application. |
| `[{ coupon: new_coupon_id }]` | Discount is **replaced** — old discount removed, new one applied fresh. New countdown starts. |
| `[]` (empty array) | Discount is **removed** — no discount on the upgraded subscription. |

### Proration and discount interaction

- Proration credits are calculated based on the **discounted price** at the time of upgrade.
- The prorated credit and the new plan charge appear on the same upgrade invoice.
- The upcoming invoice preview (`stripe.invoices.retrieveUpcoming()`) shows the full picture before committing.

### Test Clocks

This app uses **Stripe Test Clocks** to simulate 10 days of subscription activity without waiting.
Test clocks freeze time at a point you control, so every scenario runs reproducibly.

Flow:
1. Create test clock → frozen at `now`
2. Create customer under the test clock
3. Create subscription at Day 0 (clock time)
4. Advance clock to Day 10 → first invoice paid, subscription active, discount applied
5. Run upgrade scenario
6. Show invoices, discount state, upcoming invoice

---

## Discount Catalogue (4 coupons, created by setup.js)

| ID | Name | Type | Value | Duration |
|----|------|------|-------|----------|
| `D1` | Duration-month-flat | Duration-in-months | $20 off | 3 months |
| `D2` | Duration-month-pct | Duration-in-months | 20% off | 3 months |
| `D3` | Service-period-flat | Service-period | $20 off | 3 monthly service periods |
| `D4` | Service-period-pct | Service-period | 20% off | 3 monthly service periods |

```js
// setup.js coupon creation pattern
// Stripe API version: 2026-03-25.preview
const coupons = [
  {
    name: 'Duration-month-flat',
    amount_off: 2000,          // $20 in cents
    currency: 'usd',
    duration: 'repeating',
    duration_in_months: 3,
    metadata: { demo: 'billing-discounts', coupon: 'D1' },
  },
  {
    name: 'Duration-month-pct',
    percent_off: 20,
    duration: 'repeating',
    duration_in_months: 3,
    metadata: { demo: 'billing-discounts', coupon: 'D2' },
  },
  {
    name: 'Service-period-flat',
    amount_off: 2000,
    currency: 'usd',
    duration: 'service_period',
    service_period: {
      interval: 'month',
      interval_count: 1,
      iterations: {
        count: 3,
        type: 'count',
      },
    },
    metadata: {
      demo: 'billing-discounts',
      coupon: 'D3',
      catalog_version: '2026-03-25.preview.v1',
      duration_type: 'service_period_preview',
    },
  },
  {
    name: 'Service-period-pct',
    percent_off: 20,
    duration: 'service_period',
    service_period: {
      interval: 'month',
      interval_count: 1,
      iterations: {
        count: 3,
        type: 'count',
      },
    },
    metadata: {
      demo: 'billing-discounts',
      coupon: 'D4',
      catalog_version: '2026-03-25.preview.v1',
      duration_type: 'service_period_preview',
    },
  },
];
```

---

## Price Catalogue (3 prices, created by setup.js)

| ID | Name | Amount | Interval | Metadata key |
|----|------|--------|----------|-------------|
| `P1` | Basic Monthly | $100/mo | monthly | `plan: 'basic-monthly'` |
| `P2` | Pro Monthly | $150/mo | monthly | `plan: 'pro-monthly'` |
| `P3` | Basic Yearly | $1000/yr | yearly | `plan: 'basic-yearly'` |

```js
// setup.js price creation pattern
const product = await stripe.products.create({
  name: 'Demo Subscription',
  metadata: { demo: 'billing-discounts' },
});

const prices = [
  { unit_amount: 10000, currency: 'usd', recurring: { interval: 'month' }, metadata: { plan: 'basic-monthly' } },
  { unit_amount: 15000, currency: 'usd', recurring: { interval: 'month' }, metadata: { plan: 'pro-monthly' } },
  { unit_amount: 100000, currency: 'usd', recurring: { interval: 'year' }, metadata: { plan: 'basic-yearly' } },
];
// create each price under the product
```

---

## Test Scenario Matrix

### Upgrade Path A — Basic Monthly → Pro Monthly (Day 10, no anchor reset)

At Day 10 the customer has paid their first invoice (discounted). On upgrade Stripe prorates:
credits the remaining ~20 days of Basic Monthly and charges ~20 days of Pro Monthly.

| Scenario | Initial Discount | Upgrade Action | Key observation |
|----------|-----------------|----------------|-----------------|
| A-D1-1 | D1 (dur-month $20 off) | Omit discounts | Discount inherited. Next invoice: Pro Monthly - $20. Calendar countdown continues from original apply date. |
| A-D1-2 | D1 (dur-month $20 off) | Pass same D1 | Discount re-applied. Test if countdown resets or continues. Next invoice: Pro Monthly - $20. |
| A-D1-3 | D1 (dur-month $20 off) | Replace with D3 (svc-period $20 off) | Old D1 removed, D3 applied fresh. Same dollar value, but now tracks billing cycles. Next invoice: Pro Monthly - $20 (D3 cycle 1 of 3). |
| A-D1-4 | D1 (dur-month $20 off) | Remove (`discounts: []`) | No discount post-upgrade. Next invoice: Pro Monthly full price ($150). |
| A-D2-1 | D2 (dur-month 20% off) | Omit discounts | Discount inherited. Next invoice: $150 × 80% = $120. |
| A-D2-2 | D2 (dur-month 20% off) | Pass same D2 | Discount re-applied. Compare countdown with A-D2-1. Next invoice: $120. |
| A-D2-3 | D2 (dur-month 20% off) | Replace with D4 (svc-period 20% off) | Old D2 removed, D4 applied. Same % value, now cycle-tracked. Next invoice: $120 (D4 cycle 1 of 3). |
| A-D2-4 | D2 (dur-month 20% off) | Remove | Full price. Next invoice: $150. |
| A-D3-1 | D3 (svc-period $20 off) | Omit discounts | Discount inherited. Upgrade invoice: prorated at discounted rate. Cycle counter: 1 consumed, 2 remaining. |
| A-D3-2 | D3 (svc-period $20 off) | Pass same D3 | Discount re-applied. Test if cycle counter resets to 3. Compare with A-D3-1. |
| A-D3-3 | D3 (svc-period $20 off) | Replace with D1 (dur-month $20 off) | Old D3 removed, D1 applied. Now calendar-tracked. Next invoice: Pro Monthly - $20 for up to 3 calendar months from now. |
| A-D3-4 | D3 (svc-period $20 off) | Remove | Full price post-upgrade. |
| A-D4-1 | D4 (svc-period 20% off) | Omit discounts | Discount inherited. Cycle counter continues. Next invoice: $120. |
| A-D4-2 | D4 (svc-period 20% off) | Pass same D4 | Discount re-applied. Counter reset test. Next invoice: $120. |
| A-D4-3 | D4 (svc-period 20% off) | Replace with D2 (dur-month 20% off) | Old D4 removed, D2 applied. Now calendar-tracked. Next invoice: $120. |
| A-D4-4 | D4 (svc-period 20% off) | Remove | Full price. Next invoice: $150. |

### Upgrade Path B — Basic Monthly → Basic Yearly (Day 10, reset billing anchor)

At Day 10 the customer upgrades from monthly to annual. Stripe prorates the remaining monthly period,
credits it, and starts a fresh annual billing cycle from today. Billing anchor resets.

The anchor reset is the key variable here: for duration-in-months coupons the calendar clock keeps
running. For preview service-period coupons, do NOT assume the annual plan becomes "1 SPC cycle per
year". The coupon cadence remains whatever is defined on `service_period`, and the app should show
that configured cadence separately from the observed discounted billing invoices.

| Scenario | Initial Discount | Upgrade Action | Key observation |
|----------|-----------------|----------------|-----------------|
| B-D1-1 | D1 (dur-month $20 off) | Omit discounts | Discount inherited. Annual invoice = $1000 - $20 = $980 IF within 3-month window from original apply date. After 3 months from apply date, discount expires regardless of annual renewal. |
| B-D1-2 | D1 (dur-month $20 off) | Pass same D1 | Test if passing the same coupon resets the 3-month calendar window. If yes: annual invoice = $980 for up to 3 months. |
| B-D1-3 | D1 (dur-month $20 off) | Replace with D3 (svc-period $20 off) | Old D1 removed. D3 now follows its coupon-defined monthly SPC cadence. Observe how Stripe applies that SPC after the anchor reset instead of assuming "3 yearly renewals". |
| B-D1-4 | D1 (dur-month $20 off) | Remove | Full price annual. Invoice: $1000. |
| B-D2-1 | D2 (dur-month 20% off) | Omit discounts | Discount inherited. Annual invoice = $800 IF within 3-month window. |
| B-D2-2 | D2 (dur-month 20% off) | Pass same D2 | Counter reset test. Annual invoice: $800. Compare expiry with B-D2-1. |
| B-D2-3 | D2 (dur-month 20% off) | Replace with D4 (svc-period 20% off) | Old D2 removed. D4 now follows its coupon-defined monthly SPC cadence. Inspect the upgrade and subsequent billing invoices rather than assuming "3 annual renewals". |
| B-D2-4 | D2 (dur-month 20% off) | Remove | Full price. Annual invoice: $1000. |
| B-D3-1 | D3 (svc-period $20 off) | Omit discounts | Discount inherited. The SPC cadence remains coupon-defined monthly periods; inspect the saved discount state and observed discounted billing invoices rather than translating it to "2 years remaining". |
| B-D3-2 | D3 (svc-period $20 off) | Pass same D3 | Test if Stripe creates a fresh SPC discount object. Compare the discount object/timestamps and observed discounted billing invoices with B-D3-1. |
| B-D3-3 | D3 (svc-period $20 off) | Replace with D1 (dur-month $20 off) | Old D3 removed. D1 applied with a fresh 3-month calendar clock. Annual invoice: $980 but only for 3 calendar months — so discount expires before the annual renewal. |
| B-D3-4 | D3 (svc-period $20 off) | Remove | Full price. Annual invoice: $1000. |
| B-D4-1 | D4 (svc-period 20% off) | Omit discounts | Discount inherited. The SPC cadence remains coupon-defined monthly periods; inspect actual invoice/discount output instead of assuming "2 yearly cycles left". |
| B-D4-2 | D4 (svc-period 20% off) | Pass same D4 | Test if Stripe creates a fresh SPC discount object. Compare with B-D4-1. |
| B-D4-3 | D4 (svc-period 20% off) | Replace with D2 (dur-month 20% off) | Old D4 removed. D2 applied fresh. 3-month calendar window vs annual billing cycle: discount likely expires long before next annual renewal. |
| B-D4-4 | D4 (svc-period 20% off) | Remove | Full price. Annual invoice: $1000. |

**Total scenarios: 32** (16 per upgrade path)

---

## Tech Stack

| Layer | Choice | Notes |
|-------|--------|-------|
| Runtime | Node.js v20+ | LTS |
| Framework | Express.js | Minimal, fast |
| Frontend | Vanilla HTML / CSS / JS | No React/Vue — keep it simple and AI-friendly |
| Stripe SDK | `stripe` npm package (latest) | Server-side only |
| Config | `dotenv` | `.env` file, never committed |
| Templating | Static HTML in `public/` | Single-page app |
| Dev tools | `nodemon` for hot reload | |

No database. All state lives in Stripe (test clocks, customers, subscriptions, invoices).

---

## Project Structure

```
billing-discounts-logic/
├── AGENTS.md                    ← this file (master context)
├── server.js                    ← Express app entry point
├── config.js                    ← load + export env vars
├── package.json
├── package-lock.json
├── .env                         ← secrets (NEVER commit)
├── .env.example                 ← template for .env
├── .gitignore
│
├── setup.js                     ← one-time script: creates products, prices, and coupons
├── routes/
│   └── api.js                   ← all /api/* routes (scenarios + test clock management)
│
└── public/
    ├── index.html               ← single-page scenario runner UI
    ├── css/
    │   └── styles.css           ← minimal clean styles (light theme, developer-tool feel)
    └── js/
        └── app.js               ← scenario runner logic, API calls, result rendering
```

---

## Environment Variables

```bash
# Stripe API Keys — TEST mode only
STRIPE_SECRET_KEY=sk_test_...
STRIPE_PUBLISHABLE_KEY=pk_test_...

# App
PORT=3000
```

**Never commit `.env`.** All product/price/coupon IDs are fetched at runtime via metadata — do NOT hardcode them.

---

## API Routes

### Server routes (`routes/api.js`)

| Method | Route | Description |
|--------|-------|-------------|
| GET | `/api/config` | Returns available prices and coupons (fetched from Stripe by metadata) |
| POST | `/api/scenarios/run` | Run a full test scenario end-to-end |
| GET | `/api/scenarios/:id/invoices` | Fetch all invoices for a scenario's customer |
| GET | `/api/scenarios/:id/upcoming-invoice` | Fetch upcoming invoice for a scenario |
| DELETE | `/api/scenarios/:id` | Clean up: cancel subscription and delete test clock |

### POST `/api/scenarios/run` — request body

```json
{
  "initial_discount": "D1 | D2 | D3 | D4 | none",
  "upgrade_path": "A | B",
  "discount_action": "inherit | same | replace | remove",
  "replace_with": "D1 | D2 | D3 | D4"   // only required when discount_action = "replace"
}
```

### POST `/api/scenarios/run` — response structure

```json
{
  "scenario_id": "sc_abc123",
  "test_clock_id": "clock_...",
  "customer_id": "cus_...",
  "steps": [
    {
      "step": 1,
      "label": "Create subscription (Day 0)",
      "api_call": "stripe.subscriptions.create({ ... })",
      "subscription_id": "sub_...",
      "discount_state": { "coupon": "D1", "start": 1234567890, "end": null }
    },
    {
      "step": 2,
      "label": "Advance clock to Day 10",
      "api_call": "stripe.testHelpers.testClocks.advance({ ... })",
      "invoice_id": "in_...",
      "invoice_amount": 8000,
      "discount_applied": 2000
    },
    {
      "step": 3,
      "label": "Upgrade subscription",
      "api_call": "stripe.subscriptions.update({ ... })",
      "upgrade_invoice_id": "in_...",
      "proration_credit": -6774,
      "new_plan_charge": 10161,
      "discount_applied": 2000,
      "discount_state_after": { "coupon": "D1", "remaining_months": 2 }
    },
    {
      "step": 4,
      "label": "Upcoming invoice (next billing cycle)",
      "api_call": "stripe.invoices.retrieveUpcoming({ ... })",
      "upcoming_amount": 13000,
      "discount_applied": 2000,
      "discount_state": { "coupon": "D1", "remaining_months": 1 }
    }
  ],
  "summary": {
    "initial_plan": "Basic Monthly ($100/mo)",
    "upgraded_plan": "Pro Monthly ($150/mo)",
    "initial_discount": "D1 — $20 off for 3 calendar months",
    "discount_action": "inherit",
    "discount_after_upgrade": "D1 — $20 off, 2 months remaining",
    "upgrade_invoice_total": 3387,
    "next_invoice_total": 13000,
    "verdict": "Discount inherited and continues. Calendar countdown not reset."
  }
}
```

---

## Scenario Runner — Step-by-Step Logic

Implement `runScenario()` in `routes/api.js` following this exact sequence:

### Step 1 — Create test clock

```js
const clock = await stripe.testHelpers.testClocks.create({
  frozen_time: Math.floor(Date.now() / 1000),
  name: `Discount test — ${scenarioId}`,
});
```

### Step 2 — Create customer under clock

```js
const customer = await stripe.customers.create({
  email: `test-${scenarioId}@example.com`,
  test_clock: clock.id,
  metadata: { demo: 'billing-discounts', scenario: scenarioId },
});
```

### Step 3 — Attach a test payment method

```js
const paymentMethod = await stripe.paymentMethods.create({
  type: 'card',
  card: { token: 'tok_visa' },   // Stripe test token — always succeeds
});
await stripe.paymentMethods.attach(paymentMethod.id, { customer: customer.id });
await stripe.customers.update(customer.id, {
  invoice_settings: { default_payment_method: paymentMethod.id },
});
```

### Step 4 — Create subscription at Day 0 with initial discount

```js
const subParams = {
  customer: customer.id,
  items: [{ price: basicMonthlyPriceId }],
  default_settings: { collection_method: 'charge_automatically' },
};

if (initial_discount !== 'none') {
  subParams.discounts = [{ coupon: getCouponId(initial_discount) }];
}

const subscription = await stripe.subscriptions.create(subParams);
```

### Step 5 — Advance clock to Day 10

```js
const day10 = clock.frozen_time + (10 * 24 * 60 * 60);
await stripe.testHelpers.testClocks.advance(clock.id, { frozen_time: day10 });

// Poll until clock reaches Day 10 (testClocks.advance is async)
await waitForClock(clock.id, day10);

// Fetch the invoice paid at subscription creation
const invoices = await stripe.invoices.list({ customer: customer.id, limit: 5 });
const day0Invoice = invoices.data.find(inv => inv.status === 'paid');
```

### Step 6 — Build the upgrade params

```js
function buildUpgradeParams(upgradeParams, discountAction, replaceWith, sameCouponId) {
  switch (discountAction) {
    case 'inherit':
      // Do NOT include discounts key — Stripe inherits automatically
      break;
    case 'same':
      upgradeParams.discounts = [{ coupon: sameCouponId }];
      break;
    case 'replace':
      upgradeParams.discounts = [{ coupon: getCouponId(replaceWith) }];
      break;
    case 'remove':
      upgradeParams.discounts = [];
      break;
  }
}
```

### Step 7 — Perform the upgrade

**Upgrade Path A (Basic → Pro Monthly, no anchor reset):**
```js
const upgradeParams = {
  items: [
    { id: subscription.items.data[0].id, deleted: true },
    { price: proMonthlyPriceId },
  ],
  proration_behavior: 'create_prorations',
};
buildUpgradeParams(upgradeParams, discountAction, replaceWith, originalCouponId);
const upgraded = await stripe.subscriptions.update(subscription.id, upgradeParams);
```

**Upgrade Path B (Basic Monthly → Basic Yearly, reset anchor):**
```js
const upgradeParams = {
  items: [
    { id: subscription.items.data[0].id, deleted: true },
    { price: basicYearlyPriceId },
  ],
  proration_behavior: 'create_prorations',
  billing_cycle_anchor: 'now',   // reset anchor — new annual cycle starts today
};
buildUpgradeParams(upgradeParams, discountAction, replaceWith, originalCouponId);
const upgraded = await stripe.subscriptions.update(subscription.id, upgradeParams);
```

### Step 8 — Fetch upgrade invoice and discount state

```js
// The upgrade triggers an immediate invoice
const upgradeInvoice = await stripe.invoices.list({
  subscription: subscription.id,
  limit: 3,
});
// Most recent paid invoice is the upgrade invoice

// Discount state on the upgraded subscription
const discountState = upgraded.discount;
```

### Step 9 — Fetch upcoming invoice

```js
const upcoming = await stripe.invoices.retrieveUpcoming({
  customer: customer.id,
  subscription: subscription.id,
});
```

### Step 10 — Build and return the summary

Construct the `steps[]` array and `summary` object. Include the raw Stripe API call as a string
for each step so the UI can display it as an educational code block.

---

## Frontend UI (`public/index.html` + `public/js/app.js`)

The UI is a single page with two panels:

### Left panel — Scenario Configurator

```
┌─────────────────────────────────────┐
│  Step 1: Initial Discount           │
│  ○ None  ○ D1  ○ D2  ○ D3  ○ D4   │
│                                     │
│  Step 2: Upgrade Path               │
│  ○ A: Basic Monthly → Pro Monthly   │
│  ○ B: Basic Monthly → Basic Yearly  │
│      (with billing anchor reset)    │
│                                     │
│  Step 3: Discount Action on Upgrade │
│  ○ Inherit (omit discounts)         │
│  ○ Keep same discount               │
│  ○ Replace with: [D1▾]              │
│  ○ Remove discounts                 │
│                                     │
│  [▶ Run Scenario]                   │
│  [🗑 Clean Up]                       │
└─────────────────────────────────────┘
```

### Right panel — Results

Renders as a vertical timeline of steps. Each step shows:
1. **Label** — "Create subscription (Day 0)"
2. **API call** — code block with the exact `stripe.*` call used
3. **Result summary** — key fields: invoice amount, discount applied, discount state
4. **Raw response toggle** — collapsible JSON block

Bottom of results: **Summary card**

```
┌─────────────────────────────────────┐
│  Scenario: A-D1-1                   │
│  Basic Monthly ($100) → Pro Monthly │
│  Discount: D1 ($20 off, 3 months)   │
│  Action: Inherit                    │
│  ─────────────────────────────────  │
│  Upgrade invoice: $33.87            │
│  Discount on upgrade: $6.45 (pro-   │
│    rated 20 days of $20/mo)         │
│  Next invoice: $130.00              │
│  Discount remaining: 2 months       │
│  ─────────────────────────────────  │
│  ✅ Verdict: Discount inherited.    │
│  Calendar countdown continues from  │
│  original apply date. Not reset.    │
└─────────────────────────────────────┘
```

### UX rules

- Show a loading spinner while the scenario runs (test clock advance takes 3–5 seconds)
- Disable the Run button while running
- Show each step result as it completes (stream via polling or SSE)
- The Clean Up button deletes the test clock and all associated customers/subscriptions
- Keep the UI minimal and functional — developer tool, not a polished demo

---

## Test Clock Polling Helper

`stripe.testHelpers.testClocks.advance()` is asynchronous. Poll until the clock reaches the
target time before proceeding to the next step:

```js
async function waitForClock(clockId, targetTime, maxWaitMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    const clock = await stripe.testHelpers.testClocks.retrieve(clockId);
    if (clock.status === 'ready' && clock.frozen_time >= targetTime) return clock;
    if (clock.status === 'invalid') throw new Error('Test clock invalidated');
    await new Promise(r => setTimeout(r, 1000));
  }
  throw new Error('Test clock advance timed out');
}
```

---

## Coding Standards

- **ES6+ always**: arrow functions, const/let, destructuring, async/await
- **No callbacks**: use Promises and async/await throughout
- **Console logging style**:
  ```js
  console.log('🚀 Running scenario:', scenarioId);
  console.log('✅ Subscription created:', subscription.id);
  console.log('⏰ Advancing clock to Day 10...');
  console.log('✅ Clock at Day 10:', clock.frozen_time);
  console.error('❌ Scenario failed:', error.message);
  ```
- **Error handling**: wrap all route handlers in try/catch, return `{ error: message }` JSON on failure
- **Never hardcode IDs**: all price/coupon IDs fetched at runtime via metadata from Stripe
- **Stripe API version**: pin to `2024-06-20` or latest stable
- **Clean up on error**: if a scenario fails mid-run, attempt to delete the test clock to avoid
  accumulating stale clocks in the test account

---

## setup.js — Run Once Per Stripe Account

Creates all required products, prices, and coupons in the connected test account. All objects
are tagged with `metadata.demo: 'billing-discounts'` for runtime discovery.

Run:
```bash
node setup.js
```

Expected output:
```
✅ Product created: prod_...
✅ Price P1 (Basic Monthly $100): price_...
✅ Price P2 (Pro Monthly $150): price_...
✅ Price P3 (Basic Yearly $1000): price_...
✅ Coupon D1 (Duration-month $20 off 3mo): D1_...
✅ Coupon D2 (Duration-month 20% off 3mo): D2_...
✅ Coupon D3 (Service-period $20 off 3 cycles): D3_...
✅ Coupon D4 (Service-period 20% off 3 cycles): D4_...
Setup complete. Run: npm start
```

---

## Runtime Catalog Fetching

The app fetches prices and coupons from Stripe at startup and caches them. Never hardcode IDs.

```js
// In server.js or a catalog.js helper
let catalog = null;

async function getCatalog() {
  if (catalog) return catalog;

  const [priceList, couponList] = await Promise.all([
    stripe.prices.list({ active: true, expand: ['data.product'], limit: 100 }),
    stripe.coupons.list({ limit: 100 }),
  ]);

  const prices = priceList.data.filter(p => p.metadata.demo === 'billing-discounts');
  const coupons = couponList.data.filter(c => c.metadata.demo === 'billing-discounts');

  catalog = {
    prices: Object.fromEntries(prices.map(p => [p.metadata.plan, p.id])),
    // { 'basic-monthly': 'price_...', 'pro-monthly': 'price_...', 'basic-yearly': 'price_...' }
    coupons: Object.fromEntries(coupons.map(c => [c.metadata.coupon, c.id])),
    // { 'D1': 'D1_...', 'D2': 'D2_...', 'D3': 'D3_...', 'D4': 'D4_...' }
  };
  return catalog;
}
```

---

## Context Refresh Guidelines

When starting a new session with this codebase:

1. **Always re-read this file first** (`AGENTS.md`)
2. Read `server.js` to understand current routes
3. Read `routes/api.js` to understand implemented scenarios
4. Run `node setup.js --dry-run` (or check Stripe Dashboard) to confirm catalog exists
5. Run `npm start` and confirm the app starts before making changes

Avoid long sessions without refreshing context. If responses become inconsistent, start a fresh
session and re-read this file.

---

## Reference Links

| Resource | URL |
|----------|-----|
| Stripe Subscriptions — Update | https://docs.corp.stripe.com/api/subscriptions/update |
| Stripe Coupons — Create | https://docs.corp.stripe.com/api/coupons/create |
| Stripe Discounts | https://docs.corp.stripe.com/billing/subscriptions/discounts |
| Stripe Test Clocks | https://docs.corp.stripe.com/billing/testing/test-clocks |
| Proration behaviour | https://docs.corp.stripe.com/billing/subscriptions/prorations |
| Retrieve upcoming invoice | https://docs.corp.stripe.com/api/invoices/upcoming |
| Subscription upgrade guide | https://docs.corp.stripe.com/billing/subscriptions/upgrade-downgrade |
| Stripe Node.js SDK | https://github.com/stripe/stripe-node |

---

## setup.js — Idempotent (Safe to Re-Run)

`setup.js` uses a **fetch-first / upsert pattern** — it checks for existing objects by metadata
before creating. Running it multiple times is safe; it skips anything already in your Stripe account.

```js
// Upsert helpers in setup.js
async function upsertProduct(name, meta) {
  const existing = await stripe.products.search({ query: `metadata['demo']:'billing-discounts'`, limit: 10 });
  const found = existing.data.find(p => p.metadata.product === meta.product);
  if (found) { console.log(`↩  Product already exists: ${found.id}`); return found; }
  return await stripe.products.create({ name, metadata: { demo: 'billing-discounts', ...meta } });
}

async function upsertPrice(productId, params) {
  const existing = await stripe.prices.list({ product: productId, active: true, limit: 20 });
  const found = existing.data.find(p => p.metadata.plan === params.metadata.plan);
  if (found) { console.log(`↩  Price ${params.metadata.plan} already exists: ${found.id}`); return found; }
  return await stripe.prices.create({ product: productId, ...params });
}

async function upsertCoupon(params) {
  const existing = await stripe.coupons.list({ limit: 100 });
  const found = existing.data.find(c => c.metadata?.coupon === params.metadata.coupon);
  if (found) { console.log(`↩  Coupon ${params.metadata.coupon} already exists: ${found.id}`); return found; }
  return await stripe.coupons.create(params);
}
```

After all objects are resolved (created or found), `setup.js` writes `catalog.json`:

```json
{
  "prices": {
    "basic-monthly": "price_xxx",
    "pro-monthly":   "price_yyy",
    "basic-yearly":  "price_zzz"
  },
  "coupons": {
    "D1": "coupon_aaa",
    "D2": "coupon_bbb",
    "D3": "coupon_ccc",
    "D4": "coupon_ddd"
  }
}
```

Add `catalog.json` to `.gitignore`. The app loads from this file on startup (fast), falling back to
a live Stripe API fetch only if the file is missing.

---

## Run All Scenarios — Summary Table

The app has two modes:

### Mode 1 — Single Scenario Runner (default view)
Configure one scenario, run it, inspect step-by-step results with API calls and invoices.

### Mode 2 — Run All (summary table view)
A **"Run All 32 Scenarios"** button runs every scenario sequentially (not parallel — test clocks
must not overlap) and populates a live summary table row by row as results come in.

### Summary table columns

| Scenario | Path | Initial Discount | Action | Upgrade Invoice | Discount on Invoice | Next Invoice | Discount Carried? |
|----------|------|-----------------|--------|----------------|--------------------|--------------|--------------------|
| A-D1-1 | M→M | D1 $20/mo | Inherit | $33.87 | $6.45 (prorated) | $130.00 | ✅ Carried (2mo left) |
| A-D1-2 | M→M | D1 $20/mo | Same | $33.87 | $6.45 | $130.00 | ⚠️ Reset → 3mo |
| A-D1-3 | M→M | D1 $20/mo | Replace→D3 | $33.87 | $6.45 | $130.00 | 🔄 Replaced with D3 |
| A-D1-4 | M→M | D1 $20/mo | Remove | $40.32 | $0 | $150.00 | ❌ Removed |
| ... | | | | | | | |

**Colour coding for "Discount Carried?" column:**
- ✅ Green — discount inherited, counter NOT reset
- ⚠️ Yellow — discount kept but counter reset to full duration
- 🔄 Blue — discount replaced with a different one
- ❌ Red — no discount post-upgrade

**Export**: Add a "Copy as CSV" button on the summary table for easy pasting into docs/slides.

### Summary table UX pattern

```js
// In app.js — run all scenarios sequentially
async function runAllScenarios() {
  const scenarios = generateAllScenarioCombinations(); // returns array of 32 config objects
  for (const config of scenarios) {
    updateTableRow(config.id, 'running', null);
    try {
      const result = await runScenario(config);
      updateTableRow(config.id, 'done', result);
    } catch (err) {
      updateTableRow(config.id, 'error', { error: err.message });
    }
    await delay(500); // brief pause between scenarios to avoid rate limits
  }
}
```

---

## Known Pitfalls and Integration Guidance

These are the non-obvious behaviours that trip up implementations. The app results should
**confirm or challenge** each of these — treat them as hypotheses to verify, not facts.

### Pitfall 1 — Re-applying the same coupon resets the countdown

Passing `discounts: [{ coupon: same_id }]` on `subscriptions.update` is NOT equivalent to omitting
`discounts`. Stripe treats it as a fresh application — the countdown resets to the full duration.

**Rule:** If you want the discount to continue with its remaining duration intact, **omit the
`discounts` key entirely** during the upgrade. Only pass it explicitly if you intend to reset or
replace.

**Scenario to watch:** Compare A-D1-1 (inherit) vs A-D1-2 (same): the next invoice amounts should
be equal, but the remaining months on the discount should differ (2 vs 3).

---

### Pitfall 2 — Duration-in-months + annual upgrade = discount likely expires before next renewal

A 3-month calendar coupon applied on Day 0 (e.g. Jan 1) expires on Apr 1, regardless of what
happens to the subscription. If the customer upgrades to an annual plan on Feb 1 (Day 31), the
discount is active for the upgrade invoice but will expire Apr 1 — two months before the next
annual renewal on Feb 1 next year.

**Impact:** The customer effectively gets the discount on only ONE annual invoice (the upgrade
invoice), not the full 3 months of stated benefit.

**Decision point:** If the intent is "coupon-defined recurring discount periods" rather than a fixed
calendar window, a **service-period coupon** (D3/D4) is the right choice for customers who may
switch billing intervals. Its cadence comes from the coupon's `service_period` object, not from
`duration_in_months` and not from a raw invoice counter.

**Scenario to watch:** B-D1-1 vs B-D3-1. The upcoming invoice for B-D1-1 (annual renewal in ~1
year) should show $0 discount (expired). For B-D3-1, inspect the saved discount object and observed
discounted billing invoices rather than assuming a specific "cycles remaining" count.

---

### Pitfall 3 — Prorated credits are calculated on the discounted price

When a customer upgrades mid-cycle, the proration credit is based on what they actually paid, not
the list price. If they paid $80 (D1 applied: $100 - $20) and upgrade at Day 10 of 31 days:

```
Credit  = (21/31) × $80 = $54.19   ← not $64.52 (which would be 21/31 × $100)
Charge  = (21/31) × $150 = $101.61  ← new plan prorated
Net     = $101.61 - $54.19 = $47.42 upgrade invoice
```

Compare with no-discount upgrade:
```
Credit  = (21/31) × $100 = $67.74
Charge  = (21/31) × $150 = $101.61
Net     = $101.61 - $67.74 = $33.87
```

The discounted customer pays **more** on the upgrade invoice than the non-discounted customer
because their credit is smaller. This is mathematically correct but often surprises merchants.

---

### Pitfall 4 — Path B requires `billing_cycle_anchor: 'now'`

Without resetting the anchor, upgrading from monthly to annual keeps the original monthly anchor.
Stripe creates the annual subscription but the next invoice fires ~20 days later (at the original
monthly anchor date), not in 12 months. This almost certainly not the intended behaviour.

**Always pass `billing_cycle_anchor: 'now'` when switching billing intervals.** This starts a
fresh annual cycle from the upgrade date.

---

### Pitfall 5 — Do not model preview SPC as "invoice count left"

When a subscription with a preview service-period coupon (D3/D4) is upgraded, an upgrade invoice is
generated immediately. It is tempting to turn the SPC into "N invoices left" or "annual plan = 1
cycle", but that is the wrong abstraction for this demo.

**Correct mental model:** the coupon defines the SPC cadence. The app should show:
- the configured `service_period` cadence from the coupon
- whether Stripe returned the same or a fresh discount object after upgrade
- the observed discounted billing invoices, only as evidence while inspecting behavior

The app result for A-D3-1 and B-D3-1 should be used to inspect how Stripe handled the upgrade. Do
not present "remaining invoices" as authoritative SPC state unless Stripe exposes that directly.

---

### Pitfall 6 — Flat-amount coupons on annual plans apply per-invoice, not per-month

A $20/month flat coupon applied to a $1000/year plan deducts $20 from the annual invoice, not
$240 ($20 × 12). If the intent was to give the equivalent of $20/month off on the annual plan,
use a percentage coupon or create a separate coupon with `amount_off: 24000` (=$240 in cents).

**Scenario to watch:** B-D1-1 — the annual upgrade invoice should show $20 off (not $240), making
the effective benefit much smaller than on the monthly plan.

---

### Integration guidance summary

| Requirement | Recommended approach |
|-------------|---------------------|
| Discount continues through upgrade at same value | Omit `discounts` on `subscriptions.update` |
| Discount continues but restart the clock | Pass `discounts: [{ coupon: same_id }]` explicitly |
| Swap discount type (e.g. calendar→cycle) | Pass `discounts: [{ coupon: new_id }]` |
| Remove discount on upgrade | Pass `discounts: []` |
| Discount should survive billing interval change with coupon-defined cadence | Use preview service-period coupons with explicit `service_period` settings |
| Give equivalent monthly benefit on annual plan | Use `percent_off` coupon, or create annual-specific flat amount |
| Preview upgrade invoice before committing | Use `stripe.invoices.retrieveUpcoming()` with `subscription_items` |

---

## What To Build First (Phase 1)

Get a working skeleton before implementing all 32 scenarios:

1. `package.json` — dependencies: `express`, `stripe`, `dotenv`, `nodemon` (dev)
2. `setup.js` — idempotent upsert of products, prices, coupons; writes `catalog.json`
3. `server.js` — Express app, static files from `public/`, routes mounted
4. `config.js` — export env vars; load `catalog.json` if present
5. `.env.example` — list all required vars
6. `routes/api.js` — `/api/config` (catalog), `/api/scenarios/run` for scenario A-D1-1 only
7. `public/index.html` — two-mode UI: single runner + summary table (table hidden until "Run All")
8. `public/js/app.js` — fetch `/api/config` on load, render form, call `/api/scenarios/run`

Get A-D1-1 (Basic→Pro, D1 coupon, inherit) running end-to-end first. Then layer in the other
discount actions (A-D1-2, A-D1-3, A-D1-4) before moving to other discount types. Add Upgrade Path B
after Path A is fully working.

Once all 32 scenarios run correctly, wire up "Run All" and the summary table.
