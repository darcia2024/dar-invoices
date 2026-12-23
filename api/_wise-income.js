// Money received through Wise, recorded as /dar income (not Mayar). Buyers abroad pay Talqeeh via
// Wise to the owner's GoPay; Wise emails "<name> has sent you 150,000 IDR." to the owner's Gmail,
// often a day later. A Google Apps Script in that Gmail (wise-gmail-script.gs) sends each such email
// here; every email is recorded once (its Gmail message id), even if it is sent again or its entry
// was deleted on the dashboard.
const { redisCommand } = require("./_session");

const STATE_KEY = "dar-invoices:billing-state";
const SEEN_KEY = "dar-invoices:wise-seen";
const SOURCE = "wise";
const BANK = "gopay";

// Pure. items: [{ id, date: "YYYY-MM-DD", amount, currency, from }]. seen: Set of ids already done.
// Returns { state, added: [entries], skipped }. state is the same object when nothing was added.
function applyWiseIncome(state, items, seen) {
  state = state && typeof state === "object" ? state : {};
  const logs = state.incomeLogs && typeof state.incomeLogs === "object" && !Array.isArray(state.incomeLogs) ? { ...state.incomeLogs } : {};
  const balances = state.bankBalances && typeof state.bankBalances === "object" ? { ...state.bankBalances } : null;
  const updatedAt = typeof state.bankBalancesUpdatedAt === "string" ? state.bankBalancesUpdatedAt : "";
  const added = [];
  let skipped = 0;
  for (const it of Array.isArray(items) ? items : []) {
    const id = String((it && it.id) || "").replace(/[^\w-]/g, "").slice(0, 64);
    const date = String((it && it.date) || "");
    const amount = Math.round(Number(it && it.amount));
    const currency = String((it && it.currency) || "IDR").toUpperCase();
    if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !(amount > 0) || amount > 1e9 || currency !== "IDR" || seen.has(id)) { skipped++; continue; }
    const month = date.slice(0, 7);
    const entryId = `inc-wise-${id}`;
    const list = Array.isArray(logs[month]) ? logs[month] : [];
    if (list.some((x) => x && x.id === entryId)) { seen.add(id); skipped++; continue; }
    const from = String((it && it.from) || "").replace(/\s+/g, " ").trim().slice(0, 60);
    const bankAdd = balances && !(updatedAt && date < updatedAt) ? amount : 0;
    const entry = {
      id: entryId, date, amount, note: `Wise${from ? ` dari ${from}` : ""}`.slice(0, 120), bankKey: BANK, bankAdd,
      invoiceId: "", source: SOURCE, by: "Wise", createdAt: Date.now(),
    };
    logs[month] = list.concat(entry);
    if (bankAdd) balances[BANK] = (Number(balances[BANK]) || 0) + amount;
    seen.add(id);
    added.push(entry);
  }
  if (!added.length) return { state, added, skipped };
  const details = state.bankAccountDetails && typeof state.bankAccountDetails === "object" ? state.bankAccountDetails : {};
  const rev = (Number(details.wise && details.wise.rev) || 0) + 1;
  const next = { ...state, incomeLogs: logs, bankAccountDetails: { ...details, wise: { ...(details.wise || {}), rev } } };
  if (balances) next.bankBalances = balances;
  return { state: next, added, skipped };
}

async function recordWiseIncome(items) {
  const rawSeen = await redisCommand(["GET", SEEN_KEY]);
  const seen = new Set(rawSeen ? JSON.parse(rawSeen) : []);
  const saved = await redisCommand(["GET", STATE_KEY]);
  if (!saved) { const e = new Error("Data dashboard belum ada"); e.statusCode = 503; throw e; }
  const state = JSON.parse(saved);
  const { state: next, added, skipped } = applyWiseIncome(state, items, seen);
  if (next !== state) await redisCommand(["SET", STATE_KEY, JSON.stringify(next)]);
  await redisCommand(["SET", SEEN_KEY, JSON.stringify([...seen].slice(-2000))]);
  return { added: added.map((x) => ({ date: x.date, amount: x.amount })), skipped };
}

const wiseRev = (s) => Number(s && s.bankAccountDetails && s.bankAccountDetails.wise && s.bankAccountDetails.wise.rev) || 0;

// A /dar tab opened before the server recorded a Wise payment still holds the older state. When it
// saves, keep the server's Wise entries (and what they added to GoPay). A tab that has seen the
// newest Wise entry is up to date, so its edits (also deleting one) stand. Same idea as keepAutoTopUps.
function keepWiseIncome(previous, incoming) {
  if (!previous || !incoming || typeof incoming !== "object" || !incoming.incomeLogs) return incoming;
  if (wiseRev(incoming) >= wiseRev(previous)) return incoming;
  const logs = { ...incoming.incomeLogs };
  const balances = incoming.bankBalances && typeof incoming.bankBalances === "object" ? { ...incoming.bankBalances } : null;
  const prevLogs = previous.incomeLogs && typeof previous.incomeLogs === "object" ? previous.incomeLogs : {};
  let carried = false;
  for (const [month, list] of Object.entries(prevLogs)) {
    for (const x of Array.isArray(list) ? list : []) {
      if (!x || x.source !== SOURCE) continue;
      const mine = Array.isArray(logs[month]) ? logs[month] : [];
      if (mine.some((y) => y && y.id === x.id)) continue;
      logs[month] = mine.concat(x);
      if (balances && x.bankAdd > 0) balances[x.bankKey] = (Number(balances[x.bankKey]) || 0) + x.bankAdd;
      carried = true;
    }
  }
  const details = incoming.bankAccountDetails || previous.bankAccountDetails || {};
  const out = { ...incoming, bankAccountDetails: { ...details, wise: { ...(details.wise || {}), rev: wiseRev(previous) } } };
  if (carried) {
    out.incomeLogs = logs;
    if (balances) out.bankBalances = balances;
  }
  return out;
}

module.exports = { applyWiseIncome, recordWiseIncome, keepWiseIncome, SOURCE };
