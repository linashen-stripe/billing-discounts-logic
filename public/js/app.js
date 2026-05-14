const state = {
  config: null,
  isRunningSingle: false,
  isRunningAll: false,
  activePollToken: 0,
  lastScenarioRecord: null,
  selectedScenarioId: null,
  matrixRows: [],
  runtimeMode: 'default',
  runtimeSecretKey: '',
  appliedRuntimeSignature: null,
};

const SELECTED_SCENARIO_STORAGE_KEY = 'billing-discounts.selected-scenario-id';
const LOCAL_RECORD_CACHE_PREFIX = 'billing-discounts.cached-records.v1';

const DEFAULT_FORM = {
  initial_discount: 'D1',
  upgrade_path: 'A',
  discount_action: 'inherit',
  replace_with: 'D3',
};

const ACTION_MATRIX_SUFFIX = {
  inherit: 1,
  same: 2,
  replace: 3,
  remove: 4,
};

const DAY_IN_SECONDS = 24 * 60 * 60;
const STEP_COUNT = 6;
const PRORATION_ADVANCE_DAYS = 15;

const byId = (id) => document.getElementById(id);

const escapeHtml = (value) =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const readPersistedScenarioId = () => {
  try {
    return window.localStorage.getItem(SELECTED_SCENARIO_STORAGE_KEY);
  } catch {
    return null;
  }
};

const persistScenarioId = (scenarioId) => {
  try {
    if (scenarioId) {
      window.localStorage.setItem(SELECTED_SCENARIO_STORAGE_KEY, scenarioId);
      return;
    }

    window.localStorage.removeItem(SELECTED_SCENARIO_STORAGE_KEY);
  } catch {
    // Ignore storage failures in restricted browser contexts.
  }
};

const cloneJson = (value) => JSON.parse(JSON.stringify(value));

const getRuntimeSignature = (payload) =>
  JSON.stringify(payload || buildRuntimeAuthPayload());

const getRecordCacheStorageKey = (namespace) =>
  `${LOCAL_RECORD_CACHE_PREFIX}.${namespace || 'default'}`;

const readLocalRecordCache = (namespace) => {
  try {
    const raw = window.localStorage.getItem(getRecordCacheStorageKey(namespace));
    if (!raw) return [];

    const parsed = JSON.parse(raw);
    const records = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.records)
        ? parsed.records
        : [];

    return records.filter((record) => record && typeof record.scenario_code === 'string');
  } catch {
    return [];
  }
};

const writeLocalRecordCache = (namespace, records) => {
  try {
    window.localStorage.setItem(
      getRecordCacheStorageKey(namespace),
      JSON.stringify({
        version: 1,
        updated_at: new Date().toISOString(),
        records,
      })
    );
  } catch {
    // Ignore local cache write failures.
  }
};

const getActiveCacheNamespace = () =>
  state.config?.runtime?.cache_namespace || state.runtimeMode || 'default';

const persistScenarioRecord = (record) => {
  if (!record?.scenario_code) return;

  const namespace =
    record.runtime?.cache_namespace || getActiveCacheNamespace();
  const existing = readLocalRecordCache(namespace);
  const byScenarioCode = new Map(
    existing.map((entry) => [entry.scenario_code, entry])
  );
  const nextRecord = cloneJson(record);

  byScenarioCode.set(nextRecord.scenario_code, nextRecord);

  writeLocalRecordCache(
    namespace,
    Array.from(byScenarioCode.values()).sort((left, right) =>
      String(right.updated_at || '').localeCompare(String(left.updated_at || ''))
    )
  );
};

const formatCurrency = (amount, currency = 'usd') => {
  if (amount == null || Number.isNaN(amount)) return '—';

  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: (currency || 'usd').toUpperCase(),
  }).format(amount / 100);
};

const formatDayCount = (value) => {
  if (value == null || Number.isNaN(value)) return '—';
  return Number.isInteger(value) ? String(value) : String(value);
};

const formatDateTime = (value) => {
  if (!value) return '—';

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);

  return new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'UTC',
  }).format(date) + ' UTC';
};

const outcomeClass = (code) => {
  if (!code) return '';
  return `is-${code}`;
};

const pluralize = (count, singular, plural = `${singular}s`) =>
  Number(count) === 1 ? singular : plural;

const normalizeDateValue = (value) => {
  if (value == null) return null;

  const date =
    typeof value === 'number'
      ? new Date(value * 1000)
      : new Date(value);

  return Number.isNaN(date.getTime()) ? null : date;
};

const formatDate = (value) => {
  const date = normalizeDateValue(value);
  if (!date) return '—';

  return new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeZone: 'UTC',
  }).format(date);
};

const getDaySpan = (startValue, endValue) => {
  if (
    typeof startValue !== 'number' ||
    typeof endValue !== 'number' ||
    endValue <= startValue
  ) {
    return null;
  }

  const days = (endValue - startValue) / DAY_IN_SECONDS;
  return Number.isInteger(days) ? days : Number(days.toFixed(2));
};

const formatPeriodWindow = (startValue, endValue, dayCount = null) => {
  const startLabel = formatDate(startValue);
  const endLabel = formatDate(endValue);

  if (startLabel === '—' || endLabel === '—') return '—';

  const suffix =
    dayCount == null || Number.isNaN(dayCount)
      ? ''
      : ` (${formatDayCount(dayCount)} ${pluralize(dayCount, 'day')})`;

  return `${startLabel} → ${endLabel}${suffix}`;
};

const formatServicePeriodCadence = (discountState) => {
  const interval = discountState?.service_period_interval;
  const intervalCount = Number(discountState?.service_period_interval_count || 1);

  if (!interval) return '—';

  return `${intervalCount} ${pluralize(intervalCount, interval)}`;
};

const addIntervalToUtcDate = (date, interval, intervalCount = 1) => {
  const next = new Date(date.getTime());
  const count = Number(intervalCount || 1);

  switch (interval) {
    case 'day':
      next.setUTCDate(next.getUTCDate() + count);
      break;
    case 'week':
      next.setUTCDate(next.getUTCDate() + count * 7);
      break;
    case 'month':
      next.setUTCMonth(next.getUTCMonth() + count);
      break;
    case 'year':
      next.setUTCFullYear(next.getUTCFullYear() + count);
      break;
    default:
      return null;
  }

  return next;
};

const resolveServicePeriodAnchor = (discountState) =>
  discountState?.service_period_start_date ??
  discountState?.service_period_anchored_at ??
  discountState?.start ??
  null;

const getServicePeriodWindow = (discountState, targetSeconds) => {
  if (
    !discountState ||
    discountState.tracking_type !== 'service_period' ||
    typeof targetSeconds !== 'number'
  ) {
    return null;
  }

  const interval = discountState.service_period_interval;
  const intervalCount = Number(discountState.service_period_interval_count || 1);
  const anchorSeconds = resolveServicePeriodAnchor(discountState);
  const iterationType = discountState.service_period_iterations_type;
  const iterationCount = Number(discountState.service_period_iterations_count || 0);
  const maxWindows =
    iterationType === 'count' && iterationCount > 0 ? iterationCount : 240;

  if (!interval || typeof anchorSeconds !== 'number') {
    return null;
  }

  let windowStart = new Date(anchorSeconds * 1000);

  for (let index = 0; index < maxWindows; index += 1) {
    const windowEnd = addIntervalToUtcDate(windowStart, interval, intervalCount);

    if (!windowEnd) {
      return null;
    }

    const startSeconds = Math.floor(windowStart.getTime() / 1000);
    const endSeconds = Math.floor(windowEnd.getTime() / 1000);

    if (targetSeconds >= startSeconds && targetSeconds < endSeconds) {
      return {
        start: startSeconds,
        end: endSeconds,
        day_count: getDaySpan(startSeconds, endSeconds),
      };
    }

    if (targetSeconds < startSeconds) {
      return null;
    }

    windowStart = windowEnd;
  }

  return null;
};

const getRelatedChargeWindowDays = (term, allTerms = []) => {
  if (!Array.isArray(allTerms) || !term?.plan_label) return null;

  const matchingTerms = allTerms.filter(
    (candidate) =>
      candidate?.kind === term.kind &&
      candidate?.plan_label === term.plan_label &&
      candidate?.label === term.label &&
      typeof candidate?.period_days === 'number'
  );

  const totalDays = matchingTerms.reduce(
    (sum, candidate) => sum + (candidate.period_days || 0),
    0
  );

  return totalDays > 0 ? totalDays : null;
};

const getMathBaseAmount = (term) => {
  if (typeof term?.base_amount === 'number' && !Number.isNaN(term.base_amount)) {
    return term.base_amount;
  }

  if (
    typeof term?.undiscounted_amount === 'number' &&
    !Number.isNaN(term.undiscounted_amount)
  ) {
    return term.undiscounted_amount;
  }

  if (typeof term?.full_amount === 'number' && !Number.isNaN(term.full_amount)) {
    return term.full_amount;
  }

  return Math.abs(term?.amount || 0);
};

const buildMathBaseExpression = (term, fallbackCurrency = 'usd', context = {}) => {
  const currency = term.currency || fallbackCurrency;
  const baseAmount = getMathBaseAmount(term);

  if (
    term.is_proration &&
    typeof term.full_amount === 'number' &&
    term.fraction_numerator_days != null &&
    term.fraction_denominator_days != null
  ) {
    return `${formatCurrency(term.full_amount, currency)} × (${formatDayCount(
      term.fraction_numerator_days
    )} / ${formatDayCount(term.fraction_denominator_days)} days)`;
  }

  if (
    term?.kind !== 'credit' &&
    !term?.is_proration &&
    typeof term?.full_amount === 'number' &&
    typeof term?.period_days === 'number'
  ) {
    const relatedChargeWindowDays = getRelatedChargeWindowDays(term, context.terms);

    if (
      typeof relatedChargeWindowDays === 'number' &&
      relatedChargeWindowDays > term.period_days
    ) {
      const expectedBaseAmount = Math.round(
        (term.full_amount * term.period_days) / relatedChargeWindowDays
      );

      if (Math.abs(expectedBaseAmount - baseAmount) <= 1) {
        return `${formatCurrency(term.full_amount, currency)} × (${formatDayCount(
          term.period_days
        )} / ${formatDayCount(relatedChargeWindowDays)} days)`;
      }
    }
  }

  return formatCurrency(baseAmount, currency);
};

const getTermVisibleDiscountAmount = (term) =>
  Math.max((term?.line_discount_amount || 0) + (term?.embedded_discount_amount || 0), 0);

