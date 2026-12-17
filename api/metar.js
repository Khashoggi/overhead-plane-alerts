// Latest METARs near a point from aviationweather.gov (free, keyless), relayed for CORS.
// GET /api/metar?lat=34.05&lon=-118.24  ->  aviationweather.gov METAR JSON array
// Answers kept for 5 minutes, keyed by the search box (METARs update about hourly).
const cache = new Map();

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", process.env.ALLOWED_ORIGIN || "*");
  const lat = Number((req.query || {}).lat), lon = Number((req.query || {}).lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return res.status(400).json({ error: "need lat, lon" });
  }
  // Search a box about 1 degree (roughly 60 nm) each way around the user.
  const bbox = [lat - 1, lon - 1, lat + 1, lon + 1].map(v => v.toFixed(2)).join(",");
  const hit = cache.get(bbox);
  if (hit && Date.now() - hit.t < 5 * 60000) return res.status(200).json(hit.body);
  try {
    const r = await fetch(`https://aviationweather.gov/api/data/metar?bbox=${bbox}&format=json`, {
      headers: { "user-agent": "overhead-plane-alerts-relay/1.0" },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    // aviationweather.gov replies 204 No Content when no station is in the box.
    const body = r.status === 204 ? [] : await r.json();
    cache.set(bbox, { t: Date.now(), body });
    // Drop the oldest entry once 200 boxes are cached.
    if (cache.size > 200) cache.delete(cache.keys().next().value);
    return res.status(200).json(body);
  } catch (e) {
    return res.status(502).json({ error: e.message });
  }
};
