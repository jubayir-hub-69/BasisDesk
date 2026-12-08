# BasisDesk — Solana Spot-Perp Carry Calculator & Paper Execution Desk

> **Long Tail: A Solana Hackathon** — *Trading & Financial Markets Track*

**BasisDesk** is an institutional-grade Solana cash-and-carry workbench for **`SOL`**, **`JUP`**, **`BONK`**, and **`WIF`**. Instead of quoting misleading headline funding APRs, BasisDesk computes **real net carry** after live **Jupiter Swap V2** spot execution quotes, **Hyperliquid** taker fees and live L2 order-book slippage, dynamically normalized cross-venue funding (**Hyperliquid**, **Binance**, **Bybit**), live **`marginTables`** isolated-short liquidation stress, a **Squeeze Radar** powered by 30-day empirical funding percentiles and 24-hour open-interest surges, a **multi-user Paper Execution Blotter** with live Hyperliquid settled funding print reconciliation, and optional **non-custodial Solana Mainnet Jupiter V2 spot leg execution**.

---

## Live Application Screenshots

All screenshots below were captured live against production CoinGecko Pro, Hyperliquid, Jupiter Swap V2, Redis, and Turso feeds (full-page 1440px desktop captures, dark institutional UI).

### 1. Carry Matrix (`/`)
*Live SOL / JUP / BONK / WIF carry matrix with interactive size (`$1k / $10k / $50k`) and leverage (`2x / 3x / 5x`) controls, trailing 7-day vs. current funding comparison, round-trip Jupiter + Hyperliquid friction, breakeven days, annualized ROC, Squeeze Radar strip, and deterministic BasisDesk verdicts.*

![BasisDesk Carry Matrix](docs/screenshots/01-carry-matrix.png)

### 2. Asset Detail — SOL (`/asset/SOL`)
*Itemized spot + perp cost waterfall, cross-venue funding table (Hyperliquid 1h vs. Binance/Bybit 8h), 30-day Hyperliquid funding history & Squeeze Radar percentile chart, and live `marginTables` liquidation stress matrix (`2x / 3x / 5x` across `+20%` and `+40%` shocks).*

![BasisDesk SOL Asset Detail](docs/screenshots/02-asset-detail-sol.png)

### 3. Asset Detail — WIF (`/asset/WIF`)
*Long-tail meme-asset carry analysis demonstrating live 4-hour Binance/Bybit funding interval normalization, wider Jupiter/Hyperliquid execution friction, and WIF's flat `5x` (`10.0%` maintenance margin) liquidation stress tier.*

![BasisDesk WIF Asset Detail](docs/screenshots/03-asset-detail-wif.png)

### 4. Multi-User Paper Execution Blotter (`/blotter`)
*Isolated per-user/per-wallet paper carry positions marked against live CoinGecko spot mid and Hyperliquid perp mark prices, with itemized entry/exit friction, distance-to-liquidation monitoring, and 1-click Hyperliquid settled funding print reconciliation.*

![BasisDesk Paper Blotter](docs/screenshots/04-paper-blotter.png)

---

## Architecture

BasisDesk strictly decouples **upstream market data ingestion** from **user-facing web requests** using a standalone collector, a Redis hot cache, and a Turso (libSQL) persistence and fallback layer.

```mermaid
flowchart LR
  subgraph Upstream["Upstream Market & On-Chain APIs (Server-Only)"]
    CG["CoinGecko Pro API\n(/derivatives/exchanges, /underlyings,\n/onchain/networks/solana/tokens/multi)"]
    HL["Hyperliquid Info API\n(metaAndAssetCtxs, predictedFundings,\nfundingHistory, l2Book)"]
    JUP["Jupiter Swap V2 API\n(/swap/v2/order & /swap/v2/execute)"]
    RPC["Solana Mainnet RPC\n(getBalance, getTokenAccountsByOwner)"]
  end

  subgraph Collector["Standalone Collector (src/collector/index.ts)"]
    JOBS["Scheduled Jobs\nCG/HL/Matrix 60s · Jupiter 120s\nTurso 300s · Backfill/Pct/7dAvg/Accrual 3600s"]
    RL["Redis Lua Token Bucket\n(rl:jup <= 1 RPS)"]
    LOCKS["Single-Flight Locks\n(lock:* SET NX PX)"]
  end

  subgraph Storage["Hot Cache & Durable Persistence"]
    REDIS["Redis Hot Cache\n(carry:matrix, 11 key namespaces,\n500-entry API ledger, 15s sol:bal)"]
    TURSO["Turso libSQL\n(funding_snapshot, quote_snapshot,\npaper_position, paper_funding,\nmatrix_snapshot stale fallback)"]
  end

  subgraph Web["Next.js Web App & Non-Custodial Wallet"]
    API["Next.js Route Handlers\n(/api/matrix, /api/assets/[symbol],\n/api/blotter/*, /api/ledger, /api/health,\n/api/solana/balances, /api/swap/*)"]
    UI["BasisDesk UI\n(Carry Matrix, Asset Detail,\nPaper Blotter, API Ledger Drawer)"]
    WALLET["Solana Mainnet Wallet\n(Wallet Standard: Phantom / Solflare / Backpack\nNon-Custodial VersionedTransaction Signing)"]
  end

  CG --> JOBS
  HL --> JOBS
  JUP --> RL --> JOBS
  LOCKS --> JOBS
  JOBS --> REDIS
  JOBS --> TURSO

  REDIS --> API
  TURSO --> API
  RPC --> API
  API --> RL
  API --> UI
  WALLET <--> UI
```

