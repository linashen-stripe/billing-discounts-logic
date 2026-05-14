require('dotenv').config();

const { buildStripeClient } = require('./config');
const {
  CATALOG_PATH,
  COUPON_SETUP_DEFS,
  DEMO_TAG,
  PRICE_SETUP_DEFS,
  PRODUCT_KEY,
  STRIPE_API_VERSION,
  ensureDemoCatalog,
} = require('./lib/demo-catalog');

const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || null;
const dryRun = process.argv.includes('--dry-run');

const run = async () => {
  if (dryRun) {
    console.log('Dry run: would upsert products, prices, and coupons for demo.');
    console.log('Stripe API version:', STRIPE_API_VERSION);
    console.log(
      `Expected product metadata: demo=${DEMO_TAG}, product=${PRODUCT_KEY}`
    );
    console.log(
      'Expected prices:',
      PRICE_SETUP_DEFS.map((price) => price.params.metadata.plan).join(', ')
    );
    console.log(
      'Expected coupons:',
      COUPON_SETUP_DEFS.map((coupon) => coupon.params.metadata.coupon).join(', ')
    );
    return;
  }

  if (!STRIPE_SECRET_KEY) {
    console.error('Please set STRIPE_SECRET_KEY in your environment to run setup.js');
    process.exit(1);
  }

  const stripe = buildStripeClient(STRIPE_SECRET_KEY);
  const result = await ensureDemoCatalog(stripe, { persistPath: CATALOG_PATH });

  result.actions.forEach((action) => {
    const prefix = action.action === 'created' ? '✅' : '↩';
    console.log(
      `${prefix} ${action.resource} ${action.key} ${action.action === 'created' ? 'created' : 'already exists'}: ${action.id}`
    );
  });

  console.log(`✅ Catalog written: ${CATALOG_PATH}`);
  console.log('Setup complete. Run: npm start');
};

run().catch((error) => {
  console.error('Setup failed:', error.message);
  process.exit(1);
});
