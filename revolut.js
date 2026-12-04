// ══════════════════════════════════════════════════
//  REVOLUT PAGE  —  self-contained module
//  Loads CSVs declared in CONFIG.revolutFiles, categorizes
//  each transaction with user-editable rules + overrides,
//  and renders KPIs (incl. trading profit), monthly chart,
//  category breakdown, top sources / merchants, table.
// ══════════════════════════════════════════════════

// ───────── PROP FIRM PATTERNS (shared with main app) ─────────
// Any Revolut transaction whose description matches one of these is a
// "Trading Expense", and the matched name is the "tool" shown on the Trading page.
const REVO_PROP_FIRMS = [
  { name: 'The Legends Trading', rx: /LEGENDS?\s*TRADING|THE\s*LEGENDS/i },
  { name: 'Apex Trader Funding', rx: /APEX\s*TRADER|APEX\s*FUNDING/i },
  { name: 'TakeProfit',          rx: /TAKE\s*PROFITT?|TAKEPROFITT?/i },
  { name: 'Bulenox',             rx: /BULENOX/i },
  { name: 'TradingView',         rx: /TRADING\s*VIEW|TRADINGVIEW/i },
  { name: 'Tradeify',            rx: /TRADEIFY/i },
  { name: 'BWoost',              rx: /BWOOST/i }
];
function revoMatchPropFirm(desc) {
  for (const p of REVO_PROP_FIRMS) if (p.rx.test(desc)) return p.name;
  return null;
}

// ───────── CATEGORY SYSTEM ─────────
// Each rule: {name, icon, color, kind:'in'|'out'|'any', test: fn(tx)->bool}
// First matching rule wins. Order matters.
const REVO_CATS = {
  'Trading Profit (IBKR)':   { icon: '📈', color: '#16A34A', kind: 'in'  },
  'Trading Profit (Self)':   { icon: '💰', color: '#059669', kind: 'in'  },
  'BOC Transfer In':         { icon: '🏦', color: '#2563EB', kind: 'in'  },
  'Top-up':                  { icon: '⬆️', color: '#0891B2', kind: 'in'  },
  'Other Income':            { icon: '✅', color: '#15803D', kind: 'in'  },

  'Trading Expenses':        { icon: '🧰', color: '#D97706', kind: 'out' },
  'Card Spending':           { icon: '💳', color: '#DC2626', kind: 'out' },
  'Transfer Out':            { icon: '↗️', color: '#B91C1C', kind: 'out' },
  'ATM Withdrawal':          { icon: '🏧', color: '#991B1B', kind: 'out' },
  'Exchange':                { icon: '🔁', color: '#7C3AED', kind: 'any' },
  'Fee':                     { icon: '🧾', color: '#64748B', kind: 'out' },
  'Reward / Cashback':       { icon: '🎁', color: '#CA8A04', kind: 'in'  },
  'Interest':                { icon: '📊', color: '#16A34A', kind: 'in'  },
  'Other':                   { icon: '❓', color: '#94A3B8', kind: 'any' }
};

const REVO_CAT_RULES = [
  // ── INCOMING ─────────────────────────────────
  { cat: 'Trading Profit (IBKR)', test: t => t.amount > 0 && /interactive\s*brokers|\bibkr\b/i.test(t.description) },
  { cat: 'Trading Profit (Self)', test: t => t.amount > 0 && /nimrod|yaul|jaul/i.test(t.description) },
  { cat: 'BOC Transfer In',       test: t => t.amount > 0 && /google\s*pay|apple\s*pay|boc|bank\s*of\s*cyprus/i.test(t.description) },
  { cat: 'Top-up',                test: t => t.amount > 0 && (/top-?up/i.test(t.type) || /top-?up/i.test(t.description)) },
  { cat: 'Interest',              test: t => t.amount > 0 && /interest/i.test(t.type) },
  { cat: 'Reward / Cashback',     test: t => t.amount > 0 && /reward|cashback/i.test(t.type + ' ' + t.description) },
  { cat: 'Other Income',          test: t => t.amount > 0 },

  // ── OUTGOING ─────────────────────────────────
  // Any card payment to a known prop firm is a Trading Expense (checked BEFORE 'Card Spending')
  { cat: 'Trading Expenses', test: t => t.amount < 0 && revoMatchPropFirm(t.description) },
  { cat: 'ATM Withdrawal',   test: t => t.amount < 0 && /atm|cash\s*withdrawal/i.test(t.type + ' ' + t.description) },
  { cat: 'Fee',              test: t => t.amount < 0 && /fee/i.test(t.type) },
  { cat: 'Exchange',         test: t => /exchange/i.test(t.type) },
  { cat: 'Transfer Out',     test: t => t.amount < 0 && /transfer|payment\s*to/i.test(t.type) },
  { cat: 'Card Spending',    test: t => t.amount < 0 && /card\s*payment/i.test(t.type) },

  // Catch-all
  { cat: 'Other', test: () => true }
];

function revoAutoCategorize(t) {
  for (const r of REVO_CAT_RULES) if (r.test(t)) return r.cat;
  return 'Other';
}

// ───────── OVERRIDES (localStorage) ─────────
const REVO_OVERRIDE_KEY = 'revo_cat_overrides';
function revoLoadOverrides() {
  try { return JSON.parse(localStorage.getItem(REVO_OVERRIDE_KEY) || '{}'); }
  catch { return {}; }
}
function revoSaveOverrides(o) {
  try { localStorage.setItem(REVO_OVERRIDE_KEY, JSON.stringify(o)); } catch {}
}
function revoApplyOverrides() {
  const ov = revoLoadOverrides();
  REVO.tx.forEach(t => { t.category = ov[t.id] || t.autoCategory; });
}