### Why Multi-User Web Traffic Never Hits Upstream Rate Limits

- **Non-blocking read path with single-flight stale-while-revalidate:** `GET /api/matrix`, `GET /api/assets/[symbol]`, `GET /api/health`, and `GET /api/ledger` return immediately from Redis (`carry:matrix`, `pct:*`, `ledger`) and indexed Turso primary-key lookups without blocking on upstream APIs. On Vercel serverless deployments, `GET /api/matrix` (`src/app/api/matrix/route.ts`) optionally schedules a **non-blocking** Next.js `after()` stale-while-revalidate refresh (`src/lib/server/background-collector.ts`) only when the snapshot is stale or `>= 75s` old — strictly gated by a `60s` Redis cooldown (`bg:ts:last_run`), a `120s` Jupiter batch cooldown (`bg:ts:last_jup`), and a distributed single-flight lock (`lock:cloud-collect`) so 1 or 1,000 concurrent users trigger at most one background refresh. A 15-minute **Vercel Schedule** (`POST /api/schedules/collect` configured in `vercel.json`, deduplicated via `sched:exec:*`) also keeps caches fresh 24/7 even with zero active traffic.
- **Distributed `rl:jup` Lua token bucket:** Both the background collector (24 quotes per 120s cycle) and interactive Mainnet spot swap routes (`POST /api/swap/order`, `POST /api/swap/execute`) acquire a token from the same atomic Redis Lua script (`rl:jup`, using Redis server `TIME` to eliminate cross-process clock drift) enforcing `<= 1 RPS`.
- **Single-flight collector locks:** Every collector job acquires a `lock:{job}` (`SET NX PX`) lease with token-verified Lua release so concurrent instances never duplicate upstream polls.
- **Graceful Turso stale fallback:** Every matrix build writes both Redis `carry:matrix` (120s TTL) and single-row Turso `matrix_snapshot (id = 1)`. If Redis is cold or temporarily unreachable, `GET /api/matrix` and `GET /api/assets/[symbol]` seamlessly fall back to Turso, set `stale: true` and `dataSource: "turso_fallback"`, and display both the amber **Stale data · Turso fallback** banner (`StaleBanner`) and the all-viewport header freshness chip (`Data is X min old` / `Stale · Xm` on mobile) with the saved UTC snapshot timestamp instead of failing.

### Redis Key Map & Turso Schema

