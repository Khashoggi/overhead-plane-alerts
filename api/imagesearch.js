// Keyless image search by tail number via Openverse (openly licensed images, incl. Flickr), relayed for CORS.
// GET /api/imagesearch?reg=N12345  ->  Openverse JSON {"results":[...]}
// Results by registration, kept for a day (photos of a given tail rarely change).
const cache = new Map();

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", process.env.ALLOWED_ORIGIN || "*");
  const reg = String((req.query || {}).reg || "").toUpperCase();
  // Only letters, digits and dashes: a real tail number, nothing that could alter the URL.
  if (!/^[A-Z0-9-]{2,10}$/.test(reg)) return res.status(400).json({ error: "need reg" });
  const hit = cache.get(reg);
  if (hit && Date.now() - hit.t < 24 * 3600e3) return res.status(200).json(hit.body);
  try {
    // mature=false keeps the results safe for work.
    const r = await fetch(`https://api.openverse.org/v1/images/?q=${encodeURIComponent(reg)}&page_size=10&mature=false`, {
      headers: { "user-agent": "overhead-plane-alerts-relay/1.0" },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const body = await r.json();
    cache.set(reg, { t: Date.now(), body });
    // Drop the oldest entry once the cache holds 500 registrations.
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    return res.status(200).json(body);
  } catch (e) {
    return res.status(502).json({ error: e.message });
  }
};
