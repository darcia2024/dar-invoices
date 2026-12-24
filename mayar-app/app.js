const REFRESH_INTERVAL_SEC = 30;

const state = {
  data: null,
  chartDays: 7,
  statusFilter: 'paid',
  rangeFilter: '7d',
  search: '',
  orShowAll: false,
  soundEnabled: localStorage.getItem('mayar_sound') === '1',
  seenPaidIds: null,
  countdown: REFRESH_INTERVAL_SEC,
  loading: false,
};

const el = (id) => document.getElementById(id);

function fmtRp(num) {
  const n = Number(num || 0);
  return 'Rp ' + Math.round(n).toLocaleString('id-ID');
}

// Times are shown in Cairo time (where the owner lives), Egypt's daylight saving included.
const TZ = 'Africa/Cairo';
const TZ_LABEL = 'Kairo';
// "YYYY-MM-DDTHH:MM" for a datetime-local input, and the offset of that moment, both in Cairo.
function cairoInputNow() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .format(new Date()).replace(' ', 'T');
}
function cairoOffset(ms) {
  const name = new Intl.DateTimeFormat('en-US', { timeZone: TZ, timeZoneName: 'longOffset' })
    .formatToParts(new Date(ms)).find((p) => p.type === 'timeZoneName');
  const off = name ? name.value.replace('GMT', '') : '';
  return off || '+00:00';
}

function fmtDateTimeWib(ms) {
  if (!ms) return '-';
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: TZ,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(Number(ms)));
}

function fmtTimeOnlyWib(ms) {
  if (!ms) return '-';
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: TZ,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(Number(ms))).replace(/\./g, ':') + ' ' + TZ_LABEL;
}

function fmtDayDateWib(ms) {
  if (!ms) return '-';
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: TZ,
    weekday: 'long',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(new Date(Number(ms)));
}

function fmtDateCompactWib(ms) {
  if (!ms) return '-';
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: TZ,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(new Date(Number(ms)));
}

function fmtWeekdayWib(ms) {
  if (!ms) return '';
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: TZ,
    weekday: 'short',
  }).format(new Date(Number(ms)));
}

function fmtRelative(ms) {
  if (!ms) return '';
  const diffSec = Math.floor((Date.now() - Number(ms)) / 1000);
  if (diffSec < 0) return 'baru saja';
  if (diffSec < 60) return `${diffSec} dtk lalu`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} mnt lalu`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} jam ${diffMin % 60 ? `${diffMin % 60} mnt ` : ''}lalu`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay === 1) return `kemarin`;
  return `${diffDay} hari lalu`;
}

function fmtDuration(startMs, endMs) {
  if (!startMs || !endMs || endMs <= startMs) return '-';
  const sec = Math.round((Number(endMs) - Number(startMs)) / 1000);
  if (sec < 60) return `${sec} detik`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m < 60) return `${m} mnt${s ? ` ${s} dtk` : ''}`;
  const h = Math.floor(m / 60);
  return `${h} jam ${m % 60} mnt`;
}

function fmtShortDate(isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Intl.DateTimeFormat('id-ID', { day: '2-digit', month: 'short' }).format(new Date(y, m - 1, d));
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function toast(message, variant = 'success') {
  const node = document.createElement('div');
  node.className = `toast ${variant}`;
  node.innerHTML = message;
  el('toast-root').appendChild(node);
  setTimeout(() => node.remove(), 5500);
}

function playChime() {
  if (!state.soundEnabled) return;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const notes = [587.33, 880];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, ctx.currentTime + idx * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.14, ctx.currentTime + idx * 0.14 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + idx * 0.14 + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + idx * 0.14);
      osc.stop(ctx.currentTime + idx * 0.14 + 0.36);
    });
  } catch {
    // Ignore autoplay errors until user interacts.
  }
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('mayar_theme_v2', theme);
}

function updateSoundUi() {
  el('sound-label').textContent = state.soundEnabled ? 'Suara: Nyala' : 'Suara: Mati';
}

function setLoading(isLoading) {
  state.loading = isLoading;
  el('btn-refresh').disabled = isLoading;
  el('refresh-icon').classList.toggle('spin', isLoading);
}

function removeSkeletons() {
  document.querySelectorAll('.skeleton').forEach((n) => n.classList.remove('skeleton'));
}

