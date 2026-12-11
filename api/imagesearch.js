// Web image search by tail number (Brave Search API), used as a photo fallback.
// Needs a Brave Search API key in the Vercel env var BRAVE_API_KEY; without it this returns 501.
// GET /api/imagesearch?reg=N12345  ->  {"results":[{"src","thumb","page","source","title"}]}
const cache = new Map();

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", process.env.ALLOWED_ORIGIN || "*");
  const reg = String((req.query || {}).reg || "").toUpperCase();
  if (!/^[A-Z0-9-]{2,10}$/.test(reg)) return res.status(400).json({ error: "need reg" });
  const key = process.env.BRAVE_API_KEY;
  if (!key) return res.status(501).json({ error: "image search not configured (set BRAVE_API_KEY)" });
  const hit = cache.get(reg);
  if (hit && Date.now() - hit.t < 24 * 3600e3) return res.status(200).json(hit.body);
  try {
    const q = encodeURIComponent(`"${reg}" aircraft`);
    const r = await fetch(`https://api.search.brave.com/res/v1/images/search?q=${q}&count=5&safesearch=strict`, {
      headers: { "Accept": "application/json", "X-Subscription-Token": key },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const d = await r.json();
    const body = { results: (d.results || []).map(x => ({
      src: (x.properties || {}).url || (x.thumbnail || {}).src, thumb: (x.thumbnail || {}).src,
      page: x.url, source: x.source || "", title: x.title || "",
    })).filter(x => x.src) };
    cache.set(reg, { t: Date.now(), body });
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    return res.status(200).json(body);
  } catch (e) {
    return res.status(502).json({ error: e.message });
  }
};
