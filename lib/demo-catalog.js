const fs = require('fs');
const path = require('path');
const { COUPON_DEFS, COUPON_KEYS, PRICE_DEFS, PRICE_KEYS } = require('../scenarios');

const DEMO_TAG = 'billing-discounts';
const PRODUCT_KEY = 'demo-subscription';
const PRODUCT_NAME = 'Demo Subscription';
const STRIPE_API_VERSION = '2026-03-25.preview';
const CATALOG_SCHEMA_VERSION = '2026-03-25.preview.v1';
const CATALOG_PATH = path.join(__dirname, '..', 'catalog.json');

const deepClone = (value) => JSON.parse(JSON.stringify(value));

const PRICE_SETUP_DEFS = [
  {
    key: 'basic-monthly',
    params: {
      unit_amount: 10000,
      currency: 'usd',
      recurring: { interval: 'month' },
      metadata: { demo: DEMO_TAG, plan: 'basic-monthly' },
    },
  },
  {
    key: 'pro-monthly',
    params: {
      unit_amount: 15000,
      currency: 'usd',
      recurring: { interval: 'month' },
      metadata: { demo: DEMO_TAG, plan: 'pro-monthly' },
    },
  },
  {
    key: 'basic-yearly',
    params: {
      unit_amount: 100000,
      currency: 'usd',
      recurring: { interval: 'year' },
      metadata: { demo: DEMO_TAG, plan: 'basic-yearly' },
    },
  },
];

const COUPON_SETUP_DEFS = [
  {
    key: 'D1',
    requires_spc: false,
    params: {
      name: 'Duration-month-flat',
      amount_off: 2000,
      currency: 'usd',
      duration: 'repeating',
      duration_in_months: 3,
      metadata: {
        demo: DEMO_TAG,
        coupon: 'D1',
        catalog_version: CATALOG_SCHEMA_VERSION,
      },
    },
  },
  {
    key: 'D2',
    requires_spc: false,
    params: {
      name: 'Duration-month-pct',
      percent_off: 20,
      duration: 'repeating',
      duration_in_months: 3,
      metadata: {
        demo: DEMO_TAG,
        coupon: 'D2',
        catalog_version: CATALOG_SCHEMA_VERSION,
      },
    },
  },
  {
    key: 'D3',
    requires_spc: true,
    params: {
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
        demo: DEMO_TAG,
        coupon: 'D3',
        catalog_version: CATALOG_SCHEMA_VERSION,
        duration_type: 'service_period_preview',
      },
    },
  },
  {
    key: 'D4',
    requires_spc: true,
    params: {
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
        demo: DEMO_TAG,
        coupon: 'D4',
        catalog_version: CATALOG_SCHEMA_VERSION,
        duration_type: 'service_period_preview',
      },
    },
  },
];

const buildLatestLookup = (items, keySelector) => {
  const entries = new Map();

  [...items]
    .sort((left, right) => Number(right.created || 0) - Number(left.created || 0))
    .forEach((item) => {
      const key = keySelector(item);
      if (key && !entries.has(key)) {
        entries.set(key, item.id);
      }
    });

  return Object.fromEntries(entries);
};

const isCatalogComplete = (catalog) => {
  if (!catalog || typeof catalog !== 'object') return false;
  if (catalog.version !== CATALOG_SCHEMA_VERSION) return false;

  const priceKeys = Object.keys(catalog.prices || {});
  const couponKeys = Object.keys(catalog.coupons || {});

  return (
    PRICE_KEYS.every((key) => priceKeys.includes(key)) &&
    COUPON_KEYS.every((key) => couponKeys.includes(key))
  );
};

const getCatalogDiagnostics = (catalog) => {
  const prices = catalog?.prices || {};
  const coupons = catalog?.coupons || {};

  return {
    ready:
      PRICE_KEYS.every((key) => Boolean(prices[key])) &&
      COUPON_KEYS.every((key) => Boolean(coupons[key])),
    missing_prices: PRICE_KEYS.filter((key) => !prices[key]),
    missing_coupons: COUPON_KEYS.filter((key) => !coupons[key]),
  };
};

const loadCatalogFromFile = (catalogPath = CATALOG_PATH) => {
  if (!fs.existsSync(catalogPath)) {
    return null;
  }

  try {
    return JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  } catch (error) {
    console.error('⚠️ Catalog file could not be read:', error.message);
    return null;
  }
};

const persistCatalog = (catalog, catalogPath = CATALOG_PATH) => {
  fs.writeFileSync(catalogPath, JSON.stringify(catalog, null, 2));
};

const buildCatalogPayload = ({ prices, coupons }) => ({
  version: CATALOG_SCHEMA_VERSION,
  stripe_api_version: STRIPE_API_VERSION,
  prices: buildLatestLookup(prices, (price) => price.metadata?.plan),
  coupons: buildLatestLookup(coupons, (coupon) => coupon.metadata?.coupon),
});

