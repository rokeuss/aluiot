// ══════════════════════════════════════════════════
//  REVOLUT PAGE  —  self-contained module
//  Loads Revolut CSVs declared in CONFIG.revolutFiles
//  and renders KPIs, monthly chart, type breakdown,
//  top merchants and a transactions table.
// ══════════════════════════════════════════════════
const REVO = {
  files: (typeof CONFIG !== 'undefined' && CONFIG.revolutFiles) || {
    '2026': 'data/revolut 2026.csv'
  },
  tx: [],        // all parsed rows across years
  loaded: false,
  loading: false,
  year: null,    // currently selected year (string); null = all years
  chartMonthly: null,
  chartType: null
};

const REVO_THEME = {
  income: '#16A34A',
  expense: '#DC2626',
  bar:    'rgba(37,99,235,0.82)',
  barBg:  'rgba(37,99,235,0.18)',
  line:   '#2563EB',
  grid:   'rgba(148,163,184,0.18)',
  text2:  '#475569'
};

// ───────── CSV LOADING ─────────
function parseRevoRow(r, year, line) {
  const amt = parseFloat(r['Amount']);
  const bal = parseFloat(r['Balance']);
  const fee = parseFloat(r['Fee']) || 0;
  if (isNaN(amt)) return null;
  const started  = r['Started Date'] || r['Completed Date'] || '';
  const d = new Date(started.replace(' ', 'T') + 'Z');
  if (isNaN(d.getTime())) return null;
  return {
    id: `revo-${year}-${line}`,
    date: d,
    year: d.getUTCFullYear(),
    month: (d.getUTCMonth() + 1).toString().padStart(2, '0'),
    ym: `${d.getUTCFullYear()}-${(d.getUTCMonth() + 1).toString().padStart(2, '0')}`,
    type: r['Type'] || 'Other',
    product: r['Product'] || '',
    description: (r['Description'] || '').trim(),
    amount: amt,
    fee,
    currency: r['Currency'] || 'EUR',
    state: (r['State'] || '').toUpperCase(),
    balance: isNaN(bal) ? null : bal,
    line
  };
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
  REVO.loaded = true;
  REVO.loading = false;
}

// ───────── HELPERS ─────────
function revoFmt(n) {
  const sign = n < 0 ? '-' : '';
  return sign + '€' + Math.abs(n).toLocaleString('en-US', {
    minimumFractionDigits: 2, maximumFractionDigits: 2
  });
}
function revoFiltered() {
  if (!REVO.year) return REVO.tx;
  return REVO.tx.filter(t => String(t.year) === String(REVO.year));
}
function revoMonthLabel(ym) {
  const [y, m] = ym.split('-');
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  return `${months[parseInt(m,10)-1]} ${y.slice(2)}`;
}

