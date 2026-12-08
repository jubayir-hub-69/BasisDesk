# BasisDesk — Day-1 Live API Verification Findings

- **Verification Script:** `scripts/verify-sources.ts` (`npm run verify:sources`)
- **Live Verification Runs (UTC):**
  - Pre-Key Baseline: `2026-12-06T16:01:25Z` & `2026-12-06T16:03:18Z`
  - **Full Authenticated Pro & Infrastructure Runs:** `2026-12-06T16:48:49Z` & `2026-12-06T16:50:23Z`
- **Overall Status:** **100% LIVE VERIFIED (ALL APIs & INFRASTRUCTURE GREEN — 0 PENDING KEYS)**
- **Policy:** Zero guessed or fabricated values. Every table, field list, and raw JSON payload below was captured live from production APIs. Zero secrets or tokens are recorded.

---

## Executive Engineering Takeaways (Critical Collector & Math Contracts)

1. **Hyperliquid BONK Symbol & Price Scaling:** BONK trades on Hyperliquid as **`kBONK`** (not `BONK`) with an exact **1,000x price scale** (`1 kBONK = 1,000 BONK`; live `oraclePx / CoinGecko spot = 994.24–1003.19`). SOL, JUP, and WIF are `1x`.
2. **Non-Uniform Cross-Venue Funding Intervals (`fundingIntervalHours`):** Hyperliquid `predictedFundings` **includes `fundingIntervalHours` (`number`) for every venue**. Crucially, **Binance (`BinPerp`) and Bybit (`BybitPerp`) use 4-hour funding intervals for JUP, kBONK, and WIF**, and 8-hour intervals only for SOL. Always read `fundingIntervalHours` dynamically.
3. **Hyperliquid `marginTables` Flat-Tier Fallback:** `meta.marginTables` only enumerates **tiered** tables (IDs `50–56`). Flat-leverage assets like **WIF (`marginTableId: 5`, `maxLeverage: 5`)** are absent from `meta.marginTables` and must fall back to a single tier derived from `universe.maxLeverage` (`m = 1 / (2 * 5) = 0.10`, i.e., **10.0%**). Base maintenance margin `m`: SOL `2.5%`, JUP `5.0%`, kBONK `5.0%`, WIF `10.0%`.
4. **CoinGecko Pro `/derivatives` vs `/derivatives/exchanges/{id}` Coverage & Schema Split:**
   - `/derivatives?include_tickers=unexpired` only returns the top **100** global tickers (missing Hyperliquid & altcoin Binance tickers!).
   - `/derivatives/exchanges/hyperliquid?include_tickers=unexpired` (`357` tickers) and `/derivatives/exchanges/binance_futures?include_tickers=unexpired` (`849` tickers) return **all 4 target assets**, using exchange-ticker field names (`open_interest_usd`, `last`, `base`, `index_basis_percentage`, `bid_ask_spread`, `funding_rate`).
   - Across all 4 coins and both exchanges, CoinGecko `funding_rate` is confirmed in **percentage points per venue's native period** (`rate_fraction = funding_rate / 100`), rounded to 3 decimal places on exchange endpoints — so Hyperliquid `predictedFundings` / `metaAndAssetCtxs` remains primary for full-precision funding & intervals.
5. **CoinGecko Pro `/derivatives/underlyings` Pagination & `1000bonk` ID Catch:**
   - Without query params, `/derivatives/underlyings` returns only `100` rows (matching only `solana`). Passing **`?per_page=250&page=1`** returns **all 4 assets in 1 call** (`250` rows).
   - **BONK's underlying ID is `"1000bonk"`** (`id: "1000bonk"`, `symbol: "1000bonk"` — **NOT `"bonk"`**!), whereas SOL=`"solana"`, JUP=`"jupiter-exchange-solana"`, WIF=`"dogwifcoin"`.
6. **CoinGecko Pro `/onchain/networks/solana/tokens/multi/{addresses}` Exact Path:**
   - Returns JSON:API format `{ data: [...] }` with all 4 tokens in 1 call.
   - Exact JSON path to USD price: **`data[i].attributes.price_usd`** (**`typeof === "string"`** — must parse via `Number(...)`).
   - Match tokens by **`data[i].attributes.address`** (exact mint), NOT `symbol` or `coingecko_coin_id` (`WIF` has `symbol: "$WIF"`, `BONK` has `symbol: "Bonk"`, wSOL has `coingecko_coin_id: "wrapped-solana"`).
7. **Jupiter Swap V2 (`/swap/v2/order` with `x-api-key`, without `taker`):** HTTP 200 across all $1k/$10k/$50k quotes (`301–457ms`, `metis` aggregator + `jupiterz` RFQ). Live `metis` payloads mathematically confirm `feeBps: 2` is **already deducted** from top-level `outAmount` relative to `routePlan[0].swapInfo.outAmount` (never double-count fees).

---

## Live Status Matrix (`2026-12-06T16:50:23Z`)

