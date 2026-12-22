// Mayar Wallet balance for the owner's own dashboard (/dar) only. Needs MAYAR_API_KEY in the
// Vercel env (Mayar dashboard → Integration → API Key). Read-only: it never moves money.
// Also serves /dar/mayar dashboard actions (?dashboard=1, ?txId=..., POST/DELETE OpenRouter)
// via ./_mayar-dashboard to stay within Vercel Hobby's 12 serverless function limit.
const { hasValidSession, requestWorkspace } = require("./_session");
const handleDashboard = require("./_mayar-dashboard");

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null);

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "POST" || req.method === "DELETE" || (req.method === "GET" && req.query && (req.query.dashboard || req.query.txId || req.query.txPage))) {
    return handleDashboard(req, res);
  }
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET, POST, DELETE");
    return res.status(405).json({ error: "Method not allowed" });
  }
  let wsSlug = null;
  try { wsSlug = requestWorkspace(req); } catch (e) { wsSlug = "?"; }
  if (wsSlug) return res.status(404).json({ error: "Not found" });
  if (!hasValidSession(req, null)) return res.status(401).json({ error: "Unauthorized" });

  const key = process.env.MAYAR_API_KEY;
  if (!key) return res.status(503).json({ error: "MAYAR_API_KEY belum diatur.", needsKey: true });

  // ?tx=1&since=<epoch ms>: money received since then (newest first, up to 200 rows), so the
  // dashboard can log each payment as income in its month.
  if (req.query && req.query.tx) {
    const since = Number(req.query.since) || Date.now() - 31 * 864e5;
    const rows = [];
    let after = null;
    try {
      for (let page = 0; page < 4; page++) {
        const q = new URLSearchParams({ limit: "50", startAt: String(since), endAt: new Date().toISOString() });
        if (after) q.set("startingAfter", after);
        const r = await fetch(`https://api.mayar.id/hl/v2/transactions?${q}`, {
          headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
          signal: AbortSignal.timeout(8000),
        });
        const body = await r.json().catch(() => ({}));
        if (!r.ok) return res.status(502).json({ error: r.status === 401 || r.status === 403 ? "API key Mayar ditolak." : "Gagal ambil transaksi Mayar." });
        (Array.isArray(body.data) ? body.data : []).forEach((t) => {
          const credit = num(t.credit ?? t.amount) || 0;
          if (credit <= 0 || typeof t.createdAt !== "number") return;
          const fee = (Array.isArray(t.fee) ? t.fee : []).reduce((s, f) => s + (num(f.debit) || 0), 0);
          rows.push({
            id: String(t.transactionId || t.paymentLinkTransactionId || t.id),
            at: t.createdAt,
            credit,
            fee,
            status: t.status || "",
            type: t.balanceHistoryType || "",
            method: t.paymentMethod || "",
            item: (t.paymentLink && t.paymentLink.name) || "",
            customer: (t.customer && t.customer.name) || "",
          });
        });
        if (!body.hasMore || !body.nextStartingAfter) break;
        after = String(body.nextStartingAfter);
      }
      return res.status(200).json({ since, rows });
    } catch (error) {
      console.error("mayar-transactions failed:", error);
      return res.status(502).json({ error: "Gagal menghubungi Mayar." });
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const r = await fetch("https://api.mayar.id/hl/v2/balances", {
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      signal: controller.signal,
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) {
      const msg = r.status === 401 || r.status === 403 ? "API key Mayar ditolak." : "Gagal ambil saldo dari Mayar.";
      return res.status(502).json({ error: msg });
    }
    const d = Array.isArray(body.data) ? body.data[0] || {} : body.data || {};
    const active = num(d.balanceActive);
    const pending = num(d.balancePending);
    const total = num(d.balance) ?? (active !== null && pending !== null ? active + pending : null);
    if (total === null) return res.status(502).json({ error: "Format saldo Mayar tidak dikenal." });
    return res.status(200).json({ active, pending, total });
  } catch (error) {
    console.error("mayar-balance failed:", error);
    return res.status(502).json({ error: "Gagal menghubungi Mayar." });
  } finally {
    clearTimeout(timer);
  }
};