// ───────── STATE ─────────
const REVO = {
  files: (typeof CONFIG !== 'undefined' && CONFIG.revolutFiles) || { '2026': 'data/revolut 2026.csv' },
  tx: [], loaded: false, loading: false,
  year: null,
  catFilter: null,                 // doughnut click → filter whole page
  sourceFilter: null,              // merchant row click → filter table
  inclInCats: null,                // Set of IN categories included in chart (null = defaults)
  inclOutCats: null,               // Set of OUT categories included in chart (null = all)
  soloSources: null,               // Set of prop-firm names to isolate inside Trading Expenses
  chartMonthly: null, chartCats: null, chartSources: null
};

// Internal transfers that shouldn't count as "real" income by default.
const REVO_EXCLUDE_IN_DEFAULT = new Set(['BOC Transfer In', 'Top-up']);

// Group definitions: lets the user combine two sub-categories into one chip.
// Clicking a group chip solos ALL its member categories together.
const REVO_GROUPS = {
  'Trading Profit': {
    side: 'in',
    icon: '📊',
    color: '#15803D',
    members: ['Trading Profit (Self)', 'Trading Profit (IBKR)']
  }
};
function revoCategoriesIn(groupName) {
  return (REVO_GROUPS[groupName] && REVO_GROUPS[groupName].members) || [];
}

function revoIncludedInCats() {
  // Returns the Set of IN categories currently enabled for the chart.
  if (REVO.inclInCats) return REVO.inclInCats;
  const set = new Set();
  Object.entries(REVO_CATS).forEach(([k, v]) => {
    if ((v.kind === 'in' || v.kind === 'any') && !REVO_EXCLUDE_IN_DEFAULT.has(k)) set.add(k);
  });
  return set;
}
function revoIncludedOutCats() {
  if (REVO.inclOutCats) return REVO.inclOutCats;
  const set = new Set();
  Object.entries(REVO_CATS).forEach(([k, v]) => { if (v.kind === 'out' || v.kind === 'any') set.add(k); });
  return set;
}

const REVO_THEME = {
  income: '#16A34A', expense: '#DC2626',
  bar: 'rgba(37,99,235,0.82)', grid: 'rgba(148,163,184,0.18)'
};

// ───────── CSV LOADING ─────────
function parseRevoRow(r, year, line) {
  const amt = parseFloat(r['Amount']);
  const bal = parseFloat(r['Balance']);
  const fee = parseFloat(r['Fee']) || 0;
  if (isNaN(amt)) return null;
  const started = r['Started Date'] || r['Completed Date'] || '';
  const d = new Date(started.replace(' ', 'T') + 'Z');
  if (isNaN(d.getTime())) return null;
  const t = {
    id: `revo-${year}-${line}`,
    date: d,
    year: d.getUTCFullYear(),
    month: (d.getUTCMonth() + 1).toString().padStart(2, '0'),
    ym: `${d.getUTCFullYear()}-${(d.getUTCMonth() + 1).toString().padStart(2, '0')}`,
    type: r['Type'] || 'Other',
    product: r['Product'] || '',
    description: (r['Description'] || '').trim(),
    amount: amt, fee,
    currency: r['Currency'] || 'EUR',
    state: (r['State'] || '').toUpperCase(),
    balance: isNaN(bal) ? null : bal,
    line
  };
  t.autoCategory = revoAutoCategorize(t);
  t.category = t.autoCategory;
  return t;
}

async function loadRevolut() {
  if (REVO.loaded || REVO.loading) return;
  REVO.loading = true;
  const all = [];
  for (const [yr, path] of Object.entries(REVO.files)) {
    try {
      const res = await fetch(path);
      if (!res.ok) { console.warn('Revolut CSV missing:', path); continue; }
      const txt = await res.text();
      const parsed = Papa.parse(txt, { header: true, skipEmptyLines: true });
      parsed.data.forEach((row, i) => {
        const t = parseRevoRow(row, yr, i + 2);
        if (t && t.state !== 'REVERTED' && t.state !== 'FAILED') all.push(t);
      });
    } catch (e) { console.error('Revolut load error:', path, e); }
  }
  all.sort((a, b) => b.date - a.date);
  REVO.tx = all;
  revoApplyOverrides();
  REVO.loaded = true;
  REVO.loading = false;
}

// ───────── HELPERS ─────────
function revoFmt(n) {
  const sign = n < 0 ? '-' : '';
  return sign + '€' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function revoFiltered() {
  let arr = REVO.tx;
  if (REVO.year) arr = arr.filter(t => String(t.year) === String(REVO.year));
  if (REVO.catFilter) arr = arr.filter(t => t.category === REVO.catFilter);
  return arr;
}
function revoMonthLabel(ym) {
  const [y, m] = ym.split('-');
  return ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][parseInt(m,10)-1] + ' ' + y.slice(2);
}
function revoCatMeta(name) { return REVO_CATS[name] || REVO_CATS['Other']; }

