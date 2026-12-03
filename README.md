# What can I buy with $100?

A beginner-friendly basket builder for **long-tail Solana tokens** — a Consumer
Apps track entry for the **CoinGecko API × Superteam "Long Tail" Solana
hackathon** (build window 1–15 Dec 2026, submit by 15 Dec 2026 23:59 UTC).

Enter a budget (default $100) and a risk level (Cautious / Balanced / Bold).
The app checks what is trending on Solana **right now**, skips the 100 biggest
coins, and suggests a small basket of lesser-known tokens — with plain-language
numbers and no jargon. Every price, change, liquidity and volume figure is
fetched **live from CoinGecko**; nothing is hardcoded.

## Screenshots

Captured from the live app on 3 Dec 2026. Token prices and trending pools
change by the minute, so the numbers in these shots are a snapshot, not
live data — open the demo to see today's basket.

![Balanced $100 basket on desktop](screenshots/basket-balanced-desktop.png)

*Balanced $100 basket on desktop — live prices, liquidity, 24h volume and
market value per token, straight from CoinGecko.*

![Basket builder on mobile](screenshots/basket-balanced-mobile.png)

*Same basket builder on mobile — budget and risk controls stack cleanly.*

![Glossary and Solana wallet](screenshots/wallet-and-glossary-desktop.png)

*Plain-language glossary, optional Solana wallet connect, and CoinGecko
attribution in the footer.*

## Run it locally

```bash
cd longtail-100
python3 -m http.server 8000
# open http://localhost:8000
```

No build step, no framework, no install — plain HTML/CSS/JS. Any static host
works (GitHub Pages, Netlify, Vercel…).

## How it works

1. **Top-100 exclusion** — `GET /coins/markets?vs_currency=usd&order=market_cap_desc&per_page=100&page=1`
   gives the 100 biggest coins by market cap. Their symbols are excluded, so
   the basket is genuinely "long tail".
2. **Trending pools** — `GET /onchain/networks/solana/trending_pools` returns
   the 20 hottest Solana pools with live price, 24h change, 24h volume,
   liquidity (`reserve_in_usd`) and market cap. The token's symbol comes from
   the pool name (`"CLAUDIA / SOL"` → `CLAUDIA`) and its address from the
   pool's base-token relationship.
3. **Risk bands** (applied to the live numbers):
   - Cautious — liquidity ≥ $500K and |24h change| ≤ 25%, 3 tokens
   - Balanced — liquidity ≥ $100K and |24h change| ≤ 60%, 4 tokens
   - Bold — liquidity ≥ $25K, any 24h move, 5 tokens

   If a band yields fewer than 2 tokens, the filters relax step by step
   (drop the move limit, then lower the liquidity bar) and the page says so.
4. **Equal split** — the budget is divided evenly across the basket, so a
   beginner can check the maths. Each card shows the dollar amount, the %
   of the budget, and roughly how many tokens that buys.
5. **Caching** — API responses are cached in `localStorage` for 5 minutes,
   and calls are made one at a time, to stay well inside the public API's
   rate limit. A failed call shows a clear error — never invented numbers.

## How CoinGecko API is used

CoinGecko data is the core of the product: the top-100 list decides what is
*excluded*, trending pools decide what is *suggested*, and every number on
every card (price, 24h change, liquidity, 24h volume, market value) comes
from CoinGecko. No other price source is used. Data is attributed wherever it
is shown ("Data by CoinGecko", footer + status line), following the CoinGecko
attribution guide.

### Public mode vs API-key mode

| Feature | Without a key (default) | With the Analyst key |
|---|---|---|
| Trending pools, prices, 24h change, liquidity, volume, market value | ✅ | ✅ |
| Top-100 exclusion | ✅ | ✅ |
| Full token names | symbol only | ✅ (`tokens/multi`) |
| Holder counts | shows "needs API key" | ✅ (`tokens/{address}/info`) |

The single-token, multi-token, new-pools and holder endpoints return
`401 "Requests without API key are not allowed"` on the public tier. The
app always requests them through the server-side proxy: when the proxy
holds an Analyst key (Vercel env var `COINGECKO_API_KEY`) it answers
from the Pro API; otherwise the proxy answers 401 and the app degrades
gracefully (names stay symbols, holders show as unavailable). Holder
counts are **never guessed**.

