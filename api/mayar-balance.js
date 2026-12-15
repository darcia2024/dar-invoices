// Mayar Wallet balance for the owner's own dashboard (/dar) only. Needs MAYAR_API_KEY in the
// Vercel env (Mayar dashboard → Integration → API Key). Read-only: it never moves money.
const { hasValidSession, requestWorkspace } = require("./_session");

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null);

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  let wsSlug = null;
  try { wsSlug = requestWorkspace(req); } catch (e) { wsSlug = "?"; }
  if (wsSlug) return res.status(404).json({ error: "Not found" });
  if (!hasValidSession(req, null)) return res.status(401).json({ error: "Unauthorized" });

  const key = process.env.MAYAR_API_KEY;
  if (!key) return res.status(503).json({ error: "MAYAR_API_KEY belum diatur.", needsKey: true });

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