function renderKpis(data) {
  removeSkeletons();
  el('kpi-active').textContent = fmtRp(data.balance.active);
  el('kpi-pending').textContent = fmtRp(data.balance.pending);
  el('kpi-total').textContent = fmtRp(data.balance.total);

  el('kpi-today-date').textContent = fmtShortDate(data.todayWib);
  const wiseToday = data.summary.wiseToday || 0;
  const wiseNote = (n) => (n > 0 ? ` · Wise ${fmtRp(n)}` : '');
  const todayGrossDisplay = data.summary.todayCount > 0 ? data.summary.todayGross : (data.dailyApi?.tpvCount || 0) + wiseToday;
  const todayCountDisplay = data.summary.todayCount > 0 ? data.summary.todayCount : (data.dailyApi?.trxCount || 0);
  el('kpi-today').textContent = fmtRp(todayGrossDisplay);
  el('kpi-today-foot').textContent = data.summary.todayCount > 0
    ? `${data.summary.todayCount} transaksi lunas · Net ${fmtRp(data.summary.todayNet)}${wiseNote(wiseToday)}`
    : `${todayCountDisplay} transaksi lunas${wiseNote(wiseToday)}${data.dailyApi?.trxCount ? ' (memuat rincian...)' : ''}`;

  el('kpi-all').textContent = fmtRp(data.summary.allGross);
  el('kpi-all-foot').textContent =
    `${data.summary.allPaidCount} lunas · Fee ${fmtRp(data.summary.allFee)} · Net ${fmtRp(data.summary.allNet)}${wiseNote(data.summary.wiseAll || 0)}`;

  const or = data.openrouter || { count: 0, totalIdr: 0, totalUsd: 0, monthCount: 0, monthIdr: 0, monthUsd: 0, exactCount: 0 };
  el('kpi-or').textContent = fmtRp(or.totalIdr);
  el('kpi-or-badge').textContent = `$${Number(or.totalUsd || 0).toFixed(2)}`;
  const use = data.openrouterUsage || { monthIdr: 0, monthUsd: 0 };
  el('kpi-or-foot').textContent = `${or.count} top-up · Bulan ini ${fmtRp(or.monthIdr)} ($${Number(or.monthUsd || 0).toFixed(2)}) · Kepake ${fmtRp(use.monthIdr)} ($${Number(use.monthUsd || 0).toFixed(2)})`;

  // Same month on both sides: this month's Mayar net minus this month's OpenRouter top-ups.
  const monthKey = String(data.todayWib || '').slice(0, 7);
  const monthNet = (data.transactions || [])
    .filter((t) => t.status === 'paid' && String(t.dateWib || '').startsWith(monthKey))
    .reduce((s, t) => s + (t.net || 0), 0) + (data.summary.wiseMonth || 0);
  const monthProfit = monthNet - (or.monthIdr || 0);
  el('kpi-profit').textContent = fmtRp(monthProfit);
  const margin = monthNet > 0 ? Math.round((monthProfit / monthNet) * 100) : 0;
  el('kpi-profit-foot').textContent =
    `Bulan ini: net ${fmtRp(monthNet)}${data.summary.wiseMonth ? ` (Wise ${fmtRp(data.summary.wiseMonth)})` : ''} − AI ${fmtRp(or.monthIdr || 0)} · margin ${margin}%`;

  el('unpaid-pill').textContent =
    `${data.summary.unpaidCount} belum bayar (${fmtRp(data.summary.unpaidPotential)})`;

  const syncStr = new Intl.DateTimeFormat('id-ID', {
    timeZone: TZ,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(data.fetchedAt));
  el('sync-meta').textContent = data.stale
    ? `${data.environment.toUpperCase()} · Mayar lagi lambat, ini data terakhir (${syncStr} ${TZ_LABEL}) · coba Refresh sebentar lagi`
    : `${data.environment.toUpperCase()} · Terakhir sinkron ${syncStr} ${TZ_LABEL}`;
  el('live-dot').classList.toggle('error', Boolean(data.stale));
}

function buildDateWindow(days, todayWib) {
  const [y, m, d] = todayWib.split('-').map(Number);
  const base = Date.UTC(y, m - 1, d);
  const list = [];
  for (let i = days - 1; i >= 0; i--) {
    const dt = new Date(base - i * 86400000);
    list.push(dt.toISOString().slice(0, 10));
  }
  return list;
}

function renderChart(data) {
  const wrap = el('chart-wrap');
  const tooltip = el('chart-tooltip');
  const dates = buildDateWindow(state.chartDays, data.todayWib);
  const byDate = new Map(data.dailySeries.map((r) => [r.date, r]));
  const rows = dates.map((d) => byDate.get(d) || { date: d, gross: 0, net: 0, fee: 0, count: 0, openrouterIdr: 0, openrouterUsd: 0 });
  // Pink is the credit used that day (the daily AI cost); top-ups show in the tooltip.
  const maxVal = Math.max(...rows.map((r) => Math.max(r.gross, r.usageIdr || 0)), 10000);

  const containerW = Math.round(wrap.clientWidth || 760);
  const isMobileChart = containerW < 520;
  const W = Math.max(320, containerW);
  const H = isMobileChart ? 205 : 220;
  const padL = isMobileChart ? 42 : 62;
  const padR = isMobileChart ? 20 : 14;
  const padT = 14;
  const padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const step = plotW / rows.length;
  const groupW = Math.max(8, Math.min(44, step * 0.72));
  const revW = Math.max(4, Math.round(groupW * 0.6));
  const expW = Math.max(3, groupW - revW - 2);

  const gridLines = [0, 0.25, 0.5, 0.75, 1].map((frac) => {
    const y = padT + plotH * (1 - frac);
    const val = maxVal * frac;
    let label = '0';
    if (frac > 0) {
      if (val >= 1_000_000) {
        label = `${(val / 1_000_000).toFixed(1).replace('.', ',')}jt`;
      } else {
        label = `${Math.round(val / 1000).toLocaleString('id-ID')}rb`;
      }
    }
    return `
      <line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" class="chart-grid" />
      <text x="${padL - 7}" y="${y + 4}" text-anchor="end" class="chart-label">${label}</text>
    `;
  }).join('');

  const bars = rows.map((r, i) => {
    const revH = Math.max(r.gross > 0 ? 4 : 2, (r.gross / maxVal) * plotH);
    const expVal = r.usageIdr || 0;
    const expH = expVal > 0 ? Math.max(4, (expVal / maxVal) * plotH) : 0;
    const gx = padL + i * step + (step - groupW) / 2;
    const ry = padT + plotH - revH;
    const ex = gx + revW + 2;
    const ey = padT + plotH - expH;
    const maxTicks = isMobileChart ? 5 : 8;
    const stride = Math.ceil(rows.length / maxTicks);
    const isLast = i === rows.length - 1;
    const tooCloseToLast = !isLast && rows.length - 1 - i < Math.max(2, Math.floor(stride / 1.4));
    const showLabel = rows.length <= (isMobileChart ? 7 : 10) || isLast || (i % stride === 0 && !tooCloseToLast);
    const lbl = showLabel
      ? `<text x="${gx + groupW / 2}" y="${H - 10}" text-anchor="middle" class="chart-label">${escapeHtml(fmtShortDate(r.date))}</text>`
      : '';
    const expRect = expH > 0
      ? `<rect x="${ex}" y="${ey}" width="${expW}" height="${expH}" rx="2" class="chart-bar expense"
          data-date="${escapeHtml(r.date)}" data-gross="${r.gross}" data-net="${r.net}" data-count="${r.count}" data-use="${expVal}" data-useusd="${r.usageUsd || 0}" data-or="${r.openrouterIdr || 0}" data-orusd="${r.openrouterUsd || 0}" data-wise="${r.wise || 0}" />`
      : '';
    return `
      <g>
        <rect x="${gx}" y="${ry}" width="${revW}" height="${revH}" rx="3"
          class="chart-bar ${r.gross > 0 ? 'has-value' : ''}"
          data-date="${escapeHtml(r.date)}"
          data-gross="${r.gross}"
          data-net="${r.net}"
          data-count="${r.count}"
          data-use="${expVal}"
          data-useusd="${r.usageUsd || 0}"
          data-or="${r.openrouterIdr || 0}"
          data-orusd="${r.openrouterUsd || 0}"
          data-wise="${r.wise || 0}" />
        ${expRect}
        ${lbl}
      </g>
    `;
  }).join('');

  const defs = `
    <defs>
      <linearGradient id="mayarBarGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#0c54ec" />
        <stop offset="100%" stop-color="#3b7bff" />
      </linearGradient>
    </defs>
  `;
  wrap.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">${defs}${gridLines}${bars}</svg>`;

  /* Mouse: tooltip follows the pointer and hides on leave. Touch: a tap shows it, tapping the same bar again, the
     tooltip itself, anywhere else, scrolling or Esc hides it (a tap has no "leave", so it used to stay stuck). */
  const showTip = (bar, ev) => {
      const d = bar.getAttribute('data-date');
      const gross = Number(bar.getAttribute('data-gross'));
      const net = Number(bar.getAttribute('data-net'));
      const count = Number(bar.getAttribute('data-count'));
      const orIdr = Number(bar.getAttribute('data-or') || 0);
      const orUsd = Number(bar.getAttribute('data-orusd') || 0);
      const useIdr = Number(bar.getAttribute('data-use') || 0);
      const useUsd = Number(bar.getAttribute('data-useusd') || 0);
      const wise = Number(bar.getAttribute('data-wise') || 0);
      tooltip.innerHTML = `
        <strong>${escapeHtml(fmtShortDate(d))} (${escapeHtml(d)})</strong>
        <div>Mayar Kotor: <span class="mono">${fmtRp(gross - wise)}</span></div>
        <div>Mayar Net: <span class="mono">${fmtRp(net - wise)}</span> (${count} trx)</div>
        ${wise > 0 ? `<div>Wise: <span class="mono">${fmtRp(wise)}</span></div><div>Total pemasukan: <span class="mono">${fmtRp(gross)}</span></div>` : ''}
        ${useIdr > 0 ? `<div style="color:var(--pink)">Pemakaian AI: <span class="mono">${fmtRp(useIdr)}</span> ($${useUsd.toFixed(2)})</div>` : ''}
        ${orIdr > 0 ? `<div class="muted-sm">Top-up hari ini: <span class="mono">${fmtRp(orIdr)}</span> ($${orUsd.toFixed(2)})</div>` : ''}
      `;
      tooltip.classList.remove('hidden');
      tooltip.dataset.date = d;
      moveTooltip(ev);
  };
  wrap.querySelectorAll('.chart-bar').forEach((bar) => {
    bar.addEventListener('pointerenter', (ev) => { if (ev.pointerType === 'mouse') showTip(bar, ev); });
    bar.addEventListener('pointermove', (ev) => { if (ev.pointerType === 'mouse') moveTooltip(ev); });
    bar.addEventListener('pointerleave', (ev) => { if (ev.pointerType === 'mouse') hideChartTooltip(); });
    bar.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const open = !tooltip.classList.contains('hidden') && tooltip.dataset.date === bar.getAttribute('data-date');
      if (open && ev.pointerType !== 'mouse') hideChartTooltip(); else showTip(bar, ev);
    });
  });
  if (!tooltipCloseWired) {
    tooltipCloseWired = true;
    document.addEventListener('click', (ev) => { if (!ev.target.closest?.('.chart-bar')) hideChartTooltip(); });
    window.addEventListener('scroll', hideChartTooltip, { passive: true });
    document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') hideChartTooltip(); });
  }
}

let tooltipCloseWired = false;
function hideChartTooltip() {
  const tooltip = el('chart-tooltip');
  if (tooltip) tooltip.classList.add('hidden');
}

function moveTooltip(ev) {
  const tooltip = el('chart-tooltip');
  const pad = 14;
  // Keep the whole tooltip on screen (it used to run off the right edge on phones).
  const w = tooltip.offsetWidth || 190;
  let x = ev.clientX + pad;
  let y = ev.clientY - 12;
  if (x + w > window.innerWidth - 8) x = ev.clientX - pad - w;
  x = Math.max(8, Math.min(x, window.innerWidth - w - 8));
  const h = tooltip.offsetHeight || 90;
  if (y < 10) y = ev.clientY + pad;
  y = Math.max(8, Math.min(y, window.innerHeight - h - 8));
  tooltip.style.left = `${x}px`;
  tooltip.style.top = `${y}px`;
}

