// ============================================================================
// longtail-100 — CoinGecko pass-through proxy (Vercel serverless function)
// ----------------------------------------------------------------------------
// Why this exists: CoinGecko's onchain endpoints (trending pools, tokens,
// holders) return 401 "Requests without API key are not allowed" when the
// request comes from a browser — browsers attach an Origin header, and the
// gateway treats that as front-end traffic that must carry a key. The SAME
// request without an Origin header (server-side, no key) returns 200.
// So this function makes the call from the server (no Origin, no key) and
// returns the JSON to the browser with CORS enabled.
//
// Security: GET only, upstream fixed to api.coingecko.com, path restricted
// to an allowlist of the endpoints the app uses. NO API key lives here or
// passes through here — the proxy is keyless by design, so there is nothing
// to steal. CoinGecko remains the app's only data source.
// ============================================================================

const UPSTREAM = "https://api.coingecko.com/api/v3";

// Endpoints the app uses (public tier, work keyless server-side).
const ALLOWED = [
  /^coins\/markets$/,
  /^onchain\/networks\/solana\/trending_pools$/,
  /^onchain\/networks\/solana\/tokens\/multi\/[A-Za-z0-9,]+$/,
  /^onchain\/networks\/solana\/token_holders\/[A-Za-z0-9]+$/,
];

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Accept, Content-Type");

  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const rawPath = req.query.path;
  const path = typeof rawPath === "string" ? rawPath.replace(/^\/+|\/+$/g, "") : "";
  if (!path || !ALLOWED.some((re) => re.test(path))) {
    return res.status(404).json({ error: "Endpoint not allowed" });
  }

  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(req.query)) {
    if (key === "path") continue;
    if (Array.isArray(value)) value.forEach((v) => qs.append(key, v));
    else qs.append(key, value);
  }
  const url = UPSTREAM + "/" + path + (qs.toString() ? "?" + qs.toString() : "");

  try {
    const upstream = await fetch(url, { headers: { Accept: "application/json" } });
    const text = await upstream.text();
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "s-maxage=60, stale-while-revalidate=60");
    return res.status(upstream.status).send(text);
  } catch (e) {
    return res.status(502).json({ error: "Upstream request failed" });
  }
}