With a key, the app talks to the **Pro API** (`pro-api.coingecko.com`)
using the `x-cg-pro-api-key` header — the hackathon Analyst key is a Pro
key, so the public API's demo-key header does not apply. Without a key it
uses the public API (`api.coingecko.com`).

### Why a pass-through proxy?

CoinGecko's onchain endpoints return `401 "Requests without API key are
not allowed"` when the request comes from a browser (browsers attach an
`Origin` header) — while the identical request without that header,
server-side, returns 200 with no key at all for the public endpoints. So
the deployed site calls CoinGecko through a tiny proxy (`api/coingecko.js`,
a Vercel serverless function) that makes the server-side call and returns
the JSON with CORS enabled. The proxy forwards only an allowlist of the
endpoints the app uses, and CoinGecko remains the app's only data source.
For the key-gated endpoints (token names, holder counts) the proxy uses
the Analyst key from the server environment (`COINGECKO_API_KEY` Vercel
env var) against the Pro API — the key never reaches the browser, is
never logged, and is never committed to the repo. Without the env var,
those endpoints answer 401 and the app falls back gracefully.

### API key setup

The key lives in two places, never in the repo: `config.js`
(`COINGECKO_API_KEY`) for local testing, and the `COINGECKO_API_KEY`
environment variable on Vercel for the deployed site (the server-side
proxy reads it). `.env.example` documents the matching variable name.

```bash
cp .env.example .env   # for reference only — the static site reads config.js
```

Paste the key into `config.js` **only for local testing** and **never commit
it**. The committed/published copy must keep `COINGECKO_API_KEY: ""` — the
app works fully without a key. The free Analyst key for the hackathon is
claimed via the form at <https://tally.so/r/4arjxO> (before 12 Dec 2026
23:59 UTC; the key is emailed to you).

## Solana integration

- **Onchain data is the product**: every suggestion comes from live Solana
  DEX pools (Raydium/PumpSwap/etc. via CoinGecko's onchain API).
- **Optional wallet connect**: a "Connect Solana wallet" button detects an
  injected provider (Phantom / Solflare), connects, and reads the wallet's
  SOL balance from a public Solana RPC (`getBalance`). The whole basket
  builder works **without** connecting a wallet.
- **Save a basket**: a connected wallet can save the current basket to the
  browser's local storage.

No transaction is ever sent, no signature is ever requested, no funds move.

## Project structure

```
longtail-100/
├── index.html      # single page: controls, basket cards, glossary, wallet
├── styles.css      # plain CSS, mobile-first
├── favicon.svg     # "$" coin icon for the browser tab
├── app.js          # all logic: fetch, filter, basket, wallet, rendering
├── api/coingecko.js # CoinGecko pass-through (Vercel function, server-side key)
├── config.js       # THE ONLY place for the API key (empty by default)
├── .env.example    # documents COINGECKO_API_KEY (placeholder only)
├── screenshots/    # app screenshots used in this README
└── README.md       # this file
```

## Limitations (honest notes)

- Without an API key, token names show as symbols and holder counts are
  unavailable — the two endpoints that provide them require a key.
- "Trending pools" is a snapshot of the 20 hottest pools; a token that is
  not trending today will not appear, even if it is a good long-tail pick.
- One-line explanations are generated from the token's own live numbers
  (price move, liquidity, volume) — the app never claims to know what a
  project's team or roadmap is.
- Prices move fast. The basket is a starting point for research, not advice.

## Submission checklist (hackathon)

- [x] Live demo — https://longtail-100.vercel.app (primary, Vercel) and https://lumuti118.github.io/longtail-100/ (mirror, GitHub Pages); basket verified rendering in a browser on both, $100.00 total, no errors
- [x] Public GitHub repo (https://github.com/lumuti118/longtail-100)
- [x] Demo video, max 3 minutes — [Long Tail 100 — What can I buy with $100?](https://youtu.be/mauI7PTzBCo) (1:09, Public on YouTube)
- [x] README with setup steps, `.env.example`, "How CoinGecko API is used"
- [x] CoinGecko attribution in the app
- [x] No API key committed anywhere
- [x] Submit on Superteam Earn before 15 Dec 2026 23:59 UTC — submitted 3 Dec 2026, "Submission Received!" (Consumer Apps track); editable until the deadline