const buildCatalogFromStripe = async (stripe, { persistPath = null } = {}) => {
  const [priceList, couponList] = await Promise.all([
    stripe.prices.list({ active: true, expand: ['data.product'], limit: 100 }),
    stripe.coupons.list({ limit: 100 }),
  ]);

  const prices = priceList.data.filter((price) => {
    const product = typeof price.product === 'string' ? null : price.product;

    return (
      price.metadata?.demo === DEMO_TAG &&
      product?.metadata?.demo === DEMO_TAG
    );
  });

  const coupons = couponList.data.filter(
    (coupon) =>
      coupon.metadata?.demo === DEMO_TAG &&
      coupon.metadata?.catalog_version === CATALOG_SCHEMA_VERSION
  );

  const catalog = buildCatalogPayload({ prices, coupons });

  if (persistPath) {
    persistCatalog(catalog, persistPath);
  }

  return catalog;
};

const buildSetupError = (message, details = {}) => {
  const error = new Error(message);
  Object.assign(error, details);
  return error;
};

const findDemoProduct = async (stripe) => {
  const products = await stripe.products.list({ active: true, limit: 100 });

  return (
    products.data.find(
      (product) =>
        product.metadata?.demo === DEMO_TAG &&
        product.metadata?.product === PRODUCT_KEY
    ) || null
  );
};

const ensureDemoCatalog = async (stripe, { persistPath = null } = {}) => {
  const actions = [];
  let spcAccess = true;

  let product = await findDemoProduct(stripe);
  if (!product) {
    product = await stripe.products.create({
      name: PRODUCT_NAME,
      metadata: { demo: DEMO_TAG, product: PRODUCT_KEY },
    });

    actions.push({
      resource: 'product',
      key: PRODUCT_KEY,
      action: 'created',
      id: product.id,
    });
  } else {
    actions.push({
      resource: 'product',
      key: PRODUCT_KEY,
      action: 'found',
      id: product.id,
    });
  }

  const existingPrices = await stripe.prices.list({
    product: product.id,
    active: true,
    limit: 100,
  });
  const existingCoupons = await stripe.coupons.list({ limit: 100 });

  const resolvedPrices = [];
  const resolvedCoupons = [];

  for (const priceDef of PRICE_SETUP_DEFS) {
    const found = existingPrices.data.find((price) => price.metadata?.plan === priceDef.key);
    const price =
      found ||
      (await stripe.prices.create({
        product: product.id,
        ...priceDef.params,
      }));

    resolvedPrices.push(price);
    actions.push({
      resource: 'price',
      key: priceDef.key,
      action: found ? 'found' : 'created',
      id: price.id,
    });
  }

  for (const couponDef of COUPON_SETUP_DEFS) {
    const found = existingCoupons.data.find(
      (coupon) =>
        coupon.metadata?.coupon === couponDef.key &&
        coupon.metadata?.catalog_version === CATALOG_SCHEMA_VERSION
    );

    if (found) {
      resolvedCoupons.push(found);
      actions.push({
        resource: 'coupon',
        key: couponDef.key,
        action: 'found',
        id: found.id,
      });
      continue;
    }

    try {
      const coupon = await stripe.coupons.create(couponDef.params);
      resolvedCoupons.push(coupon);
      actions.push({
        resource: 'coupon',
        key: couponDef.key,
        action: 'created',
        id: coupon.id,
      });
    } catch (error) {
      if (couponDef.requires_spc) {
        spcAccess = false;
      }

      const catalog = buildCatalogPayload({
        prices: resolvedPrices,
        coupons: resolvedCoupons,
      });

      throw buildSetupError(
        couponDef.requires_spc
          ? `This account could not create ${couponDef.key}. Stripe rejected the preview service-period coupon request, so SPC access appears unavailable for this key. ${error.message}`
          : `Failed to create coupon ${couponDef.key}: ${error.message}`,
        {
          code: error.code || null,
          type: error.type || null,
          statusCode: error.statusCode || null,
          catalog,
          actions,
          spc_access: spcAccess,
        }
      );
    }
  }

  const catalog = buildCatalogPayload({
    prices: resolvedPrices,
    coupons: resolvedCoupons,
  });

  if (persistPath) {
    persistCatalog(catalog, persistPath);
  }

  return {
    catalog,
    actions: deepClone(actions),
    spc_access: spcAccess,
  };
};

module.exports = {
  CATALOG_PATH,
  CATALOG_SCHEMA_VERSION,
  COUPON_SETUP_DEFS: deepClone(COUPON_SETUP_DEFS),
  DEMO_TAG,
  PRICE_SETUP_DEFS: deepClone(PRICE_SETUP_DEFS),
  PRODUCT_KEY,
  PRODUCT_NAME,
  STRIPE_API_VERSION,
  buildCatalogFromStripe,
  ensureDemoCatalog,
  getCatalogDiagnostics,
  isCatalogComplete,
  loadCatalogFromFile,
  persistCatalog,
  PRICE_DEFS,
  COUPON_DEFS,
};
