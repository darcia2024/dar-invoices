// Protected Mayar Revenue + OpenRouter Expense dashboard API for /dar/mayar ONLY.
// Requires valid `dar_admin` session cookie (same PIN auth as /dar).
// Reads MAYAR_API_KEY from Vercel env; stores OpenRouter expenses in Upstash Redis.
// Zero financial secrets or personal receipts are committed to the repo.
const { hasValidSession, requestWorkspace, redisCommand } = require("./_session");
const { syncOpenRouterUsage, IDR_PER_USD } = require("./_openrouter-topup");
const { applyWiseIncome } = require("./_wise-income");

const OPENROUTER_REDIS_KEY = "dar-invoices:openrouter-expenses";
// The last overview that loaded. api.mayar.id is sometimes slow for minutes; then the page shows
// this copy (marked stale) instead of an empty screen.
const LAST_OVERVIEW_KEY = "dar-invoices:mayar-overview-last";
const OVERVIEW_TTL_MS = 20 * 1000;
const DETAIL_CONCURRENCY = 6;

const detailCache = new Map();
let overviewCache = { ts: 0, payload: null };

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function calcFee(rawFee) {
  if (Array.isArray(rawFee)) {
    return rawFee.reduce((sum, entry) => sum + num(entry && (entry.debit ?? entry.amount), 0), 0);
  }
  return num(rawFee, 0);
}

// Calendar day in Cairo time (where the owner lives), Egypt's daylight saving included. The
// field names still say "Wib" from when days were counted in Jakarta time.
const DAY_FORMAT = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" });
function toWibDateKey(ms) {
  return DAY_FORMAT.format(new Date(num(ms, Date.now())));
}

function parseExtraData(raw) {
  if (!raw) return null;
  if (typeof raw === "object") return raw;
  try { return JSON.parse(raw); } catch { return null; }
}

