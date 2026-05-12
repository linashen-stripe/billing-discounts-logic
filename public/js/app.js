const state = {
  config: null,
  isRunningSingle: false,
  isRunningAll: false,
  activePollToken: 0,
  lastScenarioRecord: null,
  selectedScenarioId: null,
  matrixRows: [],
};

const DEFAULT_FORM = {
  initial_discount: 'D1',
  upgrade_path: 'A',
  discount_action: 'inherit',
  replace_with: 'D3',
};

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

const buildMathBaseExpression = (term, fallbackCurrency = 'usd') => {
  const currency = term.currency || fallbackCurrency;
  const fullAmount = formatCurrency(term.full_amount, currency);

  if (term.discount_type === 'amount_off') {
    return `(${fullAmount} - ${formatCurrency(term.discount_amount, currency)})`;
  }

  if (term.discount_type === 'percent_off') {
    return `(${fullAmount} × ${100 - term.percent_off}%)`;
  }

  return fullAmount;
};

const buildMathTermExpression = (term, fallbackCurrency = 'usd') => {
  const baseExpression = buildMathBaseExpression(term, fallbackCurrency);

  if (
    term.is_proration &&
    term.fraction_numerator_days != null &&
    term.fraction_denominator_days != null
  ) {
    return `${baseExpression} × (${formatDayCount(term.fraction_numerator_days)} / ${formatDayCount(
      term.fraction_denominator_days
    )} days)`;
  }

  return baseExpression;
};

const buildMathHeadline = (math, fallbackCurrency = 'usd') =>
  `${formatCurrency(math.total, math.currency || fallbackCurrency)} = ${math.terms
    .map((term, index) => {
      const amount = formatCurrency(
        Math.abs(term.amount),
        term.currency || math.currency || fallbackCurrency
      );

      if (index === 0) {
        return term.amount < 0 ? `-${amount}` : amount;
      }

      return `${term.amount < 0 ? '-' : '+'} ${amount}`;
    })
    .join(' ')}`;

function renderMathBlock(math, fallbackCurrency = 'usd', title = 'Proration formula', compact = false) {
  if (!math?.terms?.length) return '';

  return `
    <div class="${compact ? 'summary-math' : 'invoice-math'}">
      <p class="invoice-lines-title">${escapeHtml(title)}</p>
      <div class="formula-block ${compact ? 'formula-block-compact' : ''}">
        <code>${escapeHtml(buildMathHeadline(math, fallbackCurrency))}</code>
      </div>
      <div class="formula-list ${compact ? 'formula-list-compact' : ''}">
        ${math.terms
          .map(
            (term) => `
              <div class="formula-item ${compact ? 'formula-item-compact' : ''}">
                <strong>${escapeHtml(term.label)}</strong>
                <p>${escapeHtml(
                  `${buildMathTermExpression(term, fallbackCurrency)} = ${
                    term.kind === 'credit'
                      ? `${formatCurrency(
                          Math.abs(term.amount),
                          term.currency || fallbackCurrency
                        )} credit`
                      : formatCurrency(term.amount, term.currency || fallbackCurrency)
                  }`
                )}</p>
              </div>
            `
          )
          .join('')}
      </div>
      ${
        math.note
          ? `<p class="invoice-note">${escapeHtml(math.note)}</p>`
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
  const data = text ? JSON.parse(text) : null;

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
  const runtime = state.config.runtime;

  runtimePill.textContent = runtime.has_stripe_key
    ? 'Stripe key configured'
    : 'Missing STRIPE_SECRET_KEY';
  runtimePill.className = `pill ${runtime.has_stripe_key ? 'is-good' : 'is-bad'}`;

  if (runtime.catalog_ready) {
    catalogPill.textContent = 'Catalog ready';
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

function syncReplaceVisibility() {
  const showReplace = readFormValue('discount_action') === 'replace';
  byId('replace-wrap').classList.toggle('is-hidden', !showReplace);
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

function syncButtons() {
  const hasResults = state.matrixRows.some((row) => row.status === 'done' || row.status === 'error');
  const selectedRecord = getSelectedRecord();
  const cleanupFinished =
    selectedRecord?.cleanup?.status === 'completed' ||
    selectedRecord?.cleanup?.status === 'completed_with_errors';

  byId('run-button').disabled =
    !state.config?.can_run || state.isRunningSingle || state.isRunningAll;
  byId('run-all-button').disabled =
    !state.config?.can_run || state.isRunningSingle || state.isRunningAll;
  byId('cleanup-button').disabled =
    !selectedRecord?.scenario_id || cleanupFinished || state.isRunningSingle || state.isRunningAll;
  byId('copy-csv-button').disabled = !hasResults;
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
    ['Tracking', discountState.tracking_type === 'service_period' ? 'Service period' : 'Calendar window'],
    ['Started', formatDateTime(discountState.start_at)],
  ];

  if (discountState.tracking_type === 'service_period') {
    rows.push(['Configured cycles', String(discountState.configured_cycles)]);
    rows.push(['Consumed cycles', String(discountState.consumed_cycles)]);
    rows.push(['Remaining est.', String(discountState.approx_remaining_cycles)]);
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
      <p class="discount-note">${escapeHtml(discountState.note || '')}</p>
    </article>
  `;
}