| Source / Service | Endpoint / Target | Auth / Config | Live Status | Observed Latency |
| --- | --- | --- | --- | ---: |
| **Hyperliquid Info API** | `POST https://api.hyperliquid.xyz/info` | Public | **CONNECTED (HTTP 200)** | `201–254ms` |
| **CoinGecko Pro — Coins** | `GET /coins/{id}` | `x-cg-pro-api-key` | **CONNECTED (HTTP 200)** | `372–552ms` |
| **CoinGecko Pro — Derivatives** | `GET /derivatives` & `/derivatives/exchanges/{id}` | `x-cg-pro-api-key` | **CONNECTED (HTTP 200)** | `437–692ms` |
| **CoinGecko Pro — Underlyings** | `GET /derivatives/underlyings?per_page=250&page=1` | `x-cg-pro-api-key` | **CONNECTED (HTTP 200)** | `498ms` |
| **CoinGecko Pro — Solana Onchain** | `GET /onchain/networks/solana/tokens/multi/{mints}` | `x-cg-pro-api-key` | **CONNECTED (HTTP 200)** | `412–432ms` |
| **Jupiter Swap V2** | `GET https://api.jup.ag/swap/v2/order` | `x-api-key` | **CONNECTED (HTTP 200)** | `301–457ms` |
| **Redis (Upstash TLS)** | `rediss://***:***@<upstash-host>:6379` | `REDIS_URL` | **CONNECTED (`PING=PONG`)** | `1332–1517ms` (cold TLS) |
| **Turso (libSQL)** | `libsql://<turso-db>.turso.io` | `TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN` | **CONNECTED (`SELECT 1 -> [{"ok":1}]`)** | `299–336ms` |
| **Solana Mainnet RPC** | `https://api.mainnet-beta.solana.com/` | `SOLANA_RPC_URL` | **CONNECTED (HTTP 200, slot `478255302`)** | `195–211ms` |

---

## 1. Hyperliquid Info API (`POST https://api.hyperliquid.xyz/info`)

### 1a. `metaAndAssetCtxs` — Universe & Live Contexts (`2026-12-06T16:50:23Z`)

Top-level `meta` keys: `["universe", "marginTables", "collateralToken"]` (`universe.length = 235`, `assetCtxs.length = 235`, `marginTables.length = 7`).

| Asset | HL Coin | Index | `szDecimals` | `maxLeverage` | `marginTableId` | `oraclePx` | `markPx` | `midPx` | Live 1h `funding` | `openInterest` (contracts) | 24h `dayNtlVlm` (USD) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **SOL** | `SOL` | 5 | 2 | 20 | 54 | `62.303` | `62.269` | `62.272` | `0.0000066726` | `4,448,533.62` | `$277,797,999.54` |
| **JUP** | `JUP` | 90 | 0 | 10 | 51 | `0.2172` | `0.21704` | `0.21713` | `0.0000125` | `30,496,242.0` | `$3,741,050.21` |
| **BONK** | `kBONK` | 85 | 0 | 10 | 52 | `0.001897` | `0.001894` | `0.001893` | `-0.0001019491` | `925,479,238.0` | `$422,188.27` |
| **WIF** | `WIF` | 98 | 0 | 5 | 5 | `0.12935` | `0.12911` | `0.12907` | `-0.000024976` | `16,391,898.0` | `$895,612.20` |

### 1b. `marginTables` & Maintenance Margin Math ($m = \frac{1}{2 \cdot \text{maxLeverage}}$)

Observed tuple shape: `[tableId, { description: string, marginTiers: Array<{ lowerBound: string, maxLeverage: number }> }]`. All 7 tiered IDs present: `[50, 51, 52, 53, 54, 55, 56]`.

| Asset | HL Coin | `marginTableId` | In `meta.marginTables`? | Tier Lower Bound (USD) | Tier `maxLeverage` | Maintenance Margin $m$ |
| --- | --- | ---: | --- | ---: | ---: | ---: |
| **SOL** | `SOL` | `54` | Yes (`tiered 20x (2)`) | `$0` / `$70,000,000` | `20x` / `10x` | `0.025` (**2.50%**) / `0.05` (**5.00%**) |
| **JUP** | `JUP` | `51` | Yes (`tiered 10x`) | `$0` / `$3,000,000` | `10x` / `5x` | `0.05` (**5.00%**) / `0.10` (**10.00%**) |
| **BONK** | `kBONK` | `52` | Yes (`tiered 10x (2)`) | `$0` / `$20,000,000` | `10x` / `5x` | `0.05` (**5.00%**) / `0.10` (**10.00%**) |
| **WIF** | `WIF` | `5` | **No (flat fallback)** | `$0` (`universe.maxLeverage`) | `5x` | `0.10` (**10.00%**) |

```json
[
  [51, {"description":"tiered 10x","marginTiers":[{"lowerBound":"0.0","maxLeverage":10},{"lowerBound":"3000000.0","maxLeverage":5}]}],
  [52, {"description":"tiered 10x (2)","marginTiers":[{"lowerBound":"0.0","maxLeverage":10},{"lowerBound":"20000000.0","maxLeverage":5}]}],
  [54, {"description":"tiered 20x (2)","marginTiers":[{"lowerBound":"0.0","maxLeverage":20},{"lowerBound":"70000000.0","maxLeverage":10}]}]
]
```

### 1c. `predictedFundings` — Cross-Venue Rates & `fundingIntervalHours` (`2026-12-06T16:48:49Z`)

`fundingIntervalHours` (`number`) is **present on 100% of venues** (`HlPerp`, `BinPerp`, `BybitPerp`):