const buildInlineDiscountExpression = (term, fallbackCurrency = 'usd', context = {}) => {
  const currency = term.currency || fallbackCurrency;
  const visibleDiscountAmount = getTermVisibleDiscountAmount(term);

  if (visibleDiscountAmount <= 0) return null;

  if (
    term?.discount_type === 'amount_off' &&
    typeof term?.discount_amount === 'number' &&
    !Number.isNaN(term.discount_amount)
  ) {
    if (
      term?.is_proration &&
      typeof term?.fraction_numerator_days === 'number' &&
      typeof term?.fraction_denominator_days === 'number' &&
      term.fraction_denominator_days > 0
    ) {
      const expectedDiscountAmount = Math.round(
        (term.discount_amount * term.fraction_numerator_days) / term.fraction_denominator_days
      );

      if (Math.abs(expectedDiscountAmount - visibleDiscountAmount) <= 1) {
        return `${formatCurrency(term.discount_amount, currency)} × (${formatDayCount(
          term.fraction_numerator_days
        )} / ${formatDayCount(term.fraction_denominator_days)} days)`;
      }
    }

    if (
      context.discountState?.tracking_type === 'service_period' &&
      typeof term?.period_start === 'number' &&
      typeof term?.period_days === 'number'
    ) {
      const servicePeriodWindow = getServicePeriodWindow(
        context.discountState,
        term.period_start
      );

      if (servicePeriodWindow?.day_count) {
        const expectedDiscountAmount = Math.round(
          (term.discount_amount * term.period_days) / servicePeriodWindow.day_count
        );

        if (Math.abs(expectedDiscountAmount - visibleDiscountAmount) <= 1) {
          if (
            Math.abs(term.discount_amount - visibleDiscountAmount) <= 1 &&
            Math.abs(servicePeriodWindow.day_count - term.period_days) <= 0.01
          ) {
            return formatCurrency(term.discount_amount, currency);
          }

          return `${formatCurrency(term.discount_amount, currency)} × (${formatDayCount(
            term.period_days
          )} / ${formatDayCount(servicePeriodWindow.day_count)} days in this SPC window)`;
        }
      }
    }

    if (Math.abs(term.discount_amount - visibleDiscountAmount) <= 1) {
      return formatCurrency(term.discount_amount, currency);
    }
  }

  if (
    term?.discount_type === 'percent_off' &&
    typeof term?.percent_off === 'number' &&
    !Number.isNaN(term.percent_off)
  ) {
    const baseAmount = getUndiscountedAbsoluteAmount(term);
    const expectedDiscountAmount = Math.round((baseAmount * term.percent_off) / 100);

    if (Math.abs(expectedDiscountAmount - visibleDiscountAmount) <= 1) {
      return `(${buildMathBaseExpression(term, fallbackCurrency, context)} × ${
        term.percent_off
      }%)`;
    }
  }

  return null;
};

const buildEmbeddedDiscountDetail = (term, fallbackCurrency = 'usd') => {
  if ((term?.embedded_discount_amount || 0) <= 0) return '';
  if (buildInlineDiscountExpression(term, fallbackCurrency)) return '';

  const currency = term.currency || fallbackCurrency;
  const amount = formatCurrency(term.embedded_discount_amount, currency);

  return term.kind === 'credit'
    ? `This credit is smaller by ${amount} because the old plan was already discounted.`
    : `This line already includes ${amount} of discount.`;
};

const getDisplayedTermAbsoluteAmount = (term) =>
  Math.max(Math.abs(term?.amount || 0) - (term?.line_discount_amount || 0), 0);

const buildMathTermResultLabel = (term, fallbackCurrency = 'usd') => {
  const currency = term.currency || fallbackCurrency;
  const displayedAmount = getDisplayedTermAbsoluteAmount(term);

  if (term.kind === 'credit') {
    return `${formatCurrency(displayedAmount, currency)} credit`;
  }

  if ((term?.line_discount_amount || 0) > 0) {
    return `${formatCurrency(displayedAmount, currency)} on invoice`;
  }

  return formatCurrency(displayedAmount, currency);
};

const getDisplayedTermSignedAmount = (term) => {
  const displayedAmount = getDisplayedTermAbsoluteAmount(term);
  return term?.kind === 'credit' || (term?.amount || 0) < 0
    ? -displayedAmount
    : displayedAmount;
};

const buildMathTermExpression = (term, fallbackCurrency = 'usd', context = {}) => {
  const currency = term.currency || fallbackCurrency;
  const baseExpression = buildMathBaseExpression(term, fallbackCurrency, context);
  const fragments = [baseExpression];
  const inlineDiscountExpression = buildInlineDiscountExpression(
    term,
    fallbackCurrency,
    context
  );

  if (inlineDiscountExpression) {
    fragments.push(`- ${inlineDiscountExpression}`);
  } else {
    if ((term.line_discount_amount || 0) > 0) {
      fragments.push(`- ${formatCurrency(term.line_discount_amount, currency)} discount`);
    }

    if ((term.embedded_discount_amount || 0) > 0) {
      fragments.push(
        `- ${formatCurrency(term.embedded_discount_amount, currency)} ${
          term.kind === 'credit' ? 'reduced credit' : 'discount'
        }`
      );
    }
  }

  return fragments.join(' ');
};

const buildServicePeriodTermDetail = (term, context = {}) => {
  if (
    context.discountState?.tracking_type !== 'service_period' ||
    typeof term?.period_start !== 'number'
  ) {
    return '';
  }

  const servicePeriodWindow = getServicePeriodWindow(context.discountState, term.period_start);
  if (!servicePeriodWindow) {
    return '';
  }

  const label = formatPeriodWindow(
    servicePeriodWindow.start,
    servicePeriodWindow.end,
    servicePeriodWindow.day_count
  );

  return label === '—' ? '' : `SPC window: ${label}`;
};

const buildMathHeadline = (math, fallbackCurrency = 'usd') => {
  const currency = math.currency || fallbackCurrency;
  const parts = math.terms.map((term, index) => {
    const signedAmount = getDisplayedTermSignedAmount(term);
    const amountLabel = term.kind === 'credit'
      ? `${formatCurrency(Math.abs(signedAmount), term.currency || currency)} credit`
      : formatCurrency(Math.abs(signedAmount), term.currency || currency);

    if (index === 0) {
      return signedAmount < 0 ? `-${amountLabel}` : amountLabel;
    }

    return `${signedAmount < 0 ? '-' : '+'} ${amountLabel}`;
  });

  const displayedTermsTotal = (math.terms || []).reduce(
    (total, term) => total + getDisplayedTermSignedAmount(term),
    0
  );
  const headlineResidual = displayedTermsTotal - (math.total || 0);

  if (Math.abs(headlineResidual) > 1) {
    parts.push(
      `${headlineResidual > 0 ? '-' : '+'} ${formatCurrency(
        Math.abs(headlineResidual),
        currency
      )} invoice adjustment`
    );
  }

  return `${formatCurrency(math.total, currency)} = ${parts.join(' ')}`;
};

const getTermWindowLabel = (term) =>
  formatPeriodWindow(
    term?.period_start_at || term?.period_start,
    term?.period_end_at || term?.period_end,
    term?.period_days ?? term?.fraction_numerator_days ?? null
  );

const hasVisibleTermDiscount = (term) =>
  (term?.line_discount_amount || 0) > 0 ||
  (term?.embedded_discount_amount || 0) > 0 ||
  (term?.invoice_total_discount_effect || 0) > 0;

const getUndiscountedAbsoluteAmount = (term) => {
  if (term?.base_amount != null) {
    return term.base_amount;
  }

  if (term?.undiscounted_amount != null) {
    return term.undiscounted_amount;
  }

  if (
    typeof term?.full_amount !== 'number' ||
    Number.isNaN(term.full_amount)
  ) {
    return Math.abs(term?.amount || 0);
  }

  if (
    term?.is_proration &&
    typeof term?.fraction_numerator_days === 'number' &&
    typeof term?.fraction_denominator_days === 'number' &&
    term.fraction_denominator_days > 0
  ) {
    return Math.round(
      (term.full_amount * term.fraction_numerator_days) / term.fraction_denominator_days
    );
  }

  return term.full_amount;
};

function analyzeUpgradeMath(math, invoiceLevelDiscountFallback = 0) {
  if (!math?.terms?.length) return null;

  const invoiceLevelDiscountAmount =
    math.invoice_level_discount_amount ?? invoiceLevelDiscountFallback ?? 0;
  const terms = math.terms.map((term) => {
    const lineDiscountAmount = term.line_discount_amount || 0;
    const embeddedDiscountAmount =
      term.embedded_discount_amount ??
      Math.max(
        getUndiscountedAbsoluteAmount(term) - Math.abs(term.amount || 0) - lineDiscountAmount,
        0
      );
    const invoiceLevelDiscountEffect =
      term.invoice_level_discount_effect ??
      (term.kind === 'credit' ? -lineDiscountAmount : lineDiscountAmount);

    return {
      ...term,
      line_discount_amount: lineDiscountAmount,
      undiscounted_amount: getUndiscountedAbsoluteAmount(term),
      embedded_discount_amount: embeddedDiscountAmount,
      invoice_level_discount_effect: invoiceLevelDiscountEffect,
      invoice_total_discount_effect:
        term.invoice_total_discount_effect ??
        invoiceLevelDiscountEffect +
          (term.kind === 'credit' ? -embeddedDiscountAmount : embeddedDiscountAmount),
    };
  });

  const embeddedChargeDiscountAmount =
    math.embedded_charge_discount_amount ??
    terms
      .filter((term) => term.kind !== 'credit')
      .reduce((total, term) => total + (term.embedded_discount_amount || 0), 0);

  const embeddedCreditDiscountAmount =
    math.embedded_credit_discount_amount ??
    terms
      .filter((term) => term.kind === 'credit')
      .reduce((total, term) => total + (term.embedded_discount_amount || 0), 0);

  const embeddedDiscountAmount =
    math.embedded_discount_amount ??
    embeddedChargeDiscountAmount + embeddedCreditDiscountAmount;

  const grossDiscountAmount =
    math.gross_discount_amount ?? invoiceLevelDiscountAmount + embeddedDiscountAmount;

  const netDiscountEffect =
    math.net_discount_effect ??
    terms.reduce(
      (total, term) => total + (term.invoice_total_discount_effect || 0),
      0
    );

  return {
    ...math,
    invoice_level_discount_amount: invoiceLevelDiscountAmount,
    embedded_charge_discount_amount: embeddedChargeDiscountAmount,
    embedded_credit_discount_amount: embeddedCreditDiscountAmount,
    embedded_discount_amount: embeddedDiscountAmount,
    gross_discount_amount: grossDiscountAmount,
    net_discount_effect: netDiscountEffect,
    terms,
  };
}