async function mayarFetch(endpoint, key, timeoutMs = 12000) {
  const res = await fetch(`https://api.mayar.id${endpoint}`, {
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    const err = new Error(`Mayar API ${res.status} (${endpoint}): ${text.slice(0, 160)}`);
    err.statusCode = res.status;
    throw err;
  }
  return res.json();
}

// One more try after a timeout or a 5xx, within the given total time.
async function mayarFetchRetry(endpoint, key, firstMs, secondMs) {
  try {
    return await mayarFetch(endpoint, key, firstMs);
  } catch (e) {
    const transient = !e.statusCode || e.statusCode >= 500;
    if (!transient) throw e;
    return mayarFetch(endpoint, key, secondMs);
  }
}

async function readLastOverview() {
  try {
    const raw = await redisCommand(["GET", LAST_OVERVIEW_KEY]);
    if (!raw) return null;
    return typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch (e) {
    console.error("mayar last overview read failed:", e.message);
    return null;
  }
}

async function saveLastOverview(payload) {
  try {
    await redisCommand(["SET", LAST_OVERVIEW_KEY, JSON.stringify(payload)]);
  } catch (e) {
    console.error("mayar last overview save failed:", e.message);
  }
}

// The saved copy, with today's OpenRouter records (they live in Redis, not at Mayar).
async function staleOverview(reason) {
  const last = await readLastOverview();
  if (!last) return null;
  return { ...last, stale: true, staleReason: reason, servedAt: new Date().toISOString() };
}

async function fetchAllPages(baseEndpoint, key, maxPages = 8) {
  const items = [];
  const seenIds = new Set();
  let startingAfter = null;
  let total = null;
  let hasMore = true;

  for (let page = 0; page < maxPages && hasMore; page++) {
    const sep = baseEndpoint.includes("?") ? "&" : "?";
    const url = `${baseEndpoint}${sep}limit=50${startingAfter ? `&startingAfter=${encodeURIComponent(startingAfter)}` : ""}`;
    const json = await mayarFetch(url, key);
    if (typeof json.total === "number") total = json.total;
    const batch = Array.isArray(json.data) ? json.data : [];
    let added = 0;
    for (const row of batch) {
      const k = row.id || row.paymentLinkTransactionId || row.transactionId;
      if (k && seenIds.has(k)) continue;
      if (k) seenIds.add(k);
      items.push(row);
      added++;
    }
    hasMore = Boolean(json.hasMore) && Boolean(json.nextStartingAfter) && batch.length > 0 && added > 0;
    startingAfter = json.nextStartingAfter || null;
  }

  return { items, total };
}

async function enrichRecentDetails(paidItems, key, limitCount = 12) {
  const targets = paidItems
    .slice(0, limitCount)
    .map((tx) => tx.paymentLinkTransactionId || tx.transactionId)
    .filter((id) => id && !detailCache.has(id));

  for (let i = 0; i < targets.length; i += DETAIL_CONCURRENCY) {
    const chunk = targets.slice(i, i + DETAIL_CONCURRENCY);
    await Promise.allSettled(
      chunk.map(async (id) => {
        try {
          const json = await mayarFetch(`/hl/v2/transactions/${encodeURIComponent(id)}`, key, 3500);
          const d = json && json.data;
          if (!d) return;
          const extra = parseExtraData(d.extraData);
          detailCache.set(id, {
            invoiceCode: d.invoiceCode || null,
            plan: (extra && extra.plan) || null,
            checkoutId: (extra && extra.checkoutId) || null,
            orderCreatedAt: num(d.createdAt, 0) || null,
            updatedAt: num(d.updatedAt, 0) || null,
            paymentMethod: d.paymentMethod || null,
            paymentLink: d.paymentLink || null,
            extraData: extra,
          });
        } catch {
          // Keep list row usable if detail call rate-limits or fails.
        }
      })
    );
  }
}

async function readOpenRouterStore() {
  try {
    const raw = await redisCommand(["GET", OPENROUTER_REDIS_KEY]);
    if (!raw) return { syncedAt: null, source: "redis", items: [] };
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    const items = Array.isArray(parsed && parsed.items) ? parsed.items : [];
    items.sort((a, b) => num(b.ts, 0) - num(a.ts, 0));
    return { syncedAt: parsed.syncedAt || null, source: "redis", items };
  } catch (e) {
    console.error("openrouter redis read failed:", e.message);
    return { syncedAt: null, source: "unavailable", items: [] };
  }
}

// OpenRouter top-ups recorded as spending in /dar (expense logs whose note names OpenRouter), so
// both pages count the same money. They are edited or deleted in /dar, not here.
const DAR_STATE_KEY = "dar-invoices:billing-state";
const BANK_LABELS = { mandiri: "Mandiri", jago: "Jago", blu: "blu", dana: "DANA", gopay: "GoPay", line: "LINE Bank", mayar: "Mayar", tunai: "Tunai" };
async function readDarOpenRouterTopUps() {
  try {
    const raw = await redisCommand(["GET", DAR_STATE_KEY]);
    if (!raw) return [];
    const state = typeof raw === "string" ? JSON.parse(raw) : raw;
    const logs = state && state.expenseLogs && typeof state.expenseLogs === "object" ? state.expenseLogs : {};
    const items = [];
    for (const list of Object.values(logs)) {
      for (const log of Array.isArray(list) ? list : []) {
        if (!log || !/openrouter/i.test(String(log.note || ""))) continue;
        const idr = Math.round(num(log.amount, 0));
        const date = /^\d{4}-\d{2}-\d{2}$/.test(String(log.date || "")) ? log.date : null;
        if (idr <= 0 || !date) continue;
        const usdMatch = String(log.note).match(/\$\s?(\d+(?:[.,]\d+)?)/);
        const ts = num(log.createdAt, 0) && toWibDateKey(log.createdAt) === date ? num(log.createdAt, 0) : Date.parse(`${date}T12:00:00+02:00`);
        items.push({
          id: `dar-${log.id}`,
          receiptNo: "-",
          ts,
          dateWib: date,
          usd: usdMatch ? Number(usdMatch[1].replace(",", ".")) : 0,
          idr,
          idrExact: true,
          card: BANK_LABELS[log.bankKey] || log.bankKey || "-",
          source: "dar",
          note: String(log.note).slice(0, 100),
        });
      }
    }
    return items;
  } catch (e) {
    console.error("dar openrouter read failed:", e.message);
    return [];
  }
}

// Money received through Wise (Talqeeh buyers abroad, paid to GoPay): /dar income entries made by
// hand ("Wise ..." in the note) or added here. They count as income on this page next to Mayar.
async function readDarWiseIncome() {
  try {
    const raw = await redisCommand(["GET", DAR_STATE_KEY]);
    if (!raw) return [];
    const state = typeof raw === "string" ? JSON.parse(raw) : raw;
    const logs = state && state.incomeLogs && typeof state.incomeLogs === "object" ? state.incomeLogs : {};
    const items = [];
    for (const list of Object.values(logs)) {
      for (const x of Array.isArray(list) ? list : []) {
        if (!x || !(x.source === "wise" || /\bwise\b/i.test(String(x.note || "")))) continue;
        const amount = Math.round(num(x.amount, 0));
        const date = /^\d{4}-\d{2}-\d{2}$/.test(String(x.date || "")) ? x.date : null;
        if (amount <= 0 || !date) continue;
        items.push({ id: String(x.id), date, amount, note: String(x.note || "Wise").slice(0, 100), bank: BANK_LABELS[x.bankKey] || x.bankKey || "-" });
      }
    }
    return items.sort((a, b) => b.date.localeCompare(a.date));
  } catch (e) {
    console.error("dar wise read failed:", e.message);
    return [];
  }
}

async function saveOpenRouterStore(store) {
  await redisCommand(["SET", OPENROUTER_REDIS_KEY, JSON.stringify(store)]);
}

function normalizePaidTx(tx) {
  const detailId = tx.paymentLinkTransactionId || tx.transactionId || tx.id;
  const cached = detailCache.get(detailId) || {};
  const amount = Math.round(num(tx.amount, 0));
  const fee = Math.round(calcFee(tx.fee));
  const credit = Math.round(num(tx.credit, amount));
  const net = credit - fee;
  const rawStatus = String(tx.status || "paid").toLowerCase();

  return {
    id: tx.id,
    detailId,
    status: "paid",
    rawStatus,
    settled: rawStatus === "settled",
    createdAt: num(tx.createdAt, 0),
    orderCreatedAt: num(cached.orderCreatedAt, 0) || null,
    updatedAt: num(cached.updatedAt, num(tx.createdAt, 0)),
    dateWib: toWibDateKey(tx.createdAt || Date.now()),
    amount,
    fee,
    net,
    paymentMethod: String(cached.paymentMethod || tx.paymentMethod || "-").toUpperCase(),
    invoiceCode: cached.invoiceCode || "-",
    plan: cached.plan || null,
    email: (tx.customer && tx.customer.email) || "-",
    customerName: (tx.customer && tx.customer.name) || "-",
    linkName: (tx.paymentLink && tx.paymentLink.name) || "-",
    paymentUrl: null,
  };
}

function normalizeUnpaidTx(tx) {
  return {
    id: tx.id,
    detailId: tx.id,
    status: "unpaid",
    rawStatus: tx.status || "active",
    createdAt: num(tx.createdAt, 0),
    orderCreatedAt: null,
    updatedAt: num(tx.createdAt, 0),
    dateWib: toWibDateKey(tx.createdAt || Date.now()),
    amount: Math.round(num(tx.amount, 0)),
    fee: 0,
    net: 0,
    paymentMethod: "-",
    invoiceCode: "-",
    plan: null,
    email: (tx.customer && tx.customer.email) || "-",
    customerName: (tx.customer && tx.customer.name) || "-",
    linkName: (tx.paymentLink && tx.paymentLink.name) || "-",
    paymentUrl: tx.paymentUrl || null,
  };
}

async function buildOverview(key, force = false) {
  const now = Date.now();
  if (!force && overviewCache.payload && now - overviewCache.ts < OVERVIEW_TTL_MS) {
    return overviewCache.payload;
  }

  // Fast single-wave parallel fetch (~2-4s total) using limit=25 for transactions so Vercel never times out.
  // Older history pages are fetched progressively by the frontend via ?txPage=<cursor>.
  const [balSettled, dailySettled, paidSettled, unpaidSettled, orStore, darTopUps, usageStore, wiseItems] = await Promise.all([
    mayarFetchRetry("/hl/v2/balances", key, 8000, 8000).then((v) => ({ ok: true, v }), (e) => ({ ok: false, e })),
    mayarFetch("/hl/v2/transactions/daily", key, 8000).then((v) => ({ ok: true, v }), (e) => ({ ok: false, e })),
    mayarFetch("/hl/v2/transactions?limit=25", key, 15000).then((v) => ({ ok: true, v }), (e) => ({ ok: false, e })),
    mayarFetch("/hl/v2/transactions/unpaid?limit=30", key, 8000).then((v) => ({ ok: true, v }), (e) => ({ ok: false, e })),
    readOpenRouterStore(),
    readDarOpenRouterTopUps(),
    syncOpenRouterUsage({ force }).catch(() => ({ days: {} })),
    readDarWiseIncome(),
  ]);
  if (darTopUps.length) {
    orStore.items = [...orStore.items, ...darTopUps].sort((a, b) => num(b.ts, 0) - num(a.ts, 0));
  }

  if (!balSettled.ok && !paidSettled.ok) {
    const err = balSettled.e || paidSettled.e;
    if (overviewCache.payload) return { ...overviewCache.payload, rateLimited: true, stale: true, staleReason: err.message };
    const saved = await staleOverview(err.message);
    if (saved) return saved;
    throw err;
  }
  // Only one side came back: fill the other from the saved copy rather than showing zeros.
  const last = !balSettled.ok || !paidSettled.ok ? await readLastOverview() : null;

  const balancesRes = balSettled.ok ? balSettled.v : { data: {} };
  if (!paidSettled.ok && last) {
    // Transactions timed out: keep the saved list and totals, with the balance that did arrive.
    const b = Array.isArray(balancesRes.data) ? balancesRes.data[0] || {} : balancesRes.data || {};
    return {
      ...last,
      wise: { items: wiseItems },
      balance: {
        active: Math.round(num(b.balanceActive, 0)),
        pending: Math.round(num(b.balancePending, 0)),
        total: Math.round(num(b.balance, num(b.balanceActive, 0) + num(b.balancePending, 0))),
      },
      stale: true,
      staleReason: paidSettled.e.message,
      servedAt: new Date(now).toISOString(),
    };
  }
  const dailyRes = dailySettled.ok ? dailySettled.v : { data: {} };
  const paidPage = paidSettled.ok ? paidSettled.v : { data: [], hasMore: false, nextStartingAfter: null, total: 0 };
  const unpaidPage = unpaidSettled.ok ? unpaidSettled.v : { data: [] };

  const rawPaid = (Array.isArray(paidPage.data) ? paidPage.data : []).filter((t) => {
    const st = String(t.status || "").toLowerCase();
    return st === "paid" || st === "settled";
  });
  rawPaid.sort((a, b) => num(b.createdAt, 0) - num(a.createdAt, 0));

  const paid = rawPaid.map(normalizePaidTx);
  const unpaid = (Array.isArray(unpaidPage.data) ? unpaidPage.data : [])
    .map(normalizeUnpaidTx)
    .sort((a, b) => b.createdAt - a.createdAt);

  const todayWib = toWibDateKey(now);
  const todayPaid = paid.filter((t) => t.dateWib === todayWib);
  const todayGross = todayPaid.reduce((s, t) => s + t.amount, 0);
  const todayFee = todayPaid.reduce((s, t) => s + t.fee, 0);
  const todayNet = todayPaid.reduce((s, t) => s + t.net, 0);

  const allGross = paid.reduce((s, t) => s + t.amount, 0);
  const allFee = paid.reduce((s, t) => s + t.fee, 0);
  const allNet = paid.reduce((s, t) => s + t.net, 0);
  const unpaidPotential = unpaid.reduce((s, t) => s + t.amount, 0);

  const dailyMap = new Map();
  for (const t of paid) {
    const cur = dailyMap.get(t.dateWib) || { date: t.dateWib, gross: 0, net: 0, fee: 0, count: 0, openrouterIdr: 0, openrouterUsd: 0 };
    cur.gross += t.amount;
    cur.net += t.net;
    cur.fee += t.fee;
    cur.count += 1;
    dailyMap.set(t.dateWib, cur);
  }

  const orItems = orStore.items;
  const monthKey = todayWib.slice(0, 7);
  let orTotalIdr = 0;
  let orTotalUsd = 0;
  let orMonthIdr = 0;
  let orMonthUsd = 0;
  let orMonthCount = 0;
  let orTodayIdr = 0;
  let orTodayUsd = 0;

  for (const item of orItems) {
    const idr = Math.round(num(item.idr, 0));
    const usd = num(item.usd, 0);
    const dKey = item.dateWib || toWibDateKey(item.ts || now);
    orTotalIdr += idr;
    orTotalUsd += usd;
    if (dKey.startsWith(monthKey)) {
      orMonthIdr += idr;
      orMonthUsd += usd;
      orMonthCount += 1;
    }
    if (dKey === todayWib) {
      orTodayIdr += idr;
      orTodayUsd += usd;
    }
    const cur = dailyMap.get(dKey) || { date: dKey, gross: 0, net: 0, fee: 0, count: 0, openrouterIdr: 0, openrouterUsd: 0 };
    cur.openrouterIdr += idr;
    cur.openrouterUsd += usd;
    dailyMap.set(dKey, cur);
  }

  // Credit used per day (OpenRouter's days), in rupiah at what the bank charges per dollar.
  const usageDays = Object.entries((usageStore && usageStore.days) || {})
    .map(([date, d]) => ({ date, usd: num(d.usd, 0), idr: Math.round(num(d.usd, 0) * IDR_PER_USD), requests: num(d.requests, 0), top: Array.isArray(d.top) ? d.top : [] }))
    .sort((a, b) => b.date.localeCompare(a.date));
  let usageMonthUsd = 0;
  for (const u of usageDays) {
    if (u.date.startsWith(monthKey)) usageMonthUsd += u.usd;
    const cur = dailyMap.get(u.date) || { date: u.date, gross: 0, net: 0, fee: 0, count: 0, openrouterIdr: 0, openrouterUsd: 0 };
    cur.usageIdr = u.idr;
    cur.usageUsd = u.usd;
    dailyMap.set(u.date, cur);
  }

  const dailySeries = Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date));

  const planMap = new Map();
  for (const t of paid) {
    const k = t.plan || "lainnya";
    const cur = planMap.get(k) || { plan: k, count: 0, gross: 0, net: 0 };
    cur.count += 1;
    cur.gross += t.amount;
    cur.net += t.net;
    planMap.set(k, cur);
  }
  const byPlan = Array.from(planMap.values()).sort((a, b) => b.gross - a.gross);

  const bd = Array.isArray(balancesRes && balancesRes.data) ? balancesRes.data[0] || {} : (balancesRes && balancesRes.data) || {};
  const payload = {
    fetchedAt: new Date(now).toISOString(),
    environment: "production",
    todayWib,
    balance: {
      active: Math.round(num(bd.balanceActive, 0)),
      pending: Math.round(num(bd.balancePending, 0)),
      total: Math.round(num(bd.balance, num(bd.balanceActive, 0) + num(bd.balancePending, 0))),
    },
    dailyApi: {
      date: (dailyRes && dailyRes.data && dailyRes.data.date) || todayWib,
      tpvCount: Math.round(num(dailyRes && dailyRes.data && dailyRes.data.tpvCount, todayGross)),
      trxCount: Math.round(num(dailyRes && dailyRes.data && dailyRes.data.trxCount, todayPaid.length)),
    },
    summary: {
      todayGross,
      todayFee,
      todayNet,
      todayCount: todayPaid.length,
      allGross,
      allFee,
      allNet,
      allPaidCount: paid.length,
      totalRecordsFromApi: typeof paidPage.total === "number" ? paidPage.total : paid.length,
      unpaidCount: unpaid.length,
      unpaidPotential,
      profitAllNet: allNet - orTotalIdr,
    },
    pagination: {
      hasMorePaid: !paidSettled.ok || (Boolean(paidPage.hasMore) && Boolean(paidPage.nextStartingAfter)),
      nextPaidCursor: !paidSettled.ok ? "__FIRST__" : (paidPage.nextStartingAfter || null),
    },
    openrouter: {
      syncedAt: orStore.syncedAt,
      source: orStore.source,
      count: orItems.length,
      exactCount: orItems.filter((i) => i.idrExact).length,
      totalIdr: orTotalIdr,
      totalUsd: Number(orTotalUsd.toFixed(2)),
      monthKey,
      monthCount: orMonthCount,
      monthIdr: orMonthIdr,
      monthUsd: Number(orMonthUsd.toFixed(2)),
      todayIdr: orTodayIdr,
      todayUsd: Number(orTodayUsd.toFixed(2)),
      items: orItems,
    },
    openrouterUsage: {
      fetchedAt: usageStore && usageStore.fetchedAt ? new Date(usageStore.fetchedAt).toISOString() : null,
      idrPerUsd: IDR_PER_USD,
      monthKey,
      monthUsd: Number(usageMonthUsd.toFixed(2)),
      monthIdr: Math.round(usageMonthUsd * IDR_PER_USD),
      days: usageDays,
      // Today's UTC day so far, until it shows up as a finished day.
      today: usageStore && usageStore.today && !usageDays.some((u) => u.date === usageStore.today.date)
        ? { ...usageStore.today, idr: Math.round(num(usageStore.today.usd, 0) * IDR_PER_USD) }
        : null,
    },
    // The page adds these to the income totals and the chart (recomputeAggregates in app.js).
    wise: { items: wiseItems },
    dailySeries,
    byPlan,
    transactions: [...paid, ...unpaid].sort((a, b) => b.createdAt - a.createdAt),
  };

  if (!balSettled.ok && last && last.balance) {
    // Balance timed out but the transactions came: show the saved balance, marked stale.
    payload.balance = last.balance;
    payload.stale = true;
    payload.staleReason = balSettled.e.message;
    payload.staleBalanceAt = last.fetchedAt;
    return payload;
  }

  overviewCache = { ts: now, payload };
  if (balSettled.ok && paidSettled.ok) await saveLastOverview(payload);
  return payload;
}