function renderPlans(data) {
  const container = el('plan-list');
  if (!data.byPlan.length) {
    container.innerHTML = '<div class="chart-empty">Belum ada data paket.</div>';
    return;
  }
  const maxGross = Math.max(...data.byPlan.map((p) => p.gross), 1);
  container.innerHTML = data.byPlan.map((p) => {
    const pct = Math.max(4, Math.round((p.gross / maxGross) * 100));
    const label = p.plan === 'lainnya' ? 'Lainnya / Tanpa Label' : p.plan;
    return `
      <div class="plan-row">
        <div class="plan-row-top">
          <span class="plan-name">${escapeHtml(label)}</span>
          <span class="mono">${fmtRp(p.gross)}</span>
        </div>
        <div class="plan-bar-track">
          <div class="plan-bar-fill" style="width:${pct}%"></div>
        </div>
        <div class="plan-meta">${p.count} transaksi lunas · Net ${fmtRp(p.net)}</div>
      </div>
    `;
  }).join('');
}

function getFilteredTransactions() {
  if (!state.data) return [];
  const q = state.search.trim().toLowerCase();
  const todayKey = state.data.todayWib;
  const [y, m, d] = todayKey.split('-').map(Number);
  const todayUtc = Date.UTC(y, m - 1, d);

  return state.data.transactions.filter((tx) => {
    if (state.statusFilter !== 'all' && tx.status !== state.statusFilter) return false;

    if (state.rangeFilter === 'today' && tx.dateWib !== todayKey) return false;
    if (state.rangeFilter === '7d') {
      const minDate = new Date(todayUtc - 6 * 86400000).toISOString().slice(0, 10);
      if (tx.dateWib < minDate) return false;
    }
    if (state.rangeFilter === '30d') {
      const minDate = new Date(todayUtc - 29 * 86400000).toISOString().slice(0, 10);
      if (tx.dateWib < minDate) return false;
    }

    if (q) {
      const hay = `${tx.email} ${tx.invoiceCode} ${tx.plan || ''} ${tx.customerName} ${tx.paymentMethod}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

const TX_PAGE_SIZE = 15;
let txPage = 0;

function renderPager(total) {
  const pager = el('tx-pager');
  if (!pager) return;
  const pages = Math.ceil(total / TX_PAGE_SIZE);
  if (pages <= 1) { pager.innerHTML = ''; return; }
  // Pages shown: first, last, and two around the current one.
  const nums = [];
  for (let i = 0; i < pages; i++) {
    if (i === 0 || i === pages - 1 || Math.abs(i - txPage) <= 1) nums.push(i);
    else if (nums[nums.length - 1] !== '…') nums.push('…');
  }
  pager.innerHTML = `
    <button class="btn btn-xs" type="button" data-page="${txPage - 1}" ${txPage === 0 ? 'disabled' : ''}>‹ Sebelumnya</button>
    ${nums.map((n) => (n === '…'
      ? '<span class="muted-sm">…</span>'
      : `<button class="btn btn-xs${n === txPage ? ' btn-primary' : ''}" type="button" data-page="${n}">${n + 1}</button>`)).join('')}
    <button class="btn btn-xs" type="button" data-page="${txPage + 1}" ${txPage >= pages - 1 ? 'disabled' : ''}>Berikutnya ›</button>`;
  pager.querySelectorAll('[data-page]').forEach((b) => b.addEventListener('click', () => {
    txPage = Number(b.getAttribute('data-page'));
    renderTable();
    el('tx-tbody').closest('section')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }));
}

function renderTable() {
  const allRows = getFilteredTransactions();
  const tbody = el('tx-tbody');
  const pages = Math.max(1, Math.ceil(allRows.length / TX_PAGE_SIZE));
  txPage = Math.min(Math.max(0, txPage), pages - 1);
  const rows = allRows.slice(txPage * TX_PAGE_SIZE, (txPage + 1) * TX_PAGE_SIZE);
  el('table-count').textContent = allRows.length > TX_PAGE_SIZE
    ? `Menampilkan ${txPage * TX_PAGE_SIZE + 1}–${txPage * TX_PAGE_SIZE + rows.length} dari ${allRows.length} transaksi`
    : `Menampilkan ${allRows.length} transaksi`;
  renderPager(allRows.length);

  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="9" class="table-empty">Tidak ada transaksi yang cocok dengan filter ini.</td></tr>';
    return;
  }

  tbody.innerHTML = rows.map((tx) => {
    const statusPill = tx.status === 'paid'
      ? (tx.settled
        ? '<span class="pill pill-blue" title="Sudah cair ke saldo aktif">Settled</span>'
        : '<span class="pill pill-emerald" title="Lunas, menunggu settlement">Lunas</span>')
      : '<span class="pill pill-pink">Belum Bayar</span>';
    const planLabel = tx.plan
      ? `<span class="pill pill-muted">${escapeHtml(tx.plan)}</span>`
      : '<span class="muted-sm">-</span>';
    const payLinkBtn = tx.paymentUrl
      ? `<a class="btn btn-xs" href="${escapeHtml(tx.paymentUrl)}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()">Link</a>`
      : '';

    const relTime = fmtRelative(tx.createdAt);
    const weekday = fmtWeekdayWib(tx.createdAt);
    const timeStr = fmtTimeOnlyWib(tx.createdAt);
    const dateStr = fmtDateCompactWib(tx.createdAt);
    const orderSub = tx.status === 'paid' && tx.orderCreatedAt && Math.abs(tx.createdAt - tx.orderCreatedAt) > 15000
      ? `<div class="cell-order">Order ${escapeHtml(fmtTimeOnlyWib(tx.orderCreatedAt).replace(' ' + TZ_LABEL, ''))} · ${escapeHtml(relTime)}</div>`
      : `<div class="cell-order">${escapeHtml(relTime)}</div>`;

    return `
      <tr data-id="${escapeHtml(tx.detailId)}" data-status="${tx.status}">
        <td class="mono cell-time-col">
          <div class="cell-time-main">${escapeHtml(timeStr)}</div>
          <div class="cell-time-date">${escapeHtml(`${weekday}, ${dateStr}`)}</div>
          ${orderSub}
        </td>
        <td class="mono">${escapeHtml(tx.invoiceCode)}</td>
        <td>
          <div class="cell-email">${escapeHtml(tx.email)}</div>
          <div class="cell-sub" title="${escapeHtml(tx.customerName)}">${escapeHtml(tx.customerName)}</div>
        </td>
        <td>${planLabel}</td>
        <td>${escapeHtml(tx.paymentMethod)}</td>
        <td>${statusPill}</td>
        <td class="num mono">${fmtRp(tx.amount)}</td>
        <td class="num mono ${tx.status === 'paid' ? 'cell-net' : ''}">${tx.status === 'paid' ? fmtRp(tx.net) : '-'}</td>
        <td class="actions-col">
          <span class="row-actions">
            <button class="btn btn-xs btn-copy" type="button" data-email="${escapeHtml(tx.email)}" onclick="event.stopPropagation()">Copy</button>
            ${payLinkBtn}
          </span>
        </td>
      </tr>
    `;
  }).join('');

  tbody.querySelectorAll('.btn-copy').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const email = btn.getAttribute('data-email');
      try {
        await navigator.clipboard.writeText(email);
        toast(`Email disalin: <strong>${escapeHtml(email)}</strong>`, 'info');
      } catch {
        toast('Gagal menyalin email.', 'info');
      }
    });
  });

  tbody.querySelectorAll('tr[data-id]').forEach((tr) => {
    tr.addEventListener('click', () => {
      const tx = rows.find((r) => r.detailId === tr.getAttribute('data-id'));
      if (tx) openDrawer(tx);
    });
  });
}

async function openDrawer(tx) {
  el('drawer-backdrop').classList.remove('hidden');
  el('detail-drawer').classList.remove('hidden');
  el('drawer-title').textContent = tx.status === 'paid' ? 'Transaksi Lunas' : 'Menunggu Pembayaran';
  el('drawer-sub').textContent = tx.invoiceCode !== '-' ? tx.invoiceCode : tx.detailId;

  const payMs = tx.updatedAt || tx.createdAt;
  const orderMs = tx.orderCreatedAt || null;
  const baseRows = [
    ['Email Pembeli', tx.email],
    ['Paket Tercatat', tx.customerName],
    ['Plan (extraData)', tx.plan || '-'],
    ['Status', tx.status === 'paid' ? (tx.settled ? 'Settled (Sudah Cair)' : 'Lunas (Menunggu Settlement)') : `Belum Bayar (${tx.rawStatus})`],
    ['Hari & Tanggal', fmtDayDateWib(tx.createdAt)],
    ['Jam ' + (tx.status === 'paid' ? 'Masuk / Lunas' : 'Order Dibuat'), `${fmtTimeOnlyWib(tx.createdAt)} (${fmtRelative(tx.createdAt)})`],
    ...(tx.status === 'paid' && orderMs ? [
      ['Jam Order Dibuat', fmtTimeOnlyWib(orderMs)],
      ['Durasi Bayar', fmtDuration(orderMs, payMs)],
    ] : []),
    ['Metode', tx.paymentMethod],
    ['Nominal Kotor', fmtRp(tx.amount)],
    ['Biaya Mayar (Fee)', tx.status === 'paid' ? fmtRp(tx.fee) : '-'],
    ['Net Diterima', tx.status === 'paid' ? fmtRp(tx.net) : '-'],
  ];

  const renderKv = (pairs, extraHtml = '') => {
    el('drawer-body').innerHTML = `
      <div class="kv-list">
        ${pairs.map(([k, v]) => `<div class="kv-row"><span class="kv-k">${escapeHtml(k)}</span><span class="kv-v mono">${escapeHtml(v)}</span></div>`).join('')}
      </div>
      ${extraHtml}
    `;
  };

  const payBtn = tx.paymentUrl
    ? `<a class="btn btn-primary" href="${escapeHtml(tx.paymentUrl)}" target="_blank" rel="noopener noreferrer">Buka Link Pembayaran</a>`
    : '';
  renderKv(baseRows, payBtn);

  if (tx.status === 'paid' && tx.detailId) {
    try {
      const res = await fetch(`/api/mayar-balance?txId=${encodeURIComponent(tx.detailId)}`, { credentials: 'same-origin' });
      if (res.status === 401) { window.location.replace('/dar/mayar'); return; }
      if (!res.ok) return;
      const d = await res.json();
      let extra = null;
      try { extra = typeof d.extraData === 'string' ? JSON.parse(d.extraData) : d.extraData; } catch {}
      const liveOrderMs = Number(d.createdAt || 0) || orderMs;
      const livePayMs = Number(d.updatedAt || 0) || payMs;
      const enriched = [
        ['Email Pembeli', tx.email],
        ['Paket Tercatat', tx.customerName],
        ['Plan (extraData)', extra?.plan || tx.plan || '-'],
        ['Status', tx.status === 'paid' ? (tx.settled ? 'Settled (Sudah Cair)' : 'Lunas (Menunggu Settlement)') : `Belum Bayar (${tx.rawStatus})`],
        ['Hari & Tanggal', fmtDayDateWib(livePayMs)],
        ['Jam Order Dibuat', liveOrderMs ? `${fmtDateCompactWib(liveOrderMs)}, ${fmtTimeOnlyWib(liveOrderMs)}` : '-'],
        ['Jam Pembayaran Lunas', livePayMs ? `${fmtDateCompactWib(livePayMs)}, ${fmtTimeOnlyWib(livePayMs)} (${fmtRelative(livePayMs)})` : '-'],
        ['Durasi Proses Bayar', fmtDuration(liveOrderMs, livePayMs)],
        ['Metode', (d.paymentMethod || tx.paymentMethod || '-').toUpperCase()],
        ['Nominal Kotor', fmtRp(tx.amount)],
        ['Biaya Mayar (Fee)', fmtRp(tx.fee)],
        ['Net Diterima', fmtRp(tx.net)],
        ['Invoice Code', d.invoiceCode || tx.invoiceCode],
        ['Checkout ID', extra?.checkoutId || '-'],
        ['Link Mayar', d.paymentLink?.link ? `https://nemsyi.myr.id/pl/${d.paymentLink.link}` : '-'],
      ];
      renderKv(enriched);
    } catch {
      // Keep base rows visible.
    }
  }
}

