const crypto = require('crypto');
const express = require('express');
const fs = require('fs');
const path = require('path');
const util = require('util');
const {
  stripe,
  getCatalog,
  STRIPE_API_VERSION,
  STRIPE_SECRET_KEY,
} = require('../config');
const {
  ACTION_DEFS,
  COUPON_DEFS,
  COUPON_KEYS,
  PATH_DEFS,
  PRICE_DEFS,
  PRICE_KEYS,
  listAllScenarioDefinitions,
  normalizeScenarioInput,
} = require('../scenarios');

const router = express.Router();

const DAY_IN_SECONDS = 24 * 60 * 60;
const PRORATION_ADVANCE_DAYS = 15;
const DEMO_TAG = 'billing-discounts';
const DEFAULT_TEST_PAYMENT_METHOD = 'pm_card_us';
const DEFAULT_CUSTOMER_COUNTRY = 'SG';
const THIRTY_DAY_MONTHS_UTC = new Set([3, 5, 8, 10]);
const SCENARIO_SCHEMA_VERSION = '2026-03-25.preview.v2.item-replace';
const SCENARIO_STORE_PATH = path.join(__dirname, '..', 'scenario-store.json');
const SCENARIO_STORE_TMP_PATH = `${SCENARIO_STORE_PATH}.tmp`;

const buildDefaultCleanupState = () => ({
  status: 'not_requested',
  requested_at: null,
  completed_at: null,
  errors: [],
  deleted_resources: [],
});

const buildDefaultArtifacts = () => ({
  invoices: [],
  upcoming_invoice: null,
});

const normalizeScenarioRecord = (record) => {
  if (!record || typeof record !== 'object' || typeof record.scenario_id !== 'string') {
    return null;
  }

  const cleanup = record.cleanup && typeof record.cleanup === 'object' ? record.cleanup : {};
  const artifacts =
    record.artifacts && typeof record.artifacts === 'object' ? record.artifacts : {};

  return {
    ...record,
    schema_version: record.schema_version || null,
    scenario_code: record.scenario_code || record.scenario_id,
    status: record.status || 'queued',
    created_at: record.created_at || new Date().toISOString(),
    updated_at: record.updated_at || record.created_at || new Date().toISOString(),
    steps: Array.isArray(record.steps) ? record.steps : [],
    cleanup: {
      ...buildDefaultCleanupState(),
      ...cleanup,
      errors: Array.isArray(cleanup.errors) ? cleanup.errors : [],
      deleted_resources: Array.isArray(cleanup.deleted_resources)
        ? cleanup.deleted_resources
        : [],
    },
    error: record.error || null,
    summary: record.summary || null,
    matrix_row: record.matrix_row || null,
    test_clock_id: record.test_clock_id || null,
    customer_id: record.customer_id || null,
    subscription_id: record.subscription_id || null,
    artifacts: {
      ...buildDefaultArtifacts(),
      ...artifacts,
      invoices: Array.isArray(artifacts.invoices) ? artifacts.invoices : [],
    },
  };
};

const loadScenarioStore = () => {
  if (!fs.existsSync(SCENARIO_STORE_PATH)) {
    return new Map();
  }

  try {
    const raw = JSON.parse(fs.readFileSync(SCENARIO_STORE_PATH, 'utf8'));
    const persistedRecords = Array.isArray(raw)
      ? raw
      : Array.isArray(raw?.records)
        ? raw.records
        : [];

    return new Map(
      persistedRecords
        .map((record) => normalizeScenarioRecord(record))
        .filter(Boolean)
        .map((record) => [record.scenario_id, record])
    );
  } catch (error) {
    console.error('⚠️ Scenario store could not be loaded:', error.message);
    return new Map();
  }
};

const persistScenarioStore = (store) => {
  const payload = {
    version: 1,
    updated_at: new Date().toISOString(),
    records: Array.from(store.values()).sort((left, right) =>
      String(left.created_at || '').localeCompare(String(right.created_at || ''))
    ),
  };

  fs.writeFileSync(SCENARIO_STORE_TMP_PATH, JSON.stringify(payload, null, 2));
  fs.renameSync(SCENARIO_STORE_TMP_PATH, SCENARIO_STORE_PATH);
};

const scenarioStore = loadScenarioStore();

const safePersistScenarioStore = () => {
  try {
    persistScenarioStore(scenarioStore);
  } catch (error) {
    console.error('⚠️ Scenario store persist failed:', error.message);
  }
};

if (scenarioStore.size > 0) {
  console.log('🗂️ Loaded persisted scenarios:', scenarioStore.size);
}

const cloneJson = (value) =>
  value === undefined ? undefined : JSON.parse(JSON.stringify(value));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const inspectValue = (value) =>
  util.inspect(value, {
    depth: null,
    compact: false,
    breakLength: 80,
    sorted: true,
  });

const indentBlock = (text, spaces = 2) =>
  text
    .split('\n')
    .map((line) => `${' '.repeat(spaces)}${line}`)
    .join('\n');

const formatApiCall = (method, ...args) => {
  const renderedArgs = args.map((arg) => indentBlock(inspectValue(arg))).join(',\n');
  return `await stripe.${method}(\n${renderedArgs}\n)`;
};

const sumBy = (items, selector) =>
  items.reduce((total, item) => total + (selector(item) || 0), 0);

const reverseLookup = (entries, id) =>
  Object.entries(entries).find(([, candidateId]) => candidateId === id)?.[0] || null;

const toIso = (seconds) =>
  typeof seconds === 'number' ? new Date(seconds * 1000).toISOString() : null;

const appendStripeFormValue = (form, key, value) => {
  if (value == null) return;

  if (Array.isArray(value)) {
    value.forEach((entry, index) =>
      appendStripeFormValue(form, `${key}[${index}]`, entry)
    );
    return;
  }

  if (typeof value === 'object') {
    Object.entries(value).forEach(([childKey, childValue]) =>
      appendStripeFormValue(form, `${key}[${childKey}]`, childValue)
    );
    return;
  }

  form.append(key, String(value));
};

const encodeStripeForm = (params) => {
  const form = new URLSearchParams();
  Object.entries(params || {}).forEach(([key, value]) =>
    appendStripeFormValue(form, key, value)
  );
  return form;
};