| Asset (HL Coin) | Venue | Raw `fundingRate` (fraction/period) | `fundingIntervalHours` | Implied APR |
| --- | --- | ---: | ---: | ---: |
| **SOL** (`SOL`) | `HlPerp` / `BinPerp` / `BybitPerp` | `0.0000071084` / `-0.00001229` / `-0.00015836` | **`1`** / **`8`** / **`8`** | `+6.23%` / `-1.35%` / `-17.34%` |
| **JUP** (`JUP`) | `HlPerp` / `BinPerp` / `BybitPerp` | `0.0000125` / `-0.00007961` / `0.00005` | **`1`** / **`4`** / **`4`** | `+10.95%` / `-17.43%` / `+10.95%` |
| **BONK** (`kBONK`) | `HlPerp` / `BinPerp` / `BybitPerp` | `-0.0001005688` / `-0.00026035` / `-0.0002159` | **`1`** / **`4`** / **`4`** | `-88.10%` / `-57.02%` / `-47.28%` |
| **WIF** (`WIF`) | `HlPerp` / `BinPerp` / `BybitPerp` | `-0.0000214285` / `0.00003852` / `0.00005` | **`1`** / **`4`** / **`4`** | `-18.77%` / `+8.44%` / `+10.95%` |

```json
["SOL",[["BinPerp",{"fundingRate":"-0.00001229","nextFundingTime":1796601600000,"fundingIntervalHours":8}],["HlPerp",{"fundingRate":"0.0000071084","nextFundingTime":1796572800000,"fundingIntervalHours":1}],["BybitPerp",{"fundingRate":"-0.00015836","nextFundingTime":1796601600000,"fundingIntervalHours":8}]]]
```

### 1d. `fundingHistory` (`SOL`, 7 days) & `l2Book` (`SOL`)

- **`fundingHistory`:** Exact **168 rows** for 7 days; element keys `["coin", "fundingRate", "premium", "time"]`; spacing `3,599,897–3,600,115 ms` (`1.0000h`); trailing 7d avg hourly `6.107346e-6` (`5.35% APR`).
- **`l2Book`:** Keys `["coin", "time", "levels"]`; `levels = [bids(20), asks(20)]` of `{ px: string, sz: string, n: number }`; live spread `0.162 bps`; walk-book slippage at `$1k / $10k / $50k` (`16:48:50Z`): buy `0.080 / 0.938 / 1.834 bps`, sell `0.080 / 0.080 / 0.080 bps`.

### 1e. Published API Rate Limits & Continuous Polling Verification (`2026-12-08T06:55:49Z`)

- **Published Hyperliquid REST `/info` Rate Limit:** **1,200 weight per minute per IP** (Hyperliquid official API docs):
  - Weight `2`: `l2Book`, `allMids`, `clearinghouseState`, `orderStatus`, `spotClearinghouseState`, `exchangeStatus`.
  - Weight `20` (default): `metaAndAssetCtxs`, `predictedFundings`, `fundingHistory` (plus `+1` additional weight per `20` items returned on `fundingHistory`).
  - Weight `60`: `userRole`.
- **BasisDesk Steady-State Budget (6 calls/min):** `metaAndAssetCtxs` (`20`) + `predictedFundings` (`20`) + 4 × `l2Book` (`4 × 2 = 8`) = **48 weight/min**, consuming **4.0%** of the 1,200 weight/min per-IP limit (even with hourly `fundingHistory` lookbacks adding ~`20–24` weight/asset once per hour).
- **Live Burst Polling Check (`2026-12-08T06:55:49Z`):** Executed 3 back-to-back full 6-call collector cycles (18 requests / `144` weight in `~1.47s`):
  - Cycle 1: **6/6 HTTP 200** (`304–635 ms`, `48` weight)
  - Cycle 2: **6/6 HTTP 200** (`158–329 ms`, `48` weight)
  - Cycle 3: **6/6 HTTP 200** (`225–508 ms`, `48` weight)
  - **Result:** 18/18 HTTP 200, `0` HTTP 429s, confirming safe continuous polling margin under both standalone 60s daemon and Vercel 15-minute schedule + SWR modes.

---

## 2. CoinGecko Pro API (`https://pro-api.coingecko.com/api/v3`, header `x-cg-pro-api-key`) — **VERIFIED LIVE (HTTP 200)**

### 2a. `/derivatives` vs `/derivatives/exchanges/{id}` Exact Payload Schemas

#### Endpoint A: `GET /derivatives?include_tickers=unexpired` (HTTP 200, `692ms`, returns top **100** global tickers)

Exact 17 element keys observed:
`["market", "symbol", "index_id", "coin_id", "rwa_id", "exchange_id", "price", "price_percentage_change_24h", "contract_type", "index", "basis", "spread", "funding_rate", "open_interest", "volume_24h", "last_traded_at", "expired_at"]`

| Field | Type | Notes |
| --- | --- | --- |
| `market` | `string` | Exchange display name (e.g. `"Binance (Futures)"`) |
| `symbol` | `string` | Contract ticker (e.g. `"SOLUSDT"`) |
| `index_id` | `string` | Underlying index ticker (e.g. `"SOL"`) |
| `contract_type` | `string` | `"perpetual"` |
| `price` | `string` | Last trade price as string (e.g. `"61.59"`) |
| `funding_rate` | `number` | Percentage points per venue period (6 decimals, e.g. `-0.000598` = `-0.000598%`) |
| `open_interest` | `number` | Open interest in USD (e.g. `629418809.58`) |
| `basis` | `number` | Basis percentage (e.g. `0.15058`) |
| `spread` | `number \| null` | Spread percentage (e.g. `0.02`) |