function closeDrawer() {
  el('drawer-backdrop').classList.add('hidden');
  el('detail-drawer').classList.add('hidden');
}

function exportCsv() {
  const rows = getFilteredTransactions();
  if (!rows.length) {
    toast('Tidak ada data untuk diekspor.', 'info');
    return;
  }
  const headers = ['Hari & Tanggal', 'Jam Transaksi (Kairo)', 'Jam Order (Kairo)', 'Durasi Bayar', 'Invoice', 'Email', 'Plan', 'Paket Tercatat', 'Metode', 'Status', 'Nominal', 'Fee', 'Net'];
  const csvEsc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [
    headers.join(','),
    ...rows.map((r) => [
      fmtDayDateWib(r.createdAt),
      fmtTimeOnlyWib(r.createdAt),
      r.orderCreatedAt ? fmtTimeOnlyWib(r.orderCreatedAt) : '',
      r.orderCreatedAt ? fmtDuration(r.orderCreatedAt, r.updatedAt || r.createdAt) : '',
      r.invoiceCode,
      r.email,
      r.plan || '',
      r.customerName,
      r.paymentMethod,
      r.rawStatus || r.status,
      r.amount,
      r.fee,
      r.net,
    ].map(csvEsc).join(',')),
  ];
  const blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `mayar-transaksi-${state.data?.todayWib || 'export'}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  toast(`Berhasil ekspor ${rows.length} transaksi ke CSV.`);
}

// Credit used per day. A report: the money is counted as spending once, at the top-up.
function renderUsage(data) {
  const u = data.openrouterUsage || { days: [], monthUsd: 0, monthIdr: 0, idrPerUsd: 20500 };
  const days = u.days || [];
  const shownDays = days.filter((d) => d.date.startsWith(u.monthKey || ''));
  const avg = shownDays.length ? u.monthIdr / shownDays.length : 0;
  el('usage-month-pill').textContent = `Bulan ini: ${fmtRp(u.monthIdr)} ($${Number(u.monthUsd || 0).toFixed(2)})`;
  el('usage-meta').textContent = days.length
    ? `Rata-rata ${fmtRp(avg)}/hari bulan ini · $1 = ${fmtRp(u.idrPerUsd)} · hari = hari UTC (mulai jam 02.00 Kairo), baris "berjalan" = hari ini sejauh ini · cuma laporan, duitnya udah kehitung pas top-up`
    : 'Belum ada data pemakaian (butuh OPENROUTER_MANAGEMENT_KEY).';
  const toggle = el('btn-usage-toggle');
  toggle.classList.toggle('hidden', days.length <= 7);
  toggle.textContent = state.usageShowAll ? 'Ringkas (7 hari)' : `Tampilkan semua (${days.length})`;
  const tbody = el('usage-tbody');
  if (!days.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="table-empty">Belum ada data pemakaian OpenRouter.</td></tr>';
    return;
  }
  const rows = state.usageShowAll ? days : days.slice(0, 7);
  const t = u.today;
  const todayRow = t ? `
      <tr>
        <td>${escapeHtml(fmtShortDate(t.date))} <span class="muted-sm">berjalan sampai 02.00 Kairo (hari UTC) · per ${escapeHtml(fmtTimeOnlyWib(t.at))}</span></td>
        <td class="num mono usage-no-requests">-</td>
        <td class="num mono">$${Number(t.usd || 0).toFixed(2)}</td>
        <td class="num mono cell-expense">${fmtRp(t.idr)}</td>
        <td class="muted-sm">belum final</td>
      </tr>` : '';
  tbody.innerHTML = todayRow + rows.map((d) => {
    const top = (d.top || [])[0];
    const model = top ? String(top.model).split('/').pop() : '-';
    return `
      <tr>
        <td>${escapeHtml(fmtShortDate(d.date))} <span class="muted-sm">${escapeHtml(d.date)}</span></td>
        <td class="num mono">${Number(d.requests || 0).toLocaleString('id-ID')}</td>
        <td class="num mono">$${Number(d.usd || 0).toFixed(2)}</td>
        <td class="num mono cell-expense">${fmtRp(d.idr)}</td>
        <td>${escapeHtml(model)}</td>
      </tr>`;
  }).join('');
}

function renderOpenRouter(data) {
  const or = data.openrouter || { items: [], count: 0, exactCount: 0, totalIdr: 0, totalUsd: 0, monthCount: 0, monthIdr: 0, monthUsd: 0 };
  el('or-meta').textContent = `${or.count} top-up tercatat · Total ${fmtRp(or.totalIdr)} ($${Number(or.totalUsd || 0).toFixed(2)}) · Tersimpan di cloud`;
  el('or-month-pill').textContent = `Bulan ini (${or.monthCount}×): ${fmtRp(or.monthIdr)} ($${Number(or.monthUsd || 0).toFixed(2)})`;

  const toggleBtn = el('btn-or-toggle');
  if (or.items.length <= 8) {
    toggleBtn.classList.add('hidden');
  } else {
    toggleBtn.classList.remove('hidden');
    toggleBtn.textContent = state.orShowAll ? 'Ringkas (8 terbaru)' : `Tampilkan semua (${or.items.length})`;
  }

  const tbody = el('or-tbody');
  if (!or.items.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="table-empty">Belum ada catatan pengeluaran OpenRouter.</td></tr>';
    return;
  }

  const shown = state.orShowAll ? or.items : or.items.slice(0, 8);
  tbody.innerHTML = shown.map((item) => {
    const timeStr = fmtTimeOnlyWib(item.ts);
    const dateStr = `${fmtWeekdayWib(item.ts)}, ${fmtDateCompactWib(item.ts)}`;
    const fromDar = item.source === 'dar';
    const badge = fromDar
      ? '<span class="pill pill-blue">dari /dar</span>'
      : item.source === 'manual'
        ? '<span class="pill pill-blue">Manual</span>'
        : '<span class="pill pill-muted">Gmail</span>';
    return `
      <tr>
        <td class="mono cell-time-col">
          <div class="cell-time-main">${escapeHtml(timeStr)}</div>
          <div class="cell-time-date">${escapeHtml(dateStr)}</div>
          <div class="cell-order">${escapeHtml(fmtRelative(item.ts))}</div>
        </td>
        <td class="mono">${escapeHtml(item.receiptNo !== '-' ? `#${item.receiptNo}` : '-')}</td>
        <td>${escapeHtml(item.card || '-')}</td>
        <td>${escapeHtml(item.note || 'OpenRouter Credits')} ${badge}</td>
        <td class="num mono">$${Number(item.usd || 0).toFixed(2)}</td>
        <td class="num mono cell-expense">${fmtRp(item.idr)}</td>
        <td class="actions-col">
          ${fromDar ? '' : `<button class="btn btn-xs btn-or-del" type="button" data-id="${escapeHtml(item.id)}">Hapus</button>`}
        </td>
      </tr>
    `;
  }).join('');

  tbody.querySelectorAll('.btn-or-del').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-id');
      if (!confirm('Hapus catatan OpenRouter ini?')) return;
      try {
        const res = await fetch(`/api/mayar-balance?id=${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'same-origin' });
        if (res.status === 401) { window.location.replace('/dar/mayar'); return; }
        if (!res.ok) throw new Error('Gagal menghapus');
        toast('Catatan OpenRouter dihapus.', 'info');
        loadOverview(true);
      } catch (err) {
        toast(`Gagal menghapus: ${escapeHtml(err.message)}`, 'info');
      }
    });
  });
}