// ───────── MAIN RENDER ─────────
async function renderRevolut() {
  const root = document.getElementById('view-revolut');
  if (!root) return;

  if (!REVO.loaded) {
    root.innerHTML = `<div class="page-banner"><span>Revolut</span><span class="banner-meta">Loading…</span></div>`;
    await loadRevolut();
  }

  const tx = revoFiltered();
  const yrTx = REVO.year ? REVO.tx.filter(t => String(t.year) === String(REVO.year)) : REVO.tx;

  // KPIs match the category chips the user has selected, so "Money In" never
  // shows BOC→Revolut transfers by default. If prop-firm sub-chips are solo'd
  // on the OUT side, the OUT total further narrows to just those firms.
  const inSet  = revoIncludedInCats();
  const outSet = revoIncludedOutCats();
  const soloSrc = REVO.soloSources;
  const matchesSrc = t => !soloSrc || !soloSrc.size || (t.category === 'Trading Expenses' && soloSrc.has(revoMatchPropFirm(t.description)));
  const totalIn  = yrTx.filter(t => t.amount > 0 && inSet.has(t.category)).reduce((s,t) => s + t.amount, 0);
  const totalOut = yrTx.filter(t => t.amount < 0 && outSet.has(t.category) && matchesSrc(t)).reduce((s,t) => s + t.amount, 0);
  const net = totalIn + totalOut;
  const tradingProfit = yrTx.filter(t => t.category === 'Trading Profit (IBKR)' || t.category === 'Trading Profit (Self)')
                             .reduce((s,t) => s + t.amount, 0);
  const latest = REVO.tx.find(t => t.balance != null);
  const currentBalance = latest ? latest.balance : null;

  const years = [...new Set(REVO.tx.map(t => t.year))].sort((a,b) => b - a);
  const yearPills = ['all', ...years].map(y => {
    const label = y === 'all' ? 'All' : y;
    const active = (REVO.year == null && y === 'all') || (String(REVO.year) === String(y));
    return `<button class="year-pill ${active ? 'active' : ''}" data-ryear="${y}">${label}</button>`;
  }).join('');

  root.innerHTML = `
    <div class="page-banner">
      <span>Revolut Account</span>
      <span class="banner-meta">${tx.length} transactions · ${REVO.year || 'All years'}${REVO.catFilter ? ' · ' + REVO.catFilter : ''}</span>
    </div>

    <div class="pill-row" style="justify-content:flex-start;margin-bottom:14px">${yearPills}</div>

    <div class="kpi-row">
      <div class="kpi-card kpi-income">
        <div class="kpi-label">Trading Profit</div>
        <div class="kpi-value green">${revoFmt(tradingProfit)}</div>
        <div class="kpi-sub">IBKR + self-transfers</div>
      </div>
      <div class="kpi-card kpi-net">
        <div class="kpi-label">Money In (filtered)</div>
        <div class="kpi-value green">${revoFmt(totalIn)}</div>
        <div class="kpi-sub">${yrTx.filter(t=>t.amount>0 && inSet.has(t.category)).length} credits · excludes internal transfers by default</div>
      </div>
      <div class="kpi-card kpi-expense">
        <div class="kpi-label">Money Out (filtered)</div>
        <div class="kpi-value red">${revoFmt(Math.abs(totalOut))}</div>
        <div class="kpi-sub">${yrTx.filter(t=>t.amount<0 && outSet.has(t.category)).length} debits</div>
      </div>
      <div class="kpi-card kpi-balance">
        <div class="kpi-label">Latest Balance</div>
        <div class="kpi-value gold">${currentBalance != null ? revoFmt(currentBalance) : '—'}</div>
        <div class="kpi-sub">Net ${revoFmt(net)}</div>
      </div>
    </div>

    <div class="chart-card full" style="margin-bottom:12px">
      <div class="chart-card-header">
        <h3>Monthly Income vs Expenses</h3>
        <span style="font-size:11px;color:var(--text-3)">Tick categories below to include. "BOC Transfer In" and "Top-up" are off by default (internal transfers).</span>
      </div>
      <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:10px">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
          <span style="font-size:10px;text-transform:uppercase;letter-spacing:.07em;color:var(--text-2);font-weight:700;min-width:60px">Money in</span>
          <div id="revo-filter-in" style="display:flex;flex-wrap:wrap;gap:4px"></div>
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
          <span style="font-size:10px;text-transform:uppercase;letter-spacing:.07em;color:var(--text-2);font-weight:700;min-width:60px">Money out</span>
          <div id="revo-filter-out" style="display:flex;flex-wrap:wrap;gap:4px"></div>
        </div>
        <div id="revo-filter-sources-row" style="display:none;align-items:center;gap:6px;flex-wrap:wrap;padding-left:66px;margin-top:-2px">
          <span style="font-size:10px;text-transform:uppercase;letter-spacing:.07em;color:var(--text-3);font-weight:700">↳ sources</span>
          <div id="revo-filter-sources" style="display:flex;flex-wrap:wrap;gap:4px"></div>
        </div>
      </div>
      <canvas id="revo-chart-monthly"></canvas>
    </div>
    <div class="chart-card full" style="margin-bottom:18px">
      <div class="chart-card-header">
        <h3>Where it comes from / goes — by Source, per Month</h3>
        <span style="font-size:11px;color:var(--text-3)">Stacked by top sources within the categories above</span>
      </div>
      <canvas id="revo-chart-sources" style="max-height:280px"></canvas>
    </div>

    <div class="charts-row-eq">
      <div class="chart-card">
        <h3>Category Breakdown ${REVO.catFilter ? '· filtered' : ''}</h3>
        <canvas id="revo-chart-cats"></canvas>
        <div id="revo-cat-chips" style="display:flex;flex-wrap:wrap;gap:6px;margin-top:10px"></div>
      </div>
      <div class="chart-card">
        <h3>Top Sources &amp; Merchants</h3>
        <div id="revo-sources" style="display:flex;flex-direction:column;gap:14px"></div>
      </div>
    </div>

    <h3 class="section-heading" style="margin-top:18px">Transactions</h3>
    <div class="table-toolbar">
      <div class="filter-group">
        <select id="revo-filter-cat"><option value="">All Categories</option></select>
        <select id="revo-filter-type"><option value="">All Types</option></select>
        <select id="revo-filter-month"><option value="">All Months</option></select>
        <input type="text" id="revo-search" placeholder="Search description…" style="background:var(--card);border:1px solid var(--border);border-radius:8px;padding:6px 10px;font-size:12.5px;width:180px"/>
      </div>
      <span class="row-count" id="revo-row-count"></span>
    </div>
    <div class="table-wrap">
      <table>
        <thead><tr>
          <th>Date</th><th>Category</th><th>Type</th><th>Description</th>
          <th class="num">Out</th><th class="num">In</th><th class="num">Balance</th>
        </tr></thead>
        <tbody id="revo-tx-body"></tbody>
      </table>
    </div>

    <div id="revo-reassign" class="hidden modal-backdrop">
      <div class="modal-box small">
        <div class="modal-header">
          <h2 class="modal-title">Reassign Category</h2>
          <button class="modal-close" id="revo-reassign-close">✕</button>
        </div>
        <div class="reassign-body">
          <div class="reassign-meta" id="revo-reassign-meta"></div>
          <div class="cat-pick-grid" id="revo-cat-pick"></div>
        </div>
        <div class="modal-footer">
          <button class="btn-secondary" id="revo-reassign-reset">Reset to auto</button>
          <button class="btn-secondary" id="revo-reassign-cancel">Cancel</button>
          <button class="btn-primary" id="revo-reassign-save">Save</button>
        </div>
      </div>
    </div>
  `;

  // Year pills
  root.querySelectorAll('[data-ryear]').forEach(el => {
    el.addEventListener('click', () => {
      REVO.year = (el.dataset.ryear === 'all') ? null : el.dataset.ryear;
      REVO.catFilter = null;
      renderRevolut();
    });
  });

  renderRevoCatFilters(yrTx);
  renderRevoMonthlyChart(yrTx);
  renderRevoSourceStack(yrTx);
  renderRevoCategoryChart(yrTx);
  renderRevoSources(yrTx);
  renderRevoCatChips(yrTx);
  renderRevoTable(tx);
  wireRevoReassign();
}

