// OpenRouter top-ups recorded on the server, so a top-up is logged even when /dar isn't open.
// The account's total purchased credit only goes up when credit is bought: a rise since the last
// total seen (bankAccountDetails.openrouter.seenCredits) is logged as spending from the account
// the last OpenRouter top-up came from (Mandiri by default) at Rp 20.500 per dollar ($10 = Rp 205.000), the rate
// the bank has charged so far. The entry says "otomatis" so the user can fix the bank or amount.
const { redisCommand } = require("./_session");

const STATE_KEY = "dar-invoices:billing-state";
const IDR_PER_USD = 20500;
const DEFAULT_BANK = "mandiri";
const AUTO_SOURCE = "openrouter-auto";

const round2 = (n) => Math.round(n * 100) / 100;

// The owner's day (Cairo), the same day the dashboard puts on entries made there.
function todayCairo() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" });
}

async function fetchTotalCredits(timeoutMs = 6000) {
  const key = process.env.OPENROUTER_MANAGEMENT_KEY;
  if (!key) return null;
  const r = await fetch("https://openrouter.ai/api/v1/credits", {
    headers: { Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) return null;
  const body = await r.json().catch(() => ({}));
  const total = body && body.data && body.data.total_credits;
  return typeof total === "number" && Number.isFinite(total) ? total : null;
}

function seenCredits(state) {
  const d = state && state.bankAccountDetails && state.bankAccountDetails.openrouter;
  return Number(d && d.seenCredits) || 0;
}

function withSeen(state, total) {
  const details = state.bankAccountDetails && typeof state.bankAccountDetails === "object" ? state.bankAccountDetails : {};
  return { ...state, bankAccountDetails: { ...details, openrouter: { ...(details.openrouter || {}), seenCredits: round2(total) } } };
}

// The account the latest OpenRouter top-up was paid from.
function lastTopUpBank(state) {
  const logs = state.expenseLogs && typeof state.expenseLogs === "object" ? state.expenseLogs : {};
  let best = null;
  for (const list of Object.values(logs)) {
    for (const l of Array.isArray(list) ? list : []) {
      if (!l || !l.bankKey || !/openrouter/i.test(String(l.note || ""))) continue;
      if (!best || (Number(l.createdAt) || 0) > (Number(best.createdAt) || 0)) best = l;
    }
  }
  return best ? best.bankKey : DEFAULT_BANK;
}

// Pure: returns { state, log } where log is the new entry (or null) and state is unchanged when
// nothing needs saving (same object).
function applyTopUp(state, total, today = todayCairo()) {
  state = state && typeof state === "object" ? state : {};
  const seen = seenCredits(state);
  if (!seen || total < seen) return { state: withSeen(state, total), log: null };
  const usd = round2(total - seen);
  if (usd < 0.5) return { state, log: null };

  const month = today.slice(0, 7);
  const amount = Math.round(usd * IDR_PER_USD);
  const bankKey = lastTopUpBank(state);
  const id = `log-or-auto-${Math.round(total * 100)}`;
  const allLogs = state.expenseLogs && typeof state.expenseLogs === "object" && !Array.isArray(state.expenseLogs) ? state.expenseLogs : {};
  const monthLogs = Array.isArray(allLogs[month]) ? allLogs[month] : [];
  if (monthLogs.some((l) => l && l.id === id)) return { state: withSeen(state, total), log: null };

  const plans = state.expensePlans && typeof state.expensePlans === "object" && !Array.isArray(state.expensePlans) ? state.expensePlans : {};
  const monthPlan = Array.isArray(plans[month]) ? plans[month] : [];
  const pos = monthPlan.find((p) => p && /openrouter|kredit ai|\bai\b/i.test(String(p.name || "")));
  const balances = state.bankBalances && typeof state.bankBalances === "object" ? state.bankBalances : null;
  const updatedAt = typeof state.bankBalancesUpdatedAt === "string" ? state.bankBalancesUpdatedAt : "";
  const cut = balances && !(updatedAt && today < updatedAt) ? amount : 0;
  const log = {
    id, date: today, amount, posId: pos ? pos.id : "",
    note: `Top up OpenRouter $${usd.toFixed(2)} (otomatis)`, merchant: "OpenRouter",
    source: AUTO_SOURCE, bankKey, bankCut: cut, by: "", createdAt: Date.now(),
  };

  let next = { ...state, expenseLogs: { ...allLogs, [month]: monthLogs.concat(log) } };
  if (cut) next.bankBalances = { ...balances, [bankKey]: (Number(balances[bankKey]) || 0) - amount };
  if (pos) {
    next.expensePlans = {
      ...plans,
      [month]: monthPlan.map((p) => {
        if (p !== pos) return p;
        const actual = (Number(p.actual) || 0) + amount;
        return { ...p, actual, done: p.done || (Number(p.planned) > 0 && actual >= Number(p.planned)), updatedAt: Date.now() };
      }),
    };
  }
  next = withSeen(next, total);
  return { state: next, log };
}

// Reads the saved state, records a new top-up if there is one, and saves. Returns the new log
// (or null). `total` can be passed when the caller already fetched it.
async function syncOpenRouterTopUp(total) {
  if (typeof total !== "number") total = await fetchTotalCredits();
  if (typeof total !== "number") return null;
  const saved = await redisCommand(["GET", STATE_KEY]);
  if (!saved) return null;
  const state = JSON.parse(saved);
  const { state: next, log } = applyTopUp(state, total);
  if (next !== state) await redisCommand(["SET", STATE_KEY, JSON.stringify(next)]);
  return log;
}

// A dashboard tab opened before the server logged a top-up still holds the older state. When it
// saves, keep the server's automatic entries (and their bank cut) instead of dropping them. A tab
// that has seen the newer credit total is up to date, so its edits (also deleting one) stand.
function keepAutoTopUps(previous, incoming) {
  if (!previous || !incoming || typeof incoming !== "object") return incoming;
  if (!incoming.expenseLogs || seenCredits(incoming) >= seenCredits(previous)) return incoming;
  const prevLogs = previous.expenseLogs && typeof previous.expenseLogs === "object" ? previous.expenseLogs : {};
  const logs = { ...incoming.expenseLogs };
  const balances = incoming.bankBalances && typeof incoming.bankBalances === "object" ? { ...incoming.bankBalances } : null;
  const updatedAt = typeof incoming.bankBalancesUpdatedAt === "string" ? incoming.bankBalancesUpdatedAt : "";
  let carried = false;
  for (const [month, list] of Object.entries(prevLogs)) {
    for (const l of Array.isArray(list) ? list : []) {
      if (!l || l.source !== AUTO_SOURCE) continue;
      const mine = Array.isArray(logs[month]) ? logs[month] : [];
      if (mine.some((x) => x && x.id === l.id)) continue;
      logs[month] = mine.concat(l);
      if (balances && l.bankCut > 0 && !(updatedAt && l.date < updatedAt)) {
        balances[l.bankKey] = (Number(balances[l.bankKey]) || 0) - l.bankCut;
      }
      carried = true;
    }
  }
  const details = incoming.bankAccountDetails || previous.bankAccountDetails || {};
  const out = { ...incoming, bankAccountDetails: { ...details, openrouter: { ...(details.openrouter || {}), seenCredits: seenCredits(previous) } } };
  if (carried) {
    out.expenseLogs = logs;
    if (balances) out.bankBalances = balances;
  }
  return out;
}

// Daily OpenRouter usage (credit actually spent per day, the whole account), kept in Redis so the
// history outlives OpenRouter's 30-day activity window. Days are OpenRouter's finished UTC days.
// It's a report only: the money left the bank at the top-up, which is what /dar counts as spending.
const USAGE_KEY = "dar-invoices:openrouter-usage";
const USAGE_MAX_AGE_MS = 30 * 60 * 1000;

async function syncOpenRouterUsage({ force = false } = {}) {
  let saved = null;
  try {
    const raw = await redisCommand(["GET", USAGE_KEY]);
    saved = raw ? (typeof raw === "string" ? JSON.parse(raw) : raw) : null;
  } catch (e) {
    console.error("openrouter usage read failed:", e.message);
  }
  const store = saved && saved.days && typeof saved.days === "object" ? saved : { fetchedAt: 0, days: {} };
  const key = process.env.OPENROUTER_MANAGEMENT_KEY;
  if (!key || (!force && Date.now() - (Number(store.fetchedAt) || 0) < USAGE_MAX_AGE_MS)) return store;
  try {
    const r = await fetch("https://openrouter.ai/api/v1/activity", {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(6000),
    });
    if (!r.ok) return store;
    const body = await r.json().catch(() => ({}));
    const rows = Array.isArray(body && body.data) ? body.data : [];
    const fresh = {};
    for (const row of rows) {
      const date = String(row.date || row.day || "").slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      const usd = Number(row.usage ?? row.cost) || 0;
      const d = (fresh[date] = fresh[date] || { usd: 0, requests: 0, models: {} });
      d.usd += usd;
      d.requests += Number(row.requests) || 0;
      const model = String(row.model || row.model_permaslug || "lainnya");
      d.models[model] = (d.models[model] || 0) + usd;
    }
    for (const [date, d] of Object.entries(fresh)) {
      const top = Object.entries(d.models).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([model, usd]) => ({ model, usd: Math.round(usd * 10000) / 10000 }));
      store.days[date] = { usd: Math.round(d.usd * 10000) / 10000, requests: d.requests, top };
    }
    // Today's usage so far (the activity list only has finished UTC days): the sum of every API
    // key's usage_daily, which OpenRouter counts for the current UTC day.
    try {
      const kr = await fetch("https://openrouter.ai/api/v1/keys", {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(5000),
      });
      const kb = kr.ok ? await kr.json().catch(() => ({})) : {};
      const keys = Array.isArray(kb && kb.data) ? kb.data : [];
      if (keys.some((k) => k && typeof k.usage_daily === "number")) {
        const usd = keys.reduce((s, k) => s + (Number(k && k.usage_daily) || 0), 0);
        store.today = { date: new Date().toISOString().slice(0, 10), usd: Math.round(usd * 10000) / 10000, at: Date.now() };
      }
    } catch (e) {
      console.error("openrouter keys read failed:", e.message);
    }
    store.fetchedAt = Date.now();
    await redisCommand(["SET", USAGE_KEY, JSON.stringify(store)]);
  } catch (e) {
    console.error("openrouter usage sync failed:", e.message);
  }
  return store;
}

module.exports = { syncOpenRouterUsage, fetchTotalCredits, applyTopUp, syncOpenRouterTopUp, keepAutoTopUps, AUTO_SOURCE, IDR_PER_USD };