| Layer | Key / Table | TTL / Indexing | Purpose |
| --- | --- | --- | --- |
| **Redis** | `carry:matrix` | `120s` | Precomputed matrix snapshot (assets, venues, 24 quotes, 36 verdicts, source timestamps) |
| **Redis** | `cg:derivatives` | `60s` | Cached CoinGecko Pro Hyperliquid/Binance tickers + Solana on-chain spot mid prices |
| **Redis** | `cg:underlyings` | `60s` | Cached CoinGecko Pro derivatives underlyings (OI, 1h & 24h OI deltas) |
| **Redis** | `hl:ctx` | `60s` | Cached Hyperliquid `assetCtxs`, `predictedFundings`, and L2 order-book slippage summaries |
| **Redis** | `hl:meta` | `3600s` | Cached Hyperliquid `universe` metadata and live `marginTables` tiers |
| **Redis** | `jup:quote:{asset}:{sizeUsd}:{side}` | `180s` | Real Jupiter Swap V2 quotes (`4 assets × 3 sizes × 2 sides = 24 keys`) |
| **Redis** | `pct:{asset}` | `3600s` | Hourly empirical 30-day Hyperliquid funding percentile cache |
| **Redis** | `funding:7d:{asset}` | `3600s` | Hourly 7-day trailing average funding cache across Hyperliquid, Binance, and Bybit |
| **Redis** | `lock:{job}` / `lock:cloud-collect` | `30–240s` | Single-flight job and cloud-collector execution locks (`SET NX PX` + Lua compare-and-delete) |
| **Redis** | `bg:ts:{last_run,last_jup,turso_snap,hourly}` | `24h` | Cooldown timestamps throttling non-blocking `after()` SWR refreshes on Vercel |
| **Redis** | `sched:exec:{executionId}` | `3600s` | Idempotency deduplication keys for Vercel Schedule `POST /api/schedules/collect` runs |
| **Redis** | `rl:jup` | No TTL | Atomic Lua token bucket hash (`tokens`, `last_refill_ms`) enforcing Jupiter `<= 1 RPS` |
| **Redis** | `ledger` | Capped `500` | Atomic `LPUSH` + `LTRIM 0 499` observability feed of live upstream & cached balance calls |
| **Redis** | `ledger:cache_stats` | No TTL | Atomic `HINCRBY` lifetime telemetry counters (`redis_read_hits`, `turso_fallbacks`, `upstream_misses`, `entry_hits`) |
| **Redis** | `sol:bal:{wallet}` | `15s` | Short-lived server-proxied Solana Mainnet wallet balance cache |
| **Turso** | `funding_snapshot` | `PK (asset, venue, ts)` `WITHOUT ROWID` | 30-day Hyperliquid settled hourly funding backfill + cross-venue 5m snapshots |
| **Turso** | `quote_snapshot` | `PK (asset, size_usd, side, ts)` `WITHOUT ROWID` | Historical Jupiter Swap V2 quote friction snapshots |
| **Turso** | `paper_position` | `PK (id)` + `(owner_id, opened_at)` | Multi-user / wallet-scoped paper carry blotter positions |
| **Turso** | `paper_funding` | `PK (position_id, ts)` `WITHOUT ROWID` | Idempotent hourly Hyperliquid settled funding prints accrued per paper position |
| **Turso** | `matrix_snapshot` | `PK (id = 1)` | Single-row durable fallback snapshot served when Redis is cold or unavailable |

---

## Methodology & Exact Formulas

Every calculation lives in pure, deterministic, unit-tested modules under `src/lib/math/` with live-verified venue contracts documented in [`docs/day1-findings.md`](docs/day1-findings.md).

### Step 1 — Cross-Venue Funding Normalization (`src/lib/math/funding.ts`)

Given a raw venue funding rate $r$ (decimal fraction per settlement period) and settlement interval $T$ in hours:

$$h = \frac{r}{T}, \qquad D = N \cdot h \cdot 24, \qquad \text{APR} = h \cdot 24 \cdot 365$$

- **Live-verified non-uniform funding intervals:** Hyperliquid settles every **1h**, whereas live `predictedFundings` verification proved **Binance (`BinPerp`) and Bybit (`BybitPerp`) settle every 4h for `JUP`, `kBONK`, and `WIF`**, and **8h for `SOL`**. BasisDesk reads `fundingIntervalHours` dynamically on every poll instead of hardcoding 8h.
- **`kBONK` 1,000× contract scaling:** BONK trades on Hyperliquid as `kBONK` (`1 kBONK = 1,000 BONK`) and on CoinGecko underlyings as `1000bonk`. Perp mark, oracle, and index prices are divided by `1000` to align exactly with 1-token Solana spot pricing.
- **CoinGecko percentage-point normalization:** CoinGecko `funding_rate` values are reported in percentage points per venue period and converted strictly via $r = \text{funding\_rate} / 100$.
- **Trailing 7-day average vs. current rate:** All primary carry metrics and verdicts use the **trailing 7-day arithmetic mean hourly rate** (168-hour window computed with Kahan compensated summation from Turso `funding_snapshot` prints), while the live current/predicted hourly rate is displayed side-by-side so transient funding spikes never distort viability verdicts.

### Step 2 — Net Round-Trip Friction (`src/lib/math/friction.ts`)

$$F = C_{\text{spot}} + 2 \cdot N \cdot (f_{\text{taker}} + s_{\text{perp}}) + C_{\text{fixed}}$$