function buildMathWindowContext(math) {
  const chargeTerms = (math?.terms || []).filter(
    (term) =>
      term.kind !== 'credit' &&
      (term.period_start_at || term.period_start) &&
      (term.period_end_at || term.period_end)
  );

  const uniqueWindows = Array.from(
    new Set(
      chargeTerms.map(
        (term) =>
          `${term.period_start_at || term.period_start}|${term.period_end_at || term.period_end}`
      )
    )
  );

  if (uniqueWindows.length <= 1) {
    return null;
  }

  const discountedChargeCount = chargeTerms.filter(hasVisibleTermDiscount).length;

  if (
    discountedChargeCount > 0 &&
    discountedChargeCount < chargeTerms.length
  ) {
    return `Stripe split the upgraded plan charge into ${uniqueWindows.length} date windows. Only some windows are still discount-eligible, so later windows can be full price.`;
  }

  return `Stripe split the upgraded plan charge into ${uniqueWindows.length} date windows. Each row below covers a different service window.`;
}

function renderMathBlock(
  math,
  fallbackCurrency = 'usd',
  title = 'Proration formula',
  compact = false,
  { invoiceLevelDiscountFallback = 0, discountState = null } = {}
) {
  if (!math?.terms?.length) return '';

  const analyzedMath =
    analyzeUpgradeMath(math, invoiceLevelDiscountFallback) || math;
  const currency = analyzedMath.currency || fallbackCurrency;
  const windowContext = buildMathWindowContext(analyzedMath);
  const renderContext = {
    terms: analyzedMath.terms,
    discountState,
  };
  const metricRows = [
    ['Net effect on invoice total', formatCurrency(analyzedMath.net_discount_effect, currency)],
    ['Gross discounted amounts', formatCurrency(analyzedMath.gross_discount_amount, currency)],
    ['Invoice-level discount', formatCurrency(analyzedMath.invoice_level_discount_amount, currency)],
  ];

  if ((analyzedMath.embedded_charge_discount_amount || 0) > 0) {
    metricRows.push([
      'Embedded charge savings',
      formatCurrency(analyzedMath.embedded_charge_discount_amount, currency),
    ]);
  }

  if ((analyzedMath.embedded_credit_discount_amount || 0) > 0) {
    metricRows.push([
      'Reduced unused-plan credit',
      formatCurrency(analyzedMath.embedded_credit_discount_amount, currency),
    ]);
  }

  return `
    <div class="${compact ? 'summary-math' : 'invoice-math'}">
      <p class="invoice-lines-title">${escapeHtml(title)}</p>
      <div class="math-metrics ${compact ? 'math-metrics-compact' : ''}">
        ${metricRows
          .map(
            ([label, value]) => `
              <div class="math-metric ${compact ? 'math-metric-compact' : ''}">
                <span>${escapeHtml(label)}</span>
                <strong>${escapeHtml(value)}</strong>
              </div>
            `
          )
          .join('')}
      </div>
      <div class="formula-block ${compact ? 'formula-block-compact' : ''}">
        <code>${escapeHtml(buildMathHeadline(analyzedMath, fallbackCurrency))}</code>
      </div>
      ${
        windowContext
          ? `<p class="formula-context">${escapeHtml(windowContext)}</p>`
          : ''
      }
      <div class="formula-list ${compact ? 'formula-list-compact' : ''}">
        ${analyzedMath.terms
          .map(
            (term) => `
              <div class="formula-item ${compact ? 'formula-item-compact' : ''}">
                <strong>${escapeHtml(term.label)}</strong>
                ${
                  getTermWindowLabel(term) !== '—'
                    ? `<p class="formula-window">${escapeHtml(
                        `Service window: ${getTermWindowLabel(term)}`
                      )}</p>`
                    : ''
                }
                <p>${escapeHtml(
                  `${buildMathTermExpression(term, fallbackCurrency, renderContext)} = ${buildMathTermResultLabel(
                    term,
                    fallbackCurrency
                  )}`
                )}</p>
                ${
                  buildServicePeriodTermDetail(term, renderContext)
                    ? `<p>${escapeHtml(buildServicePeriodTermDetail(term, renderContext))}</p>`
                    : ''
                }
                ${
                  term.line_discount_amount > 0
                    ? `<p>${escapeHtml(
                        `Invoice-level discount allocated to this line: ${formatCurrency(
                          term.line_discount_amount,
                          term.currency || fallbackCurrency
                        )}`
                      )}</p>`
                    : ''
                }
                ${
                  term.embedded_discount_amount > 0
                    ? (() => {
                        const detail = buildEmbeddedDiscountDetail(
                          term,
                          fallbackCurrency
                        );
                        return detail ? `<p>${escapeHtml(detail)}</p>` : '';
                      })()
                    : ''
                }
              </div>
            `
          )
          .join('')}
      </div>
      ${
        analyzedMath.note
          ? `<p class="invoice-note">${escapeHtml(analyzedMath.note)}</p>`
          : ''
      }
    </div>
  `;
}

const resolveErrorMessage = (data, status) => {
  if (!data) return `Request failed (${status})`;
  if (typeof data.error === 'string') return data.error;
  if (typeof data.error?.message === 'string') return data.error.message;
  return `Request failed (${status})`;
};

async function requestJson(url, options = {}, allowAnyStatus = false) {
  const response = await fetch(url, options);
  const text = await response.text();
  let data = null;

  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!allowAnyStatus && !response.ok) {
    const error = new Error(resolveErrorMessage(data, response.status));
    error.status = response.status;
    error.data = data;
    throw error;
  }

  return {
    ok: response.ok,
    status: response.status,
    data,
  };
}

function showRuntimeError(message) {
  const node = byId('runtime-error');
  node.textContent = message;
  node.classList.remove('is-hidden');
}

function clearRuntimeError() {
  const node = byId('runtime-error');
  node.textContent = '';
  node.classList.add('is-hidden');
}

function readRuntimeMode() {
  return (
    document.querySelector('input[name="runtime_mode"]:checked')?.value ||
    state.runtimeMode ||
    'default'
  );
}

function buildRuntimeAuthPayload() {
  const mode = readRuntimeMode();

  return mode === 'custom'
    ? {
        mode,
        secret_key: (byId('runtime-secret-key')?.value || state.runtimeSecretKey || '').trim(),
      }
    : { mode };
}

function renderRuntimeControls() {
  const runtimeModeOptions = [
    {
      value: 'default',
      title: 'Default Demo Account',
      description: 'Use the server-side key and catalog for live runs.',
    },
    {
      value: 'custom',
      title: 'Bring Your Own Key',
      description: 'Run scenarios against your own Stripe test account.',
    },
    {
      value: 'sample',
      title: 'Bundled Samples',
      description: 'Inspect cached sample results without hitting Stripe.',
    },
  ];

  byId('runtime-mode-options').innerHTML = runtimeModeOptions
    .map((option) =>
      buildChoiceOption({
        name: 'runtime_mode',
        value: option.value,
        title: option.title,
        description: option.description,
        checked: option.value === state.runtimeMode,
      })
    )
    .join('');

  byId('runtime-secret-key').value = state.runtimeSecretKey;
  syncRuntimeSecretVisibility();
}

function syncRuntimeSecretVisibility() {
  state.runtimeMode = readRuntimeMode();
  const secretWrap = byId('runtime-secret-wrap');
  const secretInput = byId('runtime-secret-key');
  const showSecret = state.runtimeMode === 'custom';

  secretWrap.classList.toggle('is-hidden', !showSecret);
  if (!showSecret) {
    secretInput.blur();
  }
}

function buildChoiceOption({ name, value, title, description, checked }) {
  return `
    <label class="choice-option">
      <input
        type="radio"
        name="${escapeHtml(name)}"
        value="${escapeHtml(value)}"
        ${checked ? 'checked' : ''}
      />
      <span class="choice-card">
        <strong>${escapeHtml(title)}</strong>
        <span>${escapeHtml(description)}</span>
      </span>
    </label>
  `;
}

function renderConfiguratorOptions() {
  const discountOptions = [
    {
      value: 'none',
      title: 'None',
      description: 'Start without an initial discount.',
    },
    ...state.config.coupons.map((coupon) => ({
      value: coupon.code,
      title: coupon.code,
      description: coupon.label,
    })),
  ];

  byId('discount-options').innerHTML = discountOptions
    .map((option) =>
      buildChoiceOption({
        name: 'initial_discount',
        value: option.value,
        title: option.title,
        description: option.description,
        checked: option.value === DEFAULT_FORM.initial_discount,
      })
    )
    .join('');

  byId('path-options').innerHTML = state.config.upgrade_paths
    .map((path) =>
      buildChoiceOption({
        name: 'upgrade_path',
        value: path.code,
        title: path.label,
        description: path.billing_note,
        checked: path.code === DEFAULT_FORM.upgrade_path,
      })
    )
    .join('');

  byId('action-options').innerHTML = state.config.discount_actions
    .map((action) =>
      buildChoiceOption({
        name: 'discount_action',
        value: action.key,
        title: action.short_label,
        description: action.label,
        checked: action.key === DEFAULT_FORM.discount_action,
      })
    )
    .join('');

  byId('replace_with').innerHTML = state.config.coupons
    .map(
      (coupon) =>
        `<option value="${escapeHtml(coupon.code)}" ${
          coupon.code === DEFAULT_FORM.replace_with ? 'selected' : ''
        }>${escapeHtml(coupon.code)} — ${escapeHtml(coupon.value_label)}</option>`
    )
    .join('');

  syncReplaceVisibility();
}

function renderCatalogSummary() {
  const priceItems = state.config.prices
    .map(
      (price) => `
        <div class="catalog-item">
          <strong>${escapeHtml(price.code)} · ${escapeHtml(price.name)}</strong>
          <p>${escapeHtml(price.label)}</p>
          <p>ID: ${escapeHtml(price.id || 'not found in catalog')}</p>
        </div>
      `
    )
    .join('');

  const couponItems = state.config.coupons
    .map(
      (coupon) => `
        <div class="catalog-item">
          <strong>${escapeHtml(coupon.code)} · ${escapeHtml(coupon.name)}</strong>
          <p>${escapeHtml(coupon.label)}</p>
          <p>ID: ${escapeHtml(coupon.id || 'not found in catalog')}</p>
        </div>
      `
    )
    .join('');

  byId('catalog-summary').innerHTML = `${priceItems}${couponItems}`;
}