const createInvoicePreview = async (params) => {
  if (!STRIPE_SECRET_KEY) {
    throw new Error('STRIPE_SECRET_KEY not configured');
  }

  const response = await fetch('https://api.stripe.com/v1/invoices/create_preview', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${STRIPE_SECRET_KEY}`,
      'Stripe-Version': STRIPE_API_VERSION,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: encodeStripeForm(params),
  });

  const payload = await response.json().catch(() => null);

  if (!response.ok) {
    const error = new Error(
      payload?.error?.message || `Invoice preview failed (${response.status})`
    );
    error.type = payload?.error?.type || null;
    error.code = payload?.error?.code || null;
    error.statusCode = response.status;
    error.raw = payload;
    throw error;
  }

  return payload;
};

const formatClockLabel = (seconds) =>
  typeof seconds === 'number'
    ? new Date(seconds * 1000).toLocaleString('en-US', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'UTC',
      }) + ' UTC'
    : null;

const getCatalogDiagnostics = (catalog) => {
  const prices = catalog?.prices || {};
  const coupons = catalog?.coupons || {};

  const missing_prices = PRICE_KEYS.filter((key) => !prices[key]);
  const missing_coupons = COUPON_KEYS.filter((key) => !coupons[key]);

  return {
    ready: missing_prices.length === 0 && missing_coupons.length === 0,
    missing_prices,
    missing_coupons,
  };
};

const buildUiConfig = (catalog, catalogError = null) => {
  const diagnostics = getCatalogDiagnostics(catalog);
  const cachedScenarios = getCachedScenarioDigests();
  const cacheDiagnostics = getScenarioCacheDiagnostics();

  return {
    can_run: Boolean(stripe) && diagnostics.ready,
    runtime: {
      has_stripe_key: Boolean(stripe),
      catalog_ready: diagnostics.ready,
      catalog_error: catalogError,
      ...diagnostics,
    },
    catalog,
    prices: Object.values(PRICE_DEFS).map((price) => ({
      ...price,
      id: catalog?.prices?.[price.key] || null,
    })),
    coupons: Object.values(COUPON_DEFS).map((coupon) => ({
      ...coupon,
      id: catalog?.coupons?.[coupon.code] || null,
    })),
    upgrade_paths: Object.values(PATH_DEFS),
    discount_actions: Object.values(ACTION_DEFS),
    all_scenarios: listAllScenarioDefinitions(),
    cached_scenarios: cachedScenarios,
    cached_scenario_count: cachedScenarios.length,
    cache: cacheDiagnostics,
    cached_scenarios_updated_at:
      cachedScenarios.reduce((latest, scenario) => {
        if (!scenario.updated_at) return latest;
        return !latest || scenario.updated_at > latest ? scenario.updated_at : latest;
      }, null),
  };
};

const generateScenarioId = () =>
  `sc_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`;

const getCouponId = (catalog, couponCode) => {
  const couponId = catalog?.coupons?.[couponCode];

  if (!couponId) {
    throw new Error(`Coupon ${couponCode} is missing from the catalog`);
  }

  return couponId;
};

const getPriceId = (catalog, priceKey) => {
  const priceId = catalog?.prices?.[priceKey];

  if (!priceId) {
    throw new Error(`Price ${priceKey} is missing from the catalog`);
  }

  return priceId;
};

const createScenarioRecord = (config) => {
  const scenario_id = generateScenarioId();
  const now = new Date().toISOString();

  const record = {
    schema_version: SCENARIO_SCHEMA_VERSION,
    scenario_id,
    scenario_code: config.scenario_code,
    status: 'queued',
    created_at: now,
    updated_at: now,
    config,
    steps: [],
    cleanup: buildDefaultCleanupState(),
    error: null,
    summary: null,
    matrix_row: null,
    test_clock_id: null,
    customer_id: null,
    subscription_id: null,
    artifacts: buildDefaultArtifacts(),
  };

  scenarioStore.set(scenario_id, record);
  safePersistScenarioStore();
  return record;
};

const getScenarioRecord = (scenarioId) => scenarioStore.get(scenarioId);

const touchScenarioRecord = (record) => {
  record.updated_at = new Date().toISOString();
  safePersistScenarioStore();
  return record;
};

const addScenarioStep = (record, step) => {
  record.steps.push({
    ...step,
    raw: cloneJson(step.raw),
    result: cloneJson(step.result),
  });
  touchScenarioRecord(record);
};

const getPrimaryDiscount = (resource) => {
  if (!resource || typeof resource !== 'object') return null;

  if (resource.discount && typeof resource.discount === 'object') {
    return resource.discount;
  }

  if (Array.isArray(resource.discounts)) {
    return resource.discounts.find(
      (discount) => discount && typeof discount === 'object'
    ) || null;
  }

  return null;
};

const getDiscountCouponRef = (discount) => {
  if (!discount || typeof discount !== 'object') return null;

  if (discount.coupon) {
    return discount.coupon;
  }

  if (discount.source?.coupon) {
    return discount.source.coupon;
  }

  return null;
};

const getDiscountCode = (discount, catalog) => {
  const coupon = getDiscountCouponRef(discount);
  if (!coupon) return null;

  if (typeof coupon === 'object' && coupon.metadata?.coupon) {
    return coupon.metadata.coupon;
  }

  if (typeof coupon === 'object' && coupon.id) {
    return reverseLookup(catalog.coupons, coupon.id);
  }

  if (typeof coupon === 'string') {
    return reverseLookup(catalog.coupons, coupon);
  }

  return null;
};

const totalDiscountAmount = (invoice) =>
  sumBy(invoice?.total_discount_amounts || [], (discountAmount) => discountAmount.amount);

const totalLineDiscountAmount = (line) =>
  sumBy(line?.discount_amounts || [], (discountAmount) => discountAmount.amount);

const isProrationLine = (line) =>
  Boolean(line?.proration || line?.parent?.subscription_item_details?.proration);

const summarizeLineItem = (line) => ({
  id: line.id,
  amount: line.amount,
  currency: line.currency,
  description: line.description,
  proration: isProrationLine(line),
  type: line.type,
  discount_amount: totalLineDiscountAmount(line),
  period: {
    start: line.period?.start || null,
    end: line.period?.end || null,
  },
});

const isSubscriptionChargeLine = (line) =>
  line.amount > 0 &&
  (isProrationLine(line) ||
    line.type === 'subscription' ||
    line.parent?.type === 'subscription_item_details');

const isBillingCycleLine = (line) =>
  line.amount > 0 && !isProrationLine(line) && line.type === 'subscription';

const isBillingCycleInvoice = (invoice) => {
  const lines = invoice?.lines?.data || [];

  if (lines.some(isBillingCycleLine)) {
    return true;
  }

  return ['subscription_create', 'subscription_cycle'].includes(invoice?.billing_reason);
};

const buildInvoiceSummary = (invoice) => {
  if (!invoice) return null;

  const lines = invoice.lines?.data || [];

  return {
    id: invoice.id || 'upcoming',
    status: invoice.status || 'preview',
    billing_reason: invoice.billing_reason || 'upcoming',
    currency: invoice.currency,
    subtotal: invoice.subtotal ?? null,
    total: invoice.total ?? invoice.amount_due ?? null,
    amount_paid: invoice.amount_paid ?? null,
    amount_due: invoice.amount_due ?? null,
    discount_applied: totalDiscountAmount(invoice),
    proration_credit: sumBy(
      lines.filter((line) => isProrationLine(line) && line.amount < 0),
      (line) => line.amount
    ),
    new_plan_charge: sumBy(
      lines.filter((line) => isSubscriptionChargeLine(line)),
      (line) => line.amount
    ),
    line_items: lines.map(summarizeLineItem),
  };
};

const getCachedScenarioDigests = () => {
  const latestCompletedByCode = new Map();
  const latestFailedByCode = new Map();

  Array.from(scenarioStore.values())
    .filter(
      (record) =>
        record?.scenario_code && record.schema_version === SCENARIO_SCHEMA_VERSION
    )
    .sort((left, right) =>
      String(right.updated_at || '').localeCompare(String(left.updated_at || ''))
    )
    .forEach((record) => {
      if (record.status === 'completed' && !latestCompletedByCode.has(record.scenario_code)) {
        latestCompletedByCode.set(record.scenario_code, record);
        return;
      }

      if (record.status === 'failed' && !latestFailedByCode.has(record.scenario_code)) {
        latestFailedByCode.set(record.scenario_code, record);
      }
    });

  return listAllScenarioDefinitions()
    .map((scenario) => {
      const record =
        latestCompletedByCode.get(scenario.scenario_code) ||
        latestFailedByCode.get(scenario.scenario_code);

      if (!record) return null;

      return {
        scenario_id: record.scenario_id,
        scenario_code: record.scenario_code,
        status: record.status,
        created_at: record.created_at,
        updated_at: record.updated_at,
        config: cloneJson(record.config),
        summary: cloneJson(record.summary),
        matrix_row: cloneJson(record.matrix_row),
        cleanup: cloneJson(record.cleanup),
        error: cloneJson(record.error),
      };
    })
    .filter(Boolean);
};

const getScenarioCacheDiagnostics = () => {
  const compatibleScenarioCodes = new Set();
  const incompatibleScenarioCodes = new Set();

  Array.from(scenarioStore.values()).forEach((record) => {
    if (
      !record?.scenario_code ||
      !['completed', 'failed'].includes(record.status)
    ) {
      return;
    }

    if (record.schema_version === SCENARIO_SCHEMA_VERSION) {
      compatibleScenarioCodes.add(record.scenario_code);
      return;
    }

    incompatibleScenarioCodes.add(record.scenario_code);
  });

  const ignoredScenarioCodes = Array.from(incompatibleScenarioCodes).filter(
    (scenarioCode) => !compatibleScenarioCodes.has(scenarioCode)
  );

  return {
    schema_version: SCENARIO_SCHEMA_VERSION,
    compatible_scenario_count: compatibleScenarioCodes.size,
    ignored_scenario_count: ignoredScenarioCodes.length,
  };
};

const getSubscriptionPeriodSeconds = (subscription) => {
  const start =
    subscription?.current_period_start ??
    subscription?.items?.data?.[0]?.current_period_start ??
    null;
  const end =
    subscription?.current_period_end ??
    subscription?.items?.data?.[0]?.current_period_end ??
    null;

  if (typeof start !== 'number' || typeof end !== 'number' || end <= start) {
    return null;
  }

  return end - start;
};

const toDayCount = (seconds) => {
  if (typeof seconds !== 'number' || seconds <= 0) return null;

  const days = seconds / DAY_IN_SECONDS;
  return Number.isInteger(days) ? days : Number(days.toFixed(2));
};

const getDiscountPricingDetails = (planAmount, couponCode) => {
  const couponMeta = couponCode ? COUPON_DEFS[couponCode] : null;

  if (!couponMeta) {
    return {
      coupon_code: null,
      discount_type: 'none',
      discount_amount: 0,
      percent_off: null,
      effective_full_amount: planAmount,
    };
  }

  if (typeof couponMeta.amount_off === 'number') {
    const discountAmount = Math.min(couponMeta.amount_off, planAmount);

    return {
      coupon_code: couponCode,
      discount_type: 'amount_off',
      discount_amount: discountAmount,
      percent_off: null,
      effective_full_amount: Math.max(planAmount - discountAmount, 0),
    };
  }

  if (typeof couponMeta.percent_off === 'number') {
    return {
      coupon_code: couponCode,
      discount_type: 'percent_off',
      discount_amount: null,
      percent_off: couponMeta.percent_off,
      effective_full_amount: Math.round(
        (planAmount * (100 - couponMeta.percent_off)) / 100
      ),
    };
  }

  return {
    coupon_code: couponCode,
    discount_type: 'none',
    discount_amount: 0,
    percent_off: null,
    effective_full_amount: planAmount,
  };
};

const buildUpgradeMathTerm = ({
  line,
  plan,
  couponCode,
  fullPeriodSeconds,
}) => {
  if (!line || !plan) return null;

  const linePeriodSeconds =
    typeof line.period?.start === 'number' && typeof line.period?.end === 'number'
      ? Math.max(line.period.end - line.period.start, 0)
      : null;

  const isCredit = line.amount < 0;
  const isProration = isProrationLine(line);
  const lineDiscountAmount = totalLineDiscountAmount(line);
  const pricing = getDiscountPricingDetails(plan.amount, couponCode);
  const baseAmount =
    isProration &&
    typeof linePeriodSeconds === 'number' &&
    typeof fullPeriodSeconds === 'number' &&
    fullPeriodSeconds > 0
      ? Math.round((plan.amount * linePeriodSeconds) / fullPeriodSeconds)
      : Math.abs(line.subtotal ?? line.amount ?? 0);

  return {
    label: isCredit
      ? `Unused ${plan.name} credit`
      : isProration
        ? `Remaining ${plan.name} time`
        : `${plan.name} charge`,
    amount: line.amount,
    currency: line.currency || plan.currency,
    kind: isCredit ? 'credit' : 'charge',
    plan_label: plan.label,
    full_amount: plan.amount,
    base_amount: baseAmount,
    line_description: line.description,
    period_start: line.period?.start || null,
    period_end: line.period?.end || null,
    period_start_at: toIso(line.period?.start),
    period_end_at: toIso(line.period?.end),
    period_days: toDayCount(linePeriodSeconds),
    is_proration: isProration,
    line_discount_amount: lineDiscountAmount,
    fraction_numerator_days: isProration ? toDayCount(linePeriodSeconds) : null,
    fraction_denominator_days: isProration ? toDayCount(fullPeriodSeconds) : null,
    ...pricing,
  };
};

const getTermUndiscountedAbsoluteAmount = (term) => {
  if (typeof term?.base_amount === 'number') {
    return term.base_amount;
  }

  if (!term || typeof term.full_amount !== 'number') {
    return Math.abs(term?.amount || 0);
  }

  if (
    term.is_proration &&
    typeof term.fraction_numerator_days === 'number' &&
    typeof term.fraction_denominator_days === 'number' &&
    term.fraction_denominator_days > 0
  ) {
    return Math.round(
      (term.full_amount * term.fraction_numerator_days) / term.fraction_denominator_days
    );
  }

  return term.full_amount;
};

const buildUpgradeMathMetrics = (terms, invoiceLevelDiscountAmount = 0) => {
  const metrics = {
    invoice_level_discount_amount: invoiceLevelDiscountAmount,
    embedded_charge_discount_amount: 0,
    embedded_credit_discount_amount: 0,
    embedded_discount_amount: 0,
    gross_discount_amount: invoiceLevelDiscountAmount,
    net_discount_effect: 0,
  };

  const enrichedTerms = terms.map((term) => {
    const undiscountedAbsoluteAmount = getTermUndiscountedAbsoluteAmount(term);
    const actualAbsoluteAmount = Math.abs(term.amount || 0);
    const lineDiscountAmount = term.line_discount_amount || 0;
    const embeddedDiscountAmount = Math.max(
      undiscountedAbsoluteAmount - actualAbsoluteAmount - lineDiscountAmount,
      0
    );
    const invoiceLevelDiscountEffect =
      term.kind === 'credit' ? -lineDiscountAmount : lineDiscountAmount;
    const invoiceTotalDiscountEffect =
      invoiceLevelDiscountEffect +
      (term.kind === 'credit' ? -embeddedDiscountAmount : embeddedDiscountAmount);

    metrics.embedded_discount_amount += embeddedDiscountAmount;
    metrics.gross_discount_amount += embeddedDiscountAmount;
    metrics.net_discount_effect += invoiceTotalDiscountEffect;

    if (term.kind === 'credit') {
      metrics.embedded_credit_discount_amount += embeddedDiscountAmount;
    } else {
      metrics.embedded_charge_discount_amount += embeddedDiscountAmount;
    }

    return {
      ...term,
      undiscounted_amount: undiscountedAbsoluteAmount,
      embedded_discount_amount: embeddedDiscountAmount,
      invoice_level_discount_effect: invoiceLevelDiscountEffect,
      invoice_total_discount_effect: invoiceTotalDiscountEffect,
    };
  });

  return {
    terms: enrichedTerms,
    metrics,
  };
};

const buildUpgradeMathNote = (metrics) => {
  if (!metrics) {
    return 'The upgrade invoice is the sum of the charge and credit terms below.';
  }

  if (
    metrics.gross_discount_amount > 0 &&
    metrics.net_discount_effect === 0 &&
    metrics.embedded_credit_discount_amount > 0
  ) {
    return 'Discounted amounts exist on both the new-plan charge and the unused-plan credit, but they cancel in the final invoice total, so the net discount effect is $0.00.';
  }

  if (
    metrics.gross_discount_amount > metrics.net_discount_effect &&
    metrics.embedded_credit_discount_amount > 0
  ) {
    return 'Part of the discount reduced the unused-plan credit, so the net invoice benefit is smaller than the gross discounted amounts shown across the lines.';
  }

  if (
    metrics.invoice_level_discount_amount === 0 &&
    metrics.embedded_discount_amount > 0
  ) {
    return 'Stripe baked the discount into the proration line amounts instead of populating the invoice-level discount total.';
  }

  if (metrics.invoice_level_discount_amount > 0) {
    return 'Stripe reported part of the upgrade discount at the invoice level. Any remaining savings below were baked into individual line amounts.';
  }

  return 'The upgrade invoice is the sum of the charge and credit terms below.';
};

const buildUpgradeInvoiceMath = ({
  config,
  subscriptionBefore,
  subscriptionAfter,
  upgradeInvoiceRaw,
  beforeCouponCode,
  afterCouponCode,
}) => {
  if (!upgradeInvoiceRaw || upgradeInvoiceRaw.billing_reason !== 'subscription_update') {
    return null;
  }

  const pathMeta = PATH_DEFS[config.upgrade_path];
  const initialPlan = PRICE_DEFS[pathMeta.initial_plan_key];
  const upgradedPlan = PRICE_DEFS[pathMeta.upgraded_plan_key];
  const beforePeriodSeconds = getSubscriptionPeriodSeconds(subscriptionBefore);
  const afterPeriodSeconds = getSubscriptionPeriodSeconds(subscriptionAfter);

  const terms = (upgradeInvoiceRaw.lines?.data || [])
    .filter((line) => Number(line.amount))
    .map((line) => {
      const isOldPlanCredit = line.amount < 0;
      const plan = isOldPlanCredit ? initialPlan : upgradedPlan;
      const couponCode = isOldPlanCredit ? beforeCouponCode : afterCouponCode;
      const fullPeriodSeconds = isOldPlanCredit
        ? beforePeriodSeconds
        : line.proration
          ? config.upgrade_path === 'A'
            ? beforePeriodSeconds
            : afterPeriodSeconds
          : afterPeriodSeconds;

      return buildUpgradeMathTerm({
        line,
        plan,
        couponCode,
        fullPeriodSeconds,
      });
    })
    .filter(Boolean)
    .sort((left, right) => {
      const leftPriority = left.amount >= 0 ? 0 : 1;
      const rightPriority = right.amount >= 0 ? 0 : 1;
      return leftPriority - rightPriority;
    });

  if (terms.length === 0) {
    return null;
  }

  const invoiceLevelDiscountAmount = totalDiscountAmount(upgradeInvoiceRaw);
  const { terms: enrichedTerms, metrics } = buildUpgradeMathMetrics(
    terms,
    invoiceLevelDiscountAmount
  );

  return {
    total: upgradeInvoiceRaw.total ?? upgradeInvoiceRaw.amount_due ?? null,
    currency: upgradeInvoiceRaw.currency,
    note: buildUpgradeMathNote(metrics),
    ...metrics,
    terms: enrichedTerms,
  };
};

const countObservedDiscountedBillingInvoices = (invoices, discountStart) =>
  invoices.filter((invoice) => {
    if (invoice.status !== 'paid') return false;
    if (typeof invoice.created !== 'number' || invoice.created < discountStart) return false;
    if (totalDiscountAmount(invoice) <= 0) return false;
    return isBillingCycleInvoice(invoice);
  }).length;

const buildDiscountState = ({ discount, couponCode, currentTime, invoices = [] }) => {
  if (!discount || !couponCode) {
    return {
      active: false,
      coupon: null,
      label: 'No active discount',
      tracking_type: null,
      note: 'No discount is active on the subscription.',
    };
  }

  const couponMeta = COUPON_DEFS[couponCode];

  if (!couponMeta) {
    return {
      active: true,
      coupon: couponCode,
      start: discount.start || null,
      end: discount.end || null,
      label: couponCode,
      tracking_type: null,
      note: 'Coupon metadata not found in the demo catalog.',
    };
  }

  const baseState = {
    active: true,
    coupon: couponCode,
    coupon_id:
      typeof getDiscountCouponRef(discount) === 'object'
        ? getDiscountCouponRef(discount).id
        : getDiscountCouponRef(discount),
    label: couponMeta.label,
    short_label: couponMeta.short_label,
    tracking_type: couponMeta.tracking_type,
    duration_in_months: couponMeta.duration_in_months || null,
    start: discount.start || null,
    start_at: toIso(discount.start),
    end: discount.end || null,
    end_at: toIso(discount.end),
  };

  if (couponMeta.tracking_type === 'service_period') {
    const observedDiscountedBillingInvoices = countObservedDiscountedBillingInvoices(
      invoices,
      discount.start
    );

    return {
      ...baseState,
      service_period: cloneJson(couponMeta.service_period || null),
      service_period_interval: couponMeta.service_period?.interval || null,
      service_period_interval_count:
        couponMeta.service_period?.interval_count || null,
      service_period_iterations_type:
        couponMeta.service_period?.iterations?.type || null,
      service_period_iterations_count:
        couponMeta.service_period?.iterations?.count || null,
      service_period_anchored_at:
        discount.service_period_details?.service_period_anchored_at || null,
      service_period_anchored_at_iso: toIso(
        discount.service_period_details?.service_period_anchored_at
      ),
      service_period_start_date:
        discount.service_period_details?.start_date || null,
      service_period_start_date_iso: toIso(
        discount.service_period_details?.start_date
      ),
      observed_discounted_billing_invoices: observedDiscountedBillingInvoices,
      note:
        'Preview service-period coupons use the coupon-defined service_period cadence, not duration_in_months. The interval is defined on the coupon itself. Observed discounted billing invoices are shown only as an aid while you inspect how Stripe applied the SPC across renewal and upgrade invoices.',
    };
  }

  const secondsLeft =
    typeof discount.end === 'number' && typeof currentTime === 'number'
      ? Math.max(discount.end - currentTime, 0)
      : null;

  return {
    ...baseState,
    days_left:
      typeof secondsLeft === 'number'
        ? Number((secondsLeft / DAY_IN_SECONDS).toFixed(1))
        : null,
    note:
      'Duration-in-months coupons are interpreted from Stripe’s discount start/end timestamps.',
  };
};

const buildDiscountOutcome = ({
  beforeDiscount,
  afterDiscount,
  beforeCode,
  afterCode,
  replaceWith,
}) => {
  if (!beforeDiscount && !afterDiscount) {
    return {
      code: 'none',
      label: 'No discount',
      detail: 'No discount was present before or after the upgrade.',
    };
  }

  if (beforeDiscount && !afterDiscount) {
    return {
      code: 'removed',
      label: 'Removed',
      detail: 'No discount remained on the upgraded subscription.',
    };
  }

  if (!beforeDiscount && afterDiscount) {
    return {
      code: 'applied',
      label: 'Applied on upgrade',
      detail: `A fresh ${afterCode || 'discount'} was applied during the upgrade.`,
    };
  }

  if (beforeCode !== afterCode) {
    return {
      code: 'replaced',
      label: `Replaced with ${afterCode || replaceWith || 'new discount'}`,
      detail: `The original discount was replaced with ${afterCode || replaceWith}.`,
    };
  }

  const reset =
    beforeDiscount.id !== afterDiscount.id || beforeDiscount.start !== afterDiscount.start;

  if (reset) {
    return {
      code: 'reset',
      label: 'Reset / reapplied',
      detail:
        'The discount remained the same coupon, but Stripe returned a fresh discount instance/start timestamp.',
    };
  }

  return {
    code: 'carried',
    label: 'Carried forward',
    detail: 'The discount was inherited unchanged on the upgraded subscription.',
  };
};

const describeAction = (config) => {
  if (config.discount_action === 'replace') {
    return `Replace with ${config.replace_with}`;
  }

  return ACTION_DEFS[config.discount_action].short_label;
};

const buildVerdict = (outcome, discountStateAfter, pathMeta) => {
  if (outcome.code === 'carried') {
    return `Discount inherited unchanged. ${pathMeta.billing_note} ${discountStateAfter.note}`;
  }

  if (outcome.code === 'reset') {
    return `Discount was reapplied with a fresh discount object. ${discountStateAfter.note}`;
  }

  if (outcome.code === 'replaced') {
    return `Original discount was replaced. ${discountStateAfter.note}`;
  }

  if (outcome.code === 'removed') {
    return 'Discount removed on upgrade. The upgraded subscription has no active discount.';
  }

  if (outcome.code === 'applied') {
    return `A new discount was applied during the upgrade. ${discountStateAfter.note}`;
  }

  return outcome.detail;
};

const buildMatrixOutcomeLabel = (outcome, discountStateAfter) => {
  switch (outcome.code) {
    case 'carried':
      if (discountStateAfter.tracking_type === 'service_period') {
        return 'Carried (SPC active)';
      }
      if (discountStateAfter.days_left != null) {
        return `Carried (${discountStateAfter.days_left}d left)`;
      }
      return 'Carried';
    case 'reset':
      return 'Reset';
    case 'replaced':
      return outcome.label;
    case 'removed':
      return 'Removed';
    case 'applied':
      return 'Applied on upgrade';
    default:
      return 'No discount';
  }
};

const buildSummary = ({
  record,
  config,
  initialInvoice,
  upgradeInvoice,
  upcomingInvoice,
  outcome,
  beforeDiscountState,
  afterDiscountState,
}) => {
  const pathMeta = PATH_DEFS[config.upgrade_path];
  const initialPlan = PRICE_DEFS[pathMeta.initial_plan_key];
  const upgradedPlan = PRICE_DEFS[pathMeta.upgraded_plan_key];
  const initialCoupon =
    config.initial_discount === 'none'
      ? 'None'
      : COUPON_DEFS[config.initial_discount].label;

  return {
    scenario: record.scenario_code,
    initial_plan: initialPlan.label,
    upgraded_plan: upgradedPlan.label,
    initial_discount: initialCoupon,
    discount_action: describeAction(config),
    discount_before_upgrade: beforeDiscountState,
    discount_after_upgrade: afterDiscountState,
    initial_invoice_total: initialInvoice?.total ?? null,
    upgrade_invoice_total: upgradeInvoice?.total ?? null,
    upgrade_proration_math: upgradeInvoice?.math || null,
    next_invoice_total: upcomingInvoice?.total ?? null,
    discount_outcome: outcome,
    verdict: buildVerdict(outcome, afterDiscountState, pathMeta),
  };
};

const buildMatrixRow = ({ record, config, upgradeInvoice, upcomingInvoice, outcome, afterDiscountState }) => ({
  scenario: record.scenario_code,
  path: PATH_DEFS[config.upgrade_path].short_label,
  initial_discount:
    config.initial_discount === 'none'
      ? 'None'
      : COUPON_DEFS[config.initial_discount].short_label,
  action:
    config.discount_action === 'replace'
      ? `Replace→${config.replace_with}`
      : ACTION_DEFS[config.discount_action].short_label,
  upgrade_invoice: upgradeInvoice?.total ?? null,
  discount_on_invoice: upgradeInvoice?.discount_applied ?? null,
  next_invoice: upcomingInvoice?.total ?? null,
  discount_carried: buildMatrixOutcomeLabel(outcome, afterDiscountState),
  discount_outcome_code: outcome.code,
});

const ensureRuntimeReady = (catalog) => {
  if (!stripe) {
    throw new Error('STRIPE_SECRET_KEY not configured');
  }

  const diagnostics = getCatalogDiagnostics(catalog);

  if (!diagnostics.ready) {
    throw new Error(
      `Catalog missing demo IDs. Missing prices: ${diagnostics.missing_prices.join(', ') || 'none'}, missing coupons: ${diagnostics.missing_coupons.join(', ') || 'none'}`
    );
  }
};

const waitForClock = async (clockId, targetTime, maxWaitMs = 30000) => {
  const start = Date.now();

  while (Date.now() - start < maxWaitMs) {
    const clock = await stripe.testHelpers.testClocks.retrieve(clockId);

    if (clock.status === 'ready' && clock.frozen_time >= targetTime) {
      return clock;
    }

    if (clock.status === 'invalid') {
      throw new Error('Test clock invalidated');
    }

    await sleep(1000);
  }

  throw new Error('Test clock advance timed out');
};

const waitForInvoiceSettlement = async (invoiceId, maxWaitMs = 15000) => {
  const start = Date.now();

  while (Date.now() - start < maxWaitMs) {
    const invoice = await stripe.invoices.retrieve(invoiceId);

    if (['paid', 'open', 'uncollectible', 'void'].includes(invoice.status)) {
      return invoice;
    }

    await sleep(500);
  }

  return stripe.invoices.retrieve(invoiceId);
};

const listCustomerInvoices = async (customerId) => {
  const invoiceList = await stripe.invoices.list({
    customer: customerId,
    limit: 25,
  });

  return invoiceList.data;
};

const extractLatestInvoice = async (subscription) => {
  const latestInvoice = subscription?.latest_invoice;

  if (!latestInvoice) return null;

  if (typeof latestInvoice === 'string') {
    return waitForInvoiceSettlement(latestInvoice);
  }

  if (latestInvoice.id) {
    return waitForInvoiceSettlement(latestInvoice.id);
  }

  return latestInvoice;
};

const buildCreateSubscriptionParams = ({ customerId, config, catalog }) => {
  const params = {
    customer: customerId,
    items: [{ price: getPriceId(catalog, 'basic-monthly') }],
    collection_method: 'charge_automatically',
    payment_behavior: 'error_if_incomplete',
    expand: ['latest_invoice', 'discounts'],
    metadata: {
      demo: DEMO_TAG,
      scenario_code: config.scenario_code,
    },
  };

  if (config.initial_discount !== 'none') {
    params.discounts = [{ coupon: getCouponId(catalog, config.initial_discount) }];
  }

  return params;
};

const buildUpgradeParams = ({ subscription, config, catalog }) => {
  const pathMeta = PATH_DEFS[config.upgrade_path];
  const upgradedPriceId = getPriceId(catalog, pathMeta.upgraded_plan_key);
  const currentItem = subscription.items.data[0];
  const params = {
    items: [
      {
        id: currentItem.id,
        price: upgradedPriceId,
        ...(typeof currentItem.quantity === 'number' ? { quantity: currentItem.quantity } : {}),
      },
    ],
    payment_behavior: 'error_if_incomplete',
    proration_behavior: 'always_invoice',
    expand: ['latest_invoice', 'discounts'],
  };

  if (config.upgrade_path === 'B') {
    params.billing_cycle_anchor = 'now';
  }

  switch (config.discount_action) {
    case 'inherit':
      break;
    case 'same':
      params.discounts = [{ coupon: getCouponId(catalog, config.initial_discount) }];
      break;
    case 'replace':
      params.discounts = [{ coupon: getCouponId(catalog, config.replace_with) }];
      break;
    case 'remove':
      params.discounts = [];
      break;
    default:
      throw new Error(`Unsupported discount_action "${config.discount_action}"`);
  }

  return params;
};

const logScenarioPrefix = (record) => `${record.scenario_code} (${record.scenario_id})`;

const getCanonicalClockStart = () => {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const now = new Date(nowSeconds * 1000);

  for (let offset = 0; offset < 24; offset += 1) {
    const candidate = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1, 0, 0, 0)
    );

    if (!THIRTY_DAY_MONTHS_UTC.has(candidate.getUTCMonth())) {
      continue;
    }

    const candidateSeconds = Math.floor(candidate.getTime() / 1000);
    if (candidateSeconds >= nowSeconds) {
      return candidateSeconds;
    }
  }

  throw new Error('Could not determine a canonical 30-day month start');
};

const cleanupScenario = async (record, reason = 'manual cleanup') => {
  if (!record) {
    throw new Error('Scenario not found');
  }

  if (!stripe) {
    record.cleanup = {
      ...record.cleanup,
      status: 'skipped',
      requested_at: new Date().toISOString(),
      completed_at: new Date().toISOString(),
      errors: ['STRIPE_SECRET_KEY not configured'],
    };
    touchScenarioRecord(record);
    return record.cleanup;
  }

  if (record.cleanup.status === 'completed') {
    return record.cleanup;
  }

  record.cleanup = {
    ...record.cleanup,
    status: 'running',
    requested_at: new Date().toISOString(),
    reason,
    errors: [],
    deleted_resources: [],
  };
  touchScenarioRecord(record);

  const safelyDelete = async (label, action) => {
    try {
      await action();
      record.cleanup.deleted_resources.push(label);
    } catch (error) {
      if (error?.code === 'resource_missing') {
        record.cleanup.deleted_resources.push(`${label} (already missing)`);
        return;
      }

      record.cleanup.errors.push(`${label}: ${error.message}`);
    }
  };

  if (record.subscription_id) {
    await safelyDelete(`subscription:${record.subscription_id}`, async () => {
      await stripe.subscriptions.cancel(record.subscription_id);
    });
  }

  if (record.customer_id) {
    await safelyDelete(`customer:${record.customer_id}`, async () => {
      await stripe.customers.del(record.customer_id);
    });
  }

  if (record.test_clock_id) {
    await safelyDelete(`test_clock:${record.test_clock_id}`, async () => {
      await stripe.testHelpers.testClocks.del(record.test_clock_id);
    });
  }

  record.cleanup.status =
    record.cleanup.errors.length === 0 ? 'completed' : 'completed_with_errors';
  record.cleanup.completed_at = new Date().toISOString();
  touchScenarioRecord(record);

  return record.cleanup;
};

const runScenarioJob = async (record, config) => {
  const catalog = await getCatalog();
  ensureRuntimeReady(catalog);

  const pathMeta = PATH_DEFS[config.upgrade_path];
  const initialCouponCode =
    config.initial_discount === 'none' ? null : config.initial_discount;

  record.status = 'running';
  touchScenarioRecord(record);

  console.log('🚀 Running scenario:', logScenarioPrefix(record));

  try {
    const clockParams = {
      frozen_time: getCanonicalClockStart(),
      name: `Discount test — ${record.scenario_code}`,
    };
    const clock = await stripe.testHelpers.testClocks.create(clockParams);
    record.test_clock_id = clock.id;
    touchScenarioRecord(record);

    addScenarioStep(record, {
      step: 1,
      label: 'Create test clock',
      api_call: formatApiCall('testHelpers.testClocks.create', clockParams),
      result: {
        test_clock_id: clock.id,
        status: clock.status,
        frozen_time: clock.frozen_time,
        frozen_time_label: formatClockLabel(clock.frozen_time),
      },
      raw: clock,
    });

    const customerParams = {
      email: `test-${record.scenario_id}@example.com`,
      name: `Discount test ${record.scenario_code}`,
      payment_method: DEFAULT_TEST_PAYMENT_METHOD,
      test_clock: clock.id,
      invoice_settings: {
        default_payment_method: DEFAULT_TEST_PAYMENT_METHOD,
      },
      address: {
        country: DEFAULT_CUSTOMER_COUNTRY,
      },
      metadata: {
        demo: DEMO_TAG,
        scenario: record.scenario_id,
        scenario_code: record.scenario_code,
      },
    };
    const customer = await stripe.customers.create(customerParams);
    record.customer_id = customer.id;
    touchScenarioRecord(record);

    addScenarioStep(record, {
      step: 2,
      label: 'Create customer with default payment method',
      api_call: formatApiCall('customers.create', customerParams),
      result: {
        customer_id: customer.id,
        payment_method_id:
          customer.invoice_settings?.default_payment_method ||
          customerParams.invoice_settings.default_payment_method,
        default_payment_method:
          customer.invoice_settings?.default_payment_method ||
          customerParams.invoice_settings.default_payment_method,
      },
      raw: customer,
    });

    const createSubscriptionParams = buildCreateSubscriptionParams({
      customerId: customer.id,
      config,
      catalog,
    });

    const subscription = await stripe.subscriptions.create(createSubscriptionParams);
    record.subscription_id = subscription.id;
    touchScenarioRecord(record);
    console.log('✅ Subscription created:', subscription.id);

    const initialInvoiceRaw = await extractLatestInvoice(subscription);
    const initialInvoice = buildInvoiceSummary(initialInvoiceRaw);
    const beforeDiscount = getPrimaryDiscount(subscription);
    const beforeDiscountState = buildDiscountState({
      discount: beforeDiscount,
      couponCode: initialCouponCode,
      currentTime: clock.frozen_time,
      invoices: initialInvoiceRaw ? [initialInvoiceRaw] : [],
    });

    addScenarioStep(record, {
      step: 3,
      label: 'Create subscription (Day 0)',
      api_call: formatApiCall('subscriptions.create', createSubscriptionParams),
      result: {
        subscription_id: subscription.id,
        initial_plan: PRICE_DEFS[pathMeta.initial_plan_key].label,
        invoice: initialInvoice,
        discount_state: beforeDiscountState,
      },
      raw: {
        subscription,
        latest_invoice: initialInvoiceRaw,
      },
    });

    const upgradeTime = clock.frozen_time + PRORATION_ADVANCE_DAYS * DAY_IN_SECONDS;
    console.log(`⏰ Advancing clock to Day ${PRORATION_ADVANCE_DAYS}...`);
    await stripe.testHelpers.testClocks.advance(clock.id, { frozen_time: upgradeTime });
    const settledClock = await waitForClock(clock.id, upgradeTime);
    console.log(`✅ Clock at Day ${PRORATION_ADVANCE_DAYS}:`, settledClock.frozen_time);

    const invoicesAtUpgradePoint = await listCustomerInvoices(customer.id);
    const day0InvoiceRaw =
      invoicesAtUpgradePoint.find((invoice) => invoice.id === initialInvoiceRaw?.id) ||
      initialInvoiceRaw;

    addScenarioStep(record, {
      step: 4,
      label: `Advance clock to Day ${PRORATION_ADVANCE_DAYS}`,
      api_call: formatApiCall('testHelpers.testClocks.advance', clock.id, {
        frozen_time: upgradeTime,
      }),
      result: {
        frozen_time: settledClock.frozen_time,
        frozen_time_label: formatClockLabel(settledClock.frozen_time),
        initial_invoice: buildInvoiceSummary(day0InvoiceRaw),
        discount_state: buildDiscountState({
          discount: beforeDiscount,
          couponCode: initialCouponCode,
          currentTime: settledClock.frozen_time,
          invoices: invoicesAtUpgradePoint,
        }),
      },
      raw: {
        clock: settledClock,
        invoices: invoicesAtUpgradePoint,
      },
    });

    const upgradeParams = buildUpgradeParams({
      subscription,
      config,
      catalog,
    });

    const upgraded = await stripe.subscriptions.update(subscription.id, upgradeParams);
    const upgradeInvoiceRaw = await extractLatestInvoice(upgraded);
    const upgradeInvoice = buildInvoiceSummary(upgradeInvoiceRaw);
    if (upgradeInvoice) {
      upgradeInvoice.math = buildUpgradeInvoiceMath({
        config,
        subscriptionBefore: subscription,
        subscriptionAfter: upgraded,
        upgradeInvoiceRaw,
        beforeCouponCode: initialCouponCode,
        afterCouponCode: getDiscountCode(getPrimaryDiscount(upgraded), catalog),
      });
    }
    const invoicesAfterUpgrade = await listCustomerInvoices(customer.id);
    const afterDiscount = getPrimaryDiscount(upgraded);
    const afterDiscountCode = getDiscountCode(afterDiscount, catalog);
    const afterDiscountState = buildDiscountState({
      discount: afterDiscount,
      couponCode: afterDiscountCode,
      currentTime: settledClock.frozen_time,
      invoices: invoicesAfterUpgrade,
    });
    const outcome = buildDiscountOutcome({
      beforeDiscount,
      afterDiscount,
      beforeCode: initialCouponCode,
      afterCode: afterDiscountCode,
      replaceWith: config.replace_with,
    });

    addScenarioStep(record, {
      step: 5,
      label: 'Upgrade subscription',
      api_call: formatApiCall('subscriptions.update', subscription.id, upgradeParams),
      result: {
        subscription_id: upgraded.id,
        upgraded_plan: PRICE_DEFS[pathMeta.upgraded_plan_key].label,
        discount_outcome: outcome,
        invoice: upgradeInvoice,
        discount_state_before: beforeDiscountState,
        discount_state_after: afterDiscountState,
      },
      raw: {
        subscription_before_upgrade: subscription,
        subscription_after_upgrade: upgraded,
        upgrade_invoice: upgradeInvoiceRaw,
      },
    });

    const upcomingPreviewParams = {
      customer: customer.id,
      subscription: subscription.id,
    };
    const upcomingRaw = await createInvoicePreview(upcomingPreviewParams);
    const upcomingInvoice = buildInvoiceSummary(upcomingRaw);

    addScenarioStep(record, {
      step: 6,
      label: 'Upcoming invoice (next billing cycle)',
      api_call: formatApiCall('invoices.createPreview', upcomingPreviewParams),
      result: {
        invoice: upcomingInvoice,
        discount_state: afterDiscountState,
      },
      raw: upcomingRaw,
    });

    record.artifacts = {
      invoices: cloneJson(
        [day0InvoiceRaw, upgradeInvoiceRaw].filter(Boolean).map((invoice) => ({
          ...buildInvoiceSummary(invoice),
          raw: cloneJson(invoice),
        }))
      ),
      upcoming_invoice: cloneJson({
        ...upcomingInvoice,
        raw: cloneJson(upcomingRaw),
      }),
    };
    record.summary = buildSummary({
      record,
      config,
      initialInvoice,
      upgradeInvoice,
      upcomingInvoice,
      outcome,
      beforeDiscountState,
      afterDiscountState,
    });
    record.matrix_row = buildMatrixRow({
      record,
      config,
      upgradeInvoice,
      upcomingInvoice,
      outcome,
      afterDiscountState,
    });
    record.status = 'completed';
    touchScenarioRecord(record);

    return record;
  } catch (error) {
    console.error('❌ Scenario failed:', error.message);
    record.status = 'failed';
    record.error = {
      message: error.message,
      type: error.type || null,
      code: error.code || null,
    };
    touchScenarioRecord(record);

    await cleanupScenario(record, 'automatic cleanup after failure');
    throw error;
  }
};

const respondWithScenario = (res, record) => {
  const payload = cloneJson(record);

  if (record.status === 'failed') {
    return res.status(500).json(payload);
  }

  if (record.status === 'running' || record.status === 'queued') {
    return res.status(202).json(payload);
  }

  return res.json(payload);
};

router.get('/config', async (req, res) => {
  try {
    const catalog = await getCatalog();
    res.json(buildUiConfig(catalog));
  } catch (error) {
    res.json(buildUiConfig(null, error.message));
  }
});

router.get('/scenarios/:id', (req, res) => {
  const record = getScenarioRecord(req.params.id);

  if (!record) {
    return res.status(404).json({ error: 'Scenario not found' });
  }

  return respondWithScenario(res, record);
});

router.post('/scenarios/run', async (req, res) => {
  let config;

  try {
    config = normalizeScenarioInput(req.body || {});
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }

  const asyncMode = Boolean(req.body?.async);
  const record = createScenarioRecord(config);

  if (asyncMode) {
    runScenarioJob(record, config).catch(() => {});
    return res.status(202).json(cloneJson(record));
  }

  try {
    await runScenarioJob(record, config);
    return res.json(cloneJson(record));
  } catch (error) {
    return res.status(500).json(cloneJson(record));
  }
});

router.get('/scenarios/:id/invoices', async (req, res) => {
  const record = getScenarioRecord(req.params.id);

  if (!record) {
    return res.status(404).json({ error: 'Scenario not found' });
  }

  try {
    if (stripe && record.customer_id && !record.cleanup.deleted_resources.includes(`customer:${record.customer_id}`)) {
      const invoices = await listCustomerInvoices(record.customer_id);
      return res.json({
        scenario_id: record.scenario_id,
        invoices: invoices.map((invoice) => buildInvoiceSummary(invoice)),
      });
    }

    return res.json({
      scenario_id: record.scenario_id,
      invoices: record.artifacts.invoices || [],
    });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

router.get('/scenarios/:id/upcoming-invoice', async (req, res) => {
  const record = getScenarioRecord(req.params.id);

  if (!record) {
    return res.status(404).json({ error: 'Scenario not found' });
  }

  try {
    if (
      stripe &&
      record.customer_id &&
      record.subscription_id &&
      !record.cleanup.deleted_resources.includes(`customer:${record.customer_id}`)
    ) {
      const previewParams = {
        customer: record.customer_id,
        subscription: record.subscription_id,
      };
      const upcoming = await createInvoicePreview(previewParams);

      return res.json({
        scenario_id: record.scenario_id,
        upcoming_invoice: buildInvoiceSummary(upcoming),
      });
    }

    return res.json({
      scenario_id: record.scenario_id,
      upcoming_invoice: record.artifacts.upcoming_invoice,
    });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

router.delete('/scenarios/:id', async (req, res) => {
  const record = getScenarioRecord(req.params.id);

  if (!record) {
    return res.status(404).json({ error: 'Scenario not found' });
  }

  try {
    const cleanup = await cleanupScenario(record, 'manual cleanup');
    return res.json({
      scenario_id: record.scenario_id,
      cleanup,
    });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

module.exports = router;