// ───────── CATEGORY FILTER CHIPS (above chart) ─────────
function renderRevoCatFilters(tx) {
  const inSet = revoIncludedInCats();
  const outSet = revoIncludedOutCats();

  // Figure out which categories actually appear this year, so we only show relevant ones
  const presentIn  = new Set(tx.filter(t => t.amount > 0).map(t => t.category));
  const presentOut = new Set(tx.filter(t => t.amount < 0).map(t => t.category));

  const chipHtml = (name, active, totalByCat) => {
    const m = revoCatMeta(name);
    const n = totalByCat[name] || 0;
    const bg = active ? m.color : m.color + '22';
    const fg = active ? '#fff'  : m.color;
    return `<button data-togglecat="${name}" style="border:1px solid ${m.color}66;background:${bg};color:${fg};border-radius:14px;padding:3px 10px;font-size:11px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;gap:4px;font-family:var(--font-ui)">
      <span>${m.icon}</span>${name}
      <span style="font-family:var(--font-mono);font-weight:500;opacity:.8">${revoFmt(n)}</span>
    </button>`;
  };

  const sumByCat = (filter) => {
    const o = {};
    tx.filter(filter).forEach(t => { o[t.category] = (o[t.category] || 0) + Math.abs(t.amount); });
    return o;
  };
  const inTotals  = sumByCat(t => t.amount > 0);
  const outTotals = sumByCat(t => t.amount < 0);

  // ── Group chips (combined view of 2+ sub-categories) ──
  const groupChipHtml = (groupName, totals) => {
    const g = REVO_GROUPS[groupName];
    const members = g.members.filter(m => presentIn.has(m) || presentOut.has(m));
    if (members.length < 2) return '';
    const total = members.reduce((s, m) => s + (totals[m] || 0), 0);
    const target = (g.side === 'in') ? inSet : outSet;
    const active = members.every(m => target.has(m)) && target.size === members.length;
    const bg = active ? g.color : g.color + '22';
    const fg = active ? '#fff'  : g.color;
    return `<button data-togglegroup="${groupName}" title="Combine ${members.join(' + ')}" style="border:1.5px solid ${g.color};background:${bg};color:${fg};border-radius:14px;padding:3px 12px;font-size:11px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;gap:4px;font-family:var(--font-ui)">
      <span>${g.icon}</span>${groupName} (all)
      <span style="font-family:var(--font-mono);font-weight:500;opacity:.85">${revoFmt(total)}</span>
    </button>`;
  };
  let inGroupsHtml = '';
  Object.keys(REVO_GROUPS).forEach(g => {
    if (REVO_GROUPS[g].side === 'in') inGroupsHtml += groupChipHtml(g, inTotals);
  });

  const inEl  = document.getElementById('revo-filter-in');
  const outEl = document.getElementById('revo-filter-out');
  if (inEl)  inEl.innerHTML  = inGroupsHtml + [...presentIn].sort((a,b) => (inTotals[b]||0) - (inTotals[a]||0)).map(c => chipHtml(c, inSet.has(c),  inTotals)).join('');
  if (outEl) outEl.innerHTML = [...presentOut].sort((a,b) => (outTotals[b]||0) - (outTotals[a]||0)).map(c => chipHtml(c, outSet.has(c), outTotals)).join('');

  // ── Trading Expenses → prop-firm sub-chips (visible when TE is in the current set) ──
  const srcRow = document.getElementById('revo-filter-sources-row');
  const srcEl  = document.getElementById('revo-filter-sources');
  const showSrcRow = outSet.has('Trading Expenses') && presentOut.has('Trading Expenses');
  if (srcRow) srcRow.style.display = showSrcRow ? 'flex' : 'none';
  if (srcEl && showSrcRow) {
    // Compute total per prop firm in current year
    const firmTotals = {};
    tx.filter(t => t.amount < 0 && t.category === 'Trading Expenses').forEach(t => {
      const name = revoMatchPropFirm(t.description) || '(unmatched)';
      firmTotals[name] = (firmTotals[name] || 0) + Math.abs(t.amount);
    });
    const active = REVO.soloSources || new Set();
    srcEl.innerHTML = Object.entries(firmTotals).sort((a,b) => b[1] - a[1]).map(([name, total]) => {
      const on = active.has(name);
      const col = '#D97706';
      const bg = on ? col : col + '22';
      const fg = on ? '#fff' : col;
      return `<button data-togglesource="${name.replace(/"/g,'&quot;')}" style="border:1px solid ${col}88;background:${bg};color:${fg};border-radius:12px;padding:2px 10px;font-size:10.5px;font-weight:600;cursor:pointer;font-family:var(--font-ui)">
        ${name} <span style="font-family:var(--font-mono);opacity:.85;margin-left:3px">${revoFmt(total)}</span>
      </button>`;
    }).join('');
    srcEl.querySelectorAll('[data-togglesource]').forEach(btn => {
      btn.addEventListener('click', () => {
        const nm = btn.dataset.togglesource;
        const set = new Set(REVO.soloSources || []);
        // Solo-style: click alone keeps just this one; click the only solo'd one clears.
        if (set.has(nm) && set.size === 1) REVO.soloSources = null;
        else REVO.soloSources = new Set([nm]);
        renderRevolut();
      });
    });
  }

  // Click behaviour: a chip ISOLATES itself (solo). Click same chip again (or
  // the Reset button) to go back to defaults. Clicking a chip of either side
  // hides the other side entirely, so the chart shows that one subject only.
  document.querySelectorAll('[data-togglecat]').forEach(btn => {
    btn.addEventListener('click', () => {
      const cat = btn.dataset.togglecat;
      const kind = revoCatMeta(cat).kind;
      const chipIsIn = (kind === 'in' || (kind === 'any' && presentIn.has(cat) && !presentOut.has(cat)));
      const curIn  = revoIncludedInCats();
      const curOut = revoIncludedOutCats();
      const isSolo = chipIsIn
        ? (curIn.size === 1 && curIn.has(cat) && curOut.size === 0)
        : (curOut.size === 1 && curOut.has(cat) && curIn.size === 0);
      if (isSolo) {
        REVO.inclInCats = null;  REVO.inclOutCats = null;   // back to defaults
      } else if (chipIsIn) {
        REVO.inclInCats = new Set([cat]);  REVO.inclOutCats = new Set();
      } else {
        REVO.inclInCats = new Set();       REVO.inclOutCats = new Set([cat]);
      }
      renderRevolut();
    });
  });

  // Group chip click: solos all members of the group together.
  document.querySelectorAll('[data-togglegroup]').forEach(btn => {
    btn.addEventListener('click', () => {
      const g = REVO_GROUPS[btn.dataset.togglegroup];
      if (!g) return;
      const members = g.members.filter(m => presentIn.has(m) || presentOut.has(m));
      const target = (g.side === 'in') ? revoIncludedInCats() : revoIncludedOutCats();
      const alreadySolo = members.length > 0 && target.size === members.length && members.every(m => target.has(m));
      if (alreadySolo) {
        REVO.inclInCats = null; REVO.inclOutCats = null;
      } else if (g.side === 'in') {
        REVO.inclInCats = new Set(members); REVO.inclOutCats = new Set();
      } else {
        REVO.inclInCats = new Set(); REVO.inclOutCats = new Set(members);
      }
      REVO.soloSources = null;
      renderRevolut();
    });
  });

  // Reset button
  const hostRow = document.getElementById('revo-filter-in')?.parentElement?.parentElement;
  if (hostRow && !document.getElementById('revo-filter-reset')) {
    const resetBtn = document.createElement('button');
    resetBtn.id = 'revo-filter-reset';
    resetBtn.textContent = 'Reset filters';
    resetBtn.style.cssText = 'margin-top:4px;background:var(--bg-alt);border:1px solid var(--border);border-radius:14px;padding:3px 10px;font-size:11px;font-weight:600;cursor:pointer;color:var(--text-2);align-self:flex-start';
    resetBtn.onclick = () => {
      REVO.inclInCats = null; REVO.inclOutCats = null; REVO.sourceFilter = null; REVO.soloSources = null;
      renderRevolut();
    };
    hostRow.appendChild(resetBtn);
  }
}