- **Real Jupiter Swap V2 spot friction ($C_{\text{spot}}$):** Evaluated across `$1,000`, `$10,000`, and `$50,000` for both buy (`USDC → token`) and sell (`token → USDC`) legs against the CoinGecko Solana on-chain mid price $P_{\text{mid}}$:
  - Buy leg: $C_{\text{buy}} = \text{in}_{\text{USDC}} - \text{out}_{\text{token}} \cdot P_{\text{mid}}$
  - Sell leg: $C_{\text{sell}} = \text{in}_{\text{token}} \cdot P_{\text{mid}} - \text{out}_{\text{USDC}}$
  - **Zero fee double-counting:** Live payload inspection (`docs/day1-findings.md`) mathematically verified that Jupiter Swap V2's platform fee (`feeBps`) is **already deducted inside top-level `outAmount`** relative to `routePlan[0].swapInfo.outAmount`. BasisDesk surfaces `feeBps` for transparency and never adds it a second time.
- **Hyperliquid perp friction:** Base-tier taker fee $f_{\text{taker}} = 0.045\%$ (`4.5 bps` one-way, `9.0 bps` round-trip; `0.015%` maker shown for reference) plus average one-way slippage $s_{\text{perp}}$ walked across live Hyperliquid `l2Book` bid/ask depth. If an order book lacks depth for a given notional, BasisDesk falls back to `2 bps` and explicitly flags `perpSlippageSource = "assumption_2bps"`.

### Step 3 — Breakeven & Return on Total Capital (`src/lib/math/carry.ts`)

A delta-neutral cash-and-carry commits full spot notional plus isolated perpetual margin:

$$K = N + \frac{N}{L}$$

For holding horizon $H$ (default $H = 30\text{ days}$):

$$t_{\text{BE}} = \begin{cases} \max(0, F / D) & \text{if } D > 0 \\ \text{null} & \text{if } D \le 0 \end{cases}$$

$$\text{Net}(H) = D \cdot H - F, \qquad \text{Return}(H) = \frac{\text{Net}(H)}{K}, \qquad \text{Annualized ROC} = \text{Return}(H) \cdot \frac{365}{H}$$

When daily funding $D \le 0$, $t_{\text{BE}}$ is strictly `null` (`N/A`) — never dividing by zero or displaying misleading negative breakeven days.

### Step 4 — Isolated Short Liquidation Stress (`src/lib/math/stress.ts`)

Maintenance margin rate $m$ is resolved dynamically from Hyperliquid's live `meta.marginTables` for each notional tier:

$$m = \frac{1}{2 \cdot \text{maxLeverage}_{\text{tier}}}$$

- **Tiered assets:** `SOL` (`2.5%` base / `5.0%` above `$70M`), `JUP` (`5.0%` / `10.0%` above `$3M`), `kBONK` (`5.0%` / `10.0%` above `$20M`).
- **Flat-tier fallback (`WIF`):** Assets absent from `meta.marginTables` (such as `WIF`, `marginTableId: 5`, `maxLeverage: 5`) fall back cleanly to a single flat tier derived from `universe.maxLeverage` ($m = \frac{1}{2 \times 5} = 10.0\%$).

Upward price rise triggering short liquidation and margin top-up required to survive upward shock $x \in \{+20\%, +40\%\}$ across leverages $L \in \{2\text{x}, 3\text{x}, 5\text{x}\}$:

$$x_{\text{liq}} = \frac{1 + 1 / L}{1 + m} - 1, \qquad T(x) = \max\!\Big(0,\; N \cdot x + m \cdot N \cdot (1 + x) - \frac{N}{L}\Big)$$

### Step 5 — Deterministic App-Computed Verdict Rules (`src/lib/math/verdict.ts`)

Evaluated in strict precedence order for every `(asset, sizeUsd, leverage)` combination:

| Priority | Verdict | Trigger Rule |
| :---: | --- | --- |
| **1** | `NO CARRY` | Trailing 7-day average hourly funding rate is unavailable (`null`) or `<= 0` |
| **2** | `SQUEEZE DANGER` | Current funding is above the **95th** 30-day empirical percentile **OR** 24-hour open interest surged **> +25%** |
| **3** | `HIGH FRICTION` | Breakeven is unavailable (`null`) **OR** exceeds **14 days** |
| **4** | `VIABLE CARRY` | Positive 7-day average funding, breakeven `<= 14` days, and no squeeze flag |