function renderRuntimeStatus() {
  const runtimePill = byId('runtime-pill');
  const catalogPill = byId('catalog-pill');
  const spcPill = byId('spc-pill');
  const runtime = state.config.runtime;

  if (runtime.mode === 'sample') {
    runtimePill.textContent = 'Bundled sample mode';
    runtimePill.className = 'pill is-warn';
    catalogPill.textContent = `${state.config.bundled_scenario_count} bundled sample summaries`;
    catalogPill.className = 'pill is-good';
    spcPill.textContent = 'SPC check skipped';
    spcPill.className = 'pill';
    return;
  }

  runtimePill.textContent = runtime.has_stripe_key
    ? runtime.label || 'Stripe key configured'
    : 'Missing Stripe key';
  runtimePill.className = `pill ${runtime.has_stripe_key ? 'is-good' : 'is-bad'}`;

  if (runtime.catalog_ready) {
    catalogPill.textContent = `Catalog ready · ${runtime.catalog_source || 'live'}`;
    catalogPill.className = 'pill is-good';
  } else if (runtime.catalog_error) {
    catalogPill.textContent = `Catalog issue: ${runtime.catalog_error}`;
    catalogPill.className = 'pill is-bad';
  } else {
    catalogPill.textContent = `Catalog incomplete: ${[
      ...(runtime.missing_prices || []),
      ...(runtime.missing_coupons || []),
    ].join(', ')}`;
    catalogPill.className = 'pill is-warn';
  }

  if (runtime.spc_access === 'confirmed') {
    spcPill.textContent = 'SPC access confirmed';
    spcPill.className = 'pill is-good';
  } else if (runtime.spc_access === 'blocked') {
    spcPill.textContent = 'SPC access blocked';
    spcPill.className = 'pill is-bad';
  } else {
    spcPill.textContent = 'SPC access unknown';
    spcPill.className = 'pill is-warn';
  }
}

function readFormValue(name) {
  return document.querySelector(`input[name="${name}"]:checked`)?.value || null;
}

function readScenarioForm() {
  return {
    initial_discount: readFormValue('initial_discount'),
    upgrade_path: readFormValue('upgrade_path'),
    discount_action: readFormValue('discount_action'),
    replace_with: byId('replace_with').value || null,
  };
}

function getPriceConfigByKey(priceKey) {
  return state.config?.prices?.find((price) => price.key === priceKey) || null;
}

function getCouponConfigByCode(couponCode) {
  if (!couponCode || couponCode === 'none') return null;
  return state.config?.coupons?.find((coupon) => coupon.code === couponCode) || null;
}

function getPathConfigByCode(pathCode) {
  return state.config?.upgrade_paths?.find((path) => path.code === pathCode) || null;
}

function formatExamplePriceId(priceKey) {
  return getPriceConfigByKey(priceKey)?.id || `<${priceKey || 'upgraded-plan'}-price-id>`;
}

function formatExampleCouponId(couponCode, placeholder) {
  if (!couponCode || couponCode === 'none') {
    return placeholder;
  }

  return getCouponConfigByCode(couponCode)?.id || `<${couponCode}-coupon-id>`;
}

function buildActionInfoCode({ actionKey, config }) {
  const path = getPathConfigByCode(config.upgrade_path) || {
    code: config.upgrade_path,
    upgraded_plan_key: 'upgraded-plan',
  };
  const lines = [
    'const updated = await stripe.subscriptions.update(subscription.id, {',
    '  items: [',
    '    {',
    '      id: subscription.items.data[0].id,',
    `      price: '${formatExamplePriceId(path.upgraded_plan_key)}',`,
    '    },',
    '  ],',
    "  payment_behavior: 'error_if_incomplete',",
    "  proration_behavior: 'always_invoice',",
  ];

  if (path.code === 'B') {
    lines.push("  billing_cycle_anchor: 'now',");
  }

  switch (actionKey) {
    case 'inherit':
      lines.push('  // discounts omitted: keep the current subscription discount attached');
      break;
    case 'same':
      lines.push('  // explicit re-apply of the current coupon');
      lines.push(
        `  discounts: [{ coupon: '${formatExampleCouponId(
          config.initial_discount,
          '<current-coupon-id>'
        )}' }],`
      );
      break;
    case 'replace':
      lines.push('  // replace the current discount with a different coupon');
      lines.push(
        `  discounts: [{ coupon: '${formatExampleCouponId(
          config.replace_with,
          '<replacement-coupon-id>'
        )}' }],`
      );
      break;
    case 'remove':
      lines.push('  // clear any subscription discount on the update');
      lines.push('  discounts: [],');
      break;
    default:
      break;
  }

  lines.push('});');
  return lines.join('\n');
}

function buildActionInfoExamples(config) {
  const initialCoupon = getCouponConfigByCode(config.initial_discount);
  const replacementCoupon = getCouponConfigByCode(config.replace_with);

  return [
    {
      actionKey: 'inherit',
      title: 'Inherit',
      description:
        'Do not send the discounts field. Stripe keeps the existing subscription discount as-is.',
      note: initialCoupon
        ? `Use this when you want ${initialCoupon.code} to continue without resetting it. In the matrix this is the -1 scenario.`
        : 'With no Day 0 discount selected, omitting discounts leaves the upgraded subscription undiscounted.',
      code: buildActionInfoCode({ actionKey: 'inherit', config }),
    },
    {
      actionKey: 'same',
      title: 'Keep Same Discount',
      description:
        'Send the same coupon again inside discounts[]. Stripe treats this as an explicit re-apply, not as inherit-by-default.',
      note: initialCoupon
        ? `This example re-sends ${initialCoupon.code} (${initialCoupon.id || 'coupon id missing'}). In the matrix this is the -2 scenario.`
        : 'This action only makes sense when the subscription already started with D1, D2, D3, or D4.',
      code: buildActionInfoCode({ actionKey: 'same', config }),
    },
    {
      actionKey: 'replace',
      title: 'Replace Discount',
      description:
        'Send a different coupon in discounts[]. The old discount is replaced by the new one on the same update call.',
      note: replacementCoupon
        ? `This example swaps to ${replacementCoupon.code} (${replacementCoupon.id || 'coupon id missing'}). In the matrix this is the -3 scenario.`
        : 'Choose a replacement coupon to see a concrete swap example.',
      code: buildActionInfoCode({ actionKey: 'replace', config }),
    },
    {
      actionKey: 'remove',
      title: 'Remove Discount',
      description:
        'Send discounts: [] to actively clear the subscription discount. This is different from omitting the field.',
      note: 'Use this when the upgraded plan should have no discount at all. In the matrix this is the -4 scenario.',
      code: buildActionInfoCode({ actionKey: 'remove', config }),
    },
  ];
}

function applyScenarioConfigToForm(config) {
  if (!config) return;

  const setRadioValue = (name, value) => {
    const input = Array.from(document.querySelectorAll(`input[name="${name}"]`)).find(
      (candidate) => candidate.value === value
    );

    if (input) {
      input.checked = true;
    }
  };

  setRadioValue('initial_discount', config.initial_discount);
  setRadioValue('upgrade_path', config.upgrade_path);
  setRadioValue('discount_action', config.discount_action);

  if (config.replace_with) {
    byId('replace_with').value = config.replace_with;
  }

  syncReplaceVisibility();
}

function syncReplaceVisibility() {
  const showReplace = readFormValue('discount_action') === 'replace';
  byId('replace-wrap').classList.toggle('is-hidden', !showReplace);
  updateLoadLastRunButton();

  if (!byId('action-info-modal').classList.contains('is-hidden')) {
    openActionInfoModal();
  }
}

function setActiveView(view) {
  document.querySelectorAll('.view-tab').forEach((button) => {
    button.classList.toggle('is-active', button.dataset.view === view);
  });

  byId('single-view').classList.toggle('is-active', view === 'single');
  byId('matrix-view').classList.toggle('is-active', view === 'matrix');
}

function setProgress({ label, percent, spinning }) {
  byId('progress-copy').textContent = label;
  byId('progress-bar-fill').style.width = `${Math.max(0, Math.min(percent, 100))}%`;
  byId('spinner').classList.toggle('is-hidden', !spinning);
}

function showFormError(message) {
  const node = byId('form-error');
  node.textContent = message;
  node.classList.remove('is-hidden');
}

function clearFormError() {
  byId('form-error').textContent = '';
  byId('form-error').classList.add('is-hidden');
}

function getSelectedRecord() {
  if (!state.selectedScenarioId) return state.lastScenarioRecord;

  if (state.lastScenarioRecord?.scenario_id === state.selectedScenarioId) {
    return state.lastScenarioRecord;
  }

  return (
    state.matrixRows.find((row) => row.record?.scenario_id === state.selectedScenarioId)?.record ||
    state.lastScenarioRecord
  );
}

function getScenarioCodeForConfig(config) {
  return (
    state.config?.all_scenarios?.find(
      (scenario) =>
        scenario.initial_discount === config.initial_discount &&
        scenario.upgrade_path === config.upgrade_path &&
        scenario.discount_action === config.discount_action &&
        (scenario.replace_with || null) ===
          (config.discount_action === 'replace' ? config.replace_with || null : null)
    )?.scenario_code || null
  );
}

function getCachedRowForConfig(config) {
  const scenarioCode = getScenarioCodeForConfig(config);
  if (!scenarioCode) return null;

  const row = findMatrixRowByScenarioCode(scenarioCode);
  return row?.record ? row : null;
}

function getLatestCachedScenarioRow() {
  return (
    [...state.matrixRows]
      .filter((row) => row.record?.scenario_id)
      .sort((left, right) =>
        String(right.record?.updated_at || '').localeCompare(String(left.record?.updated_at || ''))
      )[0] || null
  );
}

function updateLoadLastRunButton() {
  const button = byId('load-last-run-button');
  if (!button) return;

  const cachedRow = state.config ? getCachedRowForConfig(readScenarioForm()) : null;
  button.disabled =
    !cachedRow?.record?.scenario_id || state.isRunningSingle || state.isRunningAll;
  button.title = cachedRow?.record?.scenario_id
    ? `Load cached ${cachedRow.record.scenario_code}`
    : 'No cached run exists yet for the selected scenario';
}

function syncButtons() {
  const hasResults = state.matrixRows.some((row) => row.status === 'done' || row.status === 'error');
  const selectedRecord = getSelectedRecord();
  const cleanupFinished =
    selectedRecord?.cleanup?.status === 'completed' ||
    selectedRecord?.cleanup?.status === 'completed_with_errors';
  const runtimeMode = readRuntimeMode();
  const hasCustomKey = Boolean(
    (byId('runtime-secret-key')?.value || state.runtimeSecretKey || '').trim()
  );
  const runtimeDirty =
    Boolean(state.config) &&
    getRuntimeSignature() !== state.appliedRuntimeSignature;

  byId('run-button').disabled =
    !state.config?.can_run || state.isRunningSingle || state.isRunningAll || runtimeDirty;
  byId('run-all-button').disabled =
    !state.config?.can_run || state.isRunningSingle || state.isRunningAll || runtimeDirty;
  byId('cleanup-button').disabled =
    !selectedRecord?.scenario_id || cleanupFinished || state.isRunningSingle || state.isRunningAll;
  byId('copy-csv-button').disabled = !hasResults;
  byId('apply-runtime-button').disabled =
    state.isRunningSingle ||
    state.isRunningAll ||
    (runtimeMode === 'custom' && !hasCustomKey);
  byId('setup-runtime-button').disabled =
    state.isRunningSingle ||
    state.isRunningAll ||
    runtimeMode === 'sample' ||
    (runtimeMode === 'custom' && !hasCustomKey);
  updateLoadLastRunButton();
}

