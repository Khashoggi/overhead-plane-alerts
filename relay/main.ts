// Overhead flight-data relay for Deno Deploy (free).
// GET /api/aircraft?lat=34.05&lon=-118.24&r=10  ->  {"ac":[...], "source":"airplanes.live"}
// Fetches public ADS-B feeds server-side so the browser isn't blocked by CORS.

const SOURCES: Record<string, (lat: string, lon: string, r: number) => string> = {
  "airplanes.live": (lat, lon, r) => `https://api.airplanes.live/v2/point/${lat}/${lon}/${r}`,
  "adsb.lol": (lat, lon, r) => `https://api.adsb.lol/v2/point/${lat}/${lon}/${r}`,
  "adsb.fi": (lat, lon, r) => `https://opendata.adsb.fi/api/v2/lat/${lat}/lon/${lon}/dist/${r}`,
};
const ALLOWED_ORIGIN = Deno.env.get("ALLOWED_ORIGIN") ?? "*"; // e.g. https://khashoggi.github.io
const cache = new Map<string, { t: number; body: string }>();

function reply(status: number, body: string) {
  return new Response(body, {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      "access-control-allow-origin": ALLOWED_ORIGIN,
    },
  });
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (url.pathname.replace(/\/$/, "") !== "/api/aircraft") {
    return reply(404, JSON.stringify({ error: "use /api/aircraft?lat=&lon=&r=" }));
  }
  const lat = Number(url.searchParams.get("lat"));
  const lon = Number(url.searchParams.get("lon"));
  const r = Math.min(50, Math.max(1, Math.ceil(Number(url.searchParams.get("r") ?? 10))));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return reply(400, JSON.stringify({ error: "need lat, lon, r" }));
  }
  const key = `${lat.toFixed(2)},${lon.toFixed(2)},${r}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < 5000) return reply(200, hit.body);

  const errors: string[] = [];
  for (const [name, mk] of Object.entries(SOURCES)) {
    try {
      const res = await fetch(mk(lat.toFixed(4), lon.toFixed(4), r), {
        headers: { "user-agent": "overhead-plane-alerts-relay/1.0" },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = await res.json();
      const body = JSON.stringify({ ac: d.ac ?? d.aircraft ?? [], source: name });
      cache.set(key, { t: Date.now(), body });
      if (cache.size > 200) cache.delete(cache.keys().next().value!);
      return reply(200, body);
    } catch (e) {
      errors.push(`${name}: ${(e as Error).message}`);
    }
  }
  return reply(502, JSON.stringify({ error: errors.join(" · ") }));
});