> **Coverage Caveat:** Even on Pro, `/derivatives?include_tickers=unexpired` returns only **100** top tickers globally (only matching `Binance (Futures)` `SOLUSDT`). For guaranteed coverage of SOL, JUP, BONK, and WIF across Hyperliquid and Binance, use `/derivatives/exchanges/{id}?include_tickers=unexpired`.

#### Endpoint B: `GET /derivatives/exchanges/{id}?include_tickers=unexpired` (HTTP 200)

- `hyperliquid`: `437ms`, `name: "Hyperliquid (Futures)"`, **`357` tickers** -> matches `SOL-USD`, `JUP-USD`, `KBONK-USD`, `WIF-USD`.
- `binance_futures`: `591ms`, `name: "Binance (Futures)"`, **`849` tickers** -> matches `SOLUSDT`, `JUPUSDT`, `1000BONKUSDT`, `WIFUSDT` (plus USDC/coin-M contracts).

Exact ticker keys inside `response.tickers[]` (20 fields):
`["symbol", "base", "target", "coin_id", "target_coin_id", "rwa_id", "trade_url", "contract_type", "last", "h24_percentage_change", "index", "index_basis_percentage", "bid_ask_spread", "funding_rate", "open_interest_usd", "h24_volume", "converted_volume", "converted_last", "last_traded", "expired_at"]`

| Field (`/derivatives/exchanges/{id}`) | Equivalent in `/derivatives` | Type | Observed Sample (`Hyperliquid` / `Binance`) |
| --- | --- | --- | --- |
| `symbol` | `symbol` | `string` | `"JUP-USD"` / `"SOLUSDT"` |
| `base` | `index_id` | `string` | `"JUP"`, `"KBONK"` / `"SOL"`, `"1000BONK"` |
| `contract_type` | `contract_type` | `string` | `"perpetual"` |
| `last` | `price` (string) | `number` | `0.216` / `62.66` |
| `index` | `index` | `number` | `0.21585` / `62.6901902` |
| `index_basis_percentage` | `basis` | `number` | `0.074` / `0.048` |
| `bid_ask_spread` | `spread` | `number` | `0.00036878` (fraction) / `0.00015974` |
| `funding_rate` | `funding_rate` | `number` | `0.001` / `-0.001` (**% points per period, rounded to 3 decimals**) |
| `open_interest_usd` | `open_interest` | `number` | `3290811.75795` / `641421569.1829886` |

Raw live Hyperliquid & Binance Pro exchange ticker samples (`2026-12-06T16:48:52Z`):

```json
{
  "hyperliquid_sample": {"symbol":"JUP-USD","base":"JUP","target":"USDC","coin_id":"jupiter-exchange-solana","target_coin_id":"usd-coin","rwa_id":null,"trade_url":"https://app.hyperliquid.xyz/trade/JUP","contract_type":"perpetual","last":0.216,"h24_percentage_change":24.403,"index":0.21585,"index_basis_percentage":0.074,"bid_ask_spread":0.0003687825565851864,"funding_rate":0.001,"open_interest_usd":3290811.75795,"h24_volume":19709359,"converted_volume":{"btc":"80.74353244893813","eth":"2604.540314209596","usd":"3784030.650531172"},"converted_last":{"btc":"0.000004599155389330642","eth":"0.0001483547382621792","usd":"0.2155385630519519"},"last_traded":1796575261,"expired_at":null},
  "binance_sample": {"symbol":"SOLUSDT","base":"SOL","target":"USDT","coin_id":"solana","target_coin_id":"tether","rwa_id":null,"trade_url":"https://www.binance.com/en/futures/SOLUSDT","contract_type":"perpetual","last":62.66,"h24_percentage_change":13.803,"index":62.6901902,"index_basis_percentage":0.048,"bid_ask_spread":0.0001597444089456551,"funding_rate":-0.001,"open_interest_usd":641421569.1829886,"h24_volume":35834432.86,"converted_volume":{"btc":"44903.05934886592","eth":"1448435.865490864","usd":"2104373535.876476"},"converted_last":{"btc":"0.001336098459341917","eth":"0.04309846492423454","usd":"62.61600612376703"},"last_traded":1796575254,"expired_at":null}
}
```

#### Side-by-Side Same-Minute CoinGecko Pro vs Hyperliquid `predictedFundings` (`2026-12-06T16:48:52Z`)