function renderInvoiceCard(invoice, title) {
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
  const mathMarkup = renderMathBlock(invoice.math, invoice.currency, 'Proration formula');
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
    true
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
  if (result.invoice) invoiceCards.push(renderInvoiceCard(result.invoice, 'Invoice summary'));
  if (result.initial_invoice) {
    invoiceCards.push(
      renderInvoiceCard(
        result.initial_invoice,
        `Initial invoice at Day ${PRORATION_ADVANCE_DAYS}`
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
  byId('view-title').textContent = `Scenario View · ${record.scenario_code || record.scenario_id}`;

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
      label: `Completed ${record.scenario_code}`,
      percent: 100,
      spinning: false,
    });
    byId('run-status').textContent =
      'The full scenario completed. Use the timeline to inspect each API call and invoice transition.';
  } else if (record.status === 'failed') {
    setProgress({
      label: `Failed ${record.scenario_code || record.scenario_id}`,
      percent: 100,
      spinning: false,
    });
    byId('run-status').textContent =
      'The scenario failed. Review the recorded steps and error details below.';
  }

  renderSummaryCard(record);
  renderTimeline(record);
  syncButtons();
}

function formatMatrixMoney(value) {
  return value == null ? '—' : formatCurrency(value);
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
      } else if (row.status === 'done' && matrix) {
        lastCell = `<span class="row-status is-done ${outcomeClass(
          matrix.discount_outcome_code
        )}">${escapeHtml(matrix.discount_carried)}</span>`;
      }

      const scenarioCell =
        row.record?.scenario_code
          ? `<button type="button" class="scenario-button" data-scenario-id="${escapeHtml(
              row.record.scenario_id
            )}">${escapeHtml(row.record.scenario_code)}</button>`
          : escapeHtml(row.scenario_code);

      return `
        <tr>
          <td>${scenarioCell}</td>
          <td>${escapeHtml(matrix?.path || row.upgrade_path)}</td>
          <td>${escapeHtml(matrix?.initial_discount || row.initial_discount)}</td>
          <td>${escapeHtml(matrix?.action || row.discount_action)}</td>
          <td>${formatMatrixMoney(matrix?.upgrade_invoice)}</td>
          <td>${formatMatrixMoney(matrix?.discount_on_invoice)}</td>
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
  }));
  renderMatrixTable();
}

async function pollScenarioUntilDone(scenarioId) {
  const pollToken = ++state.activePollToken;

  while (pollToken === state.activePollToken) {
    const { data } = await requestJson(`/api/scenarios/${scenarioId}`, {}, true);

    if (!data) {
      throw new Error('Scenario poll returned no data');
    }

    renderScenarioRecord(data);

    if (data.status === 'completed' || data.status === 'failed') {
      state.isRunningSingle = false;
      syncButtons();
      return;
    }

    await delay(1000);
  }
}

async function handleRunScenario(event) {
  event.preventDefault();
  clearFormError();
  setActiveView('single');

  const payload = readScenarioForm();
  state.isRunningSingle = true;
  syncButtons();
  byId('run-status').textContent = 'Starting scenario run…';
  setProgress({ label: 'Starting scenario…', percent: 4, spinning: true });

  try {
    const { data } = await requestJson(
      '/api/scenarios/run',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, async: true }),
      },
      true
    );

    renderScenarioRecord(data);
    await pollScenarioUntilDone(data.scenario_id);
  } catch (error) {
    state.isRunningSingle = false;
    setProgress({ label: 'Scenario failed to start', percent: 100, spinning: false });
    showFormError(error.message);
  } finally {
    syncButtons();
  }
}

function findMatrixRowByScenarioId(scenarioId) {
  return state.matrixRows.find((row) => row.record?.scenario_id === scenarioId);
}

async function handleCleanupSelected() {
  clearFormError();
  const selectedRecord = getSelectedRecord();

  if (!selectedRecord?.scenario_id) {
    showFormError('There is no completed scenario selected for cleanup.');
    return;
  }

  try {
    const { data } = await requestJson(
      `/api/scenarios/${selectedRecord.scenario_id}`,
      { method: 'DELETE' },
      true
    );

    if (data?.cleanup) {
      selectedRecord.cleanup = data.cleanup;
      const matrixRow = findMatrixRowByScenarioId(selectedRecord.scenario_id);
      if (matrixRow?.record) {
        matrixRow.record.cleanup = data.cleanup;
      }
    }

    renderScenarioRecord(selectedRecord);
    renderMatrixTable();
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
    'Discount On Invoice',
    'Next Invoice',
    'Discount Carried?',
    'Status',
    'Error',
  ];

  const rows = state.matrixRows.map((row) => {
    const matrix = row.record?.matrix_row;

    return [
      row.record?.scenario_code || row.scenario_code,
      matrix?.path || row.upgrade_path,
      matrix?.initial_discount || row.initial_discount,
      matrix?.action || row.discount_action,
      matrix?.upgrade_invoice == null ? '' : String(matrix.upgrade_invoice / 100),
      matrix?.discount_on_invoice == null ? '' : String(matrix.discount_on_invoice / 100),
      matrix?.next_invoice == null ? '' : String(matrix.next_invoice / 100),
      matrix?.discount_carried || '',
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
  setActiveView('matrix');
  state.activePollToken += 1;
  state.isRunningAll = true;
  syncButtons();
  prepareMatrixRows();
  byId('view-title').textContent = 'Matrix View · Run All 32 Scenarios';
  byId('run-status').textContent =
    'The matrix runner is executing scenarios sequentially to avoid overlapping test clocks.';

  const autoCleanup = byId('auto_cleanup_all').checked;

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
          body: JSON.stringify(row),
        },
        true
      );

      row.record = data;

      if (!ok || data.status === 'failed') {
        row.status = 'error';
        row.errorMessage = data?.error?.message || resolveErrorMessage(data, 500);
      } else {
        row.status = 'done';
        row.errorMessage = null;

        if (autoCleanup && data?.scenario_id) {
          const cleanupResponse = await requestJson(
            `/api/scenarios/${data.scenario_id}`,
            { method: 'DELETE' },
            true
          );
          if (cleanupResponse.data?.cleanup) {
            row.record.cleanup = cleanupResponse.data.cleanup;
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
  syncButtons();
}

function handleMatrixClick(event) {
  const button = event.target.closest('.scenario-button');
  if (!button) return;

  const scenarioId = button.dataset.scenarioId;
  const row = findMatrixRowByScenarioId(scenarioId);

  if (!row?.record) return;

  state.selectedScenarioId = scenarioId;
  renderScenarioRecord(row.record);
  setActiveView('single');
}

async function loadConfig() {
  const { data } = await requestJson('/api/config');
  state.config = data;
  renderRuntimeStatus();
  renderCatalogSummary();
  renderConfiguratorOptions();
  prepareMatrixRows();

  if (!state.config.can_run) {
    showFormError(
      state.config.runtime.catalog_error ||
        'Stripe runtime is not ready yet. Check the key and catalog status above.'
    );
  }

  syncButtons();
}

function bindEvents() {
  byId('scenario-form').addEventListener('submit', handleRunScenario);
  byId('scenario-form').addEventListener('change', syncReplaceVisibility);
  byId('run-all-button').addEventListener('click', handleRunAll);
  byId('cleanup-button').addEventListener('click', handleCleanupSelected);
  byId('copy-csv-button').addEventListener('click', handleCopyCsv);
  byId('matrix-body').addEventListener('click', handleMatrixClick);

  document.querySelectorAll('.view-tab').forEach((button) => {
    button.addEventListener('click', () => {
      setActiveView(button.dataset.view);
    });
  });
}

async function init() {
  bindEvents();

  try {
    await loadConfig();
    setProgress({ label: 'Ready', percent: 0, spinning: false });
  } catch (error) {
    showFormError(error.message);
    setProgress({ label: 'Failed to load config', percent: 100, spinning: false });
  }
}

init();
