# BasisDesk — Solana Spot-Perp Carry Calculator & Paper Execution Desk

> **Long Tail: A Solana Hackathon** — *Track 4: Trading & Financial Markets*
>
> **Live App:** https://basisdesk-theta.vercel.app/ · **Demo Video (2:45):** https://youtu.be/3CzKs8xePzs · **Interactive Docs & 7 Motion Explainers:** https://basisdesk-theta.vercel.app/docs · **License:** [Apache-2.0](LICENSE)

**BasisDesk** is an institutional-grade Solana cash-and-carry workbench screening **27 live Solana-ecosystem perpetual markets** — **10 Tier-2 deep-quoted assets** (`SOL`, `JUP`, `BONK`, `WIF`, `PUMP`, `FARTCOIN`, `GRASS`, `PYTH`, `JTO`, `MET`) with precomputed `$1k / $10k / $50k` Jupiter Swap V2 quotes, live Hyperliquid L2 order-book depth, 30-day historical funding backtests, and CoinGecko on-chain spot safety gates, plus **17 Tier-1 long-tail assets** (`TRUMP`, `PENGU`, `RENDER`, `MELANIA`, `W`, `GOAT`, `GRIFFAIN`, `POPCAT`, `PNUT`, `MOODENG`, `ME`, `BOME`, `TNSR`, `IO`, `LAYER`, `SPX`, `BIO`) hydrated live on-demand.

Instead of quoting misleading headline funding APRs, BasisDesk computes **real net carry** after:

- Live **Jupiter Swap V2** spot execution quotes (anchored to Jupiter's executable implied mid so single-leg waterfalls sum cleanly to `100.0%` without oracle-divergence distortion)
- **Hyperliquid** taker fees, live L2 order-book depth & `insufficient_depth` liquidity gating
- Dynamically normalized 4-venue funding (**Hyperliquid 1h**, **Pacifica Solana-native perp DEX 1h**, **Binance 4h/8h**, **Bybit 4h/8h**)
- **CoinGecko On-Chain Spot-Leg Safety Gate & Smart-Money Flow** (GT Score, mint/freeze authority, top-10 ex-LP concentration, top-20 realized-PnL trader positioning)
- Live **`marginTables`** isolated-short liquidation stress & **Squeeze Radar** (30-day empirical funding percentiles + 24-hour OI surges)
- **30-Day Real Historical Carry Backtest** (hour-by-hour settled Hyperliquid print equity curve)
- Configurable **risk-free USDC hurdle rate** (default `4.0%`, presets `0% / 4% / 6% / 8%`) and horizon-aware breakeven checks
- **Multi-user Paper Execution Blotter** with live Hyperliquid settled funding print reconciliation and an **Auditable Decision Log** (`CSV` / `JSONL` export)
- **Connected Wallet Carry Scanner**, optional **non-custodial Solana Mainnet Jupiter V2 spot leg execution**, and **Solana Actions / Blinks** (`/actions.json`, `/api/actions/spot-leg`)
- **Institutional In-App Documentation (`/docs`) & Adaptive Themes (`Light` / `Dark` / `System`)** with 7 interactive 15–20s motion-graphics explainers and zero-FOUC CSS `color-scheme` + `light-dark()` theming across every page and chart

---

## Demo Video (2:45 · 1080p 60fps)

Watch the full end-to-end production walkthrough of BasisDesk on YouTube or directly inside the interactive documentation player at **[basisdesk-theta.vercel.app/docs#demo-video](https://basisdesk-theta.vercel.app/docs#demo-video)**:

[![BasisDesk — Real Solana Carry Desk Demo Video (2:45, 1080p 60fps)](docs/screenshots/00-demo-video-thumbnail.png)](https://youtu.be/3CzKs8xePzs)

> **Watch on YouTube:** https://youtu.be/3CzKs8xePzs · **In-App Chapter Player:** https://basisdesk-theta.vercel.app/docs#demo-video

| Timestamp | Chapter | What Is Demonstrated |
| :---: | --- | --- |
| [0:00](https://youtu.be/3CzKs8xePzs?t=0) | **Intro & The Headline APR Trap** | Why raw perpetual funding APRs mislead traders across slippage, thin L2 depth, and SPL mint risks |
| [0:20](https://youtu.be/3CzKs8xePzs?t=20) | **Carry Matrix & 27-Market Scanner** | Live `$1k–$50k`, `2x–5x`, `7–90d`, `4% USDC` hurdle controls, 10 deep-quoted Tier-2 assets, and 27/27 Solana perp screening |
| [0:49](https://youtu.be/3CzKs8xePzs?t=49) | **Cost Waterfall & 4-Venue Funding** | Non-negative `100.0%` Jupiter implied-mid waterfall (`/asset/PUMP`), L2 depth walks, and normalized 4-venue funding (incl. Pacifica) |
| [1:10](https://youtu.be/3CzKs8xePzs?t=70) | **Safety Gate, Stress & 720h Backtest** | Automated `SPOT RISK GATE` blocking active mint risk (`GRASS`), `marginTables` liquidation stress, and 30-day real Turso replay |
| [1:32](https://youtu.be/3CzKs8xePzs?t=92) | **Tier-1 Hydration & Paper Blotter** | On-demand `/asset/TRUMP` hydration, wallet-scoped Paper Blotter (`+42.86%` headroom, 1-click HL sync), and 17-column `CSV` / `JSONL` Decision Log |
| [1:50](https://youtu.be/3CzKs8xePzs?t=110) | **Mainnet Spot Swap & Solana Blinks** | Non-custodial Phantom + Jupiter Swap V2 spot execution, two verified Mainnet Solscan receipts (`jupiterz` & `metis`), and Solana Blinks `v2.1.3` |
| [2:12](https://youtu.be/3CzKs8xePzs?t=132) | **Zero-Rate-Limit Cache & `/docs`** | Live API Ledger (`93%` web cache hit, `0` errors, atomic Lua `rl:jup`), Light/Dark/System themes, and 7 interactive motion explainers |
| [2:32](https://youtu.be/3CzKs8xePzs?t=152) | **Summary & Live Links** | `27/27` live Solana perps, `171/171` passing tests, Apache-2.0 open source, and CoinGecko / GeckoTerminal attribution |

---

## Live Application Screenshots

All screenshots below were captured live against production CoinGecko Pro, Hyperliquid, Jupiter Swap V2, Redis, and Turso feeds (full-page 1440px desktop captures, dark institutional UI, zero horizontal overflow on 1280px and 1440px).

### 1. Carry Matrix & 27-Market Long-Tail Solana Perp Scanner (`/`)
*Live 10-asset deep-quoted Carry Matrix (`SOL`, `JUP`, `BONK`, `WIF`, `PUMP`, `FARTCOIN`, `GRASS`, `PYTH`, `JTO`, `MET`) with interactive notional (`$1k / $10k / $50k`), leverage (`2x / 3x / 5x`), horizon (`7 / 14 / 30 / 90d`), and USDC risk-free hurdle controls, 4-venue funding strips (Hyperliquid, Pacifica, Binance, Bybit), real `SPOT RISK GATE` enforcement (`GRASS`), and the full 27-market Long-Tail Solana Perp Scanner below.*

![BasisDesk Carry Matrix and Long-Tail Scanner](docs/screenshots/01-carry-matrix.png)

### 2. Asset Detail — SOL (`/asset/SOL`)
*Non-negative Jupiter implied-mid Cost Waterfall (`100.0%` leg attribution + informational `Spot Oracle Divergence` badge), CoinGecko On-Chain Spot Safety Gate (`GT 89.6`, `29.0%` ex-LP top-10 concentration), live `marginTables` liquidation stress (`2.50%` MM tier), 30-day Historical Carry Backtest equity curve (`720` settled prints), 30-day Squeeze Radar (`168` 7d prints matching header parity), and 4-venue Cross-Venue funding including Pacifica (Solana).*

![BasisDesk SOL Asset Detail](docs/screenshots/02-asset-detail-sol.png)

### 3. Asset Detail — PUMP (`/asset/PUMP`)
*Long-tail Solana perpetual carry breakdown showing live `+9.40%` trailing 7-day / `+10.95%` live funding APR, Spot Safety Gate (`GT 87.0`, revoked mint/freeze authorities, live top-20 smart-money realized PnL `$455M` & exit flow), profitable 30-day Historical Carry Backtest (`+$19.32` net PnL after live round-trip friction across `622/720` positive hours), Pacifica cross-venue comparison, and 1-click Copy Blink / Log Decision actions.*

![BasisDesk PUMP Asset Detail](docs/screenshots/03-asset-detail-pump.png)

### 4. Multi-User Paper Execution Blotter & Decision Log (`/blotter`)
*Isolated per-user/per-wallet paper carry position (`PUMP $10,000 2x`) marked against live CoinGecko spot mid and Hyperliquid perp mark prices, with non-truncated itemized entry/exit trading costs, live distance-to-liquidation headroom bar, 1-click Hyperliquid settled funding print reconciliation, and the Auditable Decision Log tab (`CSV` / `JSONL` export).*

![BasisDesk Paper Blotter](docs/screenshots/04-paper-blotter.png)

---

## Architecture

BasisDesk strictly decouples **upstream market data ingestion** from **user-facing web requests** using a standalone collector (plus Vercel 15-minute scheduled cloud collection & single-flight SWR), a Redis hot cache, and a Turso (libSQL) persistence and fallback layer.

```mermaid
flowchart LR
  subgraph Upstream["Upstream Market & On-Chain APIs (Server-Only)"]
    CG["CoinGecko Pro API + WebSocket G1\n(/derivatives/exchanges/{hl,binance,pacifica},\n/underlyings, /coins/markets,\n/onchain tokens/multi, safety, wallet balances)"]
    HL["Hyperliquid Info API\n(metaAndAssetCtxs [27], predictedFundings [27],\nfundingHistory [10x720h], l2Book [10])"]
    JUP["Jupiter Swap V2 API\n(/swap/v2/order & /swap/v2/execute)"]
    RPC["Solana Mainnet RPC\n(getBalance, getTokenAccountsByOwner)"]
  end

  subgraph Collector["Collector (src/collector/index.ts & Cloud SWR)"]
    JOBS["Scheduled Jobs\nCG/HL/Matrix 60s · Jupiter 180s (60 quotes)\nTurso 300s · Backfill/Pct/7dAvg/Accrual 3600s\nSpot Safety 6h · WebSocket G1 (daemon)"]
    RL["Redis Lua Token Bucket\n(rl:jup <= 1 RPS)"]
    LOCKS["Single-Flight Locks\n(lock:* SET NX PX)"]
  end

  subgraph Storage["Hot Cache & Durable Persistence"]
    REDIS["Redis Hot Cache\n(carry:matrix 1800s, jup:quote 420s,\ncg:safety 6h, cg:megafilter 600s,\ncg:ws:prices, 500-entry API ledger)"]
    TURSO["Turso libSQL\n(funding_snapshot, quote_snapshot,\npaper_position, paper_funding,\ndecision_log, matrix_snapshot fallback)"]
  end

  subgraph Web["Next.js Web App, Wallet & Solana Blinks"]
    API["Next.js Route Handlers\n(/api/matrix, /api/assets/[symbol],\n/api/blotter/*, /api/ledger, /api/health,\n/api/solana/*, /api/swap/*, /api/actions/*)"]
    UI["BasisDesk UI\n(Carry Matrix, 27-Market Scanner, Asset Detail,\nBacktest, Paper Blotter, Decision Log, Ledger)"]
    WALLET["Solana Mainnet Wallet & Blinks\n(Wallet Standard: Phantom / Solflare / Backpack\nNon-Custodial VersionedTransaction Signing)"]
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

- **Non-blocking read path with single-flight stale-while-revalidate:** `GET /api/matrix`, `GET /api/assets/[symbol]` (for all 10 Tier-2 assets), `GET /api/health`, and `GET /api/ledger` return immediately from Redis (`carry:matrix`, `pct:*`, `cg:safety:*`, `ledger`) and indexed Turso primary-key lookups without blocking on upstream APIs. Tier-1 scanner-only assets (`TRUMP`, `PENGU`, etc.) hydrate on-demand when inspected and cache the full detail bundle in Redis (`asset:ondemand:{symbol}`, `180s` TTL).
- **Zero false staleness across Vercel schedules:** `carry:matrix` uses an `1800s` (30-minute) Redis TTL and `jup:quote:*` uses a `420s` TTL, spanning Vercel's 15-minute scheduled collector cadence (`POST /api/schedules/collect` in `vercel.json`, deduplicated via `sched:exec:*`) while Next.js `after()` SWR refreshes trigger at `>= 300s` age behind a single-flight `lock:cloud-collect` lock.
- **Distributed `rl:jup` Lua token bucket:** The background collector (60 quotes per 180s cycle), Tier-1 on-demand quotes, interactive Mainnet spot swap routes (`POST /api/swap/order`, `POST /api/swap/execute`), and Solana Blinks (`POST /api/actions/spot-leg`) all share the same atomic Redis Lua token bucket (`rl:jup`, using Redis server `TIME`) enforcing `<= 1 RPS`.
- **Single-flight collector locks:** Every collector job acquires a `lock:{job}` (`SET NX PX`) lease with token-verified Lua release so concurrent instances never duplicate upstream polls.
- **Graceful Turso stale fallback:** Every matrix build writes both Redis `carry:matrix` and single-row Turso `matrix_snapshot (id = 1)`. If Redis is cold or unreachable, `GET /api/matrix` and `GET /api/assets/[symbol]` fall back to Turso with `stale: true`, `dataSource: "turso_fallback"`, and accurate source wording (`StaleBanner` + `TopNav` tooltip).

### Redis Key Map & Turso Schema

| Layer | Key / Table | TTL / Indexing | Purpose |
| --- | --- | --- | --- |
| **Redis** | `carry:matrix` | `1800s` | Precomputed matrix snapshot (10 Tier-2 assets, 27-asset scanner, 30 quote pairs, 90 verdicts, safety summaries) |
| **Redis** | `cg:derivatives` | `60s` | Cached CoinGecko Pro Hyperliquid, Binance Futures, and Pacifica tickers + 27 Solana on-chain spot mid prices |
| **Redis** | `cg:underlyings` | `60s` | Cached CoinGecko Pro derivatives underlyings (OI, 1h & 24h OI deltas) |
| **Redis** | `cg:megafilter` | `600s` | Cached CoinGecko Pro `/coins/markets` 27/27 Solana market-cap, volume & 24h performance enrichment |
| **Redis** | `cg:safety:{asset}` | `21600s` (6h) | Cached CoinGecko On-Chain Spot-Leg Safety Gate (`/info`, `/top_holders`, `/top_traders`, `#1` wallet `/pnl`) |
| **Redis** | `cg:wallet:{address}` | `60s` | Cached CoinGecko On-Chain wallet SPL token balances for Connected Wallet Carry Scanner |
| **Redis** | `cg:ws:prices` / `cg:ws:telemetry` | `120s` / `180s` | CoinGecko WebSocket `G1` live on-chain spot prices and stream telemetry (daemon mode) |
| **Redis** | `hl:ctx` | `60s` | Cached Hyperliquid `assetCtxs` (all 27), `predictedFundings` (all 27), and L2 order-book slippage summaries (10) |
| **Redis** | `hl:meta` | `3600s` | Cached Hyperliquid `universe` metadata and live `marginTables` tiers (all 27) |
| **Redis** | `jup:quote:{asset}:{sizeUsd}:{side}` | `420s` | Real Jupiter Swap V2 quotes (`10 Tier-2 assets × 3 sizes × 2 sides = 60 keys`) |
| **Redis** | `asset:ondemand:{symbol}` | `180s` | Cached on-demand full detail hydration for Tier-1 long-tail assets |
| **Redis** | `pct:{asset}` | `3600s` | Hourly empirical 30-day Hyperliquid funding percentile cache (10 Tier-2 assets) |
| **Redis** | `funding:7d:{asset}` | `3600s` (`600s` empty) | Hourly 7-day trailing average funding cache across Hyperliquid, Binance, Bybit, and Pacifica |
| **Redis** | `lock:{job}` / `lock:cloud-collect` | `30–240s` | Single-flight job and cloud-collector execution locks (`SET NX PX` + Lua compare-and-delete) |
| **Redis** | `bg:ts:{last_run,last_jup,turso_snap,hourly}` | `24h` | Cooldown timestamps throttling non-blocking `after()` SWR refreshes on Vercel |
| **Redis** | `sched:exec:{executionId}` | `3600s` | Idempotency deduplication keys for Vercel Schedule `POST /api/schedules/collect` runs |
| **Redis** | `rl:jup` / `rl:jup:priority` | No TTL / `4s` | Atomic Lua token bucket hash (`tokens`, `last_refill_ms`) enforcing Jupiter `<= 1 RPS` + short interactive swap priority hint |
| **Redis** | `ledger` | Capped `500` | Atomic `LPUSH` + `LTRIM 0 499` observability feed of live upstream & cached balance calls |
| **Redis** | `ledger:cache_stats` | No TTL | Atomic `HINCRBY` lifetime telemetry counters (`redis_read_hits`, `turso_fallbacks`, `upstream_misses`, `entry_hits`) |
| **Redis** | `sol:bal:{wallet}` | `15s` | Short-lived server-proxied Solana Mainnet wallet balance cache |
| **Turso** | `funding_snapshot` | `PK (asset, venue, ts)` `WITHOUT ROWID` | 30-day Hyperliquid settled hourly funding backfill (`720` prints/asset) + cross-venue 5m snapshots |
| **Turso** | `quote_snapshot` | `PK (asset, size_usd, side, ts)` `WITHOUT ROWID` | Historical Jupiter Swap V2 quote friction snapshots |
| **Turso** | `paper_position` | `PK (id)` + `(owner_id, opened_at)` | Multi-user / wallet-scoped paper carry blotter positions |
| **Turso** | `paper_funding` | `PK (position_id, ts)` `WITHOUT ROWID` | Idempotent hourly Hyperliquid settled funding prints accrued per paper position |
| **Turso** | `decision_log` | `PK (id)` + `(owner_id, created_at)` | Auditable trade & skip decision log with full verdict, funding, friction, safety, and liquidation snapshot (`CSV`/`JSONL`) |
| **Turso** | `matrix_snapshot` | `PK (id = 1)` | Single-row durable fallback snapshot served when Redis is cold or unavailable |

---

## Methodology & Exact Formulas

Every calculation lives in pure, deterministic, unit-tested modules under `src/lib/math/` (`21` test files, `172` unit & integration tests) with live-verified venue contracts documented in [`docs/day1-findings.md`](docs/day1-findings.md).

### Step 1 — Cross-Venue Funding Normalization (`src/lib/math/funding.ts`)

Given a raw venue funding rate $r$ (decimal fraction per settlement period) and settlement interval $T$ in hours:

$$h = \frac{r}{T}, \qquad D = N \cdot h \cdot 24, \qquad \text{APR} = h \cdot 24 \cdot 365$$

- **4 live venues normalized to 1h:**
  - **Hyperliquid (`1h`):** Primary settled and live funding benchmark across all 27 assets.
  - **Pacifica (`1h`, Solana-native perp DEX via CoinGecko Pro `/derivatives/exchanges/pacifica`):** Active across 8 tracked Solana perps (`SOL-PERP_USDC`, `JUP-PERP_USDC`, `KBONK-PERP_USDC`, `WIF-PERP_USDC`, `PUMP-PERP_USDC`, `FARTCOIN-PERP_USDC`, `TRUMP-PERP_USDC`, `PENGU-PERP_USDC`). *Note:* Live verification on `2026-12-08` confirmed Drift Protocol's legacy APIs (`data.api.drift.trade`, `dlob.drift.trade`) return `ENOTFOUND` (DNS offline); Pacifica provides live Solana-native perpetual DEX coverage instead.
  - **Binance (`4h / 8h`) & Bybit (`4h / 8h`):** `fundingIntervalHours` is read dynamically on every poll (`8h` for `SOL`, `4h` for `JUP`, `kBONK`, `WIF`, `PUMP`, etc.).
- **`kBONK` 1,000x contract scaling:** BONK trades as `kBONK` / `1000BONK` (`1 kBONK = 1,000 BONK`); perp mark, oracle, and index prices are divided by `1000` to match 1-token Solana spot pricing.
- **Trailing 7-day average vs. live rate:** Primary verdicts use the **strict trailing 168-hour arithmetic mean** (Kahan compensated summation, matching header, Cross-Venue table, and Squeeze Radar 1-to-1), while the live current rate is checked directly for flipping-negative reversals.

### Step 2 — Non-Negative Jupiter Implied-Mid Waterfall & Perp Friction (`src/lib/math/friction.ts`)

$$F = C_{\text{spot}} + 2 \cdot N \cdot (f_{\text{taker}} + s_{\text{perp}}) + C_{\text{fixed}}$$

- **Jupiter Implied-Mid single-leg attribution (`computeJupiterImpliedMidPair`):** Given executable buy effective price $P_{\text{buy}} = \text{in}_{\text{USDC}} / \text{out}_{\text{token}}$ and sell effective price $P_{\text{sell}} = \text{out}_{\text{USDC}} / \text{in}_{\text{token}}$:

$$P_{\text{jup\_mid}} = \frac{P_{\text{buy}} + P_{\text{sell}}}{2}, \qquad s_{\text{half}} = \max\!\left(0, \frac{P_{\text{buy}} - P_{\text{jup\_mid}}}{P_{\text{jup\_mid}}}\right)$$

  - Both single legs (`Jupiter buy` and `Jupiter sell`) are strictly non-negative and sum cleanly with Hyperliquid perp fees + fixed/bridge cost to **`100.0%`**.
  - Divergence between CoinGecko's on-chain reference mid $P_{\text{mid}}$ and $P_{\text{jup\_mid}}$ is surfaced separately as an informational **`Spot Oracle Divergence (bps)`** badge so oracle lag never creates negative swap leg costs or `>100%` waterfall bars.
  - **Zero fee double-counting:** Jupiter Swap V2's `feeBps` is already deducted inside top-level `outAmount` (verified in [`docs/day1-findings.md`](docs/day1-findings.md)).
- **Hyperliquid perp friction & `insufficient_depth` guard:** Base taker fee $f_{\text{taker}} = 0.045\%$ (`9.0 bps` round-trip) plus live `l2Book` walk-book slippage $s_{\text{perp}}$. If visible L2 book depth cannot fill notional $N$, BasisDesk marks `perpSlippageSource = "insufficient_depth"`, floors slippage conservatively at the worst walked book level (never silently dropping to `2 bps`), and triggers `LOW LIQUIDITY`.

### Step 3 — Breakeven, Capital Return & Hurdle Rate (`src/lib/math/carry.ts`)

$$K = N + \frac{N}{L}, \qquad t_{\text{BE}} = \begin{cases} \max(0, F / D) & \text{if } D > 0 \\ \text{null} & \text{if } D \le 0 \end{cases}$$

$$\text{Net}(H) = D \cdot H - F, \qquad \text{Annualized ROC} = \frac{\text{Net}(H)}{K} \cdot \frac{365}{H}$$

Users configure holding horizon $H \in \{7, 14, 30, 90\}$ days and a risk-free USDC hurdle rate (default `4.0%`, presets `0% / 4% / 6% / 8%`); breakeven limit adapts to $\min(14, H)$ days.

### Step 4 — Isolated Short Liquidation Stress (`src/lib/math/stress.ts`)

$$m = \frac{1}{2 \cdot \text{maxLeverage}_{\text{tier}}}, \qquad x_{\text{liq}} = \frac{1 + 1 / L}{1 + m} - 1, \qquad T(x) = \max\!\Big(0,\; N \cdot x + m \cdot N \cdot (1 + x) - \frac{N}{L}\Big)$$

Maintenance margin tiers are resolved dynamically from Hyperliquid's live `meta.marginTables` (with automatic flat-tier fallback `m = 1 / (2 * universe.maxLeverage)` for flat-leverage assets such as `WIF`).

### Step 5 — On-Chain Spot-Leg Safety Gate (`src/lib/math/safety.ts`)

Evaluates live CoinGecko On-Chain token metadata, top-20 holders (filtering known DEX pools/programs to compute ex-LP top-10 concentration), and top-20 realized-PnL traders:
- **Hard fail (`SPOT RISK GATE`):** Honeypot flag, active SPL mint authority (except native wSOL wrapper), active SPL freeze authority (except native wSOL wrapper), `GT Score < 60`, or top-10 ex-LP holder concentration `> 60%`.
- **Smart-money telemetry:** Displays top-20 realized/unrealized PnL, net wallet accumulation/exit flow, and `#1` trader historical Solana PnL.

### Step 6 — Deterministic App-Computed Verdict Precedence (`src/lib/math/verdict.ts`)

Evaluated in strict precedence order (`Computed by BasisDesk · not CoinGecko`):

| Priority | Verdict | Trigger Rule |
| :---: | --- | --- |
| **1** | `NO CARRY` | Trailing 7-day average hourly funding rate is unavailable (`null`) or `<= 0` |
| **2** | `SQUEEZE DANGER` | Current funding `> 95th` 30-day empirical percentile **OR** 24-hour OI surge `> +25%` |
| **3** | `SPOT RISK GATE` | CoinGecko on-chain spot safety gate failed (honeypot, active mint/freeze authority, GT `< 60`, or top-10 ex-LP `> 60%`) |
| **4** | `LOW LIQUIDITY` | Hyperliquid L2 order book depth cannot fill notional $N$ (`insufficient_depth`) |
| **5** | `HIGH FRICTION` | Breakeven is unavailable (`null`), exceeds $\min(14, H)$ days, **OR** annualized ROC falls below the user's risk-free USDC hurdle rate (default `4.0%`) |
| **6** | `CAUTION · FLIPPING` | Trailing 7-day average is positive, but live current funding rate has flipped `<= 0` |
| **7** | `VIABLE CARRY` | Positive 7-day & live funding, passes spot safety & L2 depth gates, no squeeze, breakeven `<= min(14, H)`, and annualized ROC `>= hurdle` |

### Step 7 — 30-Day Real Historical Carry Backtest (`src/lib/math/backtest.ts`)

Replays every actual settled Hyperliquid hourly print (`720` prints from Turso) over the past 30 days at the selected notional, leverage, and live round-trip friction to report **Net 30d PnL**, **Realized ROC**, **Max Drawdown**, **Positive Funding Hour Ratio**, **Breakeven Day**, and **Squeeze Hours (`> p95`)** with zero additional upstream API calls.

---

## How CoinGecko API is used

BasisDesk integrates the **CoinGecko Pro API** (`https://pro-api.coingecko.com/api/v3`) and **CoinGecko WebSocket `G1`** (`wss://stream.coingecko.com/v1`) strictly on the server via `x-cg-pro-api-key`:

1. **Cross-Exchange Perpetual Derivatives Tickers (`src/lib/clients/coingecko.ts`)**
   - `GET /derivatives/exchanges/hyperliquid?include_tickers=unexpired`
   - `GET /derivatives/exchanges/binance_futures?include_tickers=unexpired`
   - `GET /derivatives/exchanges/pacifica?include_tickers=unexpired` (Solana-native perp DEX, 1h interval, `-PERP_USDC` contracts)
2. **Derivatives Underlyings & Squeeze Radar**
   - `GET /derivatives/underlyings?per_page=250&page=1` — 1 batched call for cross-exchange OI plus `open_interest_change_percentage_1h` and `open_interest_change_percentage_24h` (`> +25%` triggers `SQUEEZE DANGER`).
3. **27-Asset Solana On-Chain Spot Mid Prices & Market Enrichment**
   - `GET /onchain/networks/solana/tokens/multi/{27 mints}` — batches all 27 verified SPL mint addresses into **1 call**, matched strictly by `attributes.address`.
   - `GET /coins/markets?vs_currency=usd&ids={27 tracked IDs}&order=market_cap_desc&per_page=50&page=1` — enriches all 27/27 scanner markets (including native SOL) with live market cap, 24h volume, and 24h price change in **1 call** (`600s` TTL).
4. **On-Chain Spot-Leg Safety Gate & Smart Money (`src/lib/clients/coingecko-safety.ts`)**
   - `GET /onchain/networks/solana/tokens/{mint}/info` (GT Score, mint/freeze authority, honeypot)
   - `GET /onchain/networks/solana/tokens/{mint}/top_holders?holders=20` (ex-LP concentration)
   - `GET /onchain/networks/solana/tokens/{mint}/top_traders?traders=20&sort=realized_pnl_usd_desc` + `#1` wallet `GET /onchain/wallets/{address}/pnl?networks=solana` (smart-money flow & realized PnL)
5. **Connected Wallet Carry Scanner (`src/app/api/solana/wallet-carry/route.ts`)**
   - `GET /onchain/wallets/{address}/balances?networks=solana` (60s Redis cache `cg:wallet:{address}`), cross-referencing connected Solana wallet SPL holdings against live BasisDesk carry opportunities.
6. **CoinGecko WebSocket `G1` Live Spot Price Stream (`src/lib/clients/coingecko-ws.ts`)**
   - Subscribes via ActionCable (`OnchainSimpleTokenPrice`, `"network_id:token_addresses"`) for all 27 Solana mints in daemon mode, writing `cg:ws:prices` & `cg:ws:telemetry` into Redis and displaying real-time connection status in the API Ledger Drawer.

### API Budget, Key Hygiene & Attribution Discipline

- **Low-footprint budget:**
  - **CoinGecko Pro:** ~5.1 calls/min in standalone daemon (**~1.0%** of 500 RPM limit), independent of user traffic; lower on Vercel's 15-minute schedule + SWR.
  - **Hyperliquid:** `metaAndAssetCtxs` (`20w`) + `predictedFundings` (`20w`) + `10 × l2Book` (`20w`) = **`60` weight/min** (**5.0%** of Hyperliquid's `1,200` weight/min per-IP limit).
  - **Turso row scans:** Both 30-day percentiles (`pct:{asset}`) and 7-day cross-venue averages (`funding:7d:{asset}`, caching empty records `600s` and populated records `3600s`) run hourly, so 60-second matrix builds perform **0** `funding_snapshot` scans: **~26–32M row scans/month** on continuous 60s daemon (**~5.2%–6.4%** of Turso's 500M free tier) and **~10–14M/month** (**~2.0%–2.8%**) on Vercel's 15-minute schedule.
- **Server-only key protection:** `COINGECKO_API_KEY`, `JUPITER_API_KEY`, `REDIS_URL`, `TURSO_AUTH_TOKEN`, and `SOLANA_RPC_URL` are strictly server-only (zero `NEXT_PUBLIC_*` secret keys; runtime guards redact secrets from error logs).
- **Official brand attribution & analytics boundary:** Footer renders the official unaltered **CoinGecko API** and **GeckoTerminal** dark-mode brand SVGs (`public/brands/`) with `?utm_source=basisdesk&utm_medium=referral`. All verdicts, safety gates, and backtests carry explicit `Computed by BasisDesk · not CoinGecko` attribution.

---

## How Solana is used

1. **27 Verified Mainnet SPL Mints (`src/lib/assets.ts`):** Every tracked asset (10 Tier-2 + 17 Tier-1 + USDC) is pinned to its live-verified Solana Mainnet SPL mint address and on-chain decimals.
2. **60 Pre-Computed Jupiter Swap V2 Quotes (`src/lib/clients/jupiter.ts`):** Every 180 seconds, the collector fetches `60` live `GET /swap/v2/order` quotes (`10 Tier-2 assets × 3 sizes × 2 sides`) through the distributed `rl:jup` Lua token bucket (`<= 1 RPS`), measuring real Solana aggregator (`metis`) and RFQ (`jupiterz`) execution friction without double-counting `feeBps`.
3. **Non-Custodial Wallet Standard Connect, Server-Proxied Balances & Wallet Carry Scanner:** Lean Wallet Standard discovery (Phantom, Solflare, Backpack) pairs with `GET /api/solana/balances` (15s cached RPC proxy) and `GET /api/solana/wallet-carry` (CoinGecko on-chain wallet scanner) to suggest carry tiers, scan idle SPL holdings for positive carry yields, and bind isolated Paper Blotter portfolios + Decision Logs to `wallet:<pubkey>` (or `HttpOnly` `basisdesk_uid` cookie when disconnected).
4. **Safety-First Non-Custodial Mainnet Spot Swap (`SpotSwapModal.tsx`):** Server-enforced `mainnet-beta` guard (`403 MAINNET_ONLY`), **`$25` USDC safe default** (with secondary `"Sync matrix"` quick-fill and explicit confirmation guard for swaps `>= $500`), client-side `VersionedTransaction` signing, Solscan receipt link, and 1-click pairing into a Paper Blotter short perp.
5. **Solana Actions / Blinks (`/actions.json`, `/api/actions/spot-leg`):** Standards-compliant Solana Actions (`v2.1.3` headers, `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` Mainnet chain ID, CORS `*`, `rl:jup` rate-limited `POST` returning unsigned Jupiter V2 `VersionedTransaction`) with 1-click `"Copy Blink"` buttons on every asset detail page.

---

## Setup & Running Locally (Fresh Clone Guide)

### Prerequisites

- **Node.js 20+** and **npm**
- **CoinGecko Pro API key** (`COINGECKO_API_KEY`)
- **Jupiter API key** (`JUPITER_API_KEY`, recommended for Swap V2 reliability)
- **Redis** instance (local `redis://127.0.0.1:6379` or Redis Cloud `redis://...` / TLS `rediss://...`)
- **Turso (libSQL)** database URL + auth token (or local `file:./basisdesk.db` libSQL file)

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
| `SOLANA_RPC_URL` | No | `https://api.mainnet-beta.solana.com` | Server-only Solana Mainnet JSON-RPC endpoint |
| `NEXT_PUBLIC_SOLANA_CLUSTER` | No | `mainnet-beta` | Public cluster label (`mainnet-beta`, `devnet`, or `testnet`) |

### 2. Migrate Database & Verify Live Sources

```bash
npm run db:migrate
npm run verify:sources
```

### 3. Seed & Run the Standalone Collector

Run one full seed cycle (30-day Hyperliquid backfills for all 10 Tier-2 assets, 27-asset CoinGecko + Pacifica + Hyperliquid polls, 60 Jupiter V2 quotes, 10 Spot Safety Gates, 30d percentiles, 7d trailing averages, Matrix build, Turso snapshots, and paper funding accrual):

```bash
npx tsx src/collector/index.ts --once
```

Or run the continuous background collector daemon (includes CoinGecko WebSocket `G1` stream):

```bash
npm run collector
```

### 4. Start the Web Application

```bash
npm run dev      # Development
npm run build && npm start   # Production
```

Open `http://localhost:3000`.

### 5. Run Verification Suites

```bash
npm test          # 21 Vitest suites / 172 unit & integration tests
npm run typecheck # Strict TypeScript type-checking (tsc --noEmit)
npm run lint      # ESLint checks
```

---

## API Routes Reference

| Route | Method | Upstream Calls | Description |
| --- | :---: | :---: | --- |
| `/docs` | `GET` | 0 (Static) | In-app institutional documentation with exact math, 7-gate risk rules, API reference, and seven 15-20s motion-graphics explainers |
| `/api/matrix` | `GET` | 0 blocking (`after()` SWR) | Returns immediately from Redis `carry:matrix` (10 Tier-2 assets + 27-asset scanner) or Turso fallback |
| `/api/schedules/collect` | `POST` | Collector cycle | 15-minute Vercel Schedule (`vercel.json`) running the cloud collector cycle (`sched:exec:*` deduplicated) |
| `/api/assets/[symbol]` | `GET` | 0 (Tier-2) / On-demand 180s cache (Tier-1) | Full detail for all 27 tracked Solana perps: 30d HL funding history, quotes, 4-venue funding, spot safety, stress, backtest |
| `/api/blotter/positions` | `GET` / `POST` | 0 | List or open isolated multi-user (`wallet:<pubkey>` or `basisdesk_uid`) paper carry positions (auto-logs to `decision_log`) |
| `/api/blotter/positions/[id]/close` | `POST` | HL `fundingHistory` | Reconcile settled Hyperliquid prints, close paper position at live marks, and log exit decision |
| `/api/blotter/positions/[id]/reconcile` | `POST` | HL `fundingHistory` | Audit and idempotently backfill missed Hyperliquid settled hourly funding prints |
| `/api/blotter/decisions` | `GET` / `POST` | 0 | List/export (`json`, `csv`, `jsonl`) or record auditable trade/skip decisions in Turso `decision_log` |
| `/api/solana/balances` | `GET` | Cached 15s RPC | Read-only Mainnet balances (`SOL`, `WSOL`, `USDC`, and all 10 Tier-2 SPL tokens) + suggested tier |
| `/api/solana/wallet-carry` | `GET` | Cached 60s CG | Connected Wallet Carry Scanner matching held SPL tokens against live carry yields |
| `/api/swap/order` | `POST` | `rl:jup` gated | Request unsigned Jupiter Swap V2 `VersionedTransaction` quote for connected taker wallet |
| `/api/swap/execute` | `POST` | `rl:jup` gated | Relay user-signed base64 transaction to Jupiter Swap V2 and return Solscan receipt URL |
| `/actions.json` | `GET` | 0 | Solana Actions / Blinks manifest (`Access-Control-Allow-Origin: *`) |
| `/api/actions/spot-leg` | `GET` / `POST` | `rl:jup` gated (POST) | Solana Blink (`v2.1.3`) for non-custodial Mainnet Jupiter V2 spot carry leg execution (`?asset=<SYM>&amount=25`) |
| `/api/actions/spot-leg/[symbol]` | `GET` / `POST` | `rl:jup` gated (POST) | Wildcard path-parameter Blink route mapped by `/actions.json` (`/asset/* -> /api/actions/spot-leg/*`) |
| `/api/ledger` | `GET` | 0 | Live 500-entry Redis API ledger, lifetime read-cache telemetry, and WebSocket `G1` status |
| `/api/health` | `GET` | 0 | Redis + Turso connectivity and carry matrix freshness diagnostics |

---

## Data Attribution & Disclaimers

- Market, derivatives, on-chain safety, and wallet analytics inputs provided by [CoinGecko API](https://www.coingecko.com/en/api?utm_source=basisdesk&utm_medium=referral).
- Solana on-chain token pricing, GT Score, holder, and trader data provided by [GeckoTerminal](https://www.geckoterminal.com/?utm_source=basisdesk&utm_medium=referral).
- Perpetual funding rates, order-book depth, and margin tiers sourced from [Hyperliquid](https://hyperliquid.xyz/) (with cross-venue funding for [Pacifica](https://www.pacifica.fi/), Binance, and Bybit).
- Solana spot execution quotes, optional non-custodial Mainnet spot swap routing, and Solana Actions / Blinks powered by [Jupiter Swap V2](https://jup.ag/).

**Important Disclaimer:** All carry yields, friction breakdowns, breakeven horizons, liquidation stress estimates, Squeeze Radar indicators, Spot-Leg Safety Gates, 30-day Historical Backtests, and verdicts (`NO CARRY`, `SPOT RISK GATE`, `LOW LIQUIDITY`, `SQUEEZE DANGER`, `HIGH FRICTION`, `CAUTION · FLIPPING`, `BELOW HURDLE`, `VIABLE CARRY`) are **computed exclusively by BasisDesk** from public market data — **not by CoinGecko** — and are provided strictly for informational and educational purposes. Nothing in BasisDesk constitutes financial, investment, or trading advice. Perpetual legs in BasisDesk are paper-traded only; if you choose to sign a non-custodial Solana Mainnet spot swap through your own wallet or Blink, you are executing a real on-chain transaction at your own risk.

---

## License

BasisDesk is released under the **Apache License 2.0**. See [LICENSE](LICENSE) for full terms.
