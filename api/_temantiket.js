// The invoices of temantiket.app, as sent to api/temantiket-invoices.js. Read by the DAR
// dashboard (api/billing-state.js) and the weekly summary (api/cron-reminders.js).
const { redisCommand } = require("./_session");

const FEED_KEY = "dar-invoices:temantiket-invoices";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^tmt-[A-Za-z0-9-]{1,60}$/;

const text = (value, max) => String(value == null ? "" : value).slice(0, max);
const rupiah = (value) => Math.round(Number(value));

// Keeps only the known fields, in the expected shape. A broken row is dropped.
function cleanInvoices(rows) {
  return rows
    .filter((r) => r && ID_RE.test(r.id) && DATE_RE.test(r.date) && rupiah(r.gross) > 0)
    .map((r) => {
      const gross = rupiah(r.gross);
      const item = {
        id: r.id,
        reference: text(r.reference, 80),
        name: text(r.name, 160),
        description: text(r.description, 500),
        date: r.date,
        gross,
        paid: Math.min(gross, Math.max(0, rupiah(r.paid) || 0)),
        payments: (Array.isArray(r.payments) ? r.payments : [])
          .filter((p) => p && DATE_RE.test(p.date) && rupiah(p.amount) > 0)
          .map((p) => ({ month: p.date.slice(0, 7), date: p.date, amount: rupiah(p.amount) })),
        url: /^https?:\/\//.test(r.url) ? text(r.url, 300) : "",
      };
      if (typeof r.profit === "number" && Number.isFinite(r.profit)) item.profit = Math.round(r.profit);
      return item;
    });
}

// The saved list, or null when it cannot be read (the dashboard then keeps what it has).
async function temantiketInvoices() {
  try {
    const saved = await redisCommand(["GET", FEED_KEY]);
    return saved ? JSON.parse(saved).invoices : [];
  } catch (error) {
    return null;
  }
}

// DAR's saved state with these invoices added, for code that only reads the usual fields.
function withTemantiket(state, invoices) {
  if (!invoices || !invoices.length) return state;
  const base = state || {};
  const statusOf = (i) => (i.paid >= i.gross ? "PAID" : i.paid > 0 ? "DP" : "UNPAID");
  return {
    ...base,
    customInvoices: [...(Array.isArray(base.customInvoices) ? base.customInvoices : []), ...invoices],
    paymentStatuses: { ...base.paymentStatuses, ...Object.fromEntries(invoices.map((i) => [i.id, statusOf(i)])) },
    dpAmounts: { ...base.dpAmounts, ...Object.fromEntries(invoices.map((i) => [i.id, i.paid])) },
  };
}

module.exports = { withTemantiket, FEED_KEY, cleanInvoices, temantiketInvoices };