// ───────── BAR-LABEL PLUGIN ─────────
// Draws the numeric value on top of each bar so the user can read totals
// at a glance without having to hover each one.
const RevoBarLabelPlugin = {
  id: 'revoBarLabels',
  afterDatasetsDraw(chart) {
    const { ctx, data } = chart;
    ctx.save();
    ctx.font = '600 10.5px "DM Sans", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = '#334155';
    data.datasets.forEach((ds, di) => {
      if (ds.type === 'line') return;
      if (ds._skipLabels) return;
      const meta = chart.getDatasetMeta(di);
      meta.data.forEach((bar, i) => {
        const v = ds.data[i];
        if (!v || Math.abs(v) < 1) return;
        const label = '€' + Math.round(Math.abs(v)).toLocaleString('en-US');
        const y = v >= 0 ? bar.y - 3 : bar.y + 12;
        ctx.fillText(label, bar.x, y);
      });
    });
    ctx.restore();
  }
};

// ───────── MONTHLY CHART (respects category filter chips) ─────────
function renderRevoMonthlyChart(tx) {
  const inSet  = revoIncludedInCats();
  const outSet = revoIncludedOutCats();
  const soloSrc = REVO.soloSources;
  const matchesSrc = t => !soloSrc || !soloSrc.size || (t.category === 'Trading Expenses' && soloSrc.has(revoMatchPropFirm(t.description)));
  const byMonth = {};
  tx.forEach(t => {
    if (!byMonth[t.ym]) byMonth[t.ym] = { income: 0, expense: 0, profit: 0 };
    if (t.amount > 0 && inSet.has(t.category))                    byMonth[t.ym].income  += t.amount;
    if (t.amount < 0 && outSet.has(t.category) && matchesSrc(t))  byMonth[t.ym].expense += Math.abs(t.amount);
    if (t.category === 'Trading Profit (IBKR)' || t.category === 'Trading Profit (Self)')
      byMonth[t.ym].profit += t.amount;
  });
  const months = Object.keys(byMonth).sort();
  const labels = months.map(revoMonthLabel);

  const ctx = document.getElementById('revo-chart-monthly');
  if (!ctx) return;
  if (REVO.chartMonthly) REVO.chartMonthly.destroy();
  REVO.chartMonthly = new Chart(ctx.getContext('2d'), {
    plugins: [RevoBarLabelPlugin],
    data: {
      labels,
      datasets: [
        { type: 'bar',  label: 'Money In',        data: months.map(m => byMonth[m].income),  backgroundColor: 'rgba(22,163,74,0.75)', borderRadius: 4, order: 2 },
        { type: 'bar',  label: 'Money Out',       data: months.map(m => byMonth[m].expense), backgroundColor: REVO_THEME.bar,         borderRadius: 4, order: 2 },
        { type: 'line', label: 'Trading Profit',  data: months.map(m => byMonth[m].profit),  borderColor: '#059669', backgroundColor: '#059669', tension: 0.3, borderWidth: 2, pointRadius: 3, order: 1, yAxisID: 'y' }
      ]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      layout: { padding: { top: 18 } },           // headroom for the labels
      plugins: { legend: { position: 'top', labels: { boxWidth: 12, font: { size: 11 } } } },
      scales: {
        x: { grid: { display: false } },
        y: { grid: { color: REVO_THEME.grid }, ticks: { callback: v => '€' + v } }
      }
    }
  });
}