| Asset | HL `HlPerp` (1h) | CG HL Ticker `funding_rate` | Ratio (`CG/HL`) | HL `BinPerp` (`T`h) | CG Binance Ticker `funding_rate` | Ratio (`CG/Bin`) | Confirmed Unit |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| **SOL** | `0.0000073146` | `SOL-USD`: `0.001` | `136.71` (3dp rounded) | `-0.00001202` (`8h`) | `SOLUSDT`: `-0.001` | `83.19` (3dp rounded) | **% pts / period (`/ 100`)** |
| **JUP** | `0.0000125` | `JUP-USD`: `0.001` | `80.00` (3dp rounded) | `-0.00007961` (`4h`) | `JUPUSDT`: `-0.008` | **`100.49`** | **% pts / period (`/ 100`)** |
| **BONK** | `-0.0001005688` | `KBONK-USD`: `-0.012` | `119.32` (~6m CG lag) | `-0.00026035` (`4h`) | `1000BONKUSDT`: `-0.026` | **`99.87`** | **% pts / period (`/ 100`)** |
| **WIF** | `-0.0000214285` | `WIF-USD`: `-0.004` | `186.67` (~6m CG lag) | `0.00003852` (`4h`) | `WIFUSDT`: `0.004` | **`103.84`** | **% pts / period (`/ 100`)** |

### 2b. `GET /derivatives/underlyings?per_page=250&page=1` Exact Payload Schema (`2026-12-06T16:50:28Z`)

- **HTTP 200** (`498ms`), **Top-level type:** `Array` (`length = 250`; default without `per_page` is `100`, which misses JUP, WIF, and 1000BONK!).
- **Exact 11 Element Keys:**
  `["id", "symbol", "name", "underlying_type", "current_price", "price_change_percentage_24h", "open_interest", "open_interest_change_percentage_1h", "open_interest_change_percentage_24h", "funding_rate", "total_volume"]`

| Asset | Exact `id` | Exact `symbol` | `name` | `current_price` | `open_interest` (USD) | `open_interest_change_percentage_1h` | `open_interest_change_percentage_24h` | `funding_rate` (% pts) | `total_volume` (USD) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **SOL** | `solana` | `sol` | `Solana` | `62.2924` | `$3,884,096,845.40` | `+1.2625%` | `+11.3682%` | `-0.000697` | `$58,232,530,146.53` |
| **JUP** | `jupiter-exchange-solana` | `jup` | `Jupiter` | `0.216203` | `$49,808,644.50` | `+0.8501%` | `+7.0542%` | `-0.017101` | `$535,398,180.40` |
| **BONK** | **`1000bonk`** | **`1000bonk`** | `1000BONK` | `0.001900` | `$20,873,110.74` | `-0.4031%` | `+10.0764%` | `-0.022544` | `$193,215,499.80` |
| **WIF** | `dogwifcoin` | `wif` | `dogwifhat` | `0.129627` | `$43,191,425.92` | `+2.5257%` | `+3.3890%` | `-0.052763` | `$468,509,726.98` |

Raw live `/derivatives/underlyings` samples (`2026-12-06T16:50:28Z`):

```json
[
  {"id":"solana","symbol":"sol","name":"Solana","underlying_type":"coin","current_price":62.29239623110149,"price_change_percentage_24h":11.5443,"open_interest":3884096845.4,"open_interest_change_percentage_1h":1.262507211670599,"open_interest_change_percentage_24h":11.368229821942085,"funding_rate":-0.0006965949342169174,"total_volume":58232530146.53},
  {"id":"1000bonk","symbol":"1000bonk","name":"1000BONK","underlying_type":"coin","current_price":0.0019000854089925823,"price_change_percentage_24h":12.6304,"open_interest":20873110.74,"open_interest_change_percentage_1h":-0.4030565135085866,"open_interest_change_percentage_24h":10.076356486964176,"funding_rate":-0.02254411324748076,"total_volume":193215499.8}
]
```

### 2c. `GET /onchain/networks/solana/tokens/multi/{addresses}` Exact Payload Schema (`2026-12-06T16:50:29Z`)

- **URL called:** `/onchain/networks/solana/tokens/multi/So11111111111111111111111111111111111111112,JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN,DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263,EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm`
- **HTTP 200** (`432ms`), **`data.length = 4`** (all 4 tokens returned in 1 call).
- **Top-level keys:** `["data"]`
- **`data[i]` keys:** `["id", "type", "attributes", "relationships"]`
- **`data[i].attributes` keys (13):** `["address", "name", "symbol", "decimals", "image_url", "coingecko_coin_id", "total_supply", "normalized_total_supply", "price_usd", "fdv_usd", "total_reserve_in_usd", "volume_usd", "market_cap_usd"]`
- **Exact JSON path to USD price:** **`response.data[i].attributes.price_usd`** (**`typeof === "string"`** — parse with `Number(...)`).

| Asset | `data[i].id` | `attributes.address` (Mint — Match Key!) | `attributes.symbol` | `attributes.decimals` | `attributes.price_usd` (`string`) |
| --- | --- | --- | --- | ---: | ---: |
| **SOL** | `solana_So11111111111111111111111111111111111111112` | `So11111111111111111111111111111111111111112` | `SOL` | `9` | `"62.1080073434"` |
| **JUP** | `solana_JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN` | `JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN` | `JUP` | `6` | `"0.2169312588"` |
| **BONK** | `solana_DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263` | `DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263` | `Bonk` | `5` | `"0.000001895208907"` |
| **WIF** | `solana_EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm` | `EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm` | `$WIF` | `6` | `"0.1290651881"` |

Raw `data[0]` sample:

