// Aircraft photo lookup via Planespotters.net's public photo API (relayed for CORS).
// GET /api/photo?hex=a1b2c3&reg=N12345  ->  Planespotters response {"photos":[...]}
const cache = new Map();

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", process.env.ALLOWED_ORIGIN || "*");
  const hex = String((req.query || {}).hex || "").toLowerCase();
  const reg = String((req.query || {}).reg || "").toUpperCase();
  if (!/^[0-9a-f]{6}$/.test(hex)) return res.status(400).json({ error: "need hex" });
  if (reg && !/^[A-Z0-9-]{1,10}$/.test(reg)) return res.status(400).json({ error: "bad reg" });
  const key = hex + reg;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < 3600e3) return res.status(200).json(hit.body);
  try {
    const r = await fetch(`https://api.planespotters.net/pub/photos/hex/${hex}${reg ? `?reg=${reg}` : ""}`, {
      headers: { "user-agent": "overhead-plane-alerts-relay/1.0" },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const body = await r.json();
    cache.set(key, { t: Date.now(), body });
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    res.setHeader("Cache-Control", "public, max-age=3600");
    return res.status(200).json(body);
  } catch (e) {
    return res.status(502).json({ error: e.message });
  }
};