// ───────── STACKED BY-SOURCE CHART ─────────
// For each month, break "Money In" (or whichever categories are selected) down
// by actual source/merchant string, so you can see per month that 2k came from
// Interactive Brokers, 500 from Wise, etc.
function renderRevoSourceStack(tx) {
  const inSet  = revoIncludedInCats();
  const outSet = revoIncludedOutCats();
  // Keep both sides: positive stacks on top axis, negative below, but we'll
  // show whichever has data. If a user ticked only IN categories, only IN
  // bars appear; same for OUT.
  const relevant = tx.filter(t =>
    (t.amount > 0 && inSet.has(t.category)) ||
    (t.amount < 0 && outSet.has(t.category))
  );
  if (!relevant.length) {
    const ctx = document.getElementById('revo-chart-sources');
    if (ctx && REVO.chartSources) { REVO.chartSources.destroy(); REVO.chartSources = null; }
    if (ctx) ctx.getContext('2d').clearRect(0, 0, ctx.width, ctx.height);
    return;
  }

  // Normalize source: use description, truncated; fall back to type
  const srcKey = t => (t.description || t.type || '(no description)').trim();

  // Pick top N sources overall (by abs total) to keep the chart readable.
  const totals = {};
  relevant.forEach(t => { const k = srcKey(t); totals[k] = (totals[k] || 0) + Math.abs(t.amount); });
  const TOP_N = 8;
  const topSources = Object.entries(totals).sort((a, b) => b[1] - a[1]).slice(0, TOP_N).map(e => e[0]);
  const topSet = new Set(topSources);
  const OTHER = 'Other';
  const sources = [...topSources, OTHER];

  const months = [...new Set(relevant.map(t => t.ym))].sort();
  const labels = months.map(revoMonthLabel);

  // For each source, build [monthlyValues] — positive if the source is an
  // income source, negative if expense. If a source has both, split by sign.
  const palette = ['#2563EB','#16A34A','#DC2626','#CA8A04','#7C3AED','#0891B2','#DB2777','#64748B','#F97316','#059669'];
  const datasets = sources.map((src, i) => {
    const data = months.map(() => 0);
    const color = palette[i % palette.length];
    return { label: src, data, backgroundColor: color, borderRadius: 3, stack: 'stk' };
  });

  const srcIdx = Object.fromEntries(sources.map((s, i) => [s, i]));
  relevant.forEach(t => {
    const name = topSet.has(srcKey(t)) ? srcKey(t) : OTHER;
    const mi = months.indexOf(t.ym);
    const si = srcIdx[name];
    datasets[si].data[mi] += t.amount;  // keep sign: income positive, expense negative
  });

  const ctx = document.getElementById('revo-chart-sources');
  if (!ctx) return;
  if (REVO.chartSources) REVO.chartSources.destroy();
  REVO.chartSources = new Chart(ctx.getContext('2d'), {
    type: 'bar',
    data: { labels, datasets },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 }, padding: 8 } },
        tooltip: {
          callbacks: {
            label: c => `${c.dataset.label}: ${revoFmt(c.parsed.y)}`
          }
        }
      },
      onClick: (_, els) => {
        if (els.length) {
          const name = sources[els[0].datasetIndex];
          if (name === OTHER) return;
          REVO.sourceFilter = name;
          renderRevoTable(revoFiltered());
          const tbl = document.getElementById('revo-tx-body');
          if (tbl) tbl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      },
      scales: {
        x: { stacked: true, grid: { display: false } },
        y: { stacked: true, grid: { color: REVO_THEME.grid }, ticks: { callback: v => '€' + v } }
      }
    }
  });
}

// ───────── CATEGORY CHART ─────────
function renderRevoCategoryChart(tx) {
  const byCat = {};
  tx.forEach(t => {
    if (!byCat[t.category]) byCat[t.category] = { in: 0, out: 0 };
    if (t.amount > 0) byCat[t.category].in += t.amount;
    else              byCat[t.category].out += Math.abs(t.amount);
  });
  const entries = Object.entries(byCat).sort((a, b) => (b[1].in + b[1].out) - (a[1].in + a[1].out));
  const labels = entries.map(e => e[0]);
  const vals = entries.map(e => e[1].in + e[1].out);
  const colors = labels.map(l => revoCatMeta(l).color);

  const ctx = document.getElementById('revo-chart-cats');
  if (!ctx) return;
  if (REVO.chartCats) REVO.chartCats.destroy();
  REVO.chartCats = new Chart(ctx.getContext('2d'), {
    type: 'doughnut',
    data: { labels, datasets: [{ data: vals, backgroundColor: colors, borderWidth: 0 }] },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { position: 'right', labels: { boxWidth: 10, font: { size: 11 } } },
        tooltip: { callbacks: { label: c => `${c.label}: ${revoFmt(c.parsed)}` } }
      },
      onClick: (_, elements) => {
        if (elements.length) {
          REVO.catFilter = labels[elements[0].index] === REVO.catFilter ? null : labels[elements[0].index];
          renderRevolut();
        }
      }
    }
  });
}