function openOrModal() {
  const nowLocal = cairoInputNow();
  el('or-date').value = nowLocal;
  el('or-usd').value = '';
  el('or-idr').value = '';
  el('or-receipt').value = '';
  el('or-modal-backdrop').classList.remove('hidden');
  el('or-modal').classList.remove('hidden');
}

function closeOrModal() {
  el('or-modal-backdrop').classList.add('hidden');
  el('or-modal').classList.add('hidden');
}

function recomputeAggregates(data) {
  const paid = data.transactions.filter((t) => t.status === 'paid');
  const todayWib = data.todayWib;
  const todayPaid = paid.filter((t) => t.dateWib === todayWib);
  data.summary.todayGross = todayPaid.reduce((s, t) => s + t.amount, 0);
  data.summary.todayFee = todayPaid.reduce((s, t) => s + t.fee, 0);
  data.summary.todayNet = todayPaid.reduce((s, t) => s + t.net, 0);
  data.summary.todayCount = todayPaid.length;
  data.summary.allGross = paid.reduce((s, t) => s + t.amount, 0);
  data.summary.allFee = paid.reduce((s, t) => s + t.fee, 0);
  data.summary.allNet = paid.reduce((s, t) => s + t.net, 0);
  data.summary.allPaidCount = paid.length;
  // Wise payments (recorded in /dar) count as income too, with no fee.
  const wiseItems = data.wise?.items || [];
  const wiseToday = wiseItems.filter((w) => w.date === todayWib).reduce((s, w) => s + w.amount, 0);
  const wiseAll = wiseItems.reduce((s, w) => s + w.amount, 0);
  data.summary.wiseToday = wiseToday;
  data.summary.wiseTodayCount = wiseItems.filter((w) => w.date === todayWib).length;
  data.summary.wiseAll = wiseAll;
  data.summary.wiseCount = wiseItems.length;
  data.summary.wiseMonth = wiseItems.filter((w) => w.date.startsWith(String(todayWib || '').slice(0, 7))).reduce((s, w) => s + w.amount, 0);
  data.summary.todayGross += wiseToday;
  data.summary.todayNet += wiseToday;
  data.summary.allGross += wiseAll;
  data.summary.allNet += wiseAll;
  const orTotal = data.openrouter ? Number(data.openrouter.totalIdr || 0) : 0;
  data.summary.profitAllNet = data.summary.allNet - orTotal;

  const dailyMap = new Map();
  for (const t of paid) {
    const cur = dailyMap.get(t.dateWib) || { date: t.dateWib, gross: 0, net: 0, fee: 0, count: 0, openrouterIdr: 0, openrouterUsd: 0 };
    cur.gross += t.amount;
    cur.net += t.net;
    cur.fee += t.fee;
    cur.count += 1;
    dailyMap.set(t.dateWib, cur);
  }
  for (const w of wiseItems) {
    const cur = dailyMap.get(w.date) || { date: w.date, gross: 0, net: 0, fee: 0, count: 0, openrouterIdr: 0, openrouterUsd: 0 };
    cur.gross += w.amount;
    cur.net += w.amount;
    cur.wise = (cur.wise || 0) + w.amount;
    dailyMap.set(w.date, cur);
  }
  for (const item of (data.openrouter?.items || [])) {
    const dKey = item.dateWib;
    if (!dKey) continue;
    const cur = dailyMap.get(dKey) || { date: dKey, gross: 0, net: 0, fee: 0, count: 0, openrouterIdr: 0, openrouterUsd: 0 };
    cur.openrouterIdr += Number(item.idr || 0);
    cur.openrouterUsd += Number(item.usd || 0);
    dailyMap.set(dKey, cur);
  }
  for (const u of (data.openrouterUsage?.days || [])) {
    const cur = dailyMap.get(u.date) || { date: u.date, gross: 0, net: 0, fee: 0, count: 0, openrouterIdr: 0, openrouterUsd: 0 };
    cur.usageIdr = u.idr;
    cur.usageUsd = u.usd;
    dailyMap.set(u.date, cur);
  }
  data.dailySeries = Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date));

  const planMap = new Map();
  for (const t of paid) {
    const k = t.plan || 'lainnya';
    const cur = planMap.get(k) || { plan: k, count: 0, gross: 0, net: 0 };
    cur.count += 1;
    cur.gross += t.amount;
    cur.net += t.net;
    planMap.set(k, cur);
  }
  if (wiseAll > 0) planMap.set('__wise', { plan: 'Wise (transfer ke GoPay)', count: wiseItems.length, gross: wiseAll, net: wiseAll });
  data.byPlan = Array.from(planMap.values()).sort((a, b) => b.gross - a.gross);
}