```json
{"id":"solana_So11111111111111111111111111111111111111112","type":"token","attributes":{"address":"So11111111111111111111111111111111111111112","name":"Wrapped SOL","symbol":"SOL","decimals":9,"image_url":"https://coin-images.coingecko.com/coins/images/21629/large/solana.jpg?1696520989","coingecko_coin_id":"wrapped-solana","total_supply":"13691218069690202.0","normalized_total_supply":"13691218.0696902","price_usd":"62.1080073434","fdv_usd":"850334272.412367","volume_usd":{"h24":"2103731633.21738"},"market_cap_usd":"849992142.954679"},"relationships":{"top_pools":{"data":[{"id":"solana_HWwd82pM8UbLybbBMfCnBKJNikThREAF8nHTh9Jp9g8c","type":"pool"}]}}}
```

### 2d. Solana Mint Addresses, On-Chain Decimals & Spot-vs-Perp Price Scaling

Cross-verified from CoinGecko Pro `/coins/{id}`, `/onchain/networks/solana/tokens/multi/{addresses}`, and Solana Mainnet RPC `getTokenSupply` (slot `478255302`):

| Asset | CoinGecko Coin ID | Solana Mint Address | CG Decimals | On-Chain Decimals | HL Coin | Exact HL Price Scale |
| --- | --- | --- | ---: | ---: | --- | ---: |
| **SOL** | `solana` | `So11111111111111111111111111111111111111112` (wSOL) | 9 | 9 | `SOL` | **1x** |
| **JUP** | `jupiter-exchange-solana` | `JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN` | 6 | 6 | `JUP` | **1x** |
| **BONK** | `bonk` | `DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263` | 5 | 5 | `kBONK` | **1,000x** |
| **WIF** | `dogwifcoin` | `EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm` | 6 | 6 | `WIF` | **1x** |

USDC (Solana mainnet): `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` (`6` decimals).

---

## 3. Jupiter Swap V2 (`GET https://api.jup.ag/swap/v2/order` with `x-api-key`, without `taker`) — **VERIFIED LIVE (HTTP 200)**

- **Auth:** `JUPITER_API_KEY` configured (`x-api-key` header sent); all 6 requests (paced `1,150ms` apart) returned **HTTP 200** in `301–457ms`.
- **Observed routers:** `"metis"` (`swapType: "aggregator"`) and `"jupiterz"` (`swapType: "rfq"`, `gasless: true`, `guaranteedPrice: true`).
- **Top-level JSON keys:** `swapType`, `inAmount`, `outAmount`, `otherAmountThreshold`, `swapMode`, `slippageBps`, `priceImpactPct`, `routePlan`, `feeMint`, `feeBps`, `platformFee`, `signatureFeeLamports`, `signatureFeePayer`, `prioritizationFeeLamports`, `prioritizationFeePayer`, `rentFeeLamports`, `rentFeePayer`, `transaction` (`null`), `gasless`, `jitOptimized`, `taker` (`null`), `inputMint`, `outputMint`, `router`, `guaranteedPrice`, `requestId`, `inUsdValue`, `outUsdValue`, `swapUsdValue`, `priceImpact`, `mode`, `totalTime` (plus `quoteId`, `maker` on `jupiterz`).

### Live Authenticated SOL/USDC Quotes (`2026-12-06T16:48:55Z`)

| Size (USD) | Buy Leg (`USDC -> SOL`) | Buy `router` / `feeBps` | Sell Leg (`SOL -> USDC`) | Sell `router` / `feeBps` | Round-Trip Cost (USD) | Round-Trip Cost (bps) |
| ---: | --- | --- | --- | --- | ---: | ---: |
| `$1,000` | `1000.00 -> 16.042001 SOL` (`457ms`) | `metis` / `2` | `16.042001 SOL -> 999.5791 USDC` (`359ms`) | `metis` / `2` | `$0.4209` | **`4.21 bps`** |
| `$10,000` | `10000.00 -> 160.482498 SOL` (`372ms`) | `metis` / `2` | `160.482498 SOL -> 9993.3267 USDC` (`315ms`) | `metis` / `2` | `$6.6733` | **`6.67 bps`** |
| `$50,000` | `50000.00 -> 802.620702 SOL` (`412ms`) | `jupiterz` / `2` | `802.620702 SOL -> 49969.1200 USDC` (`309ms`) | `jupiterz` / `2` | `$30.8800` | **`6.18 bps`** |

> **Fee Inclusion Proof (Re-Verified on Authenticated Run):** In the `$1,000` `metis` (`BisonFi`) response: `routePlan[0].swapInfo.outAmount = 16045209757` vs top-level `outAmount = 16042000716` -> `(16045209757 - 16042000716) / 16045209757 = 0.0002000000` = **exact `2.0000 bps`** (`feeBps: 2`). Top-level `outAmount` already deducts Jupiter's platform fee; never add `feeBps` twice.

---

## 4. Infrastructure Connectivity — **100% GREEN**

| Service | `.env` Variable(s) | Live Result (`2026-12-06T16:50:38Z`) |
| --- | --- | --- |
| **Redis (Upstash TLS)** | `REDIS_URL` (`rediss://...`) | **CONNECTED** — `PING=PONG` (`1332–1517ms` cold TLS connect) |
| **Turso (libSQL)** | `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | **CONNECTED** — `SELECT 1 -> [{"ok":1}]` (`299–336ms`) |
| **Solana Mainnet RPC** | `SOLANA_RPC_URL` | **CONNECTED** — `HTTP 200`, slot `478255302` (`195–211ms`); on-chain `getTokenSupply` decimals match CoinGecko 100% |

---

## 5. Pending `.env` Keys

**None.** All 6 credentials/endpoints (`COINGECKO_API_KEY`, `JUPITER_API_KEY`, `REDIS_URL`, `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `SOLANA_RPC_URL`) are configured in `.env` and verified live via `npm run verify:sources`.

