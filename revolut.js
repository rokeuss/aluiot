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
  catFilter: null,
  chartMonthly: null, chartCats: null
};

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

  // KPIs from year-filtered (ignoring category filter) for stable view
  const totalIn  = yrTx.filter(t => t.amount > 0).reduce((s,t) => s + t.amount, 0);
  const totalOut = yrTx.filter(t => t.amount < 0).reduce((s,t) => s + t.amount, 0);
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
        <div class="kpi-label">Money In</div>
        <div class="kpi-value green">${revoFmt(totalIn)}</div>
        <div class="kpi-sub">${yrTx.filter(t=>t.amount>0).length} credits</div>
      </div>
      <div class="kpi-card kpi-expense">
        <div class="kpi-label">Money Out</div>
        <div class="kpi-value red">${revoFmt(Math.abs(totalOut))}</div>
        <div class="kpi-sub">${yrTx.filter(t=>t.amount<0).length} debits</div>
      </div>
      <div class="kpi-card kpi-balance">
        <div class="kpi-label">Latest Balance</div>
        <div class="kpi-value gold">${currentBalance != null ? revoFmt(currentBalance) : '—'}</div>
        <div class="kpi-sub">Net ${revoFmt(net)}</div>
      </div>
    </div>

    <div class="chart-card full" style="margin-bottom:18px">
      <div class="chart-card-header">
        <h3>Monthly Income vs Expenses</h3>
        <span style="font-size:11px;color:var(--text-3)">Click a bar segment to filter</span>
      </div>
      <canvas id="revo-chart-monthly"></canvas>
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

  renderRevoMonthlyChart(yrTx);
  renderRevoCategoryChart(yrTx);
  renderRevoSources(yrTx);
  renderRevoCatChips(yrTx);
  renderRevoTable(tx);
  wireRevoReassign();
}

// ───────── MONTHLY CHART ─────────
function renderRevoMonthlyChart(tx) {
  const byMonth = {};
  tx.forEach(t => {
    if (!byMonth[t.ym]) byMonth[t.ym] = { income: 0, expense: 0, profit: 0 };
    if (t.amount > 0) byMonth[t.ym].income += t.amount;
    else              byMonth[t.ym].expense += Math.abs(t.amount);
    if (t.category === 'Trading Profit (IBKR)' || t.category === 'Trading Profit (Self)')
      byMonth[t.ym].profit += t.amount;
  });
  const months = Object.keys(byMonth).sort();
  const labels = months.map(revoMonthLabel);

  const ctx = document.getElementById('revo-chart-monthly');
  if (!ctx) return;
  if (REVO.chartMonthly) REVO.chartMonthly.destroy();
  REVO.chartMonthly = new Chart(ctx.getContext('2d'), {
    data: {
      labels,
      datasets: [
        { type: 'bar', label: 'Money In',       data: months.map(m => byMonth[m].income),  backgroundColor: 'rgba(22,163,74,0.75)',  borderRadius: 4, order: 2 },
        { type: 'bar', label: 'Money Out',      data: months.map(m => byMonth[m].expense), backgroundColor: REVO_THEME.bar,          borderRadius: 4, order: 2 },
        { type: 'line', label: 'Trading Profit', data: months.map(m => byMonth[m].profit), borderColor: '#059669', backgroundColor: '#059669', tension: 0.3, borderWidth: 2, pointRadius: 3, order: 1, yAxisID: 'y' }
      ]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { position: 'top', labels: { boxWidth: 12, font: { size: 11 } } } },
      scales: {
        x: { grid: { display: false } },
        y: { grid: { color: REVO_THEME.grid }, ticks: { callback: v => '€' + v } }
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
    <div class="merchant-row">
      <span class="merchant-name" title="${name.replace(/"/g,'&quot;')}">${name}</span>
      <div class="merchant-stats">
        <span class="merchant-total" style="color:var(--${colorClass})">${revoFmt(s.total)}</span>
        <span class="merchant-count">${s.count} tx</span>
      </div>
    </div>`).join('') || `<div style="color:var(--text-3);font-size:12px">None.</div>`;

  el.innerHTML = `
    <div>
      <div style="font-size:10.5px;text-transform:uppercase;letter-spacing:.07em;color:var(--text-2);font-weight:700;margin-bottom:6px">Top money in</div>
      ${rows(topBy(t => t.amount > 0), 'green')}
    </div>
    <div>
      <div style="font-size:10.5px;text-transform:uppercase;letter-spacing:.07em;color:var(--text-2);font-weight:700;margin-bottom:6px">Top money out</div>
      ${rows(topBy(t => t.amount < 0), 'red')}
    </div>
  `;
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
    const filtered = tx.filter(t =>
      (!fc || t.category === fc) &&
      (!ft || t.type === ft) &&
      (!fm || t.ym === fm) &&
      (!q || (t.description || '').toLowerCase().includes(q) || t.type.toLowerCase().includes(q) || t.category.toLowerCase().includes(q))
    );
    document.getElementById('revo-row-count').textContent = `${filtered.length} rows`;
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