// ---- Laporan bulanan Talqeeh: one month's sales, AI cost and profit + an AI business review ----
function monthKeyOf(dateStr) { return String(dateStr || '').slice(0, 7); }
function monthLabel(key) {
  const [y, m] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString('id-ID', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}
function prevMonth(key) {
  const [y, m] = key.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

function monthReportData(data, m) {
  const txs = (data.transactions || []).filter((t) => monthKeyOf(t.dateWib || '') === m);
  const paid = txs.filter((t) => t.status === 'paid');
  const unpaid = txs.filter((t) => t.status !== 'paid');
  const wise = (data.wise?.items || []).filter((w) => monthKeyOf(w.date) === m);
  const sum = (a, f) => a.reduce((s, x) => s + (Number(f(x)) || 0), 0);
  const gross = sum(paid, (t) => t.amount), fee = sum(paid, (t) => t.fee), net = sum(paid, (t) => t.net);
  const wiseTotal = sum(wise, (w) => w.amount);
  const orItems = (data.openrouter?.items || []).filter((i) => monthKeyOf(i.dateWib) === m);
  const topUp = sum(orItems, (i) => i.idr);
  const usageDays = (data.openrouterUsage?.days || []).filter((d) => monthKeyOf(d.date) === m);
  const usage = sum(usageDays, (d) => d.idr);
  const income = net + wiseTotal;
  const byPlan = {};
  // Most Mayar rows carry no product label, so unlabeled sales are grouped by price.
  paid.forEach((t) => { const k = t.plan || `Harga ${fmtRp(t.amount)}`; byPlan[k] = byPlan[k] || { paket: k, terjual: 0, omzet: 0 }; byPlan[k].terjual++; byPlan[k].omzet += t.amount; });
  const buyers = {};
  paid.forEach((t) => { const k = (t.email || t.customerName || '').toLowerCase(); if (k) buyers[k] = (buyers[k] || 0) + 1; });
  const buyerCounts = Object.values(buyers);
  const daily = {};
  paid.forEach((t) => { daily[t.dateWib] = (daily[t.dateWib] || 0) + t.amount; });
  wise.forEach((w) => { daily[w.date] = (daily[w.date] || 0) + w.amount; });
  const days = Object.entries(daily).sort((a, b) => b[1] - a[1]);
  const methods = {};
  paid.forEach((t) => { const k = t.paymentMethod || t.method || ''; if (k) methods[k] = (methods[k] || 0) + 1; });
  return {
    bulan: m, label: monthLabel(m),
    omzet_mayar: gross, fee_mayar: fee, net_mayar: net, transaksi_lunas: paid.length,
    wise: wiseTotal, transaksi_wise: wise.length,
    pemasukan_bersih: income,
    checkout_belum_bayar: unpaid.length, nilai_belum_bayar: sum(unpaid, (t) => t.amount),
    konversi_persen: txs.length ? Math.round(paid.length / txs.length * 100) : null,
    openrouter_topup: topUp, jumlah_topup: orItems.length, pemakaian_ai: usage, hari_data_pemakaian: usageDays.length,
    laba: income - topUp, margin_persen: income ? Math.round((income - topUp) / income * 100) : null,
    biaya_ai_per_transaksi: paid.length ? Math.round(topUp / paid.length) : null,
    rata_rata_order: paid.length ? Math.round(gross / paid.length) : null,
    pembeli_unik: buyerCounts.length, pembeli_beli_lagi: buyerCounts.filter((n) => n > 1).length,
    hari_terbaik: days[0] ? { tanggal: days[0][0], pemasukan: days[0][1] } : null,
    hari_ada_penjualan: days.length,
    per_paket: Object.values(byPlan).sort((a, b) => b.omzet - a.omzet),
    metode_bayar: methods,
  };
}

function renderMonthReport() {
  const data = state.data;
  const sel = el('mr-month');
  if (!data || !sel) return;
  const keys = new Set([monthKeyOf(data.todayWib)]);
  (data.transactions || []).forEach((t) => t.dateWib && keys.add(monthKeyOf(t.dateWib)));
  (data.openrouter?.items || []).forEach((i) => i.dateWib && keys.add(monthKeyOf(i.dateWib)));
  const months = [...keys].filter(Boolean).sort().reverse();
  const chosen = sel.value && months.includes(sel.value) ? sel.value : months[0];
  const optHtml = months.map((k) => `<option value="${k}"${k === chosen ? ' selected' : ''}>${escapeHtml(monthLabel(k))}</option>`).join('');
  if (sel.innerHTML !== optHtml) sel.innerHTML = optHtml;
  const d = monthReportData(data, chosen);
  const p = monthReportData(data, prevMonth(chosen));
  const delta = (now, before, invert = false) => {
    if (!before) return '';
    const pct = Math.round((now - before) / Math.abs(before) * 100);
    const good = invert ? pct <= 0 : pct >= 0;
    return `<em class="mr-chip ${good ? 'up' : 'down'}" title="dibanding ${escapeHtml(monthLabel(prevMonth(chosen)))}">${pct >= 0 ? '▲' : '▼'} ${Math.abs(pct)}%</em>`;
  };
  const hero = (label, value, sub, cls, chip) => `<div class="mr-hero"><div class="mr-hero-top"><span>${label}</span>${chip || ''}</div><b class="${cls}">${value}</b><small>${sub}</small></div>`;
  const stat = (label, value, sub) => `<div class="mr-stat"><span>${label}</span><b>${value}</b>${sub ? `<small>${sub}</small>` : ''}</div>`;
  const rows = d.per_paket.map((x) => ({ label: x.paket.replace(/^Harga /, ''), n: x.terjual, total: x.omzet }));
  if (d.wise) rows.push({ label: 'Wise', n: d.transaksi_wise, total: d.wise, wise: true });
  const totalSales = rows.reduce((s, r) => s + r.total, 0) || 1;
  const maxSale = Math.max(1, ...rows.map((r) => r.total));
  const [y, mo] = chosen.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  el('mr-body').innerHTML = `
    <div class="mr-heroes">
      ${hero('Pemasukan bersih', fmtRp(d.pemasukan_bersih), `Mayar ${fmtRp(d.net_mayar)} · Wise ${fmtRp(d.wise)}`, 'cell-income', delta(d.pemasukan_bersih, p.pemasukan_bersih))}
      ${hero('Biaya AI', fmtRp(d.openrouter_topup), `${d.jumlah_topup}× top-up · terpakai ${fmtRp(d.pemakaian_ai)}`, 'cell-expense', delta(d.openrouter_topup, p.openrouter_topup, true))}
      ${hero('Laba', fmtRp(d.laba), d.margin_persen == null ? 'Belum ada pemasukan' : `Margin ${d.margin_persen}%`, d.laba >= 0 ? 'cell-income' : 'cell-expense', delta(d.laba, p.laba))}
    </div>
    <div class="mr-stats">
      ${stat('Transaksi lunas', d.transaksi_lunas.toLocaleString('id-ID'), `fee ${fmtRp(d.fee_mayar)}`)}
      ${stat('Rata-rata order', fmtRp(d.rata_rata_order || 0), '')}
      ${stat('Konversi checkout', d.konversi_persen == null ? '-' : d.konversi_persen + '%', `${d.checkout_belum_bayar} belum bayar`)}
      ${stat('Pembeli', d.pembeli_unik.toLocaleString('id-ID'), `${d.pembeli_beli_lagi} beli lagi`)}
      ${stat('Biaya AI / transaksi', fmtRp(d.biaya_ai_per_transaksi || 0), '')}
    </div>
    <div class="mr-cols">
      <div class="mr-panel">
        <div class="mr-panel-head"><h4>Penjualan per harga</h4><span class="muted-sm">${rows.length} harga</span></div>
        ${rows.length ? `<div class="mr-bars">${rows.map((r) => `
          <div class="mr-bar-row">
            <div class="mr-bar-label"><b>${escapeHtml(r.label)}</b><span>×${r.n}</span></div>
            <div class="mr-bar-track"><i class="${r.wise ? 'wise' : ''}" style="width:${Math.max(2, Math.round(r.total / maxSale * 100))}%"></i></div>
            <div class="mr-bar-val"><b class="mono">${fmtRp(r.total)}</b><span>${Math.round(r.total / totalSales * 100)}%</span></div>
          </div>`).join('')}</div>` : '<p class="muted-sm">Belum ada penjualan.</p>'}
      </div>
      <div class="mr-panel">
        <div class="mr-panel-head"><h4>Sorotan</h4></div>
        <div class="mr-tiles">
          ${stat('Omzet kotor Mayar', fmtRp(d.omzet_mayar), `sebelum fee ${fmtRp(d.fee_mayar)}`)}
          ${stat('Hari terbaik', d.hari_terbaik ? escapeHtml(fmtShortDate(d.hari_terbaik.tanggal)) : '-', d.hari_terbaik ? fmtRp(d.hari_terbaik.pemasukan) : '')}
          ${stat('Hari ada penjualan', `${d.hari_ada_penjualan} <span class="mr-of">/ ${daysInMonth}</span>`, 'hari')}
          ${stat('Belum bayar', fmtRp(d.nilai_belum_bayar), `${d.checkout_belum_bayar} checkout`)}
          ${stat('Pemakaian AI tercatat', `${d.hari_data_pemakaian} <span class="mr-of">hari</span>`, fmtRp(d.pemakaian_ai))}
          ${stat('Bulan lalu', fmtRp(p.pemasukan_bersih), `laba ${fmtRp(p.laba)}`)}
        </div>
      </div>
    </div>`;
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('dar-mayar-mr-ai-' + chosen) || 'null'); } catch {}
  if (!state.mrBusy) {
    el('mr-ai').innerHTML = saved
      ? mrAdviceHtml(saved.text) + `<p class="muted-sm">Dibuat ${escapeHtml(fmtDateTimeWib(saved.at))} · pencet "Buat ulang" kalau datanya udah berubah.</p>`
      : '<p class="muted-sm">Belum ada analisis bulan ini. Pencet "Buat analisis": AI baca angka penjualan, biaya AI, dan laba Talqeeh di atas, lalu kasih nasihat keuangan dan strategi bisnis.</p>';
    el('mr-ai-btn').textContent = state.historyLoading ? 'Nunggu data lengkap…' : saved ? 'Buat ulang' : 'Buat analisis';
    el('mr-ai-btn').disabled = !!state.historyLoading;
  }
}

