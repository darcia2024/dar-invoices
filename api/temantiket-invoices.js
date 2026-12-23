// Receives the invoices of temantiket.app for the DAR dashboard (menu Invoice).
// Temantiket sends its whole list after every change, with "Authorization: Bearer <DAR_SYNC_SECRET>"
// (the same value is set in both Vercel projects). The list is kept apart from the dashboard's
// own data (api/billing-state.js), so saving the dashboard never overwrites it and a resend
// always repairs it.
const crypto = require("crypto");
const { redisCommand } = require("./_session");
const { FEED_KEY, cleanInvoices } = require("./_temantiket");

const { recordWiseIncome } = require("./_wise-income");

// ?kind=wise (rewritten from /api/wise-income): Wise payments sent by the Gmail script, with
// "Authorization: Bearer <WISE_SYNC_SECRET>". Lives here because the Vercel plan allows 12 functions.
function authorized(req, name = "DAR_SYNC_SECRET") {
  const secret = process.env[name];
  if (!secret || secret.length < 32) {
    const error = new Error(`${name} belum diatur di Vercel (minimal 32 karakter)`);
    error.statusCode = 503;
    throw error;
  }
  const hash = (text) => crypto.createHash("sha256").update(text).digest();
  return crypto.timingSafeEqual(hash(String(req.headers.authorization || "")), hash(`Bearer ${secret}`));
}

// Stores the list unless a newer one is already there. One step inside Redis, so two sends at
// the same moment cannot leave the older list behind.
const STORE_NEWEST = `
local saved = redis.call('GET', KEYS[1])
if saved and cjson.decode(saved).at > tonumber(ARGV[1]) then return 0 end
redis.call('SET', KEYS[1], ARGV[2])
return 1`;

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  try {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return res.status(405).json({ error: "Method not allowed" });
    }
    if (req.query && req.query.kind === "wise") {
      if (!authorized(req, "WISE_SYNC_SECRET")) return res.status(401).json({ error: "Unauthorized" });
      const wbody = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
      const items = Array.isArray(wbody && wbody.items) ? wbody.items.slice(0, 200) : null;
      if (!items) return res.status(400).json({ error: "Data tidak valid" });
      return res.status(200).json(await recordWiseIncome(items));
    }
    if (!authorized(req)) return res.status(401).json({ error: "Unauthorized" });
    const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    const at = Number(body && body.at);
    if (!Number.isSafeInteger(at) || at <= 0 || !Array.isArray(body.invoices)) {
      return res.status(400).json({ error: "Data tidak valid" });
    }
    const invoices = cleanInvoices(body.invoices);
    const stored = await redisCommand(["EVAL", STORE_NEWEST, "1", FEED_KEY, String(at), JSON.stringify({ at, invoices })]);
    return res.status(200).json({ stored: stored === 1, count: invoices.length });
  } catch (error) {
    return res.status(error.statusCode || 500).json({ error: error.message || "Gagal menyimpan invoice Temantiket" });
  }
};
