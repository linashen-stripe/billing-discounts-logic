const fs = require('fs');
const path = require('path');
const { STRIPE_SECRET_KEY, buildStripeClient } = require('../config');
const {
  buildCatalogFromStripe,
  ensureDemoCatalog,
  getCatalogDiagnostics,
  isCatalogComplete,
  loadCatalogFromFile,
} = require('./demo-catalog');

const BUNDLED_SCENARIOS_PATH = path.join(
  __dirname,
  '..',
  'public',
  'data',
  'bundled-scenarios.json'
);

const deepClone = (value) => JSON.parse(JSON.stringify(value));

let bundledScenarioBundleCache = null;

const normalizeBundledScenarioRecord = (record) => ({
  ...record,
  steps: Array.isArray(record?.steps) ? record.steps : [],
  cleanup:
    record?.cleanup && typeof record.cleanup === 'object'
      ? record.cleanup
      : {
          status: 'completed',
          requested_at: null,
          completed_at: null,
          errors: [],
          deleted_resources: [],
        },
  record_source: 'sample',
});

const loadBundledScenarioBundle = () => {
  if (bundledScenarioBundleCache) {
    return deepClone(bundledScenarioBundleCache);
  }

  if (!fs.existsSync(BUNDLED_SCENARIOS_PATH)) {
    bundledScenarioBundleCache = {
      version: 1,
      updated_at: null,
      scenarios: [],
    };
    return deepClone(bundledScenarioBundleCache);
  }

  try {
    const raw = JSON.parse(fs.readFileSync(BUNDLED_SCENARIOS_PATH, 'utf8'));
    const scenarios = Array.isArray(raw)
      ? raw
      : Array.isArray(raw?.scenarios)
        ? raw.scenarios
        : [];

    bundledScenarioBundleCache = {
      version: raw?.version || 1,
      updated_at: raw?.updated_at || null,
      scenarios: scenarios.map(normalizeBundledScenarioRecord),
    };
  } catch (error) {
    console.error('⚠️ Bundled scenario digests could not be loaded:', error.message);
    bundledScenarioBundleCache = {
      version: 1,
      updated_at: null,
      scenarios: [],
    };
  }

  return deepClone(bundledScenarioBundleCache);
};

const maskSecretKey = (secretKey) => {
  if (!secretKey) return null;
  if (secretKey.length <= 8) return '••••';
  return `${secretKey.slice(0, 7)}…${secretKey.slice(-4)}`;
};

const normalizeRuntimeAuth = (input = {}) => {
  const requestedMode =
    typeof input?.mode === 'string' && input.mode.trim() ? input.mode.trim() : 'default';

  if (requestedMode === 'sample') {
    return {
      mode: 'sample',
      secret_key: null,
    };
  }

  if (requestedMode === 'custom') {
    const secretKey =
      typeof input?.secret_key === 'string' && input.secret_key.trim()
        ? input.secret_key.trim()
        : null;

    if (!secretKey) {
      throw new Error('A Stripe secret key is required for custom runtime mode.');
    }

    if (!secretKey.startsWith('sk_')) {
      throw new Error('Custom runtime mode expects a Stripe secret key starting with sk_.');
    }

    return {
      mode: 'custom',
      secret_key: secretKey,
    };
  }

  return {
    mode: 'default',
    secret_key: null,
  };
};

const buildRuntimeLabel = (runtimeAuth, accountSummary = null) => {
  if (runtimeAuth.mode === 'sample') {
    return 'Bundled sample scenarios';
  }

  if (runtimeAuth.mode === 'custom') {
    return accountSummary?.display_name
      ? `Custom account · ${accountSummary.display_name}`
      : `Custom key · ${maskSecretKey(runtimeAuth.secret_key)}`;
  }

  return 'Default demo account';
};

const retrieveAccountSummary = async (stripe) => {
  try {
    const account = await stripe.accounts.retrieve();

    return {
      id: account.id || null,
      display_name:
        account.business_profile?.name ||
        account.settings?.dashboard?.display_name ||
        account.email ||
        account.id ||
        'Stripe account',
      country: account.country || null,
      email: account.email || null,
      livemode: Boolean(account.livemode),
    };
  } catch (error) {
    return {
      id: null,
      display_name: null,
      country: null,
      email: null,
      livemode: null,
      error: error.message,
    };
  }
};