function getDiscountNote(discountState) {
  if (!discountState?.active) {
    return discountState?.note || 'No discount active.';
  }

  if (discountState.tracking_type === 'service_period') {
    return `Preview service-period coupons use the coupon's own service_period cadence, not duration_in_months and not the plan interval. The rows below show the configured SPC cadence plus observed discounted billing invoices so you can compare them against the actual invoice timeline.`;
  }

  return discountState.note || 'No discount active.';
}

function renderDiscountCard(discountState, title) {
  if (!discountState) return '';

  if (!discountState.active) {
    return `
      <article class="discount-card">
        <h4>${escapeHtml(title)}</h4>
        <p class="discount-note">${escapeHtml(discountState.note || 'No discount active.')}</p>
      </article>
    `;
  }

  const rows = [
    ['Coupon', discountState.coupon],
    ['Tracking', discountState.tracking_type === 'service_period' ? 'Preview service period' : 'Calendar window'],
    ['Started', formatDateTime(discountState.start_at)],
  ];

  if (discountState.tracking_type === 'service_period') {
    rows.push(['Service period cadence', formatServicePeriodCadence(discountState)]);
    rows.push([
      'Iteration mode',
      discountState.service_period_iterations_type || '—',
    ]);
    rows.push([
      'Configured service periods',
      discountState.service_period_iterations_count == null
        ? '—'
        : String(discountState.service_period_iterations_count),
    ]);
    rows.push([
      'Observed discounted billing invoices',
      discountState.observed_discounted_billing_invoices == null
        ? '—'
        : String(discountState.observed_discounted_billing_invoices),
    ]);
  } else {
    rows.push(['Ends', formatDateTime(discountState.end_at)]);
    rows.push([
      'Days left',
      discountState.days_left == null ? '—' : String(discountState.days_left),
    ]);
  }

  return `
    <article class="discount-card">
      <h4>${escapeHtml(title)}</h4>
      <dl>
        ${rows
          .map(
            ([label, value]) => `
              <div>
                <dt>${escapeHtml(label)}</dt>
                <dd>${escapeHtml(value || '—')}</dd>
              </div>
            `
          )
          .join('')}
      </dl>
      <p class="discount-note">${escapeHtml(getDiscountNote(discountState))}</p>
    </article>
  `;
}

function renderInvoiceCard(invoice, title, { discountState = null } = {}) {
  if (!invoice) return '';

  const rows = [
    ['Invoice ID', invoice.id],
    ['Status', invoice.status],
    ['Billing reason', invoice.billing_reason],
    ['Total', formatCurrency(invoice.total, invoice.currency)],
    ['Discount applied', formatCurrency(invoice.discount_applied, invoice.currency)],
    ['Proration credit', formatCurrency(invoice.proration_credit, invoice.currency)],
    ['New plan charge', formatCurrency(invoice.new_plan_charge, invoice.currency)],
  ];

  const hasProrationLines = invoice.line_items?.some((line) => line.proration);
  const mathMarkup = renderMathBlock(
    invoice.math,
    invoice.currency,
    'Proration formula',
    false,
    {
      invoiceLevelDiscountFallback: invoice.discount_applied ?? 0,
      discountState,
    }
  );
  const lineItemsMarkup = Array.isArray(invoice.line_items) && invoice.line_items.length
    ? `
        <div class="invoice-lines">
          <p class="invoice-lines-title">Line items</p>
          <div class="invoice-line-list">
            ${invoice.line_items
              .map(
                (line) => `
                  <div class="invoice-line-item">
                    <div class="invoice-line-copy">
                      <strong>${formatCurrency(line.amount, line.currency || invoice.currency)}</strong>
                      <p>${escapeHtml(line.description || line.type || line.id)}</p>
                      ${
                        line.period?.start && line.period?.end
                          ? `<p>${escapeHtml(
                              `Service window: ${formatPeriodWindow(
                                line.period.start,
                                line.period.end,
                                getDaySpan(line.period.start, line.period.end)
                              )}`
                            )}</p>`
                          : ''
                      }
                    </div>
                    <span class="pill">
                      ${escapeHtml(
                        `${line.proration ? 'Proration' : 'Recurring'}${line.type ? ` · ${line.type}` : ''}`
                      )}
                    </span>
                  </div>
                `
              )
              .join('')}
          </div>
        </div>
      `
    : '';

  const prorationNote =
    !mathMarkup && invoice.billing_reason === 'subscription_update' && hasProrationLines
      ? `
          <p class="invoice-note">
            Upgrade discounts are often baked directly into the proration line amounts, so the invoice-level
            “Discount applied” total can still be ${escapeHtml(formatCurrency(0, invoice.currency))}.
          </p>
        `
      : '';

  return `
    <article class="invoice-card">
      <h4>${escapeHtml(title)}</h4>
      <dl>
        ${rows
          .map(
            ([label, value]) => `
              <div>
                <dt>${escapeHtml(label)}</dt>
                <dd>${escapeHtml(value || '—')}</dd>
              </div>
            `
          )
          .join('')}
      </dl>
      ${mathMarkup}
      ${prorationNote}
      ${lineItemsMarkup}
    </article>
  `;
}

function renderSummaryCard(record) {
  const node = byId('summary-card');

  if (!record) {
    node.className = 'panel summary-card empty-state-card';
    node.textContent =
      'Run a scenario to see the timeline, invoice math, and post-upgrade verdict.';
    return;
  }

  if (record.status === 'failed') {
    node.className = 'panel summary-card';
    node.innerHTML = `
      <div class="summary-header">
        <div>
          <p class="eyebrow">Scenario Failed</p>
          <h3>${escapeHtml(record.scenario_code || record.scenario_id)}</h3>
        </div>
        <span class="badge is-error">Failed</span>
      </div>
      <div class="summary-verdict is-error">
        ${escapeHtml(record.error?.message || 'Scenario failed.')}
      </div>
      <div class="resource-pills">
        <span class="pill">Scenario ID: ${escapeHtml(record.scenario_id)}</span>
        ${record.test_clock_id ? `<span class="pill">Clock: ${escapeHtml(record.test_clock_id)}</span>` : ''}
        ${record.customer_id ? `<span class="pill">Customer: ${escapeHtml(record.customer_id)}</span>` : ''}
      </div>
    `;
    return;
  }

  const summary = record.summary;
  if (!summary) {
    node.className = 'panel summary-card';
    node.innerHTML = `
      <div class="summary-header">
        <div>
          <p class="eyebrow">Scenario Running</p>
          <h3>${escapeHtml(record.scenario_code || record.scenario_id)}</h3>
        </div>
        <span class="badge">${escapeHtml(record.status)}</span>
      </div>
      <p class="summary-note">
        Stripe is still processing this scenario. Step results will appear below as each API call completes.
      </p>
    `;
    return;
  }

  const outcome = summary.discount_outcome || {};
  const before = summary.discount_before_upgrade;
  const after = summary.discount_after_upgrade;
  const cleanup = record.cleanup;
  const summaryMathMarkup = renderMathBlock(
    summary.upgrade_proration_math,
    'usd',
    'Upgrade proration math',
    true,
    {
      invoiceLevelDiscountFallback: record.matrix_row?.discount_on_invoice ?? 0,
      discountState: summary.discount_after_upgrade || null,
    }
  );

  node.className = 'panel summary-card';
  node.innerHTML = `
    <div class="summary-header">
      <div>
        <p class="eyebrow">Scenario Summary</p>
        <h3>${escapeHtml(summary.scenario)}</h3>
      </div>
      <span class="badge ${outcomeClass(outcome.code)}">${escapeHtml(outcome.label || 'Completed')}</span>
    </div>

    <div class="summary-badges">
      <span class="badge">${escapeHtml(summary.initial_plan)}</span>
      <span class="badge">${escapeHtml(summary.upgraded_plan)}</span>
      <span class="badge">${escapeHtml(summary.initial_discount)}</span>
      <span class="badge">${escapeHtml(summary.discount_action)}</span>
    </div>

    <div class="summary-stats">
      <div class="stat-card">
        <span>Initial Invoice</span>
        <strong>${formatCurrency(summary.initial_invoice_total)}</strong>
      </div>
      <div class="stat-card">
        <span>Upgrade Invoice</span>
        <strong>${formatCurrency(summary.upgrade_invoice_total)}</strong>
      </div>
      <div class="stat-card">
        <span>Next Invoice</span>
        <strong>${formatCurrency(summary.next_invoice_total)}</strong>
      </div>
    </div>

    ${summaryMathMarkup}

    <div class="summary-verdict ${outcomeClass(outcome.code)}">
      ${escapeHtml(summary.verdict)}
    </div>

    <div class="discount-grid">
      ${renderDiscountCard(before, 'Before upgrade')}
      ${renderDiscountCard(after, 'After upgrade')}
    </div>

    <div class="resource-pills">
      <span class="pill">Scenario ID: ${escapeHtml(record.scenario_id)}</span>
      <span class="pill">Clock: ${escapeHtml(record.test_clock_id || '—')}</span>
      <span class="pill">Customer: ${escapeHtml(record.customer_id || '—')}</span>
      <span class="pill">Subscription: ${escapeHtml(record.subscription_id || '—')}</span>
      ${
        cleanup?.status && cleanup.status !== 'not_requested'
          ? `<span class="pill ${cleanup.errors?.length ? 'is-warn' : 'is-good'}">Cleanup: ${escapeHtml(cleanup.status)}</span>`
          : ''
      }
    </div>
  `;
}

function renderStepMetadata(step) {
  const tokens = [];
  const result = step.result || {};

  if (result.test_clock_id) tokens.push(`Clock ${result.test_clock_id}`);
  if (result.customer_id) tokens.push(`Customer ${result.customer_id}`);
  if (result.payment_method_id) tokens.push(`Payment method ${result.payment_method_id}`);
  if (result.subscription_id) tokens.push(`Subscription ${result.subscription_id}`);
  if (result.initial_plan) tokens.push(result.initial_plan);
  if (result.upgraded_plan) tokens.push(result.upgraded_plan);
  if (result.frozen_time_label) tokens.push(result.frozen_time_label);

  if (tokens.length === 0) return '';

  return `
    <div class="step-metadata">
      ${tokens.map((token) => `<span class="pill">${escapeHtml(token)}</span>`).join('')}
    </div>
  `;
}