// ───────── CATEGORY CHIPS ─────────
function renderRevoCatChips(tx) {
  const byCat = {};
  tx.forEach(t => {
    const key = t.category;
    if (!byCat[key]) byCat[key] = { total: 0, count: 0 };
    byCat[key].total += Math.abs(t.amount);
    byCat[key].count++;
  });
  const entries = Object.entries(byCat).sort((a, b) => b[1].total - a[1].total);
  const el = document.getElementById('revo-cat-chips');
  if (!el) return;
  el.innerHTML = entries.map(([name, s]) => {
    const meta = revoCatMeta(name);
    const active = REVO.catFilter === name;
    return `<button data-revocat="${name}" class="cat-pick ${active ? 'selected' : ''}" style="${active ? '' : `border-color:${meta.color}50`}">
      <span class="emo">${meta.icon}</span>${name} · <b style="margin-left:4px;font-family:var(--font-mono)">${revoFmt(s.total)}</b>
    </button>`;
  }).join('');
  el.querySelectorAll('[data-revocat]').forEach(b => {
    b.addEventListener('click', () => {
      REVO.catFilter = REVO.catFilter === b.dataset.revocat ? null : b.dataset.revocat;
      renderRevolut();
    });
  });
}

// ───────── TOP SOURCES & MERCHANTS ─────────
function renderRevoSources(tx) {
  const el = document.getElementById('revo-sources');
  if (!el) return;
  const topBy = (filter, limit = 6) => {
    const by = {};
    tx.filter(filter).forEach(t => {
      const key = (t.description || t.type || '(no description)').trim();
      if (!by[key]) by[key] = { total: 0, count: 0 };
      by[key].total += Math.abs(t.amount);
      by[key].count++;
    });
    return Object.entries(by).sort((a, b) => b[1].total - a[1].total).slice(0, limit);
  };
  const rows = (list, colorClass) => list.map(([name, s]) => `
    <div class="merchant-row" data-revosrc="${name.replace(/"/g,'&quot;')}" style="cursor:pointer" title="Click to filter the transactions table">
      <span class="merchant-name">${name}</span>
      <div class="merchant-stats">
        <span class="merchant-total" style="color:var(--${colorClass})">${revoFmt(s.total)}</span>
        <span class="merchant-count">${s.count} tx</span>
      </div>
    </div>`).join('') || `<div style="color:var(--text-3);font-size:12px">None.</div>`;

  el.innerHTML = `
    <div>
      <div style="font-size:10.5px;text-transform:uppercase;letter-spacing:.07em;color:var(--text-2);font-weight:700;margin-bottom:6px">Top money in · <span style="color:var(--text-3);font-weight:500;text-transform:none;letter-spacing:0">click to drill down</span></div>
      ${rows(topBy(t => t.amount > 0), 'green')}
    </div>
    <div>
      <div style="font-size:10.5px;text-transform:uppercase;letter-spacing:.07em;color:var(--text-2);font-weight:700;margin-bottom:6px">Top money out · <span style="color:var(--text-3);font-weight:500;text-transform:none;letter-spacing:0">click to drill down</span></div>
      ${rows(topBy(t => t.amount < 0), 'red')}
    </div>
  `;
  el.querySelectorAll('[data-revosrc]').forEach(row => {
    row.addEventListener('click', () => {
      REVO.sourceFilter = row.dataset.revosrc;
      renderRevoTable(revoFiltered());
      const tbody = document.getElementById('revo-tx-body');
      if (tbody) tbody.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });
}

// ───────── TABLE ─────────
function renderRevoTable(tx) {
  const catSel   = document.getElementById('revo-filter-cat');
  const typeSel  = document.getElementById('revo-filter-type');
  const monthSel = document.getElementById('revo-filter-month');
  const cats   = Object.keys(REVO_CATS);
  const types  = [...new Set(tx.map(t => t.type))].sort();
  const months = [...new Set(tx.map(t => t.ym))].sort().reverse();
  if (catSel)   catSel.innerHTML   = '<option value="">All Categories</option>' + cats.map(c => `<option ${REVO.catFilter===c?'selected':''} value="${c}">${revoCatMeta(c).icon} ${c}</option>`).join('');
  if (typeSel)  typeSel.innerHTML  = '<option value="">All Types</option>' + types.map(t => `<option value="${t}">${t}</option>`).join('');
  if (monthSel) monthSel.innerHTML = '<option value="">All Months</option>' + months.map(m => `<option value="${m}">${revoMonthLabel(m)}</option>`).join('');

  function draw() {
    const fc = catSel ? catSel.value : '';
    const ft = typeSel ? typeSel.value : '';
    const fm = monthSel ? monthSel.value : '';
    const q = (document.getElementById('revo-search')?.value || '').toLowerCase();
    const srcQ = REVO.sourceFilter ? REVO.sourceFilter.toLowerCase() : '';
    const filtered = tx.filter(t =>
      (!fc || t.category === fc) &&
      (!ft || t.type === ft) &&
      (!fm || t.ym === fm) &&
      (!srcQ || (t.description || '').toLowerCase() === srcQ || (t.description || '').toLowerCase().includes(srcQ)) &&
      (!q || (t.description || '').toLowerCase().includes(q) || t.type.toLowerCase().includes(q) || t.category.toLowerCase().includes(q))
    );
    const rc = document.getElementById('revo-row-count');
    if (rc) {
      rc.innerHTML = `${filtered.length} rows` +
        (REVO.sourceFilter ? ` · <button id="revo-clear-src" style="background:var(--blue);color:#fff;border:none;border-radius:6px;padding:2px 10px;font-size:11px;font-weight:600;cursor:pointer">✕ ${REVO.sourceFilter}</button>` : '');
      const btn = document.getElementById('revo-clear-src');
      if (btn) btn.addEventListener('click', () => { REVO.sourceFilter = null; draw(); });
    }
    document.getElementById('revo-tx-body').innerHTML = filtered.map(t => {
      const meta = revoCatMeta(t.category);
      return `<tr>
        <td class="date-cell">${t.date.toISOString().slice(0,10)}</td>
        <td><span class="cat-badge editable" data-revoedit="${t.id}" style="background:${meta.color}22;color:${meta.color};border-color:${meta.color}44">${meta.icon} ${t.category}</span></td>
        <td style="font-size:11px;color:var(--text-2)">${t.type}</td>
        <td class="merchant-cell" title="${(t.description||'').replace(/"/g,'&quot;')}">${t.description || '—'}</td>
        <td class="debit-cell">${t.amount < 0 ? revoFmt(Math.abs(t.amount)) : ''}</td>
        <td class="credit-cell">${t.amount > 0 ? revoFmt(t.amount) : ''}</td>
        <td class="balance-cell">${t.balance != null ? revoFmt(t.balance) : ''}</td>
      </tr>`;
    }).join('');
    document.querySelectorAll('[data-revoedit]').forEach(b => {
      b.addEventListener('click', () => openRevoReassign(b.dataset.revoedit));
    });
  }
  if (catSel)   catSel.onchange   = draw;
  if (typeSel)  typeSel.onchange  = draw;
  if (monthSel) monthSel.onchange = draw;
  const search = document.getElementById('revo-search');
  if (search) search.oninput = draw;
  draw();
}

// ───────── REASSIGN MODAL ─────────
let REVO_EDIT_ID = null;
let REVO_EDIT_CAT = null;
function openRevoReassign(id) {
  const t = REVO.tx.find(x => x.id === id);
  if (!t) return;
  REVO_EDIT_ID = id;
  REVO_EDIT_CAT = t.category;
  document.getElementById('revo-reassign-meta').innerHTML =
    `<strong>${t.date.toISOString().slice(0,10)}</strong> · ${t.type}<br/>${t.description || '—'} · <b>${revoFmt(t.amount)}</b>`;
  const grid = document.getElementById('revo-cat-pick');
  grid.innerHTML = Object.keys(REVO_CATS).map(c => {
    const m = revoCatMeta(c);
    return `<div class="cat-pick ${c === t.category ? 'selected' : ''}" data-rpick="${c}" style="border-left:3px solid ${m.color}">
      <span class="emo">${m.icon}</span>${c}
    </div>`;
  }).join('');
  grid.querySelectorAll('[data-rpick]').forEach(el => {
    el.addEventListener('click', () => {
      grid.querySelectorAll('.cat-pick').forEach(x => x.classList.remove('selected'));
      el.classList.add('selected');
      REVO_EDIT_CAT = el.dataset.rpick;
    });
  });
  document.getElementById('revo-reassign').classList.remove('hidden');
}
function closeRevoReassign() { document.getElementById('revo-reassign').classList.add('hidden'); }
function wireRevoReassign() {
  document.getElementById('revo-reassign-close')?.addEventListener('click', closeRevoReassign);
  document.getElementById('revo-reassign-cancel')?.addEventListener('click', closeRevoReassign);
  document.getElementById('revo-reassign')?.addEventListener('click', e => { if (e.target === e.currentTarget) closeRevoReassign(); });
  document.getElementById('revo-reassign-save')?.addEventListener('click', () => {
    if (!REVO_EDIT_ID) return;
    const ov = revoLoadOverrides();
    ov[REVO_EDIT_ID] = REVO_EDIT_CAT;
    revoSaveOverrides(ov);
    revoApplyOverrides();
    closeRevoReassign();
    renderRevolut();
  });
  document.getElementById('revo-reassign-reset')?.addEventListener('click', () => {
    if (!REVO_EDIT_ID) return;
    const ov = revoLoadOverrides();
    delete ov[REVO_EDIT_ID];
    revoSaveOverrides(ov);
    revoApplyOverrides();
    closeRevoReassign();
    renderRevolut();
  });
}

// ───────── BRIDGE TO MAIN APP ─────────
// Expose Revolut in BOC-row shape so app.js can mix it into the
// All Transactions list and the Trading view.
window.REVO = REVO;
window.loadRevolut = loadRevolut;

window.getRevolutTxForMain = function (currentYear, currentMonthKey) {
  if (!REVO.loaded) return [];
  return REVO.tx
    .filter(t => {
      if (currentYear && String(t.year) !== String(currentYear)) return false;
      if (currentMonthKey && currentMonthKey !== 'all' && t.ym !== currentMonthKey) return false;
      return true;
    })
    .map(t => ({
      id: t.id,
      csvLine: t.line,
      sourceFile: 'Revolut CSV',
      date: t.date,
      dateStr: t.date.toISOString().slice(0, 10),
      month: t.date.toLocaleString('en', { month: 'short', year: 'numeric' }),
      monthShort: t.date.toLocaleString('en', { month: 'short' }),
      monthKey: t.ym,
      weekKey: '',
      weekLabel: '',
      desc: t.description || t.type,
      merchant: t.description || t.type,
      txType: t.type,
      debit: t.amount < 0 ? Math.abs(t.amount) : 0,
      credit: t.amount > 0 ? t.amount : 0,
      balance: t.balance || 0,
      category: t.category,
      year: t.year,
      source: 'Revolut Card'
    }));
};

// Revolut card purchases at known prop firms, in BOC-row shape, for the Trading page.
window.getRevolutTradingTx = function () {
  if (!REVO.loaded) return [];
  return REVO.tx
    .filter(t => t.amount < 0 && revoMatchPropFirm(t.description))
    .map(t => ({
      id: t.id,
      csvLine: t.line,
      sourceFile: 'Revolut CSV',
      date: t.date,
      dateStr: t.date.toISOString().slice(0, 10),
      month: t.date.toLocaleString('en', { month: 'short', year: 'numeric' }),
      monthShort: t.date.toLocaleString('en', { month: 'short' }),
      monthKey: t.ym,
      desc: t.description,
      merchant: t.description,
      txType: t.type,
      debit: Math.abs(t.amount),
      credit: 0,
      balance: t.balance || 0,
      category: 'Trading Tools',
      year: t.year,
      source: 'Revolut Card'
    }));
};

window.renderRevolut = renderRevolut;