const MR_SECTIONS = [
  { re: /ringkasan/i, key: 'sum', icon: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>', wide: true },
  { re: /kesehatan/i, key: 'health', icon: '<polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>' },
  { re: /nasihat/i, key: 'advice', icon: '<path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.3 1 2.1V17h6v-.2c0-.8.4-1.6 1-2.1A7 7 0 0 0 12 2z"/>' },
  { re: /strategi/i, key: 'strategy', icon: '<polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/>', wide: true },
  { re: /target/i, key: 'target', icon: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>' },
  { re: /langkah/i, key: 'steps', icon: '<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>' },
];

function mrBodyHtml(lines, numbered) {
  let html = '', inList = false;
  for (const line of lines) {
    const li = line.match(/^\s*(?:[-•*]|\d+[.)])\s+(.*)$/);
    if (li) { if (!inList) { html += numbered ? '<ol>' : '<ul>'; inList = true; } html += `<li>${li[1]}</li>`; continue; }
    if (inList) { html += numbered ? '</ol>' : '</ul>'; inList = false; }
    if (line.trim()) html += `<p>${line}</p>`;
  }
  if (inList) html += numbered ? '</ol>' : '</ul>';
  return html;
}

function mrAdviceHtml(text) {
  // Split the AI write-up into its "## " sections and show each as its own card.
  const sections = [];
  let cur = null;
  for (const line of escapeHtml(text || '').split('\n')) {
    const h = line.match(/^\s*#{1,4}\s*(.+)$/);
    if (h) { cur = { title: h[1].replace(/\*\*/g, '').trim(), lines: [] }; sections.push(cur); continue; }
    if (!cur) { cur = { title: '', lines: [] }; sections.push(cur); }
    cur.lines.push(line);
  }
  const cards = sections.filter((s) => s.title || s.lines.some((l) => l.trim())).map((s) => {
    const meta = MR_SECTIONS.find((m) => m.re.test(s.title)) || { key: 'other', icon: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>' };
    let badge = '';
    if (meta.key === 'health') {
      const all = s.lines.join(' ').toLowerCase();
      const v = /verdict[^a-z]*\**\s*(sehat|waspada|bahaya)/i.exec(all);
      const word = v ? v[1].toLowerCase() : /bahaya/.test(all) ? 'bahaya' : /waspada/.test(all) ? 'waspada' : /sehat/.test(all) ? 'sehat' : '';
      if (word) badge = `<span class="mr-verdict v-${word}">${word}</span>`;
    }
    const body = mrBodyHtml(s.lines, meta.key === 'steps' || meta.key === 'advice');
    return `<section class="mr-card mr-card-${meta.key}${meta.wide ? ' wide' : ''}">
      ${s.title ? `<header><span class="mr-card-ico" aria-hidden="true"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${meta.icon}</svg></span><h4>${s.title}</h4>${badge}</header>` : ''}
      <div class="mr-card-body">${body}</div>
    </section>`;
  });
  return `<div class="mr-ai-grid">${cards.join('')}</div>`.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
}

async function generateMonthAdvice() {
  if (!state.data || state.mrBusy || state.historyLoading) return;
  const m = el('mr-month').value;
  const btn = el('mr-ai-btn');
  state.mrBusy = true;
  btn.disabled = true; btn.textContent = 'Lagi mikir…';
  el('mr-ai').innerHTML = '<p class="muted-sm">AI lagi baca data dan nyusun analisis, biasanya 20–40 detik…</p>';
  try {
    const context = JSON.stringify({
      catatan: 'Ini laporan bisnis aplikasi Talqeeh (penjualan paket lewat Mayar, plus transfer Wise). Biaya utama = top-up OpenRouter untuk AI di aplikasi. Fokus ke bisnis Talqeeh, bukan keuangan pribadi.',
      laporan_bulan: monthReportData(state.data, m),
      bulan_sebelumnya: monthReportData(state.data, prevMonth(m)),
      saldo_mayar: state.data.balance || null,
    });
    const halves = ['Ringkasan bulan ini, Kesehatan keuangan, Nasihat keuangan', 'Strategi bisnis, Target bulan depan, 3 langkah minggu ini'];
    const ask = async (sections) => {
      const res = await fetch('/api/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ mode: 'laporan', messages: [{ role: 'user', content: `Laporan bulanan bisnis Talqeeh ${monthLabel(m)}. Tulis hanya bagian: ${sections}.` }], context }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'AI lagi error. Coba lagi.');
      return String(body.reply || '').replace(/\n*\(Jawabannya kepanjangan[\s\S]*$/, '').trim();
    };
    const parts = await Promise.all(halves.map(ask));
    try { localStorage.setItem('dar-mayar-mr-ai-' + m, JSON.stringify({ text: parts.join('\n\n'), at: Date.now() })); } catch {}
    state.mrBusy = false;
    renderMonthReport();
  } catch (err) {
    el('mr-ai').innerHTML = `<p class="cell-expense">${escapeHtml(err.message)}</p>`;
  } finally {
    state.mrBusy = false;
    btn.disabled = false;
    if (btn.textContent === 'Lagi mikir…') btn.textContent = 'Buat analisis';
  }
}

function printMonthReport() {
  document.body.classList.add('printing-mr');
  const done = () => { document.body.classList.remove('printing-mr'); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  window.print();
  setTimeout(done, 1500);
}

let historyRunId = 0;
async function loadRemainingHistory(initialCursor) {
  const myRun = ++historyRunId;
  state.historyLoading = true;
  renderMonthReport();
  try {
  let cursor = initialCursor;
  const seen = new Set((state.data?.transactions || []).map((t) => t.id || t.detailId));

  for (let page = 0; page < 14 && cursor; page++) {
    if (myRun !== historyRunId || !state.data) return;
    try {
      const res = await fetch(`/api/mayar-balance?txPage=${encodeURIComponent(cursor)}`, { credentials: 'same-origin' });
      if (!res.ok) return;
      const body = await res.json();
      if (myRun !== historyRunId || !state.data) return;
      let added = 0;
      for (const r of (body.rows || [])) {
        const key = r.id || r.detailId;
        if (seen.has(key)) continue;
        seen.add(key);
        state.data.transactions.push(r);
        added++;
      }
      if (added > 0) {
        state.data.transactions.sort((a, b) => b.createdAt - a.createdAt);
        recomputeAggregates(state.data);
        renderKpis(state.data);
        renderChart(state.data);
        renderPlans(state.data);
        renderTable();
        renderMonthReport();
      }
      cursor = body.hasMore ? body.nextCursor : null;
      if (!body.hasMore) state.historyComplete = true;
    } catch {
      return;
    }
  }
  } finally {
    if (myRun === historyRunId) { state.historyLoading = false; renderMonthReport(); }
  }
}

async function loadOverview(force = false) {
  setLoading(true);
  try {
    const res = await fetch(`/api/mayar-balance?dashboard=1${force ? '&force=1' : ''}`, { credentials: 'same-origin' });
    if (res.status === 401) { window.location.replace('/dar/mayar'); return; }
    const rawText = await res.text();
    let data = null;
    try { data = JSON.parse(rawText); } catch {}
    if (!res.ok) throw new Error((data && data.error) || `HTTP ${res.status}${rawText ? ' — ' + rawText.slice(0, 120) : ''}`);
    if (!data) throw new Error('Respon server bukan JSON yang valid.');

    const currentPaid = data.transactions.filter((t) => t.status === 'paid');
    const currentPaidIds = new Set(currentPaid.map((t) => t.detailId));

    if (state.seenPaidIds) {
      const newcomers = currentPaid.filter((t) => !state.seenPaidIds.has(t.detailId));
      if (newcomers.length > 0) {
        const latest = newcomers[0];
        toast(
          `<strong>Pembayaran Baru (${newcomers.length})!</strong><br/>${escapeHtml(latest.email)} · <span class="mono">${fmtRp(latest.amount)}</span>`
        );
        playChime();
      }
    }
    state.seenPaidIds = currentPaidIds;

    // Keep the older history already loaded, so a refresh doesn't drop back to the first page
    // (that made the month's totals jump around every 30 seconds).
    if (state.data && Array.isArray(state.data.transactions)) {
      const fresh = new Set(data.transactions.map((t) => t.id || t.detailId));
      for (const t of state.data.transactions) {
        if (!fresh.has(t.id || t.detailId)) data.transactions.push(t);
      }
      data.transactions.sort((a, b) => b.createdAt - a.createdAt);
    }
    recomputeAggregates(data); // adds the Wise income to the server's Mayar-only totals
    state.data = data;
    state.countdown = REFRESH_INTERVAL_SEC;
    el('error-banner').classList.add('hidden');
    renderKpis(data);
    renderChart(data);
    renderPlans(data);
    renderTable();
    renderOpenRouter(data);
    renderUsage(data);
    renderMonthReport();
    if (!state.historyComplete && data.pagination && data.pagination.hasMorePaid && data.pagination.nextPaidCursor) {
      loadRemainingHistory(data.pagination.nextPaidCursor);
    }
  } catch (err) {
    el('live-dot').classList.add('error');
    el('error-text').textContent = `Gagal memuat data Mayar: ${err.message}`;
    el('error-banner').classList.remove('hidden');
  } finally {
    setLoading(false);
  }
}

// Init
applyTheme(localStorage.getItem('mayar_theme_v2') || 'light');
updateSoundUi();

el('btn-refresh').addEventListener('click', () => loadOverview(true));
el('btn-retry').addEventListener('click', () => loadOverview(true));
el('btn-export').addEventListener('click', exportCsv);
el('btn-theme').addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme');
  applyTheme(cur === 'dark' ? 'light' : 'dark');
});
el('btn-sound').addEventListener('click', () => {
  state.soundEnabled = !state.soundEnabled;
  localStorage.setItem('mayar_sound', state.soundEnabled ? '1' : '0');
  updateSoundUi();
  if (state.soundEnabled) playChime();
});

document.querySelectorAll('[data-days]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-days]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.chartDays = Number(btn.getAttribute('data-days'));
    if (state.data) renderChart(state.data);
  });
});

document.querySelectorAll('[data-status]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-status]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.statusFilter = btn.getAttribute('data-status');
    txPage = 0;
    renderTable();
  });
});

