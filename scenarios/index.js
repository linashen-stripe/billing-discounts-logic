const fs = require('fs');
const path = require('path');

const PRICE_KEYS = ['basic-monthly', 'pro-monthly', 'basic-yearly'];
const COUPON_KEYS = ['D1', 'D2', 'D3', 'D4'];

const ACTION_ORDER = {
  inherit: 1,
  same: 2,
  replace: 3,
  remove: 4,
};

const CANONICAL_REPLACEMENTS = {
  D1: 'D3',
  D2: 'D4',
  D3: 'D1',
  D4: 'D2',
};

const PRICE_DEFS = {
  'basic-monthly': {
    key: 'basic-monthly',
    code: 'P1',
    name: 'Basic Monthly',
    amount: 10000,
    currency: 'usd',
    interval: 'month',
    label: 'Basic Monthly ($100/mo)',
  },
  'pro-monthly': {
    key: 'pro-monthly',
    code: 'P2',
    name: 'Pro Monthly',
    amount: 15000,
    currency: 'usd',
    interval: 'month',
    label: 'Pro Monthly ($150/mo)',
  },
  'basic-yearly': {
    key: 'basic-yearly',
    code: 'P3',
    name: 'Basic Yearly',
    amount: 100000,
    currency: 'usd',
    interval: 'year',
    label: 'Basic Yearly ($1000/yr)',
  },
};

const COUPON_DEFS = {
  D1: {
    code: 'D1',
    name: 'Duration-month-flat',
    label: 'D1 — $20 off for 3 calendar months',
    short_label: 'D1 $20 / 3mo',
    value_label: '$20 off',
    amount_off: 2000,
    tracking_type: 'duration_months',
    duration_in_months: 3,
  },
  D2: {
    code: 'D2',
    name: 'Duration-month-pct',
    label: 'D2 — 20% off for 3 calendar months',
    short_label: 'D2 20% / 3mo',
    value_label: '20% off',
    percent_off: 20,
    tracking_type: 'duration_months',
    duration_in_months: 3,
  },
  D3: {
    code: 'D3',
    name: 'Service-period-flat',
    label: 'D3 — $20 off for 3 monthly service periods',
    short_label: 'D3 $20 / 3x1mo SPC',
    value_label: '$20 off',
    amount_off: 2000,
    tracking_type: 'service_period',
    service_period: {
      interval: 'month',
      interval_count: 1,
      iterations: {
        count: 3,
        type: 'count',
      },
    },
  },
  D4: {
    code: 'D4',
    name: 'Service-period-pct',
    label: 'D4 — 20% off for 3 monthly service periods',
    short_label: 'D4 20% / 3x1mo SPC',
    value_label: '20% off',
    percent_off: 20,
    tracking_type: 'service_period',
    service_period: {
      interval: 'month',
      interval_count: 1,
      iterations: {
        count: 3,
        type: 'count',
      },
    },
  },
};

const PATH_DEFS = {
  A: {
    code: 'A',
    short_label: 'M→M',
    label: 'A: Basic Monthly → Pro Monthly',
    initial_plan_key: 'basic-monthly',
    upgraded_plan_key: 'pro-monthly',
    billing_note: 'No billing anchor reset.',
  },
  B: {
    code: 'B',
    short_label: 'M→Y',
    label: 'B: Basic Monthly → Basic Yearly',
    initial_plan_key: 'basic-monthly',
    upgraded_plan_key: 'basic-yearly',
    billing_note: 'Billing anchor resets to now.',
  },
};

const ACTION_DEFS = {
  inherit: {
    key: 'inherit',
    label: 'Omit discounts on update. Stripe keeps the existing subscription discount attached.',
    short_label: 'Inherit',
  },
  same: {
    key: 'same',
    label: 'Pass the same coupon again in discounts[]. Stripe treats it as an explicit re-apply.',
    short_label: 'Same',
  },
  replace: {
    key: 'replace',
    label: 'Pass a different coupon in discounts[]. The old discount is replaced with the new one.',
    short_label: 'Replace',
  },
  remove: {
    key: 'remove',
    label: 'Send discounts: [] on update to clear the subscription discount.',
    short_label: 'Remove',
  },
};

const SCENARIO_DIRECTORY = __dirname;
const BOB_SCENARIO_DIRECTORY = path.join(__dirname, 'bob');

const buildScenarioCode = ({
  initial_discount,
  upgrade_path,
  discount_action,
  replace_with,
}) => {
  if (initial_discount !== 'none' && ACTION_ORDER[discount_action]) {
    if (
      discount_action !== 'replace' ||
      CANONICAL_REPLACEMENTS[initial_discount] === replace_with
    ) {
      return `${upgrade_path}-${initial_discount}-${ACTION_ORDER[discount_action]}`;
    }
  }

  const segments = [
    upgrade_path,
    initial_discount,
    discount_action,
    replace_with || 'none',
  ];

  return `CUSTOM-${segments.join('-')}`;
};

