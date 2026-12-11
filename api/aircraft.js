// Overhead flight-data relay as a Vercel serverless function (free Hobby plan).
// GET /api/aircraft?lat=34.05&lon=-118.24&r=10  ->  {"ac":[...], "source":"airplanes.live"}
// Fetches public ADS-B feeds server-side so the browser isn't blocked by CORS.

const SOURCES = {
  "airplanes.live": (lat, lon, r) => `https://api.airplanes.live/v2/point/${lat}/${lon}/${r}`,
  "adsb.lol": (lat, lon, r) => `https://api.adsb.lol/v2/point/${lat}/${lon}/${r}`,
  "adsb.fi": (lat, lon, r) => `https://opendata.adsb.fi/api/v2/lat/${lat}/lon/${lon}/dist/${r}`,
};
const cache = new Map();

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", process.env.ALLOWED_ORIGIN || "*");
  res.setHeader("Cache-Control", "no-store");
  const q = req.query || {};
  const lat = Number(q.lat), lon = Number(q.lon);
  const r = Math.min(50, Math.max(1, Math.ceil(Number(q.r ?? 10))));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return res.status(400).json({ error: "need lat, lon, r" });
  }
  const key = `${lat.toFixed(2)},${lon.toFixed(2)},${r}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < 5000) return res.status(200).json(hit.body);

  const errors = [];
  for (const [name, mk] of Object.entries(SOURCES)) {
    try {
      const resp = await fetch(mk(lat.toFixed(4), lon.toFixed(4), r), {
        headers: { "user-agent": "overhead-plane-alerts-relay/1.0" },
        signal: AbortSignal.timeout(8000),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const d = await resp.json();
      const body = { ac: d.ac || d.aircraft || [], source: name };
      cache.set(key, { t: Date.now(), body });
      if (cache.size > 200) cache.delete(cache.keys().next().value);
      return res.status(200).json(body);
    } catch (e) {
      errors.push(`${name}: ${e.message}`);
    }
  }
  return res.status(502).json({ error: errors.join(" · ") });
};