---

## How CoinGecko API is used

BasisDesk integrates the **CoinGecko Pro API** (`https://pro-api.coingecko.com/api/v3`) strictly on the server via the `x-cg-pro-api-key` header inside `src/lib/clients/coingecko.ts`:

1. **Cross-Exchange Perpetual Derivatives Tickers**
   - `GET /derivatives/exchanges/hyperliquid?include_tickers=unexpired` (`SOL-USD`, `JUP-USD`, `KBONK-USD`, `WIF-USD`)
   - `GET /derivatives/exchanges/binance_futures?include_tickers=unexpired` (`SOLUSDT`, `JUPUSDT`, `1000BONKUSDT`, `WIFUSDT`)
   - *Why exchange-specific endpoints?* Live verification showed `/derivatives` caps at the top 100 global tickers and misses Hyperliquid and long-tail Binance contracts. Polling both exchanges captures all 4 Solana assets, normalizing CoinGecko `funding_rate` percentage points via `/ 100`, rescaling `KBONK-USD` / `1000BONKUSDT` by `1 / 1000`, and populating cross-exchange basis, bid-ask spread, and open interest.
2. **Derivatives Underlyings & Squeeze Radar**
   - `GET /derivatives/underlyings?per_page=250&page=1`
   - Fetches all 4 canonical underlying IDs (`solana`, `jupiter-exchange-solana`, `1000bonk`, `dogwifcoin`) in **1 batched call**, extracting aggregate open interest plus `open_interest_change_percentage_1h` and `open_interest_change_percentage_24h` to drive the **Squeeze Radar** and `SQUEEZE DANGER` (`> +25%` 24h OI surge) guard.
3. **Solana On-Chain Token Mid Prices**
   - `GET /onchain/networks/solana/tokens/multi/{addresses}`
   - Batches all 4 verified Solana SPL mints into **1 call**, matching records strictly by **`attributes.address`** (exact mint address rather than mutable symbols like `$WIF` or `Bonk`) and parsing string `attributes.price_usd` as the canonical Solana spot reference mid price for Jupiter friction calculations and Paper Blotter mark-to-market PnL.

### API Budget, Key Hygiene & Attribution Discipline