const normalizeScenarioDefinition = (
  input = {},
  { requireScenarioCode = false } = {}
) => {
  const initial_discount = input.initial_discount || 'none';
  const upgrade_path = input.upgrade_path || 'A';
  const discount_action = input.discount_action || 'inherit';
  const replace_with = input.replace_with || null;

  if (initial_discount !== 'none' && !COUPON_DEFS[initial_discount]) {
    throw new Error(`Unsupported initial_discount "${initial_discount}"`);
  }

  if (!PATH_DEFS[upgrade_path]) {
    throw new Error(`Unsupported upgrade_path "${upgrade_path}"`);
  }

  if (!ACTION_DEFS[discount_action]) {
    throw new Error(`Unsupported discount_action "${discount_action}"`);
  }

  if (discount_action === 'same' && initial_discount === 'none') {
    throw new Error('discount_action "same" requires an initial discount');
  }

  if (discount_action === 'replace' && !COUPON_DEFS[replace_with]) {
    throw new Error('discount_action "replace" requires a valid replace_with coupon');
  }

  const trimmedScenarioCode =
    typeof input.scenario_code === 'string' && input.scenario_code.trim()
      ? input.scenario_code.trim()
      : null;

  if (requireScenarioCode && !trimmedScenarioCode) {
    throw new Error('Scenario definitions loaded from files must include scenario_code');
  }

  return {
    scenario_code:
      trimmedScenarioCode ||
      buildScenarioCode({
        initial_discount,
        upgrade_path,
        discount_action,
        replace_with,
      }),
    initial_discount,
    upgrade_path,
    discount_action,
    replace_with,
  };
};

const generateCoreScenarioDefinitions = () => {
  const scenarios = [];

  for (const upgradePath of Object.keys(PATH_DEFS)) {
    for (const couponCode of COUPON_KEYS) {
      scenarios.push({
        initial_discount: couponCode,
        upgrade_path: upgradePath,
        discount_action: 'inherit',
        replace_with: null,
      });
      scenarios.push({
        initial_discount: couponCode,
        upgrade_path: upgradePath,
        discount_action: 'same',
        replace_with: null,
      });
      scenarios.push({
        initial_discount: couponCode,
        upgrade_path: upgradePath,
        discount_action: 'replace',
        replace_with: CANONICAL_REPLACEMENTS[couponCode],
      });
      scenarios.push({
        initial_discount: couponCode,
        upgrade_path: upgradePath,
        discount_action: 'remove',
        replace_with: null,
      });
    }
  }

  return scenarios.map((scenario) => normalizeScenarioDefinition(scenario));
};

const parseScenarioFilePayload = (payload) => {
  if (Array.isArray(payload)) {
    return payload;
  }

  if (Array.isArray(payload?.scenarios)) {
    return payload.scenarios;
  }

  if (payload && typeof payload === 'object') {
    return [payload];
  }

  return [];
};

const loadBobScenarioDefinitions = () => {
  if (!fs.existsSync(BOB_SCENARIO_DIRECTORY)) {
    return [];
  }

  const files = fs
    .readdirSync(BOB_SCENARIO_DIRECTORY)
    .filter((filename) => filename.endsWith('.json'))
    .sort();

  return files.flatMap((filename) => {
    const filepath = path.join(BOB_SCENARIO_DIRECTORY, filename);
    const payload = JSON.parse(fs.readFileSync(filepath, 'utf8'));

    return parseScenarioFilePayload(payload).map((scenario) => ({
      ...normalizeScenarioDefinition(scenario, { requireScenarioCode: true }),
      source_file: filename,
      source: 'bob',
    }));
  });
};

const listAllScenarioDefinitions = () => {
  const scenarios = [
    ...generateCoreScenarioDefinitions(),
    ...loadBobScenarioDefinitions(),
  ];
  const seenScenarioCodes = new Set();

  for (const scenario of scenarios) {
    if (seenScenarioCodes.has(scenario.scenario_code)) {
      throw new Error(
        `Duplicate scenario_code "${scenario.scenario_code}" found in scenario catalog`
      );
    }

    seenScenarioCodes.add(scenario.scenario_code);
  }

  return scenarios;
};

const findScenarioDefinition = (scenarioCode) =>
  listAllScenarioDefinitions().find(
    (scenario) => scenario.scenario_code === scenarioCode
  ) || null;

const normalizeScenarioInput = (body = {}) => {
  const requestedScenarioCode =
    typeof body.scenario_code === 'string' && body.scenario_code.trim()
      ? body.scenario_code.trim()
      : null;
  const preset = requestedScenarioCode
    ? findScenarioDefinition(requestedScenarioCode)
    : null;

  if (
    requestedScenarioCode &&
    !preset &&
    !body.initial_discount &&
    !body.upgrade_path &&
    !body.discount_action &&
    !body.replace_with
  ) {
    throw new Error(`Scenario "${requestedScenarioCode}" not found in scenario catalog`);
  }

  return normalizeScenarioDefinition({
    scenario_code: requestedScenarioCode,
    initial_discount: body.initial_discount || preset?.initial_discount || 'none',
    upgrade_path: body.upgrade_path || preset?.upgrade_path || 'A',
    discount_action: body.discount_action || preset?.discount_action || 'inherit',
    replace_with:
      body.replace_with !== undefined
        ? body.replace_with
        : preset?.replace_with || null,
  });
};

module.exports = {
  ACTION_DEFS,
  COUPON_DEFS,
  COUPON_KEYS,
  PATH_DEFS,
  PRICE_DEFS,
  PRICE_KEYS,
  BOB_SCENARIO_DIRECTORY,
  SCENARIO_DIRECTORY,
  buildScenarioCode,
  findScenarioDefinition,
  generateCoreScenarioDefinitions,
  listAllScenarioDefinitions,
  loadBobScenarioDefinitions,
  normalizeScenarioDefinition,
  normalizeScenarioInput,
};