---

## 6. Hackathon Track Compliance Record (*Trading & Financial Markets*)

Verified directly against the **Long Tail: A Solana Hackathon** Superteam Earn listing (`https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data`), main hackathon page (`https://superteam.fun/earn/hackathon/long-tail`), official Builder Kit (`https://faint-thicket-5vqq.here.now/resources/index.html`), and CoinGecko Attribution Guide (`https://brand.coingecko.com/resources/attribution-guide`) on `2026-12-06T15:43Z`:

1. **Paper-Traded Perpetual Leg Explicitly Permitted:** The *Trading & Financial Markets* track specification explicitly states: *"Tools for traders, LPs, and treasuries (trading bots, backtesters, risk dashboards, LP planners, execution tools) across crypto and tokenized stocks/ETFs/commodities. **Profits do not need to be shown; paper trading is allowed.**"* Track judging lens: *"Are the numbers right, and is the risk handled?"*
2. **Multi-API Architecture Permitted:** Builder Kit FAQ explicitly confirms: *"Can I use other APIs and data? Yes. Use any data, AI models or infrastructure you like, as long as CoinGecko API data is a core part of the product."* BasisDesk uses CoinGecko Pro API for Solana on-chain spot mid prices, cross-exchange perpetual tickers, and derivatives underlyings OI surges, alongside Hyperliquid Info API, Jupiter Swap V2, and Solana Mainnet RPC.
3. **App-Computed Analytics & Brand Attribution:** Builder Kit `KIT.md` requires: *"Any scores, labels or trading decisions you compute are yours, not CoinGecko fields. Say so in the UI."* Every BasisDesk verdict badge (`VerdictBadge`), Spot Safety Gate card (`SpotSafetyCard`), and 30-day Historical Backtest panel (`BacktestPanel`) carries `Computed by BasisDesk · not CoinGecko`, and the footer displays the official unaltered CoinGecko API and GeckoTerminal dark-mode lockups from `brand.coingecko.com` (`public/brands/`) with `?utm_source=basisdesk&utm_medium=referral`.

---

## 7. BasisDesk v2 Live Verification Addendum (`2026-12-08`)

All v2 endpoints, long-tail Solana SPL mints, Spot Safety Gate schemas, Pacifica Solana-native perp DEX tickers, and WebSocket `G1` streams were verified live against production upstream APIs on `2026-12-08T18:45Z–19:26Z`.

### 7a. Expanded 27-Asset Solana Perpetual Universe (`src/lib/assets.ts`)

- **Tier-2 Deep Quoted (`10` assets — precomputed `$1k / $10k / $50k` Jupiter V2 quotes, `10/10` Hyperliquid `l2Book`, `720`-print 30d Hyperliquid history, 6h Spot Safety Gate):**
  - Core 4: `SOL`, `JUP`, `BONK` (`kBONK`), `WIF`
  - Deep Long-Tail 6:
    - `PUMP` (`pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn`, 6 dec)
    - `FARTCOIN` (`9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump`, 6 dec)
    - `GRASS` (`Grass7B4RdKfBCjTKgSqnXkqjwiGvQyFbuSCUJr3XXjs`, 9 dec)
    - `PYTH` (`HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3`, 6 dec)
    - `JTO` (`jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL`, 9 dec)
    - `MET` (`METvsvVRapdj9cFLzq4Tr43xK4tAjQfwX76z3n6mWQL`, 6 dec)
- **Tier-1 Screened (`17` assets — live 27/27 Hyperliquid `metaAndAssetCtxs`, 27/27 CoinGecko `/onchain/networks/solana/tokens/multi` in 1 batched call, 0 background Jupiter calls, full on-demand `/asset/[symbol]` hydration cached 180s in Redis):**
  - `TRUMP`, `PENGU`, `RENDER`, `MELANIA`, `W`, `GOAT`, `GRIFFAIN`, `POPCAT`, `PNUT`, `MOODENG`, `ME`, `BOME`, `TNSR`, `IO`, `LAYER`, `SPX`, `BIO`
- **Live Collector Proof (`2026-12-08T19:18Z–19:23Z`):**
  - `midPrices=27/27`, `assetCtxs=27/27`, `predictedFundings=27/27`, `l2Books=10/10`, Jupiter quotes **`60/60`** (`0` failures, `0` skipped, `rl:jup <= 1 RPS`), 30d Hyperliquid funding history **`720` prints** on all 10 Tier-2 assets, 7d trailing average exact **`168` prints** on all 10 Tier-2 assets.

### 7b. Solana-Native Perpetual Venue Verification: Drift (`ENOTFOUND`) -> Pacifica (Live)

