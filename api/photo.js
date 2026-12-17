// Aircraft photo lookup via Planespotters.net's public photo API (relayed for CORS).
// GET /api/photo?hex=a1b2c3&reg=N12345[&src=airportdata]  ->  upstream JSON (Planespotters or Airport-Data.com)
// Answers kept for an hour, keyed by source + hex + registration.
const cache = new Map();

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", process.env.ALLOWED_ORIGIN || "*");
  const hex = String((req.query || {}).hex || "").toLowerCase();
  const reg = String((req.query || {}).reg || "").toUpperCase();
  // hex is the plane's 24-bit ICAO address (6 hex digits); validate both inputs
  // strictly because they go straight into the upstream URL.
  if (!/^[0-9a-f]{6}$/.test(hex)) return res.status(400).json({ error: "need hex" });
  if (reg && !/^[A-Z0-9-]{1,10}$/.test(reg)) return res.status(400).json({ error: "bad reg" });
  const key = String((req.query || {}).src || "") + hex + reg;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < 3600e3) return res.status(200).json(hit.body);
  // Planespotters is the default; the app asks Airport-Data.com second if it finds nothing.
  const src = String((req.query || {}).src || "planespotters");
  const upstream = src === "airportdata"
    ? `https://airport-data.com/api/ac_thumb.json?m=${hex.toUpperCase()}&n=1${reg ? `&r=${reg}` : ""}`
    : `https://api.planespotters.net/pub/photos/hex/${hex}${reg ? `?reg=${reg}` : ""}`;
  try {
    const r = await fetch(upstream, {
      headers: { "user-agent": "overhead-plane-alerts-relay/1.0" },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const body = await r.json();
    cache.set(key, { t: Date.now(), body });
    // Drop the oldest entry once 500 answers are cached.
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    // Let the browser and Vercel's edge cache photo answers for an hour too.
    res.setHeader("Cache-Control", "public, max-age=3600");
    return res.status(200).json(body);
  } catch (e) {
    return res.status(502).json({ error: e.message });
  }
};