const resolveCatalogState = async ({ runtimeAuth, stripe, setupCatalog = false }) => {
  let catalog = null;
  let catalogSource = runtimeAuth.mode === 'default' ? 'catalog.json' : 'live';
  let setupPerformed = false;
  let setupActions = [];
  let catalogError = null;
  let spcAccess = 'unknown';

  if (runtimeAuth.mode === 'default' && !setupCatalog) {
    const fromFile = loadCatalogFromFile();
    if (isCatalogComplete(fromFile)) {
      catalog = fromFile;
    }
  }

  if (!catalog) {
    try {
      if (setupCatalog) {
        const setupResult = await ensureDemoCatalog(stripe);
        catalog = setupResult.catalog;
        setupPerformed = true;
        setupActions = setupResult.actions;
        catalogSource = 'upsert';
        spcAccess = setupResult.spc_access ? 'confirmed' : 'blocked';
      } else {
        catalog = await buildCatalogFromStripe(stripe);
        catalogSource = 'live';
      }
    } catch (error) {
      catalog = error.catalog || catalog;
      setupPerformed = setupCatalog;
      setupActions = Array.isArray(error.actions) ? error.actions : [];
      catalogSource = setupCatalog ? 'upsert' : catalogSource;
      catalogError = error.message;
      spcAccess = error.spc_access === false ? 'blocked' : 'unknown';
    }
  }

  const diagnostics = getCatalogDiagnostics(catalog);

  if (
    spcAccess === 'unknown' &&
    catalog?.coupons?.D3 &&
    catalog?.coupons?.D4
  ) {
    spcAccess = 'confirmed';
  }

  return {
    catalog,
    catalog_source: catalogSource,
    diagnostics,
    setup_performed: setupPerformed,
    setup_actions: setupActions,
    catalog_error: catalogError,
    spc_access: spcAccess,
  };
};

const resolveRuntimeContext = async (
  runtimeAuthInput = {},
  { setupCatalog = false } = {}
) => {
  const runtimeAuth = normalizeRuntimeAuth(runtimeAuthInput);
  const bundledScenarioBundle = loadBundledScenarioBundle();

  if (runtimeAuth.mode === 'sample') {
    return {
      runtimeAuth,
      stripe: null,
      catalog: null,
      bundledScenarioBundle,
      runtime: {
        mode: 'sample',
        label: buildRuntimeLabel(runtimeAuth),
        has_stripe_key: false,
        using_server_key: false,
        key_label: null,
        account: null,
        catalog_ready: false,
        catalog_source: 'bundled-samples',
        catalog_error: null,
        missing_prices: [],
        missing_coupons: [],
        spc_access: 'n/a',
        setup_performed: false,
        setup_actions: [],
        cache_namespace: 'sample',
      },
      can_run: false,
    };
  }

  const secretKey =
    runtimeAuth.mode === 'custom' ? runtimeAuth.secret_key : STRIPE_SECRET_KEY;

  if (!secretKey) {
    return {
      runtimeAuth,
      stripe: null,
      catalog: null,
      bundledScenarioBundle,
      runtime: {
        mode: runtimeAuth.mode,
        label: buildRuntimeLabel(runtimeAuth),
        has_stripe_key: false,
        using_server_key: runtimeAuth.mode === 'default',
        key_label: null,
        account: null,
        catalog_ready: false,
        catalog_source: null,
        catalog_error:
          runtimeAuth.mode === 'default'
            ? 'STRIPE_SECRET_KEY is not configured on the server.'
            : 'No Stripe secret key was supplied.',
        missing_prices: [],
        missing_coupons: [],
        spc_access: 'unknown',
        setup_performed: false,
        setup_actions: [],
        cache_namespace: runtimeAuth.mode,
      },
      can_run: false,
    };
  }

  const stripe = buildStripeClient(secretKey);
  const account = await retrieveAccountSummary(stripe);
  const catalogState = await resolveCatalogState({
    runtimeAuth,
    stripe,
    setupCatalog,
  });

  return {
    runtimeAuth,
    stripe,
    catalog: catalogState.catalog,
    bundledScenarioBundle,
    runtime: {
      mode: runtimeAuth.mode,
      label: buildRuntimeLabel(runtimeAuth, account),
      has_stripe_key: true,
      using_server_key: runtimeAuth.mode === 'default',
      key_label: runtimeAuth.mode === 'custom' ? maskSecretKey(secretKey) : 'Server env key',
      account,
      catalog_ready: catalogState.diagnostics.ready,
      catalog_source: catalogState.catalog_source,
      catalog_error: catalogState.catalog_error,
      missing_prices: catalogState.diagnostics.missing_prices,
      missing_coupons: catalogState.diagnostics.missing_coupons,
      spc_access: catalogState.spc_access,
      setup_performed: catalogState.setup_performed,
      setup_actions: catalogState.setup_actions,
      cache_namespace:
        runtimeAuth.mode === 'custom'
          ? account?.id || `custom:${maskSecretKey(secretKey)}`
          : 'default',
    },
    can_run: catalogState.diagnostics.ready,
  };
};

module.exports = {
  BUNDLED_SCENARIOS_PATH,
  loadBundledScenarioBundle,
  maskSecretKey,
  normalizeRuntimeAuth,
  resolveRuntimeContext,
};