function renderStepBody(step) {
  const result = step.result || {};
  const blocks = [];

  if (result.discount_outcome) {
    blocks.push(`
      <div class="summary-verdict ${outcomeClass(result.discount_outcome.code)}">
        ${escapeHtml(result.discount_outcome.detail || result.discount_outcome.label)}
      </div>
    `);
  }

  const invoiceCards = [];
  if (result.invoice) {
    invoiceCards.push(
      renderInvoiceCard(result.invoice, 'Invoice summary', {
        discountState:
          result.discount_state_after ||
          result.discount_state ||
          result.discount_state_before ||
          null,
      })
    );
  }
  if (result.initial_invoice) {
    invoiceCards.push(
      renderInvoiceCard(
        result.initial_invoice,
        `Initial invoice at Day ${PRORATION_ADVANCE_DAYS}`,
        {
          discountState: result.discount_state || result.discount_state_before || null,
        }
      )
    );
  }
  if (invoiceCards.length > 0) {
    blocks.push(`<div class="invoice-grid">${invoiceCards.join('')}</div>`);
  }

  const discountCards = [];
  if (result.discount_state) {
    discountCards.push(renderDiscountCard(result.discount_state, 'Discount state'));
  }
  if (result.discount_state_before) {
    discountCards.push(renderDiscountCard(result.discount_state_before, 'Before upgrade'));
  }
  if (result.discount_state_after) {
    discountCards.push(renderDiscountCard(result.discount_state_after, 'After upgrade'));
  }
  if (discountCards.length > 0) {
    blocks.push(`<div class="discount-grid">${discountCards.join('')}</div>`);
  }

  return blocks.join('');
}

function renderTimeline(record) {
  const node = byId('timeline');

  if (!record?.steps?.length) {
    if (record?.summary) {
      node.innerHTML = `
        <article class="timeline-step">
          <div class="timeline-index">--</div>
          <div class="timeline-content">
            <h3>No live step trace available</h3>
            <div class="timeline-body">
              <p class="summary-note">
                ${
                  record.record_source === 'sample'
                    ? 'Bundled samples only include the scenario summary and matrix output.'
                    : 'This cached record does not include the original step-by-step trace.'
                }
              </p>
            </div>
          </div>
        </article>
      `;
      return;
    }

    node.innerHTML = '';
    return;
  }

  node.innerHTML = record.steps
    .map(
      (step) => `
        <article class="timeline-step">
          <div class="timeline-index">${String(step.step).padStart(2, '0')}</div>
          <div class="timeline-content">
            <h3>${escapeHtml(step.label)}</h3>
            <div class="timeline-body">
              ${renderStepMetadata(step)}
              <pre class="code-block"><code>${escapeHtml(step.api_call || '')}</code></pre>
              ${renderStepBody(step)}
              <details class="raw-details">
                <summary>Raw response</summary>
                <pre class="raw-block"><code>${escapeHtml(
                  JSON.stringify(step.raw || {}, null, 2)
                )}</code></pre>
              </details>
            </div>
          </div>
        </article>
      `
    )
    .join('');
}

function renderScenarioRecord(record) {
  state.lastScenarioRecord = record;
  state.selectedScenarioId = record.scenario_id;
  persistScenarioId(record.scenario_id);
  byId('view-title').textContent = `Scenario View · ${record.scenario_code || record.scenario_id}`;
  const recordSource = record.record_source || record.runtime?.record_source || 'live';

  if (record.status === 'running' || record.status === 'queued') {
    setProgress({
      label: `Running ${record.scenario_code || record.scenario_id} · ${record.steps.length}/${STEP_COUNT} steps`,
      percent: (record.steps.length / STEP_COUNT) * 100,
      spinning: true,
    });
    byId('run-status').textContent =
      'Live updates are fetched from the server as the Stripe test clock advances.';
  } else if (record.status === 'completed') {
    setProgress({
      label:
        recordSource === 'sample'
          ? `Loaded bundled sample ${record.scenario_code}`
          : recordSource === 'local'
            ? `Loaded cached ${record.scenario_code}`
            : `Completed ${record.scenario_code}`,
      percent: 100,
      spinning: false,
    });
    byId('run-status').textContent =
      recordSource === 'sample'
        ? 'Showing a bundled sample summary. Run the scenario live with a Stripe key to capture a fresh step-by-step timeline.'
        : recordSource === 'local'
          ? 'Showing a browser-cached scenario record from an earlier live run.'
          : 'The full scenario completed. Use the timeline to inspect each API call and invoice transition.';
  } else if (record.status === 'failed') {
    setProgress({
      label: `Failed ${record.scenario_code || record.scenario_id}`,
      percent: 100,
      spinning: false,
    });
    byId('run-status').textContent =
      'The scenario failed. Review the recorded steps and error details below.';
  }

  upsertMatrixRowRecord(record);
  renderSummaryCard(record);
  renderTimeline(record);
  syncButtons();
}

function formatMatrixMoney(value) {
  return value == null ? '—' : formatCurrency(value);
}

function findMatrixRowByScenarioCode(scenarioCode) {
  return state.matrixRows.find((row) => row.scenario_code === scenarioCode);
}

function upsertMatrixRowRecord(record) {
  if (!record?.scenario_code) return;

  const row = findMatrixRowByScenarioCode(record.scenario_code);
  if (!row) return;

  row.record = record;
  row.source = 'live';
  row.errorMessage = record.error?.message || null;

  if (record.status === 'completed') {
    row.status = 'done';
  } else if (record.status === 'failed') {
    row.status = 'error';
  } else if (record.status === 'running' || record.status === 'queued') {
    row.status = 'running';
  }

  renderMatrixTable();
}

function buildMatrixOutcomeLabel(record, row) {
  const outcome = record?.summary?.discount_outcome;
  const afterDiscountState = record?.summary?.discount_after_upgrade;

  if (!outcome) {
    return row.record?.matrix_row?.discount_carried || '—';
  }

  switch (outcome.code) {
    case 'carried':
      if (afterDiscountState?.tracking_type === 'service_period') {
        return 'Carried (SPC active)';
      }
      if (afterDiscountState?.days_left != null) {
        return `Carried (${afterDiscountState.days_left}d left)`;
      }
      return 'Carried';
    case 'reset':
      return 'Reset';
    case 'replaced':
      return outcome.label || 'Replaced';
    case 'removed':
      return 'Removed';
    case 'applied':
      return 'Applied on upgrade';
    default:
      return row.record?.matrix_row?.discount_carried || 'No discount';
  }
}

function getMatrixDiscountSummary(record) {
  const analysis = analyzeUpgradeMath(
    record?.summary?.upgrade_proration_math,
    record?.matrix_row?.discount_on_invoice ?? 0
  );

  if (!analysis) {
    const fallbackAmount = record?.matrix_row?.discount_on_invoice;
    return {
      main: formatMatrixMoney(fallbackAmount),
      sub: '',
    };
  }

  const currency = analysis.currency || 'usd';
  let sub = '';

  if (analysis.gross_discount_amount > analysis.net_discount_effect) {
    sub = `gross ${formatCurrency(analysis.gross_discount_amount, currency)}`;
  } else if (analysis.embedded_discount_amount > 0 && analysis.invoice_level_discount_amount > 0) {
    sub = 'invoice + lines';
  } else if (analysis.embedded_discount_amount > 0) {
    sub = 'baked into lines';
  } else if (analysis.invoice_level_discount_amount > 0) {
    sub = 'invoice-level';
  }

  return {
    main: `${formatCurrency(analysis.net_discount_effect, currency)} net`,
    sub,
    analysis,
  };
}

function renderMatrixDiscountCell(record) {
  const summary = getMatrixDiscountSummary(record);

  if (!summary.sub) {
    return `<span>${escapeHtml(summary.main)}</span>`;
  }

  return `
    <div class="matrix-money-stack">
      <strong>${escapeHtml(summary.main)}</strong>
      <span>${escapeHtml(summary.sub)}</span>
    </div>
  `;
}

function renderMatrixScenarioCell(row) {
  if (!row.record?.scenario_id || !row.record?.scenario_code) {
    return escapeHtml(row.scenario_code);
  }

  return `
    <button
      type="button"
      class="scenario-button matrix-amount-button"
      data-scenario-id="${escapeHtml(row.record.scenario_id)}"
    >
      <strong>${escapeHtml(row.record.scenario_code)}</strong>
      <span>View scenario</span>
    </button>
  `;
}

function renderMatrixUpgradeInvoiceCell(row, matrix) {
  const amount = matrix?.upgrade_invoice;

  if (amount == null) {
    return '—';
  }

  if (!row.record?.scenario_id) {
    return formatMatrixMoney(amount);
  }

  return `
    <button
      type="button"
      class="matrix-amount-button"
      data-action="invoice-math"
      data-scenario-id="${escapeHtml(row.record.scenario_id)}"
    >
      <strong>${escapeHtml(formatCurrency(amount))}</strong>
      <span>View calc</span>
    </button>
  `;
}

function updateMatrixMetrics() {
  const done = state.matrixRows.filter((row) => row.status === 'done').length;
  const running = state.matrixRows.filter((row) => row.status === 'running').length;
  const errors = state.matrixRows.filter((row) => row.status === 'error').length;

  byId('matrix-done').textContent = String(done);
  byId('matrix-running').textContent = String(running);
  byId('matrix-errors').textContent = String(errors);
}

function renderMatrixTable() {
  const node = byId('matrix-body');

  if (!state.matrixRows.length) {
    node.innerHTML = `
      <tr class="placeholder-row">
        <td colspan="8">Run the matrix to populate the live summary table.</td>
      </tr>
    `;
    updateMatrixMetrics();
    return;
  }

  node.innerHTML = state.matrixRows
    .map((row) => {
      const record = row.record;
      const matrix = record?.matrix_row;

      let lastCell = '<span class="row-status">Queued</span>';
      if (row.status === 'running') {
        lastCell = '<span class="row-status is-running">Running</span>';
      } else if (row.status === 'error') {
        lastCell = `<span class="row-status is-error">${escapeHtml(
          row.errorMessage || record?.error?.message || 'Error'
        )}</span>`;
      } else if (row.status === 'done' && record) {
        const outcomeCode =
          record.summary?.discount_outcome?.code || matrix?.discount_outcome_code;
        lastCell = `<span class="row-status is-done ${outcomeClass(
          outcomeCode
        )}">${escapeHtml(buildMatrixOutcomeLabel(record, row))}</span>`;
      }

      const scenarioCell = renderMatrixScenarioCell(row);

      return `
        <tr>
          <td>${scenarioCell}</td>
          <td>${escapeHtml(matrix?.path || row.upgrade_path)}</td>
          <td>${escapeHtml(matrix?.initial_discount || row.initial_discount)}</td>
          <td>${escapeHtml(matrix?.action || row.discount_action)}</td>
          <td>${renderMatrixUpgradeInvoiceCell(row, matrix)}</td>
          <td>${record ? renderMatrixDiscountCell(record) : formatMatrixMoney(matrix?.discount_on_invoice)}</td>
          <td>${formatMatrixMoney(matrix?.next_invoice)}</td>
          <td>${lastCell}</td>
        </tr>
      `;
    })
    .join('');

  updateMatrixMetrics();
}