document.querySelectorAll('[data-range]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-range]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.rangeFilter = btn.getAttribute('data-range');
    txPage = 0;
    renderTable();
  });
});

el('search-input').addEventListener('input', (ev) => {
  state.search = ev.target.value;
  txPage = 0;
  renderTable();
});

el('drawer-close').addEventListener('click', closeDrawer);
el('drawer-backdrop').addEventListener('click', closeDrawer);
el('btn-or-toggle').addEventListener('click', () => {
  state.orShowAll = !state.orShowAll;
  if (state.data) renderOpenRouter(state.data);
});
el('btn-usage-toggle').addEventListener('click', () => {
  state.usageShowAll = !state.usageShowAll;
  if (state.data) renderUsage(state.data);
});
el('btn-or-add').addEventListener('click', openOrModal);
el('btn-or-import').addEventListener('click', () => el('or-import-file').click());
el('or-import-file').addEventListener('change', async (ev) => {
  const file = ev.target.files && ev.target.files[0];
  ev.target.value = '';
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const items = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.items) ? parsed.items : []);
    if (!items.length) throw new Error('File JSON tidak berisi daftar transaksi.');
    const res = await fetch('/api/mayar-balance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ items }),
    });
    if (res.status === 401) { window.location.replace('/dar/mayar'); return; }
    const out = await res.json();
    if (!res.ok) throw new Error(out.error || 'Import gagal');
    toast(`Import berhasil: <strong>${out.added} baru</strong> (total ${out.total} top-up).`);
    loadOverview(true);
  } catch (err) {
    toast(`Gagal import JSON: ${escapeHtml(err.message)}`, 'info');
  }
});
el('or-modal-close').addEventListener('click', closeOrModal);
el('or-cancel').addEventListener('click', closeOrModal);
el('or-modal-backdrop').addEventListener('click', closeOrModal);
el('or-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const dateRaw = el('or-date').value;
  const payload = {
    date: dateRaw ? `${dateRaw}:00${cairoOffset(Date.parse(`${dateRaw}:00Z`))}` : new Date().toISOString(),
    usd: Number(el('or-usd').value || 0),
    idr: Number(el('or-idr').value || 0),
    receiptNo: el('or-receipt').value.trim() || '-',
    card: el('or-card').value.trim() || 'Manual',
    note: el('or-note').value.trim() || 'OpenRouter Credits',
  };
  try {
    const res = await fetch('/api/mayar-balance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(payload),
    });
    if (res.status === 401) { window.location.replace('/dar/mayar'); return; }
    const out = await res.json();
    if (!res.ok) throw new Error(out.error || 'Gagal menyimpan');
    closeOrModal();
    toast(`Top-up OpenRouter tersimpan: <strong>${fmtRp(out.idr)}</strong>`);
    loadOverview(true);
  } catch (err) {
    toast(`Gagal menyimpan: ${escapeHtml(err.message)}`, 'info');
  }
});
function openWiseModal() {
  el('wise-date').value = String(state.data?.todayWib || new Date().toISOString().slice(0, 10));
  el('wise-amount').value = '';
  el('wise-from').value = '';
  el('wise-modal-backdrop').classList.remove('hidden');
  el('wise-modal').classList.remove('hidden');
}
function closeWiseModal() {
  el('wise-modal-backdrop')?.classList.add('hidden');
  el('wise-modal')?.classList.add('hidden');
}
// ?. : a cached older page has no Wise form, and a missing element must not stop the whole page.
el('btn-wise-add')?.addEventListener('click', openWiseModal);
el('mr-month')?.addEventListener('change', renderMonthReport);
el('mr-ai-btn')?.addEventListener('click', generateMonthAdvice);
el('mr-print')?.addEventListener('click', printMonthReport);
el('wise-modal-close')?.addEventListener('click', closeWiseModal);
el('wise-cancel')?.addEventListener('click', closeWiseModal);
el('wise-modal-backdrop')?.addEventListener('click', closeWiseModal);
el('wise-form')?.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const payload = { kind: 'wise', date: el('wise-date').value, amount: Number(el('wise-amount').value || 0), from: el('wise-from').value.trim() };
  try {
    const res = await fetch('/api/mayar-balance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(payload),
    });
    if (res.status === 401) { window.location.replace('/dar/mayar'); return; }
    const out = await res.json();
    if (!res.ok) throw new Error(out.error || 'Gagal menyimpan');
    closeWiseModal();
    toast(`Pemasukan Wise tersimpan: <strong>${fmtRp(out.entry.amount)}</strong>`);
    loadOverview(true);
  } catch (err) {
    toast(`Gagal menyimpan: ${escapeHtml(err.message)}`, 'info');
  }
});

document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') {
    closeDrawer();
    closeOrModal();
    closeWiseModal();
  }
});

setInterval(() => {
  if (state.loading) return;
  state.countdown -= 1;
  if (state.countdown <= 0) {
    loadOverview(false);
    state.countdown = REFRESH_INTERVAL_SEC;
  }
  el('countdown').textContent = `${state.countdown}d`;
}, 1000);

let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (state.data) renderChart(state.data);
  }, 150);
});

loadOverview(false);
