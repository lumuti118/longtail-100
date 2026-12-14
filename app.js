/* ============================================================================
 * longtail-100 — "What can I buy with $100?"
 * Consumer Apps track, CoinGecko API x Superteam "Long Tail" hackathon.
 *
 * Data flow (ALL data live from CoinGecko — nothing is hardcoded):
 *   1. GET /coins/markets (top 100 by market cap)  -> exclusion set
 *   2. GET /onchain/networks/solana/trending_pools -> live long-tail pools
 *   3. Filter out top-100 + stablecoins, apply the risk band, build a basket
 *   4. Enrichment (best effort, via the server-side proxy): GET
 *      /onchain/.../tokens/multi/{addresses} (full token names) and GET
 *      /onchain/.../tokens/{address}/info (holder count, in
 *      attributes.holders.count). The proxy holds the Analyst key when
 *      one is configured server-side; without it those two fields show
 *      as unavailable.
 *
 * The public (no-key) API is rate-limited, so responses are cached in
 * localStorage for CACHE_TTL_MS and calls are made one at a time.
 * A failed API call is shown to the user as an error — never invented data.
 * ==========================================================================*/

(function () {
  "use strict";

  var CONFIG =
    (typeof window !== "undefined" && window.APP_CONFIG) || {};
  // Key mode talks to the Pro API (the hackathon key is a Pro/Analyst key);
  // public no-key mode stays on the free public API.
  var API_BASE = hasApiKey()
    ? (CONFIG.COINGECKO_API_BASE_PRO || "https://pro-api.coingecko.com/api/v3")
    : (CONFIG.COINGECKO_API_BASE || "https://api.coingecko.com/api/v3");
  var CACHE_TTL_MS = CONFIG.CACHE_TTL_MS || 5 * 60 * 1000;
  var BASKET_SIZE = CONFIG.BASKET_SIZE || { cautious: 3, balanced: 4, bold: 5 };
  var RISK_BANDS = CONFIG.RISK_BANDS || {
    cautious: { minLiquidityUsd: 500000, maxAbsChange24h: 25 },
    balanced: { minLiquidityUsd: 100000, maxAbsChange24h: 60 },
    bold: { minLiquidityUsd: 25000, maxAbsChange24h: Infinity },
  };

  // Tokens that are not "long tail" by definition: pegged coins and the
  // wrapped / staked majors that show up in onchain pools.
  var STABLECOINS = {
    USDT: 1, USDC: 1, DAI: 1, FDUSD: 1, TUSD: 1, USDE: 1, USD1: 1,
    PYUSD: 1, USDY: 1, USDS: 1, EURC: 1, WBTC: 1, WETH: 1, WSOL: 1,
    STSOL: 1, JSTSOL: 1, MSOL: 1, BNSOL: 1,
  };

  /* ------------------------------------------------------------------ */
  /* Small helpers                                                       */
  /* ------------------------------------------------------------------ */

  function hasApiKey() {
    return !!(CONFIG.COINGECKO_API_KEY && CONFIG.COINGECKO_API_KEY.trim());
  }

  function cgHeaders() {
    var h = { Accept: "application/json" };
    if (hasApiKey()) h["x-cg-pro-api-key"] = CONFIG.COINGECKO_API_KEY.trim();
    return h;
  }

  // Build a CoinGecko request URL.
  // - With an API key (local testing only): call the Pro API directly.
  // - Without a key: go through the keyless pass-through proxy when one is
  //   configured (COINGECKO_PROXY_BASE). CoinGecko's onchain endpoints
  //   reject browser requests (they carry an Origin header) without a key,
  //   but answer the same request server-side — the proxy makes that
  //   server-side call and returns the JSON with CORS enabled.
  // - Otherwise: call the public API directly (works server-side; the
  //   onchain endpoints 401 from browsers — see README.md).
  function apiUrl(path, query) {
    var clean = String(path).replace(/^\/+/, "");
    if (hasApiKey()) {
      return API_BASE + "/" + clean + (query ? "?" + query : "");
    }
    var proxy = CONFIG.COINGECKO_PROXY_BASE && String(CONFIG.COINGECKO_PROXY_BASE).trim();
    if (proxy) {
      return proxy.replace(/\/+$/, "") + "?path=" + encodeURIComponent(clean) + (query ? "&" + query : "");
    }
    return API_BASE + "/" + clean + (query ? "?" + query : "");
  }

  function formatUsd(n) {
    if (n === null || n === undefined || isNaN(n)) return "—";
    if (n >= 1e9) return "$" + (n / 1e9).toFixed(2) + "B";
    if (n >= 1e6) return "$" + (n / 1e6).toFixed(2) + "M";
    if (n >= 1e3) return "$" + (n / 1e3).toFixed(1) + "K";
    if (n >= 1) return "$" + n.toFixed(2);
    if (n > 0) return "$" + n.toFixed(6);
    return "$0";
  }

  function formatPrice(n) {
    if (n === null || n === undefined || isNaN(n) || n <= 0) return "—";
    if (n >= 100) return "$" + n.toFixed(2);
    if (n >= 1) return "$" + n.toFixed(4);
    return "$" + n.toFixed(6);
  }

  function formatPct(n) {
    if (n === null || n === undefined || isNaN(n)) return "—";
    return (n >= 0 ? "+" : "") + n.toFixed(1) + "%";
  }

  function formatCount(n) {
    if (n === null || n === undefined || isNaN(n)) return "—";
    return Math.round(n).toLocaleString("en-US");
  }

  function shortAddress(addr) {
    if (!addr) return "—";
    return addr.slice(0, 4) + "…" + addr.slice(-4);
  }

  /* ------------------------------------------------------------------ */
  /* Cache (localStorage with TTL; in-memory fallback when unavailable)  */
  /* ------------------------------------------------------------------ */

  var memCache = {};

  function cacheGet(key) {
    try {
      var raw =
        typeof localStorage !== "undefined"
          ? localStorage.getItem(key)
          : memCache[key];
      if (!raw) return null;
      var entry = JSON.parse(raw);
      if (Date.now() - entry.ts > CACHE_TTL_MS) return null;
      return entry.value;
    } catch (e) {
      return null;
    }
  }

  function cacheSet(key, value) {
    try {
      var raw = JSON.stringify({ ts: Date.now(), value: value });
      if (typeof localStorage !== "undefined") localStorage.setItem(key, raw);
      else memCache[key] = raw;
    } catch (e) {
      /* storage full / unavailable: continue without caching */
    }
  }

  /* ------------------------------------------------------------------ */
  /* CoinGecko fetching                                                  */
  /* ------------------------------------------------------------------ */

  function fetchJson(url, isRetry) {
    var cacheKey = "longtail100:" + url;
    var cached = cacheGet(cacheKey);
    if (cached !== null) return Promise.resolve(cached);
    return fetch(url, { headers: cgHeaders() }).then(function (resp) {
      // The keyless public tier intermittently answers 401/429 on a first
      // load and then works on reload (observed 14 Dec 2026). Retry once
      // after a short pause so a transient failure never reaches the user.
      if (!isRetry && (resp.status === 401 || resp.status === 429 || resp.status >= 500)) {
        return new Promise(function (resolve) {
          setTimeout(resolve, 1500);
        }).then(function () {
          return fetchJson(url, true);
        });
      }
      if (resp.status === 429) {
        throw new Error(
          "CoinGecko rate limit reached (429). Please wait a minute and try again — the page caches results for 5 minutes."
        );
      }
      if (!resp.ok) {
        throw new Error(
          "CoinGecko request failed (HTTP " + resp.status + "). Please try again in a moment."
        );
      }
      return resp.json();
    }).then(function (json) {
      cacheSet(cacheKey, json);
      return json;
    });
  }

  // Top 100 coins by market cap -> a Set of upper-case symbols to exclude.
  function fetchTop100Symbols() {
    var url = apiUrl(
      "/coins/markets",
      "vs_currency=usd&order=market_cap_desc&per_page=100&page=1"
    );
    return fetchJson(url).then(function (coins) {
      var set = {};
      coins.forEach(function (c) {
        if (c && c.symbol) set[String(c.symbol).toUpperCase()] = true;
      });
      return set;
    });
  }

  // Live trending pools on Solana. Returns the raw `data` array.
  function fetchTrendingPools() {
    return fetchJson(
      apiUrl("/onchain/networks/solana/trending_pools", "")
    ).then(function (json) {
      if (!json || !Array.isArray(json.data)) {
        throw new Error("Unexpected response from CoinGecko trending pools.");
      }
      return json.data;
    });
  }

  // Full token names/symbols for a list of addresses, via the server-side
  // proxy (the proxy holds the Analyst key when one is configured; the
  // browser never sees it). Returns a map address -> { name, symbol }
  // (empty map on any failure — the app degrades gracefully).
  function fetchTokenDetails(addresses) {
    if (!addresses.length) return Promise.resolve({});
    var url = apiUrl(
      "/onchain/networks/solana/tokens/multi/" + addresses.join(","),
      ""
    );
    return fetchJson(url)
      .then(function (json) {
        var map = {};
        (json.data || []).forEach(function (t) {
          var attrs = t.attributes || {};
          var addr = (t.id || "").replace(/^solana_/, "");
          map[addr] = { name: attrs.name || null, symbol: attrs.symbol || null };
        });
        return map;
      })
      .catch(function () {
        return {};
      });
  }

  // Holder count for one token address, via the server-side proxy (same
  // key arrangement as fetchTokenDetails). The count comes from the token
  // info endpoint (data.attributes.holders.count). Null on any failure.
  function fetchHolders(address) {
    if (!address) return Promise.resolve(null);
    var url = apiUrl("/onchain/networks/solana/tokens/" + address + "/info", "");
    return fetchJson(url)
      .then(function (json) {
        var holders =
          json && json.data && json.data.attributes
            ? json.data.attributes.holders
            : null;
        var total = holders ? holders.count : null;
        return typeof total === "number" ? total : null;
      })
      .catch(function () {
        return null;
      });
  }

  /* ------------------------------------------------------------------ */
  /* Basket logic (pure functions — no DOM, no network)                  */
  /* ------------------------------------------------------------------ */

  // Normalise one raw pool object into the token we show.
  function parsePool(pool) {
    var a = pool.attributes || {};
    var rel = (pool.relationships || {}).base_token || {};
    var tokenId = (rel.data && rel.data.id) || "";
    var address = tokenId.replace(/^solana_/, "");
    // Pool names look like "CLAUDIA / SOL" — the part before " / " is the
    // base token's symbol.
    var symbol = String(a.name || "").split(" / ")[0].trim() || "?";
    var price = parseFloat(a.base_token_price_usd);
    var change24h =
      a.price_change_percentage && a.price_change_percentage.h24 !== null
        ? parseFloat(a.price_change_percentage.h24)
        : null;
    return {
      address: address,
      symbol: symbol.toUpperCase(),
      name: null, // filled in later only when an API key is configured
      holders: null, // filled in later only when an API key is configured
      priceUsd: isNaN(price) ? null : price,
      change24h: change24h === null || isNaN(change24h) ? null : change24h,
      liquidityUsd: parseFloat(a.reserve_in_usd) || 0,
      volume24hUsd:
        (a.volume_usd && parseFloat(a.volume_usd.h24)) || 0,
      marketCapUsd: parseFloat(a.market_cap_usd) || null,
      dex: ((pool.relationships || {}).dex || {}).data
        ? pool.relationships.dex.data.id
        : null,
      poolAddress: a.address || null,
      poolCreatedAt: a.pool_created_at || null,
    };
  }

  // Keep only genuine long-tail candidates, then apply the risk band.
  // If the band yields fewer than 2 tokens, relax step by step
  // (drop the change cap, then lower the liquidity floor) and say so.
  // Returns { tokens, relaxed: boolean, note: string|null }.
  function filterCandidates(pools, top100Symbols, risk) {
    var band = RISK_BANDS[risk] || RISK_BANDS.balanced;
    var size = BASKET_SIZE[risk] || BASKET_SIZE.balanced;

    var seen = {};
    var all = [];
    pools.forEach(function (pool) {
      var t = parsePool(pool);
      if (!t.address || seen[t.address]) return;
      if (!t.priceUsd || t.priceUsd <= 0) return;
      if (STABLECOINS[t.symbol]) return;
      if (top100Symbols[t.symbol]) return; // long tail = outside the top 100
      seen[t.address] = true;
      all.push(t);
    });

    function inBand(list, minLiq, maxChange) {
      return list.filter(function (t) {
        if (t.liquidityUsd < minLiq) return false;
        if (t.change24h !== null && Math.abs(t.change24h) > maxChange)
          return false;
        return true;
      });
    }

    var picked = inBand(all, band.minLiquidityUsd, band.maxAbsChange24h);
    var relaxed = false;
    var note = null;
    if (picked.length < 2) {
      picked = inBand(all, band.minLiquidityUsd, Infinity);
      relaxed = true;
      note =
        "Only a few tokens fit the " + risk + " rules right now, so we loosened the daily-move limit to find enough picks.";
    }
    if (picked.length < 2) {
      picked = inBand(all, band.minLiquidityUsd / 5, Infinity);
      note =
        "Only a few tokens fit the " + risk + " rules right now, so we lowered the liquidity bar to find enough picks.";
    }
    if (picked.length < 2) {
      picked = inBand(all, 0, Infinity);
      note =
        "Only a few tokens fit the " + risk + " rules right now, so we showed the most liquid trending tokens instead.";
    }

    picked.sort(function (x, y) {
      return y.liquidityUsd - x.liquidityUsd;
    });
    return { tokens: picked.slice(0, size), relaxed: relaxed, note: note };
  }

  // Split the budget equally across the basket. Equal split is deliberate:
  // it is the easiest split for a beginner to understand and verify.
  function buildBasket(tokens, budget) {
    if (!tokens.length) return [];
    var each = budget / tokens.length;
    return tokens.map(function (t, i) {
      var qty = t.priceUsd ? each / t.priceUsd : null;
      return Object.assign({}, t, {
        rank: i + 1,
        allocationUsd: each,
        allocationPct: 100 / tokens.length,
        quantity: qty,
      });
    });
  }

  // One plain-language line per token, built ONLY from its live numbers.
  // No editorial claims about what the project "does" — we only describe
  // what the data shows.
  function explainToken(t) {
    var parts = [];
    if (t.change24h !== null) {
      parts.push(
        t.change24h >= 0
          ? "up " + formatPct(t.change24h) + " in the last 24 hours"
          : "down " + formatPct(t.change24h) + " in the last 24 hours"
      );
    }
    if (t.liquidityUsd > 0) {
      parts.push("with " + formatUsd(t.liquidityUsd) + " backing it in its biggest pool");
    }
    if (t.volume24hUsd > 0) {
      parts.push(formatUsd(t.volume24hUsd) + " traded in the last day");
    }
    if (!parts.length) return "A trending token on Solana — live numbers are still loading for it.";
    return (
      "A token trending on Solana right now — " + parts.join(", ") + "."
    );
  }

  // Short risk note, derived from the token's own live numbers.
  function riskNote(t) {
    var notes = [];
    if (t.change24h !== null && Math.abs(t.change24h) > 50) {
      notes.push("Very jumpy today — its price can swing fast in either direction.");
    }
    if (t.liquidityUsd > 0 && t.liquidityUsd < 100000) {
      notes.push("Thin liquidity — a big buy or sell can move its price a lot.");
    }
    if (t.marketCapUsd !== null && t.marketCapUsd < 1000000) {
      notes.push("Very small overall value — extra risky, even for the long tail.");
    }
    return notes.join(" ");
  }

  /* ------------------------------------------------------------------ */
  /* Orchestration                                                       */
  /* ------------------------------------------------------------------ */

  function loadBasket(budget, risk) {
    var meta = { keyMode: hasApiKey() ? "key" : "public" };
    return fetchTop100Symbols()
      .then(function (top100) {
        meta.top100Count = Object.keys(top100).length;
        return fetchTrendingPools().then(function (pools) {
          meta.poolCount = pools.length;
          return { top100: top100, pools: pools };
        });
      })
      .then(function (res) {
        var filtered = filterCandidates(res.pools, res.top100, risk);
        meta.relaxed = filtered.relaxed;
        meta.filterNote = filtered.note;
        var basket = buildBasket(filtered.tokens, budget);
        meta.fetchedAt = new Date().toISOString();
        if (!basket.length) {
          return { basket: basket, meta: meta };
        }
        // Enrich with full names + holder counts via the server-side proxy
        // (best effort — the proxy holds the key when one is configured,
        // and the app degrades gracefully when it does not).
        var addresses = basket.map(function (t) {
          return t.address;
        });
        return fetchTokenDetails(addresses).then(function (details) {
          var gotNames = false;
          basket.forEach(function (t) {
            if (details[t.address]) {
              if (details[t.address].name) {
                t.name = details[t.address].name;
                gotNames = true;
              }
              if (details[t.address].symbol)
                t.symbol = details[t.address].symbol.toUpperCase();
            }
          });
          var holderJobs = basket.map(function (t) {
            return fetchHolders(t.address).then(function (h) {
              t.holders = h;
            });
          });
          return Promise.all(holderJobs).then(function () {
            var gotHolders = basket.some(function (t) {
              return t.holders !== null;
            });
            meta.enriched = gotNames || gotHolders;
            return { basket: basket, meta: meta };
          });
        });
      });
  }

  /* ------------------------------------------------------------------ */
  /* Solana wallet (optional — the app works fully without it)           */
  /* ------------------------------------------------------------------ */

  function detectWalletProvider() {
    if (typeof window === "undefined") return null;
    if (window.solana && window.solana.isPhantom) return window.solana;
    if (window.solflare && window.solflare.isSolflare) return window.solflare;
    if (window.solana) return window.solana; // any injected Solana provider
    return null;
  }

  function connectWallet() {
    var provider = detectWalletProvider();
    if (!provider) {
      return Promise.reject(
        new Error(
          "No Solana wallet found in this browser. Install Phantom or Solflare to connect — the basket builder works fine without a wallet."
        )
      );
    }
    return provider
      .connect()
      .then(function () {
        return provider.publicKey.toString();
      });
  }

  function fetchSolBalance(publicKey) {
    var rpc = CONFIG.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
    return fetch(rpc, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getBalance",
        params: [publicKey],
      }),
    })
      .then(function (resp) {
        if (!resp.ok) throw new Error("Solana RPC request failed.");
        return resp.json();
      })
      .then(function (json) {
        if (!json || !json.result || typeof json.result.value !== "number") {
          throw new Error("Unexpected response from the Solana network.");
        }
        return json.result.value / 1e9; // lamports -> SOL
      });
  }

  var SAVED_KEY = "longtail100:savedBasket";

  function saveBasket(budget, risk, basket) {
    try {
      localStorage.setItem(
        SAVED_KEY,
        JSON.stringify({
          budget: budget,
          risk: risk,
          savedAt: new Date().toISOString(),
          basket: basket,
        })
      );
      return true;
    } catch (e) {
      return false;
    }
  }

  function loadSavedBasket() {
    try {
      var raw = localStorage.getItem(SAVED_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  /* ------------------------------------------------------------------ */
  /* DOM wiring (browser only)                                           */
  /* ------------------------------------------------------------------ */

  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }

  var state = {
    budget: 100,
    risk: "balanced",
    basket: [],
    meta: null,
    wallet: null, // { address, sol }
    loading: false,
  };

  function renderStatus(msg, isError) {
    var s = $("status");
    if (!s) return;
    s.textContent = msg || "";
    s.classList.toggle("status-error", !!isError);
  }

  function renderWallet() {
    var box = $("wallet-box");
    if (!box) return;
    box.innerHTML = "";
    if (!state.wallet) {
      var p = el(
        "p",
        "muted",
        "No wallet connected. Everything above works without one — connecting just shows your SOL balance and lets you save a basket on this device."
      );
      box.appendChild(p);
      var btn = el("button", "btn btn-secondary", "Connect Solana wallet");
      btn.id = "connect-btn";
      btn.addEventListener("click", onConnectWallet);
      box.appendChild(btn);
      return;
    }
    box.appendChild(
      el(
        "p",
        "",
        "Connected: " + shortAddress(state.wallet.address) + "  •  Balance: " +
          (state.wallet.sol !== null
            ? state.wallet.sol.toFixed(4) + " SOL"
            : "loading…")
      )
    );
    var saveBtn = el("button", "btn btn-secondary", "Save this basket on this device");
    saveBtn.addEventListener("click", onSaveBasket);
    box.appendChild(saveBtn);
    var saved = loadSavedBasket();
    if (saved) {
      box.appendChild(
        el(
          "p",
          "muted",
          "Saved basket from " +
            new Date(saved.savedAt).toLocaleString() +
            " (" +
            formatUsd(saved.budget) +
            " • " +
            saved.risk +
            ")."
        )
      );
    }
  }

  function renderBasket() {
    var wrap = $("results");
    if (!wrap) return;
    wrap.innerHTML = "";

    if (!state.basket.length) {
      wrap.appendChild(
        el("p", "muted", "No tokens matched right now. Try another risk level or refresh in a few minutes.")
      );
      return;
    }

    if (state.meta && state.meta.filterNote) {
      var note = el("p", "callout", state.meta.filterNote);
      wrap.appendChild(note);
    }

    var head = el("div", "basket-head");
    head.appendChild(
      el(
        "h2",
        "",
        "Your " + formatUsd(state.budget) + " basket — " + state.risk
      )
    );
    head.appendChild(
      el(
        "p",
        "muted",
        "Split evenly across " +
          state.basket.length +
          " long-tail tokens outside the top 100. Prices are live from CoinGecko" +
          (state.meta && state.meta.fetchedAt
            ? " — updated " + new Date(state.meta.fetchedAt).toLocaleTimeString()
            : "") +
          ". This is not financial advice."
      )
    );
    wrap.appendChild(head);

    var grid = el("div", "grid");
    state.basket.forEach(function (t) {
      var card = el("article", "card");

      var top = el("div", "card-top");
      var sym = el("span", "symbol", t.symbol);
      top.appendChild(sym);
      var chg = el(
        "span",
        "change " + (t.change24h >= 0 ? "up" : "down"),
        formatPct(t.change24h) + " / 24h"
      );
      top.appendChild(chg);
      card.appendChild(top);

      if (t.name) card.appendChild(el("p", "token-name", t.name));
      card.appendChild(
        el("p", "muted mono", "Token: " + shortAddress(t.address))
      );

      var alloc = el("div", "alloc");
      alloc.appendChild(el("div", "alloc-amount", formatUsd(t.allocationUsd)));
      alloc.appendChild(
        el(
          "div",
          "alloc-sub",
          t.allocationPct.toFixed(0) +
            "% of your budget  •  about " +
            (t.quantity !== null
              ? t.quantity.toLocaleString("en-US", { maximumFractionDigits: 2 })
              : "—") +
            " " +
            t.symbol
        )
      );
      card.appendChild(alloc);

      var dl = el("dl", "facts");
      var facts = [
        ["Price", formatPrice(t.priceUsd)],
        ["Liquidity", formatUsd(t.liquidityUsd)],
        ["24h volume", formatUsd(t.volume24hUsd)],
        ["Market value", t.marketCapUsd ? formatUsd(t.marketCapUsd) : "—"],
        [
          "Holders",
          t.holders !== null
            ? formatCount(t.holders)
            : state.meta && state.meta.enriched
              ? "unavailable"
              : hasApiKey()
                ? "unavailable"
                : "needs API key",
        ],
      ];
      facts.forEach(function (f) {
        var dt = el("dt", "", f[0]);
        var dd = el("dd", "", f[1]);
        dl.appendChild(dt);
        dl.appendChild(dd);
      });
      card.appendChild(dl);

      card.appendChild(el("p", "explain", explainToken(t)));
      var rn = riskNote(t);
      if (rn) card.appendChild(el("p", "risk-note", "Heads up: " + rn));

      if (t.poolAddress) {
        var a = el("a", "pool-link", "See this pool on GeckoTerminal ↗");
        a.href = "https://www.geckoterminal.com/solana/pools/" + t.poolAddress;
        a.target = "_blank";
        a.rel = "noopener";
        card.appendChild(a);
      }
      grid.appendChild(card);
    });
    wrap.appendChild(grid);
  }

  function setLoading(on) {
    state.loading = on;
    var btn = $("build-btn");
    if (btn) {
      btn.disabled = on;
      btn.textContent = on ? "Building your basket…" : "Build my basket";
    }
  }

  function onBuild() {
    if (state.loading) return;
    var budgetInput = $("budget");
    var budget = parseFloat(budgetInput ? budgetInput.value : 100);
    if (isNaN(budget) || budget < 10 || budget > 10000) {
      renderStatus("Please enter a budget between $10 and $10,000.", true);
      return;
    }
    var riskInput = document.querySelector('input[name="risk"]:checked');
    var risk = riskInput ? riskInput.value : "balanced";
    state.budget = budget;
    state.risk = risk;
    setLoading(true);
    renderStatus("Fetching live prices from CoinGecko…");
    loadBasket(budget, risk)
      .then(function (res) {
        state.basket = res.basket;
        state.meta = res.meta;
        setLoading(false);
        if (!res.basket.length) {
          renderStatus(
            "CoinGecko returned no matching tokens right now. Try another risk level.",
            true
          );
        } else {
          renderStatus(
            "Live data loaded — " +
              res.meta.poolCount +
              " trending Solana pools checked, top 100 excluded." +
              (res.meta.keyMode === "public" && !res.meta.enriched
                ? " (Full token names and holder counts need an API key on the server.)"
                : "")
          );
        }
        renderBasket();
        renderWallet();
      })
      .catch(function (err) {
        setLoading(false);
        renderStatus(
          "Could not load live data: " + (err && err.message ? err.message : err),
          true
        );
        state.basket = [];
        renderBasket();
      });
  }

  function onConnectWallet() {
    renderStatus("Waiting for your wallet…");
    connectWallet()
      .then(function (address) {
        state.wallet = { address: address, sol: null };
        renderWallet();
        renderStatus("Wallet connected. Reading your SOL balance…");
        return fetchSolBalance(address);
      })
      .then(function (sol) {
        if (state.wallet) state.wallet.sol = sol;
        renderWallet();
        renderStatus("Wallet connected — balance " + sol.toFixed(4) + " SOL.");
      })
      .catch(function (err) {
        renderStatus(
          "Wallet connection failed: " + (err && err.message ? err.message : err),
          true
        );
      });
  }

  function onSaveBasket() {
    if (!state.basket.length) {
      renderStatus("Build a basket first, then save it.", true);
      return;
    }
    if (saveBasket(state.budget, state.risk, state.basket)) {
      renderStatus("Basket saved on this device.");
      renderWallet();
    } else {
      renderStatus("Could not save the basket in this browser.", true);
    }
  }

  function init() {
    var buildBtn = $("build-btn");
    if (buildBtn) buildBtn.addEventListener("click", onBuild);
    var budgetInput = $("budget");
    if (budgetInput) {
      budgetInput.addEventListener("keydown", function (e) {
        if (e.key === "Enter") onBuild();
      });
    }
    renderWallet();
    onBuild(); // load the default $100 / Balanced basket immediately
  }

  // Browser: wire up on DOM ready. Node (verification): export the logic.
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", init);
    } else {
      init();
    }
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      CONFIG: CONFIG,
      hasApiKey: hasApiKey,
      parsePool: parsePool,
      filterCandidates: filterCandidates,
      buildBasket: buildBasket,
      explainToken: explainToken,
      riskNote: riskNote,
      formatUsd: formatUsd,
      formatPrice: formatPrice,
      formatPct: formatPct,
      loadBasket: loadBasket,
      fetchTop100Symbols: fetchTop100Symbols,
      fetchTrendingPools: fetchTrendingPools,
      fetchSolBalance: fetchSolBalance,
    };
  }
})();