function prepareMatrixRows() {
  state.matrixRows = state.config.all_scenarios.map((scenario) => ({
    ...scenario,
    status: 'queued',
    record: null,
    errorMessage: null,
    source: null,
  }));
  renderMatrixTable();
}

function hydrateMatrixRowsFromCache() {
  const runtimeMode = state.config?.runtime?.mode || 'default';
  const bundledScenarios =
    runtimeMode === 'sample' || runtimeMode === 'default'
      ? Array.isArray(state.config?.bundled_scenarios)
        ? state.config.bundled_scenarios
        : []
      : [];
  const localRecords = readLocalRecordCache(getActiveCacheNamespace());

  const bundledByCode = new Map(
    bundledScenarios.map((scenario) => [
      scenario.scenario_code,
      { ...cloneJson(scenario), record_source: 'sample' },
    ])
  );
  const localByCode = new Map(
    localRecords.map((record) => [
      record.scenario_code,
      { ...cloneJson(record), record_source: 'local' },
    ])
  );

  state.matrixRows = state.matrixRows.map((row) => {
    const bundledRecord = bundledByCode.get(row.scenario_code);
    const localRecord = localByCode.get(row.scenario_code);
    const record = localRecord || bundledRecord;

    if (!record) {
      return row;
    }

    return {
      ...row,
      status: record.status === 'failed' ? 'error' : 'done',
      record,
      errorMessage: record.error?.message || null,
      source: localRecord ? 'local' : 'sample',
    };
  });

  renderMatrixTable();

  if (runtimeMode === 'sample') {
    byId('matrix-status').textContent = `Loaded ${bundledScenarios.length} bundled sample summaries from ${formatDateTime(
      state.config.bundled_scenarios_updated_at
    )}. Run the app against a live Stripe key to replace them with fresh account-specific results.`;
    return;
  }

  if (localRecords.length && bundledScenarios.length) {
    byId('matrix-status').textContent = `Loaded ${localRecords.length} browser-cached live runs for this runtime and ${bundledScenarios.length} bundled sample fallbacks.`;
    return;
  }

  if (localRecords.length) {
    byId('matrix-status').textContent = `Loaded ${localRecords.length} browser-cached live runs for this runtime.`;
    return;
  }

  if (bundledScenarios.length) {
    byId('matrix-status').textContent = `Loaded ${bundledScenarios.length} bundled sample summaries. Run a scenario to replace a row with fresh live output.`;
    return;
  }

  byId('matrix-status').textContent =
    'No cached runs are available for this runtime yet. Run a scenario to populate the matrix.';
}

async function handleRunScenario(event) {
  event.preventDefault();
  clearFormError();
  clearRuntimeError();
  setActiveView('single');

  const payload = readScenarioForm();
  state.isRunningSingle = true;
  syncButtons();
  byId('run-status').textContent =
    'Running scenario live. Vercel waits for the full Stripe flow, so this can take several seconds.';
  setProgress({ label: 'Running scenario…', percent: 12, spinning: true });

  try {
    const { ok, data } = await requestJson(
      '/api/scenarios/run',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...payload,
          runtime_auth: buildRuntimeAuthPayload(),
        }),
      },
      true
    );

    if (!ok) {
      if (data?.scenario_id) {
        data.record_source = 'live';
        renderScenarioRecord(data);
        persistScenarioRecord(data);
        return;
      }

      throw new Error(resolveErrorMessage(data, 400));
    }

    if (!data?.scenario_id) {
      throw new Error('Scenario response did not include a scenario record.');
    }

    data.record_source = 'live';
    renderScenarioRecord(data);
    persistScenarioRecord(data);
  } catch (error) {
    state.isRunningSingle = false;
    setProgress({ label: 'Scenario failed', percent: 100, spinning: false });
    showFormError(error.message);
  } finally {
    state.isRunningSingle = false;
    syncButtons();
  }
}

function findMatrixRowByScenarioId(scenarioId) {
  return state.matrixRows.find((row) => row.record?.scenario_id === scenarioId);
}

async function handleCleanupSelected() {
  clearFormError();
  clearRuntimeError();
  const selectedRecord = getSelectedRecord();

  if (!selectedRecord?.scenario_id) {
    showFormError('There is no completed scenario selected for cleanup.');
    return;
  }

  try {
    const { data } = await requestJson(
      '/api/scenarios/cleanup',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          runtime_auth: buildRuntimeAuthPayload(),
          record: selectedRecord,
        }),
      },
      true
    );

    if (data?.record?.scenario_id) {
      data.record.record_source = 'local';
      persistScenarioRecord(data.record);
      renderScenarioRecord(data.record);
      const matrixRow = findMatrixRowByScenarioId(data.record.scenario_id);
      if (matrixRow) {
        matrixRow.record = data.record;
        matrixRow.source = 'local';
      }
      renderMatrixTable();
      return;
    }

    if (data?.cleanup) {
      selectedRecord.cleanup = data.cleanup;
      persistScenarioRecord(selectedRecord);
      renderScenarioRecord(selectedRecord);
      renderMatrixTable();
    }
  } catch (error) {
    showFormError(error.message);
  }
}

function buildCsvRows() {
  const headers = [
    'Scenario',
    'Path',
    'Initial Discount',
    'Action',
    'Upgrade Invoice',
    'Discount Effect',
    'Next Invoice',
    'Discount Carried?',
    'Status',
    'Error',
  ];

  const rows = state.matrixRows.map((row) => {
    const matrix = row.record?.matrix_row;
    const discountSummary = row.record ? getMatrixDiscountSummary(row.record) : null;

    return [
      row.record?.scenario_code || row.scenario_code,
      matrix?.path || row.upgrade_path,
      matrix?.initial_discount || row.initial_discount,
      matrix?.action || row.discount_action,
      matrix?.upgrade_invoice == null ? '' : String(matrix.upgrade_invoice / 100),
      discountSummary ? `${discountSummary.main}${discountSummary.sub ? ` (${discountSummary.sub})` : ''}` : '',
      matrix?.next_invoice == null ? '' : String(matrix.next_invoice / 100),
      row.record ? buildMatrixOutcomeLabel(row.record, row) : '',
      row.status,
      row.errorMessage || row.record?.error?.message || '',
    ];
  });

  return [headers, ...rows]
    .map((columns) =>
      columns
        .map((column) => `"${String(column || '').replaceAll('"', '""')}"`)
        .join(',')
    )
    .join('\n');
}

async function handleCopyCsv() {
  clearFormError();

  try {
    await navigator.clipboard.writeText(buildCsvRows());
    byId('matrix-status').textContent = 'Matrix CSV copied to clipboard.';
  } catch (error) {
    showFormError('Clipboard write failed. Try again from a secure browser context.');
  }
}

async function handleRunAll() {
  clearFormError();
  clearRuntimeError();
  setActiveView('matrix');
  state.activePollToken += 1;
  state.isRunningAll = true;
  syncButtons();
  prepareMatrixRows();
  byId('view-title').textContent = 'Matrix View · Run All 32 Scenarios';
  byId('run-status').textContent =
    'The matrix runner is executing scenarios sequentially to avoid overlapping test clocks.';

  const autoCleanup = byId('auto_cleanup_all').checked;
  const runtimeAuth = buildRuntimeAuthPayload();

  for (let index = 0; index < state.matrixRows.length; index += 1) {
    const row = state.matrixRows[index];
    row.status = 'running';
    renderMatrixTable();
    const progressPercent = (index / state.matrixRows.length) * 100;
    setProgress({
      label: `Running ${row.scenario_code} (${index + 1}/${state.matrixRows.length})`,
      percent: progressPercent,
      spinning: true,
    });

    try {
      const { ok, data } = await requestJson(
        '/api/scenarios/run',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...row,
            runtime_auth: runtimeAuth,
          }),
        },
        true
      );

      row.record = data ? { ...data, record_source: 'live' } : null;
      row.source = 'live';

      if (!ok || data.status === 'failed') {
        row.status = 'error';
        row.errorMessage = data?.error?.message || resolveErrorMessage(data, 500);
      } else {
        row.status = 'done';
        row.errorMessage = null;
        persistScenarioRecord(row.record);

        if (autoCleanup && data?.scenario_id) {
          const cleanupResponse = await requestJson(
            '/api/scenarios/cleanup',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                runtime_auth: runtimeAuth,
                record: row.record,
              }),
            },
            true
          );
          if (cleanupResponse.data?.record) {
            row.record = {
              ...cleanupResponse.data.record,
              record_source: 'local',
            };
            persistScenarioRecord(row.record);
          } else if (cleanupResponse.data?.cleanup) {
            row.record.cleanup = cleanupResponse.data.cleanup;
            persistScenarioRecord(row.record);
          }
        }
      }
    } catch (error) {
      row.status = 'error';
      row.errorMessage = error.message;
    }

    renderMatrixTable();
    byId('matrix-status').textContent = `Processed ${index + 1} of ${state.matrixRows.length} scenarios.`;
    await delay(250);
  }

  state.isRunningAll = false;
  setProgress({
    label: 'Run-all matrix complete',
    percent: 100,
    spinning: false,
  });
  byId('run-status').textContent =
    'Matrix run completed. Click any scenario code in the table to inspect its detailed timeline.';
  byId('matrix-status').textContent =
    'Run-all completed. These results are cached locally and will be restored on the next page load.';
  syncButtons();
}

async function ensureFullScenarioRecord(row) {
  if (!row?.record?.scenario_id) {
    return null;
  }

  return row.record;
}

async function loadCachedScenarioIntoView(row, { syncForm = false, note = null } = {}) {
  if (!row?.record) return null;

  const record = await ensureFullScenarioRecord(row);
  if (!record) return null;

  if (syncForm) {
    applyScenarioConfigToForm(record.config);
  }

  renderScenarioRecord(record);
  setActiveView('single');

  if (note) {
    byId('run-status').textContent = note;
  }

  return record;
}