// ───────── MAIN RENDER ─────────
async function renderRevolut() {
  const root = document.getElementById('view-revolut');
  if (!root) return;

  if (!REVO.loaded) {
    root.innerHTML = `<div class="page-banner"><span>Revolut</span><span class="banner-meta">Loading…</span></div>`;
    await loadRevolut();
  }

  const tx = revoFiltered();
  const totalIn  = tx.filter(t => t.amount > 0).reduce((s,t) => s + t.amount, 0);
  const totalOut = tx.filter(t => t.amount < 0).reduce((s,t) => s + t.amount, 0);  // negative
  const net = totalIn + totalOut;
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
      <span class="banner-meta">${tx.length} transactions · ${REVO.year || 'All years'}</span>
    </div>

    <div class="pill-row" style="justify-content:flex-start;margin-bottom:14px">${yearPills}</div>

    <div class="kpi-row">
      <div class="kpi-card kpi-income">
        <div class="kpi-label">Money In</div>
        <div class="kpi-value green">${revoFmt(totalIn)}</div>
        <div class="kpi-sub">${tx.filter(t=>t.amount>0).length} credits</div>
      </div>
      <div class="kpi-card kpi-expense">
        <div class="kpi-label">Money Out</div>
        <div class="kpi-value red">${revoFmt(Math.abs(totalOut))}</div>
        <div class="kpi-sub">${tx.filter(t=>t.amount<0).length} debits</div>
      </div>
      <div class="kpi-card kpi-net">
        <div class="kpi-label">Net Flow</div>
        <div class="kpi-value ${net>=0?'green':'red'}">${revoFmt(net)}</div>
        <div class="kpi-sub">Credits minus debits</div>
      </div>
      <div class="kpi-card kpi-balance">
        <div class="kpi-label">Latest Balance</div>
        <div class="kpi-value gold">${currentBalance != null ? revoFmt(currentBalance) : '—'}</div>
        <div class="kpi-sub">Most recent statement</div>
      </div>
    </div>

    <div class="chart-card full" style="margin-bottom:18px">
      <div class="chart-card-header">
        <h3>Monthly Income vs Expenses</h3>
        <span style="font-size:11px;color:var(--text-3)">All Revolut activity</span>
      </div>
      <canvas id="revo-chart-monthly"></canvas>
    </div>

    <div class="charts-row-eq">
      <div class="chart-card">
        <h3>Spend by Transaction Type</h3>
        <canvas id="revo-chart-type"></canvas>
      </div>
      <div class="chart-card">
        <h3>Top Merchants</h3>
        <div id="revo-merchants"></div>
      </div>
    </div>

    <h3 class="section-heading" style="margin-top:18px">Transactions</h3>
    <div class="table-toolbar">
      <div class="filter-group">
        <select id="revo-filter-type"><option value="">All Types</option></select>
        <select id="revo-filter-month"><option value="">All Months</option></select>
        <input type="text" id="revo-search" placeholder="Search description…" style="background:var(--card);border:1px solid var(--border);border-radius:8px;padding:6px 10px;font-size:12.5px;width:180px"/>
      </div>
      <span class="row-count" id="revo-row-count"></span>
    </div>
    <div class="table-wrap">
      <table>
        <thead><tr>
          <th>Date</th><th>Type</th><th>Description</th>
          <th class="num">Out</th><th class="num">In</th><th class="num">Balance</th>
        </tr></thead>
        <tbody id="revo-tx-body"></tbody>
      </table>
    </div>
  `;

  // Year pills
  root.querySelectorAll('[data-ryear]').forEach(el => {
    el.addEventListener('click', () => {
      const v = el.dataset.ryear;
      REVO.year = (v === 'all') ? null : v;
      renderRevolut();
    });
  });

  renderRevoMonthlyChart(tx);
  renderRevoTypeChart(tx);
  renderRevoMerchants(tx);
  renderRevoTable(tx);
}

// ───────── MONTHLY CHART ─────────
function renderRevoMonthlyChart(tx) {
  const byMonth = {};
  tx.forEach(t => {
    if (!byMonth[t.ym]) byMonth[t.ym] = { income: 0, expense: 0 };
    if (t.amount > 0) byMonth[t.ym].income += t.amount;
    else byMonth[t.ym].expense += Math.abs(t.amount);
  });
  const months = Object.keys(byMonth).sort();
  const labels = months.map(revoMonthLabel);
  const income = months.map(m => byMonth[m].income);
  const expense = months.map(m => byMonth[m].expense);

  const ctx = document.getElementById('revo-chart-monthly');
  if (!ctx) return;
  if (REVO.chartMonthly) REVO.chartMonthly.destroy();
  REVO.chartMonthly = new Chart(ctx.getContext('2d'), {
    type: 'bar',
    data: {
      labels,
      datasets: [
        { label: 'Money In',  data: income,  backgroundColor: 'rgba(22,163,74,0.78)', borderRadius: 4 },
        { label: 'Money Out', data: expense, backgroundColor: REVO_THEME.bar,          borderRadius: 4 }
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

// ───────── TYPE CHART ─────────
function renderRevoTypeChart(tx) {
  const byType = {};
  tx.filter(t => t.amount < 0).forEach(t => {
    byType[t.type] = (byType[t.type] || 0) + Math.abs(t.amount);
  });
  const entries = Object.entries(byType).sort((a, b) => b[1] - a[1]);
  const labels = entries.map(e => e[0]);
  const vals = entries.map(e => e[1]);
  const colors = ['#2563EB','#DC2626','#16A34A','#CA8A04','#7C3AED','#0891B2','#DB2777','#64748B','#F97316','#059669'];

  const ctx = document.getElementById('revo-chart-type');
  if (!ctx) return;
  if (REVO.chartType) REVO.chartType.destroy();
  REVO.chartType = new Chart(ctx.getContext('2d'), {
    type: 'doughnut',
    data: {
      labels,
      datasets: [{ data: vals, backgroundColor: colors.slice(0, labels.length), borderWidth: 0 }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { position: 'right', labels: { boxWidth: 10, font: { size: 11 } } },
        tooltip: { callbacks: { label: c => `${c.label}: ${revoFmt(c.parsed)}` } }
      }
    }
  });
}

// ───────── MERCHANTS ─────────
function renderRevoMerchants(tx) {
  const byDesc = {};
  tx.filter(t => t.amount < 0).forEach(t => {
    const key = (t.description || t.type || '(no description)').trim();
    if (!byDesc[key]) byDesc[key] = { total: 0, count: 0 };
    byDesc[key].total += Math.abs(t.amount);
    byDesc[key].count++;
  });
  const top = Object.entries(byDesc).sort((a, b) => b[1].total - a[1].total).slice(0, 10);
  const el = document.getElementById('revo-merchants');
  if (!el) return;
  el.style.display = 'flex';
  el.style.flexDirection = 'column';
  el.style.gap = '7px';
  el.style.maxHeight = '260px';
  el.style.overflowY = 'auto';
  el.innerHTML = top.map(([name, s]) => `
    <div class="merchant-row">
      <span class="merchant-name" title="${name.replace(/"/g,'&quot;')}">${name}</span>
      <div class="merchant-stats">
        <span class="merchant-total">${revoFmt(s.total)}</span>
        <span class="merchant-count">${s.count} tx</span>
      </div>
    </div>
  `).join('') || '<div style="color:var(--text-3);font-size:12px">No debit transactions.</div>';
}

// ───────── TABLE ─────────
function renderRevoTable(tx) {
  // Populate filter dropdowns
  const types = [...new Set(tx.map(t => t.type))].sort();
  const months = [...new Set(tx.map(t => t.ym))].sort().reverse();
  const typeSel = document.getElementById('revo-filter-type');
  const monthSel = document.getElementById('revo-filter-month');
  if (typeSel) typeSel.innerHTML = '<option value="">All Types</option>' +
    types.map(t => `<option value="${t}">${t}</option>`).join('');
  if (monthSel) monthSel.innerHTML = '<option value="">All Months</option>' +
    months.map(m => `<option value="${m}">${revoMonthLabel(m)}</option>`).join('');

  function draw() {
    const fType  = typeSel ? typeSel.value : '';
    const fMonth = monthSel ? monthSel.value : '';
    const q = (document.getElementById('revo-search')?.value || '').toLowerCase();
    const filtered = tx.filter(t =>
      (!fType  || t.type === fType) &&
      (!fMonth || t.ym === fMonth) &&
      (!q || (t.description || '').toLowerCase().includes(q) || t.type.toLowerCase().includes(q))
    );
    document.getElementById('revo-row-count').textContent = `${filtered.length} rows`;
    document.getElementById('revo-tx-body').innerHTML = filtered.map(t => `
      <tr>
        <td class="date-cell">${t.date.toISOString().slice(0,10)}</td>
        <td><span class="cat-badge" style="background:var(--blue-soft);color:var(--blue-dark)">${t.type}</span></td>
        <td class="merchant-cell" title="${(t.description||'').replace(/"/g,'&quot;')}">${t.description || '—'}</td>
        <td class="debit-cell">${t.amount < 0 ? revoFmt(Math.abs(t.amount)) : ''}</td>
        <td class="credit-cell">${t.amount > 0 ? revoFmt(t.amount) : ''}</td>
        <td class="balance-cell">${t.balance != null ? revoFmt(t.balance) : ''}</td>
      </tr>
    `).join('');
  }
  if (typeSel)  typeSel.onchange  = draw;
  if (monthSel) monthSel.onchange = draw;
  const search = document.getElementById('revo-search');
  if (search) search.oninput = draw;
  draw();
}

// Expose for the main nav switcher
window.renderRevolut = renderRevolut;
