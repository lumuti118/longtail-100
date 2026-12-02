// ============================================================================
// longtail-100 — configuration
// ----------------------------------------------------------------------------
// THE ONLY place an API key lives in this project. Keep it empty ("") in any
// committed / published copy: the app works fully on CoinGecko's public
// no-key API. Paste a key here ONLY for local testing, and never commit it.
//
// To get the free Analyst key for the hackathon, fill in the claim form at
// https://tally.so/r/4arjxO before 12 Dec 2026 23:59 UTC (the key is emailed
// to you). See .env.example for the matching variable name.
// ============================================================================

window.APP_CONFIG = {
  // CoinGecko API key (Analyst plan, from the hackathon claim form).
  // Empty = public no-key mode. With a key the app ALSO shows full token
  // names and holder counts (those endpoints require a key).
  // The hackathon key is a PRO key: in key mode the app uses the Pro API
  // (COINGECKO_API_BASE_PRO) with the x-cg-pro-api-key header. Never put
  // a real key here in a committed copy — local testing only.
  COINGECKO_API_KEY: "",

  // CoinGecko API base URL (public v3 API, used when no key is set).
  COINGECKO_API_BASE: "https://api.coingecko.com/api/v3",

  // CoinGecko Pro API base URL (used only when a key is set).
  COINGECKO_API_BASE_PRO: "https://pro-api.coingecko.com/api/v3",

  // Keyless pass-through proxy for the public API (Vercel function URL).
  // Empty = call CoinGecko directly. Set to the deployed function URL
  // (e.g. https://longtail-100.vercel.app/api/coingecko) so the browser
  // works: the proxy makes the server-side call CoinGecko allows without
  // a key. This URL is public and safe to commit — the proxy holds no key.
  COINGECKO_PROXY_BASE: "https://longtail-100.vercel.app/api/coingecko",

  // Public Solana RPC used to read the connected wallet's SOL balance.
  SOLANA_RPC_URL: "https://api.mainnet-beta.solana.com",

  // How long API responses are cached in the browser (localStorage).
  // The public API is rate-limited, so caching keeps us well under the limit.
  CACHE_TTL_MS: 5 * 60 * 1000, // 5 minutes

  // Basket size per risk level.
  BASKET_SIZE: { cautious: 3, balanced: 4, bold: 5 },

  // Risk bands, applied to LIVE pool data (all numbers from CoinGecko).
  // liquidity = reserve_in_usd of the token's biggest trending pool.
  // change24h = price change over the last 24h, in percent.
  RISK_BANDS: {
    cautious: { minLiquidityUsd: 500000, maxAbsChange24h: 25 },
    balanced: { minLiquidityUsd: 100000, maxAbsChange24h: 60 },
    bold:     { minLiquidityUsd: 25000,  maxAbsChange24h: Infinity },
  },
};
