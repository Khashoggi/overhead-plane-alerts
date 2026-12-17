// Overhead flight-data relay as a Vercel serverless function (free Hobby plan).
// GET /api/aircraft?lat=34.05&lon=-118.24&r=10  ->  {"ac":[...], "source":"airplanes.live"}
// Fetches public ADS-B feeds server-side so the browser isn't blocked by CORS.

// Feeds tried in order until one answers; each builds the "planes within r nm of
// lat/lon" URL. All return readsb v2 JSON.
const SOURCES = {
  "airplanes.live": (lat, lon, r) => `https://api.airplanes.live/v2/point/${lat}/${lon}/${r}`,
  "adsb.lol": (lat, lon, r) => `https://api.adsb.lol/v2/point/${lat}/${lon}/${r}`,
  "adsb.fi": (lat, lon, r) => `https://opendata.adsb.fi/api/v2/lat/${lat}/lon/${lon}/dist/${r}`,
};
// In-memory cache keyed by rounded location + radius. It lives as long as the
// serverless instance stays warm, so it's a best-effort saving, not a guarantee.
const cache = new Map();

// Vercel calls this for every request to /api/aircraft.
module.exports = async (req, res) => {
  // ALLOWED_ORIGIN (optional Vercel env var) restricts which sites may call the relay.
  res.setHeader("Access-Control-Allow-Origin", process.env.ALLOWED_ORIGIN || "*");
  res.setHeader("Cache-Control", "no-store");
  const q = req.query || {};
  const lat = Number(q.lat), lon = Number(q.lon);
  // Radius in whole nautical miles, clamped to 1..50 so nobody can ask for the whole world.
  const r = Math.min(50, Math.max(1, Math.ceil(Number(q.r ?? 10))));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return res.status(400).json({ error: "need lat, lon, r" });
  }
  // 0.01 degree is about 1 km, close enough that nearby users share one cached answer.
  const key = `${lat.toFixed(2)},${lon.toFixed(2)},${r}`;
  const hit = cache.get(key);
  // Reuse an answer for 5 seconds: the app polls often and planes barely move in that time.
  if (hit && Date.now() - hit.t < 5000) return res.status(200).json(hit.body);

  const errors = [];
  for (const [name, mk] of Object.entries(SOURCES)) {
    try {
      // 4 decimal places is about 11 m; don't wait more than 8 s for a slow feed.
      const resp = await fetch(mk(lat.toFixed(4), lon.toFixed(4), r), {
        headers: { "user-agent": "overhead-plane-alerts-relay/1.0" },
        signal: AbortSignal.timeout(8000),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const d = await resp.json();
      // Normalise the list name ("ac" vs "aircraft") and say which feed answered.
      const body = { ac: d.ac || d.aircraft || [], source: name };
      cache.set(key, { t: Date.now(), body });
      // Map keeps insertion order, so deleting the first key drops the oldest entry.
      if (cache.size > 200) cache.delete(cache.keys().next().value);
      return res.status(200).json(body);
    } catch (e) {
      // Remember why this feed failed and move on to the next one.
      errors.push(`${name}: ${e.message}`);
    }
  }
  // Every feed failed: report all the reasons so the app can show them.
  return res.status(502).json({ error: errors.join(" · ") });
};