- **Low-footprint budget:**
  - **CoinGecko Pro:** The continuous 60s standalone collector polls the 4 CoinGecko Pro endpoints once every 60 seconds (**~4 calls/min** = **0.8%** of the 500 RPM rate limit, **~173k calls/month** = **~34.6%** of the 500k monthly credit allowance), independent of user traffic. On Vercel's 15-minute cloud schedule + on-demand SWR (`>= 60s` cooldown), monthly usage is even lower.
  - **Hyperliquid:** **6 calls/min** (`metaAndAssetCtxs` [20w] + `predictedFundings` [20w] + 4 `l2Book` calls [2w each] = **48 weight/min**, or **4.0%** of Hyperliquid's published 1,200 weight/min per-IP REST limit).
  - **Turso row scans:** Both 30-day percentiles (`pct:{asset}`) and 7-day cross-venue trailing funding averages (`funding:7d:{asset}`) are computed via indexed primary-key range aggregations **once per hour** and cached in Redis (`3600s` TTL), so the 60-second `runMatrixBuildJob` loop performs **0** Turso `funding_snapshot` scans on cache hits. On a **continuous 60s standalone daemon** (5-minute Binance/Bybit snapshots = 2,016 rows/7d per venue), total monthly reads are **~14.2M row scans/month** (`~12.1M` hourly 7d averages + `~2.1M` hourly 30d percentiles = **~2.8%** of Turso's 500M free tier). On the **15-minute Vercel cloud schedule** (672 rows/7d per venue on 15-min writes; hourly maintenance + backfill count checks), total monthly reads are **~8.5M–9.3M row scans/month** (**~1.7%–1.9%** of the 500M free tier, or ~3% if active SWR traffic increases Turso snapshot cadence toward the 5-minute ceiling).
- **Server-only key protection:** `COINGECKO_API_KEY` is never exposed to the browser (zero `NEXT_PUBLIC_*` secret keys; `src/lib/env.ts` and `src/lib/clients/coingecko.ts` both assert server-only runtime execution and redact secrets from error logs).
- **Live Redis API Ledger transparency:** Every CoinGecko Pro, Hyperliquid, Jupiter, and Solana RPC request (plus cached `sol:bal:*` balance `HIT`s and server-side Redis read-cache hit telemetry via `ledger:cache_stats`) is tracked in Redis and inspectable live in the UI via the **API Ledger** drawer (`GET /api/ledger`).
- **Official brand attribution & app-computed analytics boundary:** Footer attribution uses the official, unaltered **CoinGecko API** and **GeckoTerminal** dark-mode brand-kit SVGs (`public/brands/`). CoinGecko provides market and on-chain price/derivatives inputs only — all carry yields, friction waterfalls, liquidation stress tables, squeeze alerts, and verdicts carry explicit `Computed by BasisDesk · not CoinGecko` attribution.

---

## How Solana is used

1. **Verified Mainnet SPL Mints & On-Chain Pricing (`src/lib/assets.ts`)**
   - All 4 tradeable assets plus USDC are pinned to exact Solana Mainnet SPL mint addresses and decimals cross-verified against live Solana Mainnet RPC `getTokenSupply` (`docs/day1-findings.md`):
     - **SOL (wSOL):** `So11111111111111111111111111111111111111112` (9 decimals)
     - **JUP:** `JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN` (6 decimals)
     - **BONK:** `DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263` (5 decimals)
     - **WIF:** `EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm` (6 decimals)
     - **USDC:** `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` (6 decimals)
2. **Real Pre-Computed Jupiter Swap V2 Quotes (`src/lib/clients/jupiter.ts`)**
   - Every 120 seconds, the collector fetches 24 live `GET /swap/v2/order` quotes across `$1,000`, `$10,000`, and `$50,000` (buy `USDC → token` and sell `token → USDC`) through the distributed Redis Lua `rl:jup` token bucket (`<= 1 RPS`), measuring real Solana aggregator (`metis`) and RFQ (`jupiterz`) execution costs without double-counting `feeBps`.
3. **Non-Custodial Solana Mainnet Wallet Connect & Server-Proxied Balances (`src/components/wallet/`, `src/app/api/solana/balances/route.ts`)**
   - Uses lean **Wallet Standard** discovery via `@solana/wallet-adapter-react` (auto-detecting **Phantom**, **Solflare**, **Backpack**, and other Wallet Standard extensions without shipping bloated multi-chain adapter bundles).
   - Read-only balances (`SOL`, `WSOL`, `USDC`, `JUP`, `BONK`, `WIF`) are fetched through the server-side proxy `GET /api/solana/balances?wallet=<pubkey>` (cached 15s in Redis at `sol:bal:{wallet}`, keeping `SOLANA_RPC_URL` server-only). Connected balances automatically suggest realistic carry notional tiers and bind isolated multi-user Paper Blotter portfolios to `wallet:<pubkey>` (via `x-basisdesk-wallet`, falling back seamlessly to an `HttpOnly` `basisdesk_uid` session cookie when disconnected). *Note:* Wallet-scoped paper blotters are intentionally non-authenticated, paper-only simulation portfolios keyed by public Solana address — zero custody or real funds are ever at risk.
4. **Safety-First Non-Custodial Mainnet Spot Leg Execution (`src/app/api/swap/order/route.ts`, `src/app/api/swap/execute/route.ts`)**
   - Traders can optionally execute the **Solana Mainnet spot leg** directly through Jupiter Swap V2 from the **Spot Swap** modal:
     - **Server-enforced Mainnet-only guard:** Both `POST /api/swap/order` and `POST /api/swap/execute` verify `NEXT_PUBLIC_SOLANA_CLUSTER === 'mainnet-beta'` server-side (returning HTTP `403 MAINNET_ONLY` on non-mainnet clusters).
     - **`$25` USDC safe default** with explicit high-notional confirmation required for swaps `>= $500`.
     - Live quote preview (`POST /api/swap/order`, gated by `rl:jup`) displaying exact expected output, router (`metis` / `jupiterz`), price impact, and mid-price execution cost in bps before signing.
     - **100% non-custodial client signing:** The browser deserializes the unsigned base64 `VersionedTransaction` locally and signs inside the user's wallet extension (`signTransaction`) — BasisDesk never touches private keys.
     - Signed transactions submit through `POST /api/swap/execute` (also `rl:jup` rate-limited), returning a clickable **Solscan** transaction link (`https://solscan.io/tx/<signature>`) and a **1-click action to pair the filled spot leg with a Paper Blotter short perp**.
     - **Zero exchange custody:** The perpetual short hedge remains strictly paper-traded in BasisDesk's Turso blotter — no Hyperliquid/CEX API keys or custody are ever requested.

---

## Setup & Running Locally (Fresh Clone Guide)

### Prerequisites

- **Node.js 20+** and **npm**
- **CoinGecko Pro API key** (`COINGECKO_API_KEY`)
- **Jupiter API key** (`JUPITER_API_KEY`, optional for public quotes, recommended for Swap V2 reliability)
- **Redis** instance (local `redis://127.0.0.1:6379` or Upstash TLS `rediss://...`)
- **Turso (libSQL)** database URL + auth token (or local `file:./basisdesk.db` libSQL file for local testing)

### 1. Clone, Install & Configure Environment

```bash
git clone https://github.com/jubayir-hub-69/BasisDesk.git
cd BasisDesk
npm install
cp .env.example .env
```

*Windows PowerShell:*

```powershell
Copy-Item .env.example .env
```

Fill in `.env` according to the schema below (matching `.env.example` 1-to-1):

| Variable | Required | Default | Description |
| --- | :---: | --- | --- |
| `COINGECKO_API_KEY` | Yes | — | Server-only CoinGecko Pro API key (`x-cg-pro-api-key`) |
| `COINGECKO_API_BASE_URL` | No | `https://pro-api.coingecko.com/api/v3` | CoinGecko Pro API base URL |
| `JUPITER_API_KEY` | Recommended | — | Server-only Jupiter Swap V2 API key (`x-api-key`) |
| `JUPITER_API_BASE_URL` | No | `https://api.jup.ag` | Jupiter Swap V2 base URL |
| `HYPERLIQUID_API_URL` | No | `https://api.hyperliquid.xyz/info` | Hyperliquid public Info API endpoint |
| `REDIS_URL` | Yes | `redis://127.0.0.1:6379` | Redis connection URL (`redis://` or TLS `rediss://`) |
| `TURSO_DATABASE_URL` | Yes | — | Turso libSQL URL (`libsql://...` or local `file:./local.db`) |
| `TURSO_AUTH_TOKEN` | If remote Turso | — | Turso database auth token |
| `SOLANA_RPC_URL` | No | `https://api.mainnet-beta.solana.com` | Server-only Solana Mainnet JSON-RPC endpoint for balance proxy |
| `NEXT_PUBLIC_SOLANA_CLUSTER` | No | `mainnet-beta` | Public cluster label (`mainnet-beta`, `devnet`, or `testnet`) |

### 2. Migrate Database & Verify Live Sources

```bash
npm run db:migrate
npm run verify:sources
```

`npm run verify:sources` tests live connectivity and schemas across Hyperliquid, CoinGecko Pro, Jupiter Swap V2, Redis, Turso, and Solana Mainnet RPC (without printing any secrets).

### 3. Seed & Run the Standalone Collector

Run a single end-to-end seed cycle (30-day Hyperliquid funding backfill, CoinGecko Pro poll, Hyperliquid poll, 24 Jupiter V2 quotes, 30-day percentiles, Carry Matrix build, Turso snapshots, and paper funding accrual):

```bash
npx tsx src/collector/index.ts --once
```

Or run the continuous background collector daemon (60s CG/HL/Matrix, 120s Jupiter, 300s Turso snapshots, 3600s hourly maintenance):

```bash
npm run collector
```

### 4. Start the Web Application

Development mode:

```bash
npm run dev
```

Production build & start:

```bash
npm run build
npm start
```

Open `http://localhost:3000`.

### 5. Run Verification Suites

```bash
npm test          # Full Vitest unit & integration suite (math, clients, storage, collector, API routes)
npm run typecheck # Strict TypeScript type-checking (tsc --noEmit)
npm run lint      # ESLint checks
```

### Verifying Redis Hot Path & Turso Stale Fallback

- **Hot path (`stale: false`):** With Redis populated by the collector, `GET /api/matrix` returns `dataSource: "redis"`, `stale: false`, and `GET /api/health` returns HTTP `200` with `status: "healthy"`.
- **Stale fallback (`stale: true`):** Stop Redis or let the 120s `carry:matrix` TTL expire while keeping Turso configured. `GET /api/matrix` and `GET /api/assets/SOL` continue returning HTTP `200` from Turso `matrix_snapshot` with `dataSource: "turso_fallback"` and `stale: true`, surfacing both the amber **Stale data · Turso fallback** banner (`StaleBanner`) with the saved UTC snapshot timestamp and the all-viewport header freshness chip (`Data is X min old` / `Stale · Xm` on mobile) with zero errors.

---

## API Routes Reference

| Route | Method | Upstream Calls | Description |
| --- | :---: | :---: | --- |
| `/api/matrix` | `GET` | 0 blocking (`after()` SWR) | Returns immediately from Redis `carry:matrix` (or Turso fallback), scheduling a single-flight `after()` background refresh when stale or `>= 75s` old |
| `/api/schedules/collect` | `POST` | Collector cycle | 15-minute Vercel Schedule (`vercel.json`) running the full cloud collector cycle (`sched:exec:*` deduplicated, `lock:cloud-collect` guarded) |
| `/api/assets/[symbol]` | `GET` | 0 | Asset detail (`SOL`, `JUP`, `BONK`, `WIF`): 30d HL funding history, stress tables, quotes, verdicts |
| `/api/blotter/positions` | `GET` / `POST` | 0 | List or open isolated multi-user (`wallet:<pubkey>` or `basisdesk_uid` cookie) paper carry positions |
| `/api/blotter/positions/[id]/close` | `POST` | HL `fundingHistory` | Reconcile settled Hyperliquid hourly funding prints, then atomically close an open paper position at live spot/perp mark with estimated Jupiter + HL exit friction |
| `/api/blotter/positions/[id]/reconcile` | `POST` | HL `fundingHistory` | Audit and idempotently backfill missed Hyperliquid settled hourly funding prints |
| `/api/solana/balances` | `GET` | Cached 15s RPC | Read-only Mainnet balances (`SOL`, `WSOL`, `USDC`, `JUP`, `BONK`, `WIF`) + suggested tier |
| `/api/swap/order` | `POST` | `rl:jup` gated | Request unsigned Jupiter Swap V2 `VersionedTransaction` quote for connected taker wallet |
| `/api/swap/execute` | `POST` | `rl:jup` gated | Relay user-signed base64 transaction to Jupiter Swap V2 and return Solscan receipt URL |
| `/api/ledger` | `GET` | 0 | Read live 500-entry Redis API observability ledger with per-source stats |
| `/api/health` | `GET` | 0 | Redis + Turso connectivity and carry matrix freshness diagnostics |

---

## Demo Video

> **Demo Video (`<= 3 minutes`) — TBD (link to be added upon upload prior to submission)**
>
> *Walkthrough plan:*
> 1. Live Carry Matrix (`/`) — switching size (`$1k / $10k / $50k`) and leverage (`2x / 3x / 5x`), reading trailing 7-day vs. current funding, net friction, and BasisDesk verdicts.
> 2. Asset Detail (`/asset/SOL` & `/asset/WIF`) — Cost Waterfall (Jupiter V2 quotes without fee double-counting), cross-venue 1h vs. 4h/8h funding table, 30-day Squeeze Radar, and live `marginTables` liquidation stress.
> 3. API Ledger Drawer & Turso Fallback — verifying live CoinGecko Pro, Hyperliquid, and Jupiter calls in Redis `ledger`.
> 4. Paper Execution Blotter (`/blotter`) & Non-Custodial Wallet — connecting a Solana Mainnet wallet, viewing server-proxied balances, opening/reconciling a paper carry position against settled Hyperliquid prints, and previewing a safety-guarded Mainnet Jupiter V2 spot leg.

---

## Data Attribution & Disclaimers

- Market and derivatives data provided by [CoinGecko API](https://www.coingecko.com/en/api).
- Solana on-chain token pricing data provided by [GeckoTerminal](https://www.geckoterminal.com/).
- Perpetual funding rates, order-book depth, and margin tiers sourced from [Hyperliquid](https://hyperliquid.xyz/) (with cross-venue predicted funding for Binance and Bybit).
- Solana spot execution quotes and optional non-custodial Mainnet spot swap routing powered by [Jupiter Swap V2](https://jup.ag/).

**Important Disclaimer:** All carry yields, friction breakdowns, breakeven horizons, liquidation stress estimates, Squeeze Radar indicators, and verdicts (`NO CARRY`, `SQUEEZE DANGER`, `HIGH FRICTION`, `VIABLE CARRY`) are **computed exclusively by BasisDesk** from public market data — **not by CoinGecko** — and are provided strictly for informational and educational purposes. Nothing in BasisDesk constitutes financial, investment, or trading advice. Perpetual legs in BasisDesk are paper-traded only; if you choose to sign a non-custodial Solana Mainnet spot swap through your own wallet, you are executing a real on-chain transaction at your own risk.