async function restoreScenarioViewFromCache() {
  const persistedScenarioId = readPersistedScenarioId();
  let row = persistedScenarioId ? findMatrixRowByScenarioId(persistedScenarioId) : null;

  if (!row?.record) {
    row = getLatestCachedScenarioRow();
  }

  if (!row?.record) {
    return;
  }

  await loadCachedScenarioIntoView(row, {
    syncForm: true,
    note:
      row.source === 'sample'
        ? `Showing bundled sample ${row.record.scenario_code}. Run it live only if you want fresh account-specific output.`
        : `Showing cached last run for ${row.record.scenario_code}. Run it again only if you want fresh Stripe objects.`,
  });
}

function closeActionInfoModal() {
  byId('action-info-modal').classList.add('is-hidden');
  byId('action-info-body').innerHTML = '';
}

function openActionInfoModal() {
  const config = readScenarioForm();
  const path = getPathConfigByCode(config.upgrade_path) || {
    code: config.upgrade_path,
    label: `Path ${config.upgrade_path || '—'}`,
    upgraded_plan_key: 'upgraded-plan',
    billing_note: '',
  };
  const targetPrice = getPriceConfigByKey(path.upgraded_plan_key);
  const initialCoupon = getCouponConfigByCode(config.initial_discount);
  const replacementCoupon = getCouponConfigByCode(config.replace_with);
  const examples = buildActionInfoExamples(config);

  byId('action-info-title').textContent = `${path.code || 'Scenario'} · Discount action examples`;
  byId('action-info-body').innerHTML = `
    <div class="resource-pills modal-pills">
      <span class="pill">${escapeHtml(path.label || `Path ${config.upgrade_path || '—'}`)}</span>
      <span class="pill">Updated item price: ${escapeHtml(targetPrice?.id || '<upgraded-price-id>')}</span>
      <span class="pill">Initial coupon: ${escapeHtml(initialCoupon ? `${initialCoupon.code} · ${initialCoupon.id || 'missing id'}` : 'none')}</span>
      <span class="pill">Replace example: ${escapeHtml(replacementCoupon ? `${replacementCoupon.code} · ${replacementCoupon.id || 'missing id'}` : 'none selected')}</span>
    </div>
    <div class="action-info-map">
      <strong>How to read the action suffixes</strong>
      <p>All four examples below use the current form values and update the existing subscription item in place with <code>items: [{ id, price }]</code>.</p>
      <p><code>-1</code> inherit, <code>-2</code> same, <code>-3</code> replace, <code>-4</code> remove. ${escapeHtml(
        path.code === 'B'
          ? "Path B also adds billing_cycle_anchor: 'now' because the yearly plan starts a new billing period immediately."
          : 'Path A keeps the existing billing anchor and only changes the item price.'
      )}</p>
    </div>
    <div class="action-info-grid">
      ${examples
        .map(
          (example) => `
            <article class="action-info-card ${
              example.actionKey === config.discount_action ? 'is-selected' : ''
            }">
              <div class="action-info-card-header">
                <div>
                  <p class="eyebrow">Matrix suffix -${ACTION_MATRIX_SUFFIX[example.actionKey]}</p>
                  <h4>${escapeHtml(example.title)}</h4>
                </div>
                ${
                  example.actionKey === config.discount_action
                    ? '<span class="pill is-good">Selected</span>'
                    : ''
                }
              </div>
              <p class="action-info-copy">${escapeHtml(example.description)}</p>
              <p class="action-info-note">${escapeHtml(example.note)}</p>
              <pre class="code-block action-info-code"><code>${escapeHtml(example.code)}</code></pre>
            </article>
          `
        )
        .join('')}
    </div>
  `;
  byId('action-info-modal').classList.remove('is-hidden');
}

function closeInvoiceCalcModal() {
  byId('invoice-calc-modal').classList.add('is-hidden');
  byId('invoice-calc-body').innerHTML = '';
}

function openInvoiceCalcModal(record) {
  if (!record?.summary) return;

  const math = record.summary.upgrade_proration_math;
  const matrix = record.matrix_row || {};
  const discountSummary = getMatrixDiscountSummary(record);

  byId('invoice-calc-title').textContent = `${record.scenario_code} · Upgrade invoice math`;
  byId('invoice-calc-body').innerHTML = `
    <div class="summary-stats modal-stats">
      <div class="stat-card">
        <span>Upgrade invoice total</span>
        <strong>${formatCurrency(record.summary.upgrade_invoice_total)}</strong>
      </div>
      <div class="stat-card">
        <span>Discount effect</span>
        <strong>${escapeHtml(discountSummary.main)}</strong>
      </div>
      <div class="stat-card">
        <span>Next invoice</span>
        <strong>${formatCurrency(record.summary.next_invoice_total)}</strong>
      </div>
    </div>
    <p class="modal-copy">
      The matrix shows the net effect on the invoice total. Each row below now includes the exact
      service window Stripe used, which is the key to understanding cases like B-D3-1 where the
      upgraded plan is split into multiple date segments.
    </p>
    ${
      math
        ? renderMathBlock(math, math.currency || 'usd', 'Upgrade invoice calculation', false, {
            invoiceLevelDiscountFallback: matrix.discount_on_invoice ?? 0,
            discountState: record.summary.discount_after_upgrade || null,
          })
        : '<p class="summary-note">No saved proration math is available for this invoice.</p>'
    }
  `;
  byId('invoice-calc-modal').classList.remove('is-hidden');
}

async function openMatrixScenarioInView(row) {
  if (!row?.record) return;

  await loadCachedScenarioIntoView(row, {
    syncForm: true,
    note:
      row.source === 'sample'
        ? `Loaded bundled sample ${row.record.scenario_code} into Scenario View.`
        : `Loaded cached ${row.record.scenario_code} into Scenario View.`,
  });
}

async function handleMatrixClick(event) {
  const amountButton = event.target.closest('[data-action="invoice-math"]');
  if (amountButton) {
    const row = findMatrixRowByScenarioId(amountButton.dataset.scenarioId);
    if (row?.record) {
      openInvoiceCalcModal(row.record);
    }
    return;
  }

  const button = event.target.closest('.scenario-button');
  if (!button) return;

  const scenarioId = button.dataset.scenarioId;
  const row = findMatrixRowByScenarioId(scenarioId);

  if (!row?.record) return;

  await openMatrixScenarioInView(row);
}

async function handleLoadLastRun() {
  clearFormError();
  const row = getCachedRowForConfig(readScenarioForm());

  if (!row?.record) {
    showFormError('No cached run exists yet for the selected scenario.');
    return;
  }

  await loadCachedScenarioIntoView(row, {
    note:
      row.source === 'sample'
        ? `Showing bundled sample ${row.record.scenario_code}.`
        : `Showing cached last run for ${row.record.scenario_code}. Run it again only if you want fresh Stripe objects.`,
  });
}

async function loadConfig({ setupCatalog = false } = {}) {
  const currentForm = state.config ? readScenarioForm() : DEFAULT_FORM;
  const { data } = await requestJson('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      runtime_auth: buildRuntimeAuthPayload(),
      setup_catalog: setupCatalog,
    }),
  });

  state.config = data;
  state.runtimeMode = data.runtime?.mode || state.runtimeMode;
  state.appliedRuntimeSignature = getRuntimeSignature();
  renderRuntimeControls();
  renderRuntimeStatus();
  renderCatalogSummary();
  renderConfiguratorOptions();
  applyScenarioConfigToForm(currentForm);
  prepareMatrixRows();
  hydrateMatrixRowsFromCache();
  await restoreScenarioViewFromCache();

  if (!state.config.can_run && state.config.runtime?.mode !== 'sample') {
    showFormError(
      state.config.runtime.catalog_error ||
        'Stripe runtime is not ready yet. Check the key and catalog status above.'
    );
  } else {
    clearFormError();
  }

  syncButtons();
}

async function handleApplyRuntime() {
  clearRuntimeError();
  clearFormError();

  state.runtimeMode = readRuntimeMode();
  state.runtimeSecretKey = byId('runtime-secret-key').value;
  syncRuntimeSecretVisibility();

  try {
    await loadConfig({ setupCatalog: false });
  } catch (error) {
    showRuntimeError(error.message);
  } finally {
    syncButtons();
  }
}

async function handleSetupRuntime() {
  clearRuntimeError();
  clearFormError();

  state.runtimeMode = readRuntimeMode();
  state.runtimeSecretKey = byId('runtime-secret-key').value;
  syncRuntimeSecretVisibility();

  try {
    await loadConfig({ setupCatalog: true });
    byId('run-status').textContent =
      'Runtime setup completed. If SPC access is available, the demo catalog is now ready for live runs.';
  } catch (error) {
    showRuntimeError(error.message);
  } finally {
    syncButtons();
  }
}

function bindEvents() {
  byId('scenario-form').addEventListener('submit', handleRunScenario);
  byId('scenario-form').addEventListener('change', syncReplaceVisibility);
  byId('runtime-mode-options').addEventListener('change', () => {
    syncRuntimeSecretVisibility();
    syncButtons();
  });
  byId('runtime-secret-key').addEventListener('input', (event) => {
    state.runtimeSecretKey = event.target.value;
    syncButtons();
  });
  byId('apply-runtime-button').addEventListener('click', handleApplyRuntime);
  byId('setup-runtime-button').addEventListener('click', handleSetupRuntime);
  byId('discount-action-info-button').addEventListener('click', openActionInfoModal);
  byId('run-all-button').addEventListener('click', handleRunAll);
  byId('load-last-run-button').addEventListener('click', handleLoadLastRun);
  byId('cleanup-button').addEventListener('click', handleCleanupSelected);
  byId('copy-csv-button').addEventListener('click', handleCopyCsv);
  byId('matrix-body').addEventListener('click', handleMatrixClick);
  byId('action-info-close').addEventListener('click', closeActionInfoModal);
  byId('action-info-modal').addEventListener('click', (event) => {
    if (event.target === byId('action-info-modal')) {
      closeActionInfoModal();
    }
  });
  byId('invoice-calc-close').addEventListener('click', closeInvoiceCalcModal);
  byId('invoice-calc-modal').addEventListener('click', (event) => {
    if (event.target === byId('invoice-calc-modal')) {
      closeInvoiceCalcModal();
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeActionInfoModal();
      closeInvoiceCalcModal();
    }
  });

  document.querySelectorAll('.view-tab').forEach((button) => {
    button.addEventListener('click', () => {
      setActiveView(button.dataset.view);
    });
  });
}

async function init() {
  bindEvents();
  renderRuntimeControls();

  try {
    await loadConfig();
    if (!state.lastScenarioRecord) {
      setProgress({ label: 'Ready', percent: 0, spinning: false });
    }
  } catch (error) {
    showFormError(error.message);
    setProgress({ label: 'Failed to load config', percent: 100, spinning: false });
  }
}

init();
