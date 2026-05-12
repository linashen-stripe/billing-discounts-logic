const fs = require('fs');
const path = require('path');
require('dotenv').config();

const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || null;
const STRIPE_PUBLISHABLE_KEY = process.env.STRIPE_PUBLISHABLE_KEY || null;
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';

const DEMO_TAG = 'billing-discounts';
const CATALOG_PATH = path.join(__dirname, 'catalog.json');
const REQUIRED_PRICE_KEYS = ['basic-monthly', 'pro-monthly', 'basic-yearly'];
const REQUIRED_COUPON_KEYS = ['D1', 'D2', 'D3', 'D4'];

let stripe = null;
if (STRIPE_SECRET_KEY) {
  const Stripe = require('stripe');
  stripe = new Stripe(STRIPE_SECRET_KEY, { apiVersion: '2024-06-20' });
}

let catalogCache = null;

const deepClone = (value) => JSON.parse(JSON.stringify(value));

const isCatalogComplete = (catalog) => {
  if (!catalog || typeof catalog !== 'object') return false;

  const priceKeys = Object.keys(catalog.prices || {});
  const couponKeys = Object.keys(catalog.coupons || {});

  return (
    REQUIRED_PRICE_KEYS.every((key) => priceKeys.includes(key)) &&
    REQUIRED_COUPON_KEYS.every((key) => couponKeys.includes(key))
  );
};

const persistCatalog = (catalog) => {
  fs.writeFileSync(CATALOG_PATH, JSON.stringify(catalog, null, 2));
};

const loadCatalogFromFile = () => {
  if (!fs.existsSync(CATALOG_PATH)) return null;

  const raw = fs.readFileSync(CATALOG_PATH, 'utf8');
  return JSON.parse(raw);
};

const buildCatalogFromStripe = async () => {
  if (!stripe) {
    throw new Error('No catalog.json and STRIPE_SECRET_KEY not set');
  }

  const [priceList, couponList] = await Promise.all([
    stripe.prices.list({ active: true, expand: ['data.product'], limit: 100 }),
    stripe.coupons.list({ limit: 100 }),
  ]);

  const prices = priceList.data.filter((price) => {
    const product =
      typeof price.product === 'string' ? null : price.product;

    return (
      price.metadata?.demo === DEMO_TAG &&
      product?.metadata?.demo === DEMO_TAG
    );
  });

  const coupons = couponList.data.filter(
    (coupon) => coupon.metadata?.demo === DEMO_TAG
  );

  const catalog = {
    prices: Object.fromEntries(
      prices.map((price) => [price.metadata.plan, price.id])
    ),
    coupons: Object.fromEntries(
      coupons.map((coupon) => [coupon.metadata.coupon, coupon.id])
    ),
  };

  persistCatalog(catalog);
  return catalog;
};

const getCatalog = async ({ forceRefresh = false } = {}) => {
  if (!forceRefresh && catalogCache) {
    return deepClone(catalogCache);
  }

  if (!forceRefresh) {
    const fromFile = loadCatalogFromFile();
    if (isCatalogComplete(fromFile)) {
      catalogCache = fromFile;
      return deepClone(catalogCache);
    }
  }

  catalogCache = await buildCatalogFromStripe();
  return deepClone(catalogCache);
};

const invalidateCatalog = () => {
  catalogCache = null;
};

module.exports = {
  CATALOG_PATH,
  DEMO_TAG,
  HOST,
  PORT,
  STRIPE_PUBLISHABLE_KEY,
  STRIPE_SECRET_KEY,
  getCatalog,
  invalidateCatalog,
  stripe,
};
