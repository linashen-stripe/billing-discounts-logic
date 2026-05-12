const fs = require('fs');
const path = require('path');
require('dotenv').config();

const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || null;
const dryRun = process.argv.includes('--dry-run');

const CATALOG_PATH = path.join(__dirname, 'catalog.json');
const DEMO_TAG = 'billing-discounts';
const PRODUCT_KEY = 'demo-subscription';

const PRICE_DEFS = [
  {
    key: 'basic-monthly',
    label: 'Price P1 (Basic Monthly $100)',
    params: {
      unit_amount: 10000,
      currency: 'usd',
      recurring: { interval: 'month' },
      metadata: { demo: DEMO_TAG, plan: 'basic-monthly' },
    },
  },
  {
    key: 'pro-monthly',
    label: 'Price P2 (Pro Monthly $150)',
    params: {
      unit_amount: 15000,
      currency: 'usd',
      recurring: { interval: 'month' },
      metadata: { demo: DEMO_TAG, plan: 'pro-monthly' },
    },
  },
  {
    key: 'basic-yearly',
    label: 'Price P3 (Basic Yearly $1000)',
    params: {
      unit_amount: 100000,
      currency: 'usd',
      recurring: { interval: 'year' },
      metadata: { demo: DEMO_TAG, plan: 'basic-yearly' },
    },
  },
];

const COUPON_DEFS = [
  {
    key: 'D1',
    label: 'Coupon D1 (Duration-month $20 off 3mo)',
    params: {
      name: 'Duration-month-flat',
      amount_off: 2000,
      currency: 'usd',
      duration: 'repeating',
      duration_in_months: 3,
      metadata: { demo: DEMO_TAG, coupon: 'D1' },
    },
  },
  {
    key: 'D2',
    label: 'Coupon D2 (Duration-month 20% off 3mo)',
    params: {
      name: 'Duration-month-pct',
      percent_off: 20,
      duration: 'repeating',
      duration_in_months: 3,
      metadata: { demo: DEMO_TAG, coupon: 'D2' },
    },
  },
  {
    key: 'D3',
    label: 'Coupon D3 (Service-period $20 off 3 cycles)',
    params: {
      name: 'Service-period-flat',
      amount_off: 2000,
      currency: 'usd',
      duration: 'repeating',
      duration_in_months: 3,
      metadata: {
        demo: DEMO_TAG,
        coupon: 'D3',
        duration_type: 'service_period',
      },
    },
  },
  {
    key: 'D4',
    label: 'Coupon D4 (Service-period 20% off 3 cycles)',
    params: {
      name: 'Service-period-pct',
      percent_off: 20,
      duration: 'repeating',
      duration_in_months: 3,
      metadata: {
        demo: DEMO_TAG,
        coupon: 'D4',
        duration_type: 'service_period',
      },
    },
  },
];

const writeCatalog = (catalog) => {
  fs.writeFileSync(CATALOG_PATH, JSON.stringify(catalog, null, 2));
};

const run = async () => {
  if (dryRun) {
    console.log('Dry run: would upsert products, prices, and coupons for demo.');
    console.log('Expected product metadata: demo=billing-discounts, product=demo-subscription');
    console.log(
      'Expected prices:',
      PRICE_DEFS.map((price) => price.params.metadata.plan).join(', ')
    );
    console.log(
      'Expected coupons:',
      COUPON_DEFS.map((coupon) => coupon.params.metadata.coupon).join(', ')
    );
    return;
  }

  if (!STRIPE_SECRET_KEY) {
    console.error('Please set STRIPE_SECRET_KEY in your environment to run setup.js');
    process.exit(1);
  }

  const Stripe = require('stripe');
  const stripe = new Stripe(STRIPE_SECRET_KEY, { apiVersion: '2024-06-20' });

  const products = await stripe.products.list({ active: true, limit: 100 });
  const existingProduct = products.data.find(
    (product) =>
      product.metadata?.demo === DEMO_TAG &&
      product.metadata?.product === PRODUCT_KEY
  );

  const product =
    existingProduct ||
    (await stripe.products.create({
      name: 'Demo Subscription',
      metadata: { demo: DEMO_TAG, product: PRODUCT_KEY },
    }));

  console.log(
    `${existingProduct ? '↩' : '✅'} Product ${existingProduct ? 'already exists' : 'created'}: ${product.id}`
  );

  const existingPrices = await stripe.prices.list({
    product: product.id,
    active: true,
    limit: 100,
  });
  const existingCoupons = await stripe.coupons.list({ limit: 100 });

  const catalog = {
    prices: {},
    coupons: {},
  };

  for (const priceDef of PRICE_DEFS) {
    const found = existingPrices.data.find(
      (price) => price.metadata?.plan === priceDef.key
    );

    const price =
      found ||
      (await stripe.prices.create({
        product: product.id,
        ...priceDef.params,
      }));

    console.log(`${found ? '↩' : '✅'} ${priceDef.label}: ${price.id}`);
    catalog.prices[priceDef.key] = price.id;
  }

  for (const couponDef of COUPON_DEFS) {
    const found = existingCoupons.data.find(
      (coupon) => coupon.metadata?.coupon === couponDef.key
    );

    const coupon = found || (await stripe.coupons.create(couponDef.params));

    console.log(`${found ? '↩' : '✅'} ${couponDef.label}: ${coupon.id}`);
    catalog.coupons[couponDef.key] = coupon.id;
  }

  writeCatalog(catalog);
  console.log(`✅ Catalog written: ${CATALOG_PATH}`);
  console.log('Setup complete. Run: npm start');
};

run().catch((error) => {
  console.error('Setup failed:', error.message);
  process.exit(1);
});