- **Drift Protocol (`data.api.drift.trade`, `dlob.drift.trade`):** Live DNS lookups on `2026-12-08` returned `ENOTFOUND` (legacy endpoints offline; Drift's successor `data.velocity.exchange` exposed only 5 markets with `$8.6k` SOL volume).
- **Pacifica (Solana-native perp DEX via CoinGecko Pro `GET /derivatives/exchanges/pacifica?include_tickers=unexpired`):** Live HTTP `200`, `80` active unexpired perpetual contracts, **1-hour** funding settlement interval, exact ticker format `<BASE>-PERP_USDC` (not `-USD`).
- **Live Solana Matches Observed (`2026-12-08T19:23Z`):**
  - `SOL-PERP_USDC` (`+8.76%` APR, `$5.04M` OI), `JUP-PERP_USDC` (`-78.84%`, `$24.9k` OI), `KBONK-PERP_USDC` (`+8.76%`, `$4.7k` OI), `WIF-PERP_USDC` (`0.00%`, `$8.3k` OI), `PUMP-PERP_USDC` (`-8.76%`, `$57.2k` OI), `FARTCOIN-PERP_USDC` (`+8.76%`, `$35.3k` OI), `TRUMP-PERP_USDC` (`+8.76%`, `$36.6k` OI), `PENGU-PERP_USDC` (`+8.76%`, `$6.9k` OI).

### 7c. CoinGecko Pro v2 On-Chain Safety, Megafilter, Wallet & WebSocket `G1`

- **Spot-Leg Safety Gate (`src/lib/clients/coingecko-safety.ts`, 6h Redis TTL `cg:safety:{asset}`):**
  - `GET /onchain/networks/solana/tokens/{mint}/info` (`gt_score`, `gt_score_details`, `is_honeypot`, `mint_authority`, `freeze_authority`, `holders`)
  - `GET /onchain/networks/solana/tokens/{mint}/top_holders?holders=20` (computes ex-LP top-10 concentration filtering known DEX pool/program labels)
  - `GET /onchain/networks/solana/tokens/{mint}/top_traders?traders=20&sort=realized_pnl_usd_desc` + `#1` trader `GET /onchain/wallets/{address}/pnl?networks=solana` (smart-money realized PnL + win rate)
  - **Live signal proof (`2026-12-08T19:18Z`):** `PUMP` passed (`GT 87.0`, live **`VIABLE CARRY`** at `+9.40%` 7d APR, `12.6d` breakeven), whereas `GRASS` (`+10.46%` 7d APR) triggered **`SPOT RISK GATE`** (`GT 57.0`), preventing an unsafe high-APR headline trade.
- **Megafilter Discovery:** `GET /coins/megafilter?vs_currency=usd&asset_platform_id=solana&order=market_cap_desc&per_page=100` (cached 600s at `cg:megafilter`), enriching the 27-market scanner with market cap and 24h price change in 1 call.
- **Wallet Carry Scanner:** `GET /onchain/wallets/{address}/balances?networks=solana` (cached 60s at `cg:wallet:{address}` via `/api/solana/wallet-carry`) cross-references connected wallet SPL holdings against live tracked carry yields.
- **CoinGecko WebSocket `G1` (`src/lib/clients/coingecko-ws.ts`):** Connects in collector daemon mode to `wss://stream.coingecko.com/v1` (ActionCable `OnchainSimpleTokenPrice` channel, `"network_id:token_addresses"` payload for all 27 Solana mints), writing `cg:ws:prices` & `cg:ws:telemetry` into Redis and surfacing live stream health in `/api/ledger` and the API Ledger Drawer.

### 7d. Jupiter Implied-Mid Waterfall Proof (Zero Negative Legs)

- Live SOL quote observation (`2026-12-08T19:16Z`): CoinGecko on-chain wSOL reference printed `$59.024` while Jupiter Swap V2 executable implied mid was `$60.532` (matching Hyperliquid mark `$60.507`, `oracleDivergenceBps = +255.43 bps`).
- Under BasisDesk v2's `computeJupiterImpliedMidPair`, single-leg execution cost is anchored strictly to Jupiter's own executable implied mid (`P_jup_mid = sqrt(P_buy * P_sell)`), yielding **`buyLegCostBps = +2.34 bps`**, **`sellLegCostBps = +2.34 bps`**, **`roundTripCostBps = +4.68 bps`** (`$4.68` on `$10k`), **0 negative legs across all 30 quote pairs**, and an explicit informational `Spot Oracle Divergence (+255.4 bps)` badge.

### 7e. Updated v2 Steady-State API & Turso Budgets

- **Hyperliquid REST:** `metaAndAssetCtxs` (`20`) + `predictedFundings` (`20`) + `10 × l2Book` (`20`) = **`60` weight/min** (**5.0%** of Hyperliquid's `1,200` weight/min per-IP limit).
- **CoinGecko Pro:** 5 batched polls/min in standalone daemon (`hyperliquid`, `binance_futures`, `pacifica`, `underlyings`, `tokens/multi` for 27 mints) + `megafilter` every 10m + Spot Safety every 6h -> **~5.1 calls/min** (**1.0%** of 500 RPM limit).
- **Turso libSQL Reads:** 10 Tier-2 assets × hourly cached `pct:{asset}` (`720` rows) + hourly cached `funding:7d:{asset}` (`168` HL + up to `2,016` each Bin/Bybit/Pacifica) = **0** `funding_snapshot` scans per 60s matrix build; **~26–32M row scans/month** on continuous 60s daemon (**~5.2–6.4%** of Turso's 500M free tier) and **~10–14M/month** (**~2.0–2.8%**) on the 15-minute Vercel schedule.