function readBody(req) {
  if (req.body && typeof req.body === "object") return Promise.resolve(req.body);
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
      if (raw.length > 500000) reject(new Error("Body terlalu besar"));
    });
    req.on("end", () => {
      try { resolve(JSON.parse(raw || "{}")); } catch { reject(new Error("JSON tidak valid")); }
    });
    req.on("error", reject);
  });
}

function sanitizeOrEntry(raw) {
  const idr = Math.round(num(raw && raw.idr, 0));
  if (idr <= 0) return null;
  const ts = raw.ts ? num(raw.ts, 0) : (raw.date ? Date.parse(raw.date) : Date.now());
  if (!Number.isFinite(ts) || ts <= 0) return null;
  const usd = num(raw.usd, 0);
  const id = String(raw.id || `manual-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`).slice(0, 80);
  return {
    id,
    receiptNo: String(raw.receiptNo || "-").trim().slice(0, 40) || "-",
    ts,
    dateWib: raw.dateWib || toWibDateKey(ts),
    usd: usd > 0 ? Number(usd.toFixed(2)) : 0,
    idr,
    idrExact: raw.idrExact !== false,
    card: String(raw.card || "Manual").trim().slice(0, 40) || "Manual",
    source: String(raw.source || "manual").trim().slice(0, 24) || "manual",
    note: String(raw.note || "OpenRouter Credits").trim().slice(0, 100) || "OpenRouter Credits",
  };
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  let wsSlug = null;
  try { wsSlug = requestWorkspace(req); } catch { wsSlug = "?"; }
  if (wsSlug) return res.status(404).json({ error: "Not found" });
  if (!hasValidSession(req, null)) return res.status(401).json({ error: "Unauthorized" });

  const key = process.env.MAYAR_API_KEY;
  if (!key) return res.status(503).json({ error: "MAYAR_API_KEY belum diatur di Vercel.", needsKey: true });

  try {
    if (req.method === "GET") {
      const txId = req.query && req.query.txId ? String(req.query.txId) : "";
      if (txId) {
        if (!/^[a-zA-Z0-9-]{4,80}$/.test(txId)) return res.status(400).json({ error: "ID transaksi tidak valid." });
        const cached = detailCache.get(txId);
        if (cached && cached.invoiceCode) {
          return res.status(200).json({
            id: txId,
            invoiceCode: cached.invoiceCode,
            createdAt: cached.orderCreatedAt,
            updatedAt: cached.updatedAt,
            paymentMethod: cached.paymentMethod,
            extraData: cached.extraData,
            paymentLink: cached.paymentLink || null,
            fromCache: true,
          });
        }
        const json = await mayarFetch(`/hl/v2/transactions/${encodeURIComponent(txId)}`, key);
        return res.status(200).json((json && json.data) || {});
      }

      const txPage = req.query && req.query.txPage ? String(req.query.txPage) : "";
      if (txPage) {
        const isFirst = txPage === "__FIRST__";
        if (!isFirst && !/^\d{10,16}$/.test(txPage)) return res.status(400).json({ error: "Cursor tidak valid." });
        const url = isFirst
          ? "/hl/v2/transactions?limit=25"
          : `/hl/v2/transactions?limit=25&startingAfter=${encodeURIComponent(txPage)}`;
        const json = await mayarFetch(url, key, 15000);
        const rows = (Array.isArray(json.data) ? json.data : [])
          .filter((t) => {
            const st = String(t.status || "").toLowerCase();
            return st === "paid" || st === "settled";
          })
          .map(normalizePaidTx);
        return res.status(200).json({
          rows,
          hasMore: Boolean(json.hasMore) && Boolean(json.nextStartingAfter) && rows.length > 0,
          nextCursor: json.nextStartingAfter || null,
        });
      }

      const force = req.query && req.query.force === "1";
      const data = await buildOverview(key, force);
      return res.status(200).json(data);
    }

    if (req.method === "POST") {
      const body = await readBody(req);
      // A Wise payment typed in on this page: saved as /dar income to GoPay (source "wise").
      if (body && body.kind === "wise") {
        const date = String(body.date || "");
        const amount = Math.round(num(body.amount, 0));
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || amount <= 0 || amount > 1e9) return res.status(400).json({ error: "Tanggal dan nominal wajib diisi." });
        const raw = await redisCommand(["GET", DAR_STATE_KEY]);
        if (!raw) return res.status(503).json({ error: "Data /dar belum ada." });
        const st = JSON.parse(raw);
        const id = `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
        const { state: next, added } = applyWiseIncome(st, [{ id, date, amount, currency: "IDR", from: String(body.from || "") }], new Set());
        if (!added.length) return res.status(400).json({ error: "Gagal mencatat." });
        await redisCommand(["SET", DAR_STATE_KEY, JSON.stringify(next)]);
        overviewCache = { ts: 0, payload: null };
        return res.status(201).json({ ok: true, entry: added[0] });
      }
      const store = await readOpenRouterStore();

      // Batch import (for uploading local openrouter-expenses.json directly to Redis)
      if (Array.isArray(body.items)) {
        const byId = new Map(store.items.map((i) => [i.id, i]));
        let added = 0;
        for (const raw of body.items) {
          const clean = sanitizeOrEntry(raw);
          if (!clean) continue;
          if (!byId.has(clean.id)) added++;
          byId.set(clean.id, clean);
        }
        store.items = Array.from(byId.values()).sort((a, b) => num(b.ts, 0) - num(a.ts, 0));
        store.syncedAt = new Date().toISOString();
        await saveOpenRouterStore(store);
        overviewCache = { ts: 0, payload: null };
        return res.status(200).json({ ok: true, added, total: store.items.length });
      }

      const entry = sanitizeOrEntry(body);
      if (!entry) return res.status(400).json({ error: "Nominal IDR wajib lebih dari 0." });
      store.items.unshift(entry);
      store.syncedAt = new Date().toISOString();
      await saveOpenRouterStore(store);
      overviewCache = { ts: 0, payload: null };
      return res.status(201).json(entry);
    }

    if (req.method === "DELETE") {
      const id = req.query && req.query.id ? String(req.query.id) : "";
      if (!id) return res.status(400).json({ error: "ID catatan diperlukan." });
      const store = await readOpenRouterStore();
      const next = store.items.filter((i) => i.id !== id);
      if (next.length === store.items.length) return res.status(404).json({ error: "Catatan tidak ditemukan." });
      store.items = next;
      store.syncedAt = new Date().toISOString();
      await saveOpenRouterStore(store);
      overviewCache = { ts: 0, payload: null };
      return res.status(200).json({ ok: true, id });
    }

    res.setHeader("Allow", "GET, POST, DELETE");
    return res.status(405).json({ error: "Method not allowed" });
  } catch (err) {
    console.error("mayar-dashboard error:", err.message);
    if (err.statusCode === 401 || err.statusCode === 403) {
      return res.status(502).json({ error: "API Key Mayar ditolak oleh api.mayar.id. Cek MAYAR_API_KEY di Vercel." });
    }
    return res.status(err.statusCode === 429 ? 429 : 502).json({ error: err.message || "Gagal memuat data Mayar." });
  }
};
