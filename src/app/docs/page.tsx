import {
  ArrowRight,
  BookOpen,
  Calculator,
  CheckCircle2,
  Database,
  ExternalLink,
  FileSpreadsheet,
  Layers,
  ShieldAlert,
  ShieldCheck,
  Wallet,
  Zap,
} from 'lucide-react';
import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import { DocsShell } from '@/components/docs/DocsShell';
import {
  ArchitectureCacheMotion,
  BacktestBlotterMotion,
  LongTailScannerMotion,
  OverviewMotion,
  SolanaBlinkMotion,
  VerdictFirewallMotion,
  WaterfallStressMotion,
} from '@/components/docs/motion';

export const metadata: Metadata = {
  title: 'Documentation',
  description:
    'Institutional BasisDesk v2 documentation: 27-market Solana spot-perp carry methodology, exact formulas, 7-gate risk firewall, CoinGecko Pro + WebSocket G1 caching, Solana Blinks, and 15-20s interactive motion explainers.',
};

const TIER2_ASSETS = [
  { sym: 'SOL', name: 'Solana', group: 'Core' },
  { sym: 'JUP', name: 'Jupiter', group: 'Core' },
  { sym: 'BONK', name: 'Bonk (kBONK 1000x)', group: 'Core' },
  { sym: 'WIF', name: 'dogwifhat', group: 'Core' },
  { sym: 'PUMP', name: 'Pump.fun', group: 'Deep Long-Tail' },
  { sym: 'FARTCOIN', name: 'Fartcoin', group: 'Deep Long-Tail' },
  { sym: 'GRASS', name: 'Grass', group: 'Deep Long-Tail' },
  { sym: 'PYTH', name: 'Pyth Network', group: 'Deep Long-Tail' },
  { sym: 'JTO', name: 'Jito', group: 'Deep Long-Tail' },
  { sym: 'MET', name: 'Meteora', group: 'Deep Long-Tail' },
] as const;

const TIER1_ASSETS = [
  'TRUMP',
  'PENGU',
  'RENDER',
  'MELANIA',
  'W',
  'GOAT',
  'GRIFFAIN',
  'POPCAT',
  'PNUT',
  'MOODENG',
  'ME',
  'BOME',
  'TNSR',
  'IO',
  'LAYER',
  'SPX',
  'BIO',
] as const;

const VERDICT_PRECEDENCE = [
  {
    rank: '1',
    label: 'NO CARRY',
    tone: 'neutral',
    trigger: 'Trailing 7-day average hourly funding rate is unavailable (null) or <= 0.',
  },
  {
    rank: '2',
    label: 'SQUEEZE DANGER',
    tone: 'warn',
    trigger:
      'Current Hyperliquid funding exceeds the 95th 30-day empirical percentile OR cross-exchange 24h OI surged > +25%.',
  },
  {
    rank: '3',
    label: 'SPOT RISK GATE',
    tone: 'warn',
    trigger:
      'CoinGecko on-chain spot audit fails: honeypot flag, active SPL mint/freeze authority (excl. native wSOL), GT Score < 60, or Top-10 ex-LP holders > 60%.',
  },
  {
    rank: '4',
    label: 'LOW LIQUIDITY',
    tone: 'warn',
    trigger:
      'Live Hyperliquid L2 order book lacks cumulative depth to fill the selected notional size (flags insufficient_depth instead of assuming 2 bps).',
  },
  {
    rank: '5',
    label: 'HIGH FRICTION',
    tone: 'warn',
    trigger:
      'Breakeven is unavailable (null), exceeds min(14 days, horizonDays), OR annualized RoC falls below the configured USDC risk-free hurdle rate (default 4.0%).',
  },
  {
    rank: '6',
    label: 'CAUTION · FLIPPING',
    tone: 'warn',
    trigger:
      'Trailing 7-day average funding is positive, but live current funding has inverted to <= 0.',
  },
  {
    rank: '7',
    label: 'VIABLE CARRY',
    tone: 'good',
    trigger:
      'Positive 7-day and live funding, passes Spot Safety Gate & L2 depth walk, no squeeze flag, breakeven <= min(14d, horizonDays), and annualized RoC >= hurdle.',
  },
] as const;

const COINGECKO_ENDPOINTS = [
  {
    endpoint: 'GET /derivatives/exchanges/hyperliquid?include_tickers=unexpired',
    role: 'Hyperliquid perpetual tickers, open interest, basis, bid-ask spread',
    ttl: '60s (cg:derivatives)',
  },
  {
    endpoint: 'GET /derivatives/exchanges/binance_futures?include_tickers=unexpired',
    role: 'Binance Futures USDT perpetual benchmark tickers across tracked assets',
    ttl: '60s (cg:derivatives)',
  },
  {
    endpoint: 'GET /derivatives/exchanges/pacifica?include_tickers=unexpired',
    role: 'Pacifica Solana-native perp DEX (1h interval, -PERP_USDC contracts)',
    ttl: '60s (cg:derivatives)',
  },
  {
    endpoint: 'GET /derivatives/underlyings?per_page=250&page=1',
    role: 'Aggregate cross-exchange OI + 1h & 24h OI deltas powering Squeeze Radar',
    ttl: '60s (cg:underlyings)',
  },
  {
    endpoint: 'GET /onchain/networks/solana/tokens/multi/{27 mints}',
    role: 'Batched 27-asset Solana on-chain spot USD mid prices matched by exact mint',
    ttl: '60s (cg:derivatives)',
  },
  {
    endpoint: 'GET /coins/megafilter?vs_currency=usd&asset_platform_id=solana&per_page=100',
    role: 'Solana market cap & 24h price-change enrichment for 27-market scanner',
    ttl: '600s (cg:megafilter)',
  },
  {
    endpoint: 'GET /onchain/networks/solana/tokens/{mint}/{info,top_holders,top_traders}',
    role: 'Spot-Leg Safety Gate (GT Score, mint/freeze, ex-LP holders) + Smart Money flow',
    ttl: '6h / 21600s (cg:safety:*)',
  },
  {
    endpoint: 'GET /onchain/wallets/{address}/{pnl,balances}?networks=solana',
    role: '#1 top-trader Solana PnL profile & Connected Wallet Carry Scanner balances',
    ttl: '6h / 60s (cg:wallet:*)',
  },
  {
    endpoint: 'WSS wss://stream.coingecko.com/v1 (WebSocket G1 OnchainSimpleTokenPrice)',
    role: 'Live streaming Solana token price overlay in daemon collector + ledger telemetry',
    ttl: '120s (cg:ws:prices)',
  },
] as const;

const API_ROUTES = [
  {
    route: '/api/matrix',
    method: 'GET',
    upstream: '0 blocking (after() SWR)',
    desc: 'Returns 10 Tier-2 assets, 27-market scanner, 30 quote pairs, 90 verdicts, and spot safety from Redis carry:matrix (1200s) or Turso fallback.',
  },
  {
    route: '/api/assets/[symbol]',
    method: 'GET',
    upstream: '0 (Tier-2) · On-demand 180s (Tier-1)',
    desc: 'Full asset breakdown for all 27 tracked Solana perps: 720h Hyperliquid history, 4-venue funding, Jupiter waterfall, stress tiers, and safety gate.',
  },
  {
    route: '/api/blotter/positions',
    method: 'GET / POST',
    upstream: '0',
    desc: 'List or open isolated multi-user (wallet:<pubkey> or HttpOnly basisdesk_uid) paper carry positions; auto-records entry into Turso decision_log.',
  },
  {
    route: '/api/blotter/positions/[id]/close',
    method: 'POST',
    upstream: 'HL fundingHistory',
    desc: 'Reconciles settled hourly Hyperliquid prints, closes paper position at live marks with itemized exit friction, and logs exit decision.',
  },
  {
    route: '/api/blotter/positions/[id]/reconcile',
    method: 'POST',
    upstream: 'HL fundingHistory',
    desc: 'Idempotently backfills missed Hyperliquid settled hourly funding prints via INSERT OR IGNORE on (position_id, ts).',
  },
  {
    route: '/api/blotter/decisions',
    method: 'GET / POST',
    upstream: '0',
    desc: 'Record manual trade/skip decisions or export the scoped Turso decision_log in JSON, RFC-4180 CSV, or JSONL (17 audit columns).',
  },
  {
    route: '/api/solana/balances',
    method: 'GET',
    upstream: 'Cached 15s RPC',
    desc: 'Server-proxied Solana Mainnet read-only balances (SOL, WSOL, USDC, JUP, BONK, WIF) keeping SOLANA_RPC_URL strictly server-only.',
  },
  {
    route: '/api/solana/wallet-carry',
    method: 'GET',
    upstream: 'Cached 60s CG',
    desc: 'Connected Wallet Carry Scanner matching held SPL tokens against live BasisDesk carry yields to highlight zero-buy-leg hedging opportunities.',
  },
  {
    route: '/api/swap/order',
    method: 'POST',
    upstream: 'rl:jup gated',
    desc: 'Requests unsigned Jupiter Swap V2 VersionedTransaction for Mainnet spot execution (403 MAINNET_ONLY guard on non-mainnet clusters).',
  },
  {
    route: '/api/swap/execute',
    method: 'POST',
    upstream: 'rl:jup gated',
    desc: 'Relays user-signed base64 transaction to Jupiter Swap V2 and returns a verified Solscan transaction URL.',
  },
  {
    route: '/actions.json',
    method: 'GET',
    upstream: '0',
    desc: 'Solana Actions / Blinks discovery manifest with CORS (*) and v2.1.3 action headers.',
  },
  {
    route: '/api/actions/spot-leg',
    method: 'GET / POST',
    upstream: 'rl:jup gated (POST)',
    desc: 'Shareable Solana Blink (v2.1.3, Mainnet chain ID) returning live carry context and unsigned Jupiter V2 spot-leg transactions.',
  },
  {
    route: '/api/schedules/collect',
    method: 'POST',
    upstream: 'Collector cycle',
    desc: '15-minute Vercel Schedule endpoint deduplicated via sched:exec:* and single-flight lock:cloud-collect.',
  },
  {
    route: '/api/ledger',
    method: 'GET',
    upstream: '0',
    desc: 'Reads the live 500-entry Redis API call ledger, lifetime read-cache telemetry (ledger:cache_stats), and WebSocket G1 status.',
  },
  {
    route: '/api/health',
    method: 'GET',
    upstream: '0',
    desc: 'Reports Redis + Turso connectivity, carry:matrix freshness, ageSeconds, and active dataSource.',
  },
] as const;

export default function DocsPage() {
  return (
    <DocsShell>
      {/* HERO HEADER */}
      <header className="rounded-[14px] border border-[#1f2733] bg-[#121821] p-6 sm:p-8">
        <div className="flex flex-wrap items-start gap-5">
          <Image
            src="/brand/basisdesk-logo.webp"
            alt="BasisDesk Monogram"
            width={68}
            height={68}
            unoptimized
            priority
            className="h-[68px] w-[68px] shrink-0 rounded-[14px] object-cover ring-1 ring-[#d4a373]/40"
          />
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-[#3ea6ff]">
              BASISDESK V2 · INSTITUTIONAL DOCUMENTATION
            </p>
            <h1 className="mt-1.5 text-[28px] font-bold leading-tight tracking-[-0.02em] text-[#e8edf3] sm:text-[34px]">
              Solana Spot-Perp Carry Architecture &amp; Reference
            </h1>
            <p className="mt-2.5 max-w-2xl text-[15px] leading-relaxed text-[#9aa7b6]">
              Complete technical guide to how BasisDesk screens 27 live Solana-ecosystem
              perpetuals, strips hidden execution and on-chain risks out of headline funding APRs,
              and delivers auditable carry decisions with zero blocking web API calls.
            </p>
          </div>
        </div>

        {/* Direct Quick-Start Action Buttons */}
        <div className="mt-6 flex flex-wrap items-center gap-2.5">
          <Link
            href="/"
            className="inline-flex min-h-[42px] items-center gap-2 rounded-[10px] bg-[#3ea6ff] px-4 text-[13px] font-semibold text-[#06121f] transition-opacity hover:opacity-90"
          >
            <span>Open Live Carry Matrix</span>
            <ArrowRight size={14} aria-hidden="true" />
          </Link>
          <Link
            href="/asset/PUMP"
            className="inline-flex min-h-[42px] items-center gap-2 rounded-[10px] border border-[#2a3647] bg-[#0b0f14] px-4 text-[13px] font-semibold text-[#e8edf3] transition-colors hover:border-[#3ea6ff] hover:text-white"
          >
            <span>Inspect PUMP Breakdown</span>
          </Link>
          <Link
            href="/blotter"
            className="inline-flex min-h-[42px] items-center gap-2 rounded-[10px] border border-[#2a3647] bg-[#0b0f14] px-4 text-[13px] font-semibold text-[#e8edf3] transition-colors hover:border-[#3ea6ff] hover:text-white"
          >
            <span>Open Paper Blotter</span>
          </Link>
          <a
            href="/api/health"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-[10px] border border-[#1f2733] bg-[#0b0f14]/70 px-3.5 text-[12px] font-medium text-[#9aa7b6] transition-colors hover:border-[#2a3647] hover:text-[#e8edf3]"
          >
            <span>/api/health</span>
            <ExternalLink size={12} aria-hidden="true" />
          </a>
          <a
            href="/actions.json"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-[10px] border border-[#1f2733] bg-[#0b0f14]/70 px-3.5 text-[12px] font-medium text-[#9aa7b6] transition-colors hover:border-[#2a3647] hover:text-[#e8edf3]"
          >
            <span>/actions.json</span>
            <ExternalLink size={12} aria-hidden="true" />
          </a>
        </div>

        {/* 4-Metric Institutional Summary Strip */}
        <div className="mt-6 grid grid-cols-2 gap-3 border-t border-[#1f2733] pt-5 sm:grid-cols-4">
          {[
            { k: 'Tracked Universe', v: '27 Solana Perps', sub: '10 Tier-2 + 17 Tier-1' },
            { k: 'Risk Architecture', v: '7 Hard Gates', sub: 'Strict verdict precedence' },
            { k: 'Historical Replay', v: '720h Backtest', sub: 'Real Turso HL prints' },
            { k: 'Web Read Path', v: '0 Upstream Calls', sub: 'Redis 1200s + Turso fallback' },
          ].map((stat) => (
            <div
              key={stat.k}
              className="rounded-[10px] border border-[#1f2733] bg-[#0b0f14] px-3.5 py-3"
            >
              <div className="text-[11px] font-medium text-[#9aa7b6]">{stat.k}</div>
              <div className="bd-num mt-0.5 text-[16px] font-bold text-[#e8edf3]">{stat.v}</div>
              <div className="mt-0.5 text-[11px] text-[#9aa7b6]">{stat.sub}</div>
            </div>
          ))}
        </div>
      </header>

      {/* ===================================================================== */}
      {/* SECTION 01: STARTER OVERVIEW                                          */}
      {/* ===================================================================== */}
      <section id="overview" className="bd-docs-section space-y-5">
        <div className="flex items-center gap-2.5">
          <span className="bd-num inline-flex h-7 w-7 items-center justify-center rounded-[7px] bg-[#1b2a3d] text-[12px] font-bold text-[#3ea6ff]">
            01
          </span>
          <BookOpen size={18} className="text-[#3ea6ff]" aria-hidden="true" />
          <h2 className="text-[22px] font-bold tracking-[-0.015em] text-[#e8edf3]">
            Starter Overview — Problem, Solution &amp; Trader Benefits
          </h2>
        </div>

        <p className="text-[15px] leading-relaxed text-[#cbd5e1]">
          Cash-and-carry trading (buying spot SPL tokens on Solana while shorting an equal notional
          perpetual contract to harvest positive funding) looks straightforward on exchange
          dashboards—yet most retail and mid-sized desks lose money because headline funding APRs
          ignore real execution costs and tail risks.
        </p>

        {/* Problem vs BasisDesk Solution Card */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-[12px] border border-[#fbbf24]/30 bg-[#241d0c]/45 p-5">
            <h3 className="text-[14px] font-bold text-[#fcd679]">What Breaks Naive Carry Desks</h3>
            <ul className="mt-3 space-y-2 text-[13.5px] leading-relaxed text-[#cbd5e1]">
              <li>
                <strong className="text-[#e8edf3]">Hidden DEX &amp; L2 friction:</strong> Buy/sell
                Jupiter swap spread plus Hyperliquid taker fees and thin order-book slippage can
                consume 15–60+ days of funding upfront.
              </li>
              <li>
                <strong className="text-[#e8edf3]">Stale spikes &amp; negative flips:</strong>{' '}
                Chasing a single 1-hour funding print when the 7-day baseline or live rate is
                inverting turns carry negative immediately.
              </li>
              <li>
                <strong className="text-[#e8edf3]">Long-tail SPL hazards:</strong> Active mint or
                freeze authorities, whale-concentrated spot supply, or shallow perp books expose
                delta-neutral hedgers to catastrophic spot rug or liquidation risk.
              </li>
            </ul>
          </div>

          <div className="rounded-[12px] border border-[#34d399]/30 bg-[#0f2a22]/45 p-5">
            <h3 className="text-[14px] font-bold text-[#34d399]">How BasisDesk Solves It</h3>
            <ul className="mt-3 space-y-2 text-[13.5px] leading-relaxed text-[#cbd5e1]">
              <li>
                <strong className="text-[#e8edf3]">Execution-adjusted net carry:</strong> Quotes
                live Jupiter Swap V2 buy+sell legs and walks live Hyperliquid L2 depth before
                calculating breakeven and annualized Return on Capital.
              </li>
              <li>
                <strong className="text-[#e8edf3]">27-market long-tail coverage:</strong> Screens
                all 27 live Solana-ecosystem perps so traders spot positive long-tail carry when
                majors (<code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">SOL</code>, <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">BONK</code>, <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">WIF</code>) flip negative.
              </li>
              <li>
                <strong className="text-[#e8edf3]">Hard risk &amp; audit discipline:</strong>{' '}
                Enforces 7 deterministic gates (<code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">SPOT RISK GATE</code>, <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">SQUEEZE DANGER</code>, <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">LOW LIQUIDITY</code>), 720-hour backtests, and exportable <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">CSV</code> / <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">JSONL</code> decision logs.
              </li>
            </ul>
          </div>
        </div>

        {/* 3 User Benefit Personas */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {[
            {
              title: 'Delta-Neutral Carry Traders',
              body: 'Compare real net profit after round-trip swap/perp costs against a configurable 4.0% USDC risk-free hurdle before committing a dollar.',
            },
            {
              title: 'Long-Tail Solana Scouts',
              body: 'Screen 27 Solana perps in one view, inspect live Pacifica vs. Hyperliquid spreads, and hydrate any Tier-1 long-tail market on demand.',
            },
            {
              title: 'Risk-Conscious Treasuries',
              body: 'Enforce on-chain SPL safety gates, simulate +20% / +40% short liquidation top-ups, and export 17-column audit trails for every open or skip.',
            },
          ].map((card) => (
            <div
              key={card.title}
              className="rounded-[12px] border border-[#1f2733] bg-[#121821] p-4"
            >
              <h3 className="text-[14px] font-bold text-[#e8edf3]">{card.title}</h3>
              <p className="mt-2 text-[13px] leading-relaxed text-[#9aa7b6]">{card.body}</p>
            </div>
          ))}
        </div>

        {/* 3-Step Quick-Start Strip */}
        <div className="rounded-[12px] border border-[#1f2733] bg-[#121821] p-5">
          <h3 className="text-[13px] font-bold uppercase tracking-[0.07em] text-[#9aa7b6]">
            Quick-Start Workflow (3 Steps)
          </h3>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
            {[
              {
                step: 'Step 1',
                label: 'Screen 27 Markets',
                href: '/',
                desc: 'Pick notional ($1k/$10k/$50k), leverage (2x/3x/5x), horizon, and USDC hurdle on /.',
              },
              {
                step: 'Step 2',
                label: 'Audit Cost, Safety & Stress',
                href: '/asset/PUMP',
                desc: 'Verify 100% non-negative waterfall, Spot Safety Gate, 720h backtest, and shock top-ups.',
              },
              {
                step: 'Step 3',
                label: 'Paper Trade or Swap Spot',
                href: '/blotter',
                desc: 'Practice with hourly HL funding reconciliation or execute a non-custodial Mainnet spot leg.',
              },
            ].map((s) => (
              <Link
                key={s.step}
                href={s.href}
                className="group rounded-[10px] border border-[#1f2733] bg-[#0b0f14] p-3.5 transition-colors hover:border-[#3ea6ff]"
              >
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-[0.08em] text-[#3ea6ff]">
                    {s.step}
                  </span>
                  <ArrowRight
                    size={13}
                    className="text-[#9aa7b6] transition-transform group-hover:translate-x-0.5 group-hover:text-[#3ea6ff]"
                    aria-hidden="true"
                  />
                </div>
                <div className="mt-1 text-[14px] font-bold text-[#e8edf3]">{s.label}</div>
                <p className="mt-1 text-[12.5px] leading-relaxed text-[#9aa7b6]">{s.desc}</p>
              </Link>
            ))}
          </div>
        </div>

        {/* Motion Graphic #1 (18s) */}
        <OverviewMotion />
      </section>

      {/* ===================================================================== */}
      {/* SECTION 02: CARRY MATRIX & 27-MARKET LONG-TAIL SCANNER                */}
      {/* ===================================================================== */}
      <section id="carry-matrix" className="bd-docs-section space-y-5">
        <div className="flex items-center gap-2.5">
          <span className="bd-num inline-flex h-7 w-7 items-center justify-center rounded-[7px] bg-[#1b2a3d] text-[12px] font-bold text-[#3ea6ff]">
            02
          </span>
          <Layers size={18} className="text-[#3ea6ff]" aria-hidden="true" />
          <h2 className="text-[22px] font-bold tracking-[-0.015em] text-[#e8edf3]">
            Carry Matrix &amp; 27-Market Long-Tail Scanner
          </h2>
        </div>

        <p className="text-[15px] leading-relaxed text-[#cbd5e1]">
          The home workspace (<Link href="/" className="text-[#3ea6ff] hover:underline">/</Link>)
          combines an interactive parameter bar with a two-tier market universe engineered to give
          traders instant coverage across the entire Solana perpetual long tail without exhausting
          Jupiter&apos;s <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">1 RPS</code> rate limit.
        </p>

        {/* Trade Controls Grid */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            { k: 'Notional Size', v: '$1k · $10k · $50k', note: 'Matches live Jupiter tiers' },
            { k: 'Isolated Leverage', v: '2x · 3x · 5x', note: 'Short perp margin leg' },
            { k: 'Holding Horizon', v: '7 · 14 · 30 · 90d', note: 'Caps breakeven <= min(14, H)' },
            { k: 'USDC Hurdle Rate', v: '0% · 4% · 6% · 8%', note: 'Default 4.0% benchmark' },
          ].map((ctrl) => (
            <div
              key={ctrl.k}
              className="rounded-[10px] border border-[#1f2733] bg-[#121821] p-3.5"
            >
              <div className="text-[11px] font-semibold text-[#9aa7b6]">{ctrl.k}</div>
              <div className="bd-num mt-1 text-[14px] font-bold text-[#e8edf3]">{ctrl.v}</div>
              <div className="mt-1 text-[11.5px] text-[#9aa7b6]">{ctrl.note}</div>
            </div>
          ))}
        </div>

        {/* Two-Tier Architecture Comparison */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-[12px] border border-[#34d399]/35 bg-[#121821] p-5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[15px] font-bold text-[#e8edf3]">
                Tier 2 — 10 Deep-Quoted Assets
              </h3>
              <span className="rounded-full bg-[#0f2a22] px-2.5 py-0.5 text-[11px] font-semibold text-[#34d399]">
                60 Precomputed Quotes
              </span>
            </div>
            <p className="mt-2 text-[13px] leading-relaxed text-[#9aa7b6]">
              Precomputed <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">$1,000 / $10,000 / $50,000</code> buy+sell Jupiter V2 quotes every 120s, live
              Hyperliquid L2 order books, 720-hour Turso funding history, and 6-hour Spot Safety
              Gates. Opening any Tier-2 detail page performs <strong className="text-[#e8edf3]">0</strong>{' '}
              upstream API calls.
            </p>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {TIER2_ASSETS.map((a) => (
                <Link
                  key={a.sym}
                  href={`/asset/${a.sym}`}
                  className="inline-flex items-center gap-1 rounded-[6px] border border-[#2a3647] bg-[#0b0f14] px-2 py-1 text-[11.5px] font-semibold text-[#e8edf3] transition-colors hover:border-[#3ea6ff] hover:text-[#3ea6ff]"
                >
                  <span>{a.sym}</span>
                </Link>
              ))}
            </div>
          </div>

          <div className="rounded-[12px] border border-[#3ea6ff]/35 bg-[#121821] p-5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[15px] font-bold text-[#e8edf3]">
                Tier 1 — 17 On-Demand Long-Tail Markets
              </h3>
              <span className="rounded-full bg-[#1b2a3d] px-2.5 py-0.5 text-[11px] font-semibold text-[#3ea6ff]">
                0 Background JUP Calls
              </span>
            </div>
            <p className="mt-2 text-[13px] leading-relaxed text-[#9aa7b6]">
              Screened continuously in 1 batched CoinGecko <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">/tokens/multi</code> + <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">/coins/megafilter</code> +
              Hyperliquid <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">metaAndAssetCtxs</code> cycle. Clicking <strong className="text-[#e8edf3]">Quote live</strong>{' '}
              hydrates live Jupiter V2 quotes, L2 depth, 720h history, and Spot Safety on demand,
              cached <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">180s</code> in Redis (<code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">asset:ondemand:{'{symbol}'}</code>).
            </p>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {TIER1_ASSETS.map((sym) => (
                <Link
                  key={sym}
                  href={`/asset/${sym}`}
                  className="inline-flex items-center rounded-[6px] border border-[#1f2733] bg-[#0b0f14] px-2 py-1 text-[11.5px] font-medium text-[#cbd5e1] transition-colors hover:border-[#3ea6ff] hover:text-[#3ea6ff]"
                >
                  {sym}
                </Link>
              ))}
            </div>
          </div>
        </div>

        {/* Motion Graphic #2 (16s) */}
        <LongTailScannerMotion />
      </section>

      {/* ===================================================================== */}
      {/* SECTION 03: EXACT MATHEMATICAL FORMULAS & COST WATERFALL              */}
      {/* ===================================================================== */}
      <section id="methodology" className="bd-docs-section space-y-5">
        <div className="flex items-center gap-2.5">
          <span className="bd-num inline-flex h-7 w-7 items-center justify-center rounded-[7px] bg-[#1b2a3d] text-[12px] font-bold text-[#3ea6ff]">
            03
          </span>
          <Calculator size={18} className="text-[#3ea6ff]" aria-hidden="true" />
          <h2 className="text-[22px] font-bold tracking-[-0.015em] text-[#e8edf3]">
            Exact Mathematical Formulas &amp; Cost Waterfall
          </h2>
        </div>

        <p className="text-[15px] leading-relaxed text-[#cbd5e1]">
          Every financial figure in BasisDesk is produced by pure, deterministic, unit-tested
          modules under <code className="rounded bg-[#121821] px-1.5 py-0.5 text-[13px] text-[#3ea6ff]">src/lib/math/</code>{' '}
          (21 Vitest suites / 169 passing tests). Every equation below matches the live production
          code 1-to-1.
        </p>

        <div className="space-y-4">
          {/* Formula 1: Funding Normalization */}
          <div className="rounded-[12px] border border-[#1f2733] bg-[#121821] p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[15px] font-bold text-[#e8edf3]">
                1. Cross-Venue Funding Normalization
              </h3>
              <code className="rounded bg-[#0b0f14] px-2 py-0.5 text-[12px] text-[#9aa7b6]">
                src/lib/math/funding.ts
              </code>
            </div>
            <div className="bd-num mt-3 overflow-x-auto rounded-[8px] border border-[#1f2733] bg-[#0b0f14] px-4 py-3 text-[13.5px] font-semibold text-[#3ea6ff]">
              h = r / T &nbsp;&nbsp;|&nbsp;&nbsp; Daily USD (D) = N * h * 24 &nbsp;&nbsp;|&nbsp;&nbsp; APR = h * 24 * 365
            </div>
            <ul className="mt-3 space-y-1.5 text-[13px] leading-relaxed text-[#9aa7b6]">
              <li>
                <strong className="text-[#e8edf3]">Dynamic settlement intervals:</strong> Hyperliquid
                and Pacifica (Solana) settle every <strong className="text-[#e8edf3]">1h</strong>;
                Binance and Bybit intervals are read dynamically per market (<code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">8h</code> on <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">SOL</code>, <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">4h</code> on
                <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">JUP</code>, <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">kBONK</code>, <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">WIF</code>, <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">PUMP</code>, etc.).
              </li>
              <li>
                <strong className="text-[#e8edf3]"><code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">kBONK</code> 1,000x scaling:</strong> Hyperliquid
                <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">kBONK</code> and CoinGecko <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">1000bonk</code> prices are divided by <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">1000</code> to align with
                1-token Solana spot pricing.
              </li>
              <li>
                <strong className="text-[#e8edf3]">Exact 168-hour 7d mean:</strong> Uses Kahan
                compensated summation over strict <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">168</code> hourly settled Turso prints so header,
                Cross-Venue table, and Squeeze Radar match 1-to-1.
              </li>
            </ul>
          </div>

          {/* Formula 2: Jupiter Implied-Mid Waterfall */}
          <div className="rounded-[12px] border border-[#1f2733] bg-[#121821] p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[15px] font-bold text-[#e8edf3]">
                2. Non-Negative Jupiter Implied-Mid Cost Waterfall
              </h3>
              <code className="rounded bg-[#0b0f14] px-2 py-0.5 text-[12px] text-[#9aa7b6]">
                src/lib/math/friction.ts
              </code>
            </div>
            <div className="bd-num mt-3 overflow-x-auto rounded-[8px] border border-[#1f2733] bg-[#0b0f14] px-4 py-3 text-[13.5px] font-semibold text-[#34d399]">
              P_jupMid = (P_buy + P_sell) / 2 &nbsp;&nbsp;|&nbsp;&nbsp; F = C_spot + 2 * N * (f_taker + s_perp) + C_fixed
            </div>
            <p className="mt-3 text-[13px] leading-relaxed text-[#9aa7b6]">
              Anchoring single-leg spot execution costs to Jupiter&apos;s own executable implied mid
              guarantees <strong className="text-[#e8edf3]">strictly non-negative buy and sell legs</strong>{' '}
              whose percentages sum cleanly with Hyperliquid perp costs to <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">100.0%</code>. CoinGecko
              on-chain reference price lag (<code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">(P_jupMid - P_cgMid) / P_cgMid * 10,000</code>) is surfaced
              separately as an informational <strong className="text-[#e8edf3]">Spot Oracle Divergence (bps)</strong>{' '}
              badge. Live payload inspection also proves Jupiter Swap V2&apos;s <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">feeBps</code> is already
              deducted inside <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">outAmount</code>—BasisDesk displays <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">feeBps</code> transparently and never
              double-counts it.
            </p>
          </div>

          {/* Formula 3: Hyperliquid L2 Walk */}
          <div className="rounded-[12px] border border-[#1f2733] bg-[#121821] p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[15px] font-bold text-[#e8edf3]">
                3. Hyperliquid L2 Order-Book Walk &amp; Insufficient Depth Guard
              </h3>
              <code className="rounded bg-[#0b0f14] px-2 py-0.5 text-[12px] text-[#9aa7b6]">
                src/lib/math/friction.ts
              </code>
            </div>
            <div className="bd-num mt-3 overflow-x-auto rounded-[8px] border border-[#1f2733] bg-[#0b0f14] px-4 py-3 text-[13.5px] font-semibold text-[#fbbf24]">
              f_taker = 0.045% (9.0 bps RT) &nbsp;&nbsp;|&nbsp;&nbsp; s_perp = avg(VWAP_bid, VWAP_ask) vs mid
            </div>
            <p className="mt-3 text-[13px] leading-relaxed text-[#9aa7b6]">
              BasisDesk walks live Hyperliquid <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">l2Book</code> bid and ask tiers up to notional <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">N</code>. If
              visible depth cannot fill <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">N</code> (common at <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">$50,000</code> on thin long-tail markets),
              BasisDesk sets <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">perpSlippageSource = &quot;insufficient_depth&quot;</code>, floors slippage at the
              worst walked level (never silently falling back to a flattering <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">2 bps</code>), and triggers
              the <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">LOW LIQUIDITY</code> gate.
            </p>
          </div>

          {/* Formula 4 & 5 Side by Side */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="rounded-[12px] border border-[#1f2733] bg-[#121821] p-5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[14.5px] font-bold text-[#e8edf3]">
                  4. Breakeven &amp; Return on Capital
                </h3>
                <code className="text-[11.5px] text-[#9aa7b6]">carry.ts</code>
              </div>
              <div className="bd-num mt-3 space-y-1 rounded-[8px] border border-[#1f2733] bg-[#0b0f14] px-3.5 py-2.5 text-[12.5px] font-semibold text-[#3ea6ff]">
                <div>K = N + N / L</div>
                <div>t_BE = D &gt; 0 ? max(0, F / D) : null</div>
                <div>Net(H) = D * H - F</div>
                <div>Ann. RoC = (Net(H) / K) * (365 / H)</div>
              </div>
              <p className="mt-2.5 text-[12.5px] leading-relaxed text-[#9aa7b6]">
                Total capital <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">K</code> counts both full spot notional <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">N</code> and isolated perp margin <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">N / L</code>.
                When <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">D &lt;= 0</code>, breakeven is strictly <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">null</code> (<code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">N/A</code>)—never dividing by zero.
              </p>
            </div>

            <div className="rounded-[12px] border border-[#1f2733] bg-[#121821] p-5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[14.5px] font-bold text-[#e8edf3]">
                  5. Isolated Short Liquidation Stress
                </h3>
                <code className="text-[11.5px] text-[#9aa7b6]">stress.ts</code>
              </div>
              <div className="bd-num mt-3 space-y-1 rounded-[8px] border border-[#1f2733] bg-[#0b0f14] px-3.5 py-2.5 text-[12.5px] font-semibold text-[#fbbf24]">
                <div>m = 1 / (2 * maxLeverage_tier)</div>
                <div>x_liq = (1 + 1 / L) / (1 + m) - 1</div>
                <div>T(x) = max(0, N*x + m*N*(1+x) - N/L)</div>
              </div>
              <p className="mt-2.5 text-[12.5px] leading-relaxed text-[#9aa7b6]">
                Maintenance margin <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">m</code> resolves live from Hyperliquid <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">meta.marginTables</code> (<code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">2.5%</code>
                base on <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">SOL</code>, <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">5.0%</code> on <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">JUP</code>/<code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">kBONK</code>/<code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">PUMP</code>, flat <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">10.0%</code> fallback on <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">WIF</code>).
                Only the isolated short leg can be liquidated on upward rallies.
              </p>
            </div>
          </div>
        </div>

        {/* Motion Graphic #3 (18s) */}
        <WaterfallStressMotion />
      </section>

      {/* ===================================================================== */}
      {/* SECTION 04: DETERMINISTIC VERDICTS & SPOT SAFETY GATE                 */}
      {/* ===================================================================== */}
      <section id="verdicts-safety" className="bd-docs-section space-y-5">
        <div className="flex items-center gap-2.5">
          <span className="bd-num inline-flex h-7 w-7 items-center justify-center rounded-[7px] bg-[#1b2a3d] text-[12px] font-bold text-[#3ea6ff]">
            04
          </span>
          <ShieldCheck size={18} className="text-[#3ea6ff]" aria-hidden="true" />
          <h2 className="text-[22px] font-bold tracking-[-0.015em] text-[#e8edf3]">
            Deterministic Verdicts &amp; Hard Risk Gates
          </h2>
        </div>

        <p className="text-[15px] leading-relaxed text-[#cbd5e1]">
          Every <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">(asset, notional, leverage, horizon, hurdle)</code> combination passes through a strict
          7-gate deterministic firewall in{' '}
          <code className="rounded bg-[#121821] px-1.5 py-0.5 text-[13px] text-[#3ea6ff]">
            src/lib/math/verdict.ts
          </code>
          . Every verdict is labeled <strong className="text-[#e8edf3]">Computed by BasisDesk · not CoinGecko</strong>.
        </p>

        {/* Strict 7-Gate Precedence Table */}
        <div className="overflow-x-auto rounded-[12px] border border-[#1f2733] bg-[#121821]">
          <table className="w-full min-w-[600px] border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-[#1f2733] bg-[#0b0f14] text-[11px] font-semibold uppercase tracking-[0.07em] text-[#9aa7b6]">
                <th className="px-4 py-3">Priority</th>
                <th className="px-4 py-3">Verdict</th>
                <th className="px-4 py-3">Deterministic Trigger Rule</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1f2733]">
              {VERDICT_PRECEDENCE.map((row) => {
                const badgeClass =
                  row.tone === 'good'
                    ? 'border-[#34d399]/50 bg-[#0f2a22] text-[#34d399]'
                    : row.tone === 'warn'
                      ? 'border-[#fbbf24]/50 bg-[#241d0c] text-[#fcd679]'
                      : 'border-[#2a3647] bg-[#0b0f14] text-[#9aa7b6]';
                return (
                  <tr key={row.rank} className="hover:bg-[#0b0f14]/50">
                    <td className="bd-num px-4 py-3 font-bold text-[#3ea6ff]">Gate {row.rank}</td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex whitespace-nowrap rounded-[6px] border px-2.5 py-0.5 text-[11px] font-bold ${badgeClass}`}
                      >
                        {row.label}
                      </span>
                    </td>
                    <td className="px-4 py-3 leading-relaxed text-[#cbd5e1]">{row.trigger}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* CoinGecko On-Chain Spot Safety Gate & Smart Money Card */}
        <div className="rounded-[12px] border border-[#1f2733] bg-[#121821] p-5">
          <h3 className="text-[15px] font-bold text-[#e8edf3]">
            CoinGecko On-Chain Spot-Leg Safety Gate &amp; Smart-Money Flow
          </h3>
          <p className="mt-2 text-[13.5px] leading-relaxed text-[#9aa7b6]">
            Powered by <code className="text-[#3ea6ff]">src/lib/clients/coingecko-safety.ts</code>{' '}
            (cached 6h in Redis at <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">cg:safety:{'{asset}'}</code>), BasisDesk evaluates four live on-chain
            signals on every SPL spot mint before allowing a <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">VIABLE CARRY</code> verdict:
          </p>
          <div className="mt-3.5 grid grid-cols-1 gap-3 sm:grid-cols-2">
            {[
              {
                title: 'Contract Authorities & Honeypot (/info)',
                body: 'Checks GeckoTerminal GT Score (>= 60 required), honeypot status, and SPL mint/freeze authorities (excluding canonical native wSOL wrapper).',
              },
              {
                title: 'Ex-LP Whale Concentration (/top_holders)',
                body: 'Filters known DEX pool & AMM vault labels from the top-20 holder table and enforces Top-10 ex-LP concentration <= 60%.',
              },
              {
                title: 'Top-20 Smart-Money Flow (/top_traders)',
                body: 'Aggregates realized & unrealized PnL across the top 20 realized-PnL Solana wallets and classifies net accumulation vs. exit flow.',
              },
              {
                title: 'Honest Native-Wrapper Transparency',
                body: 'Native wSOL does not return top_traders from CoinGecko; BasisDesk honestly displays "Insufficient data" rather than fabricating a flow score.',
              },
            ].map((item) => (
              <div
                key={item.title}
                className="rounded-[9px] border border-[#1f2733] bg-[#0b0f14] p-3.5"
              >
                <div className="text-[13px] font-semibold text-[#e8edf3]">{item.title}</div>
                <p className="mt-1 text-[12.5px] leading-relaxed text-[#9aa7b6]">{item.body}</p>
              </div>
            ))}
          </div>
        </div>

        {/* Motion Graphic #4 (16s) */}
        <VerdictFirewallMotion />
      </section>

      {/* ===================================================================== */}
      {/* SECTION 05: 30-DAY BACKTEST, PAPER BLOTTER & DECISION LOG             */}
      {/* ===================================================================== */}
      <section id="backtest-blotter" className="bd-docs-section space-y-5">
        <div className="flex items-center gap-2.5">
          <span className="bd-num inline-flex h-7 w-7 items-center justify-center rounded-[7px] bg-[#1b2a3d] text-[12px] font-bold text-[#3ea6ff]">
            05
          </span>
          <FileSpreadsheet size={18} className="text-[#3ea6ff]" aria-hidden="true" />
          <h2 className="text-[22px] font-bold tracking-[-0.015em] text-[#e8edf3]">
            30-Day Historical Backtest, Paper Blotter &amp; Decision Log
          </h2>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="rounded-[12px] border border-[#1f2733] bg-[#121821] p-4">
            <h3 className="text-[14px] font-bold text-[#e8edf3]">720-Hour Historical Replay</h3>
            <p className="mt-2 text-[13px] leading-relaxed text-[#9aa7b6]">
              Replays every actual settled Hyperliquid hourly funding print stored in Turso (<code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">720</code>
              prints) minus live round-trip Jupiter + Hyperliquid friction—reporting Net 30d PnL,
              Realized RoC, Max Drawdown, Positive-Funding Hour %, and Squeeze Hours (<code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">&gt; p95</code>)
              with <strong className="text-[#e8edf3]">zero extra upstream calls</strong>.
            </p>
          </div>
          <div className="rounded-[12px] border border-[#1f2733] bg-[#121821] p-4">
            <h3 className="text-[14px] font-bold text-[#e8edf3]">Isolated Paper Blotter</h3>
            <p className="mt-2 text-[13px] leading-relaxed text-[#9aa7b6]">
              Scoped per connected Solana wallet (<code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">wallet:&lt;pubkey&gt;</code>) or <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">HttpOnly</code> browser
              session (<code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">basisdesk_uid</code>). Tracks live spot + perp basis PnL, non-truncated entry/exit
              trading costs, live liquidation headroom, and 1-click idempotent Hyperliquid hourly
              funding reconciliation.
            </p>
          </div>
          <div className="rounded-[12px] border border-[#1f2733] bg-[#121821] p-4">
            <h3 className="text-[14px] font-bold text-[#e8edf3]">17-Column Auditable Log</h3>
            <p className="mt-2 text-[13px] leading-relaxed text-[#9aa7b6]">
              Auto-logs every paper open/close plus manual &quot;Log decision&quot; clicks into Turso
              <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">decision_log</code>, exportable in 1 click as RFC-4180 <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">CSV</code> or <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">JSONL</code> via{' '}
              <code className="text-[#3ea6ff]">GET /api/blotter/decisions?format=csv</code>.
            </p>
          </div>
        </div>

        {/* Exact 17 CSV Audit Columns */}
        <div className="rounded-[12px] border border-[#1f2733] bg-[#121821] p-4">
          <div className="text-[11px] font-bold uppercase tracking-[0.07em] text-[#9aa7b6]">
            Auditable CSV / JSONL Schema (17 Columns)
          </div>
          <p className="bd-num mt-2 overflow-x-auto rounded-[8px] border border-[#1f2733] bg-[#0b0f14] px-3.5 py-2.5 text-[12px] text-[#cbd5e1]">
            id, timestamp_utc, action, asset, size_usd, leverage, horizon_days, verdict,
            rule_fired, apr_7d_pct, apr_live_pct, friction_bps, gt_score, top10_ex_lp_pct,
            liquidation_rise_pct, position_id, computed_by
          </p>
        </div>

        {/* Motion Graphic #5 (18s) */}
        <BacktestBlotterMotion />
      </section>

      {/* ===================================================================== */}
      {/* SECTION 06: SOLANA INTEGRATION, NON-CUSTODIAL SWAP & BLINKS           */}
      {/* ===================================================================== */}
      <section id="solana" className="bd-docs-section space-y-5">
        <div className="flex items-center gap-2.5">
          <span className="bd-num inline-flex h-7 w-7 items-center justify-center rounded-[7px] bg-[#1b2a3d] text-[12px] font-bold text-[#3ea6ff]">
            06
          </span>
          <Wallet size={18} className="text-[#3ea6ff]" aria-hidden="true" />
          <h2 className="text-[22px] font-bold tracking-[-0.015em] text-[#e8edf3]">
            Solana Integration, Non-Custodial Swap &amp; Blinks
          </h2>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-[12px] border border-[#1f2733] bg-[#121821] p-5">
            <h3 className="text-[15px] font-bold text-[#e8edf3]">
              Wallet Standard &amp; Connected Wallet Carry Scanner
            </h3>
            <p className="mt-2 text-[13px] leading-relaxed text-[#9aa7b6]">
              Lean Wallet Standard auto-discovery connects Phantom, Solflare, and Backpack with
              minimal bundle overhead. Server-proxied balances (<code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">GET /api/solana/balances</code>, 15s
              cache) and CoinGecko wallet holdings (<code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">GET /api/solana/wallet-carry</code>, 60s cache)
              automatically surface idle SPL tokens you already hold—highlighting that hedging
              existing inventory waives buy-leg swap friction.
            </p>
          </div>

          <div className="rounded-[12px] border border-[#1f2733] bg-[#121821] p-5">
            <h3 className="text-[15px] font-bold text-[#e8edf3]">
              Safety-First Mainnet Jupiter V2 Execution
            </h3>
            <p className="mt-2 text-[13px] leading-relaxed text-[#9aa7b6]">
              Both <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">/api/swap/order</code> and <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">/api/swap/execute</code> enforce <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">NEXT_PUBLIC_SOLANA_CLUSTER === &apos;mainnet-beta&apos;</code> server-side (<code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">403 MAINNET_ONLY</code> otherwise), default to a safe{' '}
              <strong className="text-[#e8edf3]">$25 USDC</strong> notional with mandatory
              high-notional confirmation at <strong className="text-[#e8edf3]">&gt;= $500</strong>,
              and require 100% client-side <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">VersionedTransaction</code> signing inside the user&apos;s
              wallet extension.
            </p>
          </div>

          <div className="rounded-[12px] border border-[#1f2733] bg-[#121821] p-5">
            <h3 className="text-[15px] font-bold text-[#e8edf3]">Solana Actions / Blinks (v2.1.3)</h3>
            <p className="mt-2 text-[13px] leading-relaxed text-[#9aa7b6]">
              Every asset page includes a 1-click <strong className="text-[#e8edf3]">Copy Blink</strong>{' '}
              button backed by <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">/actions.json</code> and <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">/api/actions/spot-leg?asset=&lt;SYM&gt;&amp;amount=25</code>
              with spec <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">v2.1.3</code> headers (<code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">X-Action-Version</code>, <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">X-Blockchain-Ids: solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp</code>, CORS <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">*</code>) and <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">rl:jup</code>-gated unsigned
              Jupiter V2 transaction generation.
            </p>
          </div>

          <div className="rounded-[12px] border border-[#1f2733] bg-[#121821] p-5">
            <h3 className="text-[15px] font-bold text-[#e8edf3]">
              4-Venue Funding Including Pacifica (Solana DEX)
            </h3>
            <p className="mt-2 text-[13px] leading-relaxed text-[#9aa7b6]">
              Normalizes <strong className="text-[#e8edf3]">Hyperliquid (1h)</strong>,{' '}
              <strong className="text-[#34d399]">Pacifica Solana-native perp DEX (1h)</strong>,{' '}
              <strong className="text-[#e8edf3]">Binance (4h/8h)</strong>, and{' '}
              <strong className="text-[#e8edf3]">Bybit (4h/8h)</strong>. Transparent engineering
              note: Drift&apos;s legacy endpoints (<code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">data.api.drift.trade</code>, <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">dlob.drift.trade</code>)
              returned <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">NXDOMAIN</code> / <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">ENOTFOUND</code> during live verification on 2026-12-08; Pacifica
              provides live Solana-native perpetual DEX coverage across 8 tracked Solana perps.
            </p>
          </div>
        </div>

        {/* Motion Graphic #6 (16s) */}
        <SolanaBlinkMotion />
      </section>

      {/* ===================================================================== */}
      {/* SECTION 07: COINGECKO API ARCHITECTURE, CACHING & API REFERENCE       */}
      {/* ===================================================================== */}
      <section id="architecture-api" className="bd-docs-section space-y-5">
        <div className="flex items-center gap-2.5">
          <span className="bd-num inline-flex h-7 w-7 items-center justify-center rounded-[7px] bg-[#1b2a3d] text-[12px] font-bold text-[#3ea6ff]">
            07
          </span>
          <Database size={18} className="text-[#3ea6ff]" aria-hidden="true" />
          <h2 className="text-[22px] font-bold tracking-[-0.015em] text-[#e8edf3]">
            CoinGecko API Architecture, Caching &amp; Public API Reference
          </h2>
        </div>

        <p className="text-[15px] leading-relaxed text-[#cbd5e1]">
          All upstream keys (<code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">COINGECKO_API_KEY</code>, <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">JUPITER_API_KEY</code>, <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">REDIS_URL</code>,
          <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">TURSO_AUTH_TOKEN</code>, <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">SOLANA_RPC_URL</code>) remain strictly server-only. Web requests read
          directly from Upstash Redis (<code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">carry:matrix</code> <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">1200s</code> TTL spanning Vercel&apos;s 15-minute
          schedule) with non-blocking Next.js <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">after()</code> SWR refreshes, single-flight locks, an
          atomic Redis Lua <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">rl:jup &lt;= 1 RPS</code> token bucket, and durable Turso <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">matrix_snapshot</code>
          stale failover.
        </p>

        {/* Budget Proof Strip */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {[
            {
              title: 'CoinGecko Pro Budget',
              metric: '~5.1 calls/min',
              detail: '~1.0% of 500 RPM Pro rate limit; independent of concurrent web users.',
            },
            {
              title: 'Hyperliquid REST Weight',
              metric: '60 weight/min',
              detail: '5.0% of Hyperliquid 1,200 wt/min per-IP limit (meta + predicted + 10 L2 books).',
            },
            {
              title: 'Turso libSQL Row Scans',
              metric: '~2.0% – 5.2% Free Tier',
              detail: '0 funding_snapshot scans per 60s build; hourly cached 7d/30d aggregations.',
            },
          ].map((b) => (
            <div
              key={b.title}
              className="rounded-[10px] border border-[#1f2733] bg-[#121821] p-4"
            >
              <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#9aa7b6]">
                {b.title}
              </div>
              <div className="bd-num mt-1 text-[17px] font-bold text-[#34d399]">{b.metric}</div>
              <p className="mt-1 text-[12px] leading-relaxed text-[#9aa7b6]">{b.detail}</p>
            </div>
          ))}
        </div>

        {/* CoinGecko Pro + WS G1 Endpoint Table */}
        <div className="overflow-x-auto rounded-[12px] border border-[#1f2733] bg-[#121821]">
          <div className="border-b border-[#1f2733] px-4 py-3 text-[12px] font-bold uppercase tracking-[0.07em] text-[#e8edf3]">
            CoinGecko Pro &amp; WebSocket G1 Integration Map
          </div>
          <table className="w-full min-w-[660px] border-collapse text-left text-[12.5px]">
            <thead>
              <tr className="border-b border-[#1f2733] bg-[#0b0f14] text-[11px] font-semibold uppercase tracking-[0.07em] text-[#9aa7b6]">
                <th className="px-4 py-2.5">Endpoint</th>
                <th className="px-4 py-2.5">Role in BasisDesk</th>
                <th className="px-4 py-2.5">Redis TTL / Key</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1f2733]">
              {COINGECKO_ENDPOINTS.map((row) => (
                <tr key={row.endpoint} className="hover:bg-[#0b0f14]/50">
                  <td className="px-4 py-2.5 font-mono text-[11.5px] text-[#3ea6ff]">
                    {row.endpoint}
                  </td>
                  <td className="px-4 py-2.5 text-[#cbd5e1]">{row.role}</td>
                  <td className="bd-num whitespace-nowrap px-4 py-2.5 font-medium text-[#34d399]">
                    {row.ttl}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Motion Graphic #7 (16s) */}
        <ArchitectureCacheMotion />

        {/* Public API Routes Reference */}
        <div className="overflow-x-auto rounded-[12px] border border-[#1f2733] bg-[#121821]">
          <div className="flex items-center justify-between gap-2 border-b border-[#1f2733] px-4 py-3">
            <span className="text-[12px] font-bold uppercase tracking-[0.07em] text-[#e8edf3]">
              Public Next.js API Route Reference (15 Routes)
            </span>
            <span className="inline-flex items-center gap-1 text-[11.5px] text-[#9aa7b6]">
              <Zap size={12} className="text-[#34d399]" aria-hidden="true" />
              Inspect live calls in Footer -&gt; API Ledger
            </span>
          </div>
          <table className="w-full min-w-[680px] border-collapse text-left text-[12.5px]">
            <thead>
              <tr className="border-b border-[#1f2733] bg-[#0b0f14] text-[11px] font-semibold uppercase tracking-[0.07em] text-[#9aa7b6]">
                <th className="px-4 py-2.5">Route</th>
                <th className="px-4 py-2.5">Method</th>
                <th className="px-4 py-2.5">Upstream</th>
                <th className="px-4 py-2.5">Purpose</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1f2733]">
              {API_ROUTES.map((r) => (
                <tr key={r.route} className="hover:bg-[#0b0f14]/50">
                  <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[12px] font-semibold text-[#e8edf3]">
                    {r.route}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 font-semibold text-[#3ea6ff]">
                    {r.method}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-[#9aa7b6]">{r.upstream}</td>
                  <td className="px-4 py-2.5 leading-relaxed text-[#cbd5e1]">{r.desc}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* ===================================================================== */}
      {/* SECTION 08: SCOPE BOUNDARIES, LIMITATIONS & ATTRIBUTION               */}
      {/* ===================================================================== */}
      <section id="compliance" className="bd-docs-section space-y-5">
        <div className="flex items-center gap-2.5">
          <span className="bd-num inline-flex h-7 w-7 items-center justify-center rounded-[7px] bg-[#1b2a3d] text-[12px] font-bold text-[#3ea6ff]">
            08
          </span>
          <ShieldAlert size={18} className="text-[#fbbf24]" aria-hidden="true" />
          <h2 className="text-[22px] font-bold tracking-[-0.015em] text-[#e8edf3]">
            Scope Boundaries, Limitations &amp; Attribution
          </h2>
        </div>

        <div className="rounded-[12px] border border-[#1f2733] bg-[#121821] p-5">
          <h3 className="text-[14.5px] font-bold text-[#e8edf3]">
            What BasisDesk Does NOT Do (Transparent Risk Boundaries)
          </h3>
          <ul className="mt-3 space-y-2.5 text-[13.5px] leading-relaxed text-[#cbd5e1]">
            <li className="flex items-start gap-2.5">
              <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-[#3ea6ff]" aria-hidden="true" />
              <span>
                <strong className="text-[#e8edf3]">Paper-traded perpetual legs only:</strong>{' '}
                BasisDesk never requests Hyperliquid, Binance, Bybit, or Pacifica API keys or
                exchange custody. Perpetual hedges are simulated in Turso and reconciled against
                real settled hourly Hyperliquid prints.
              </span>
            </li>
            <li className="flex items-start gap-2.5">
              <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-[#3ea6ff]" aria-hidden="true" />
              <span>
                <strong className="text-[#e8edf3]">Historical funding is not predictive:</strong>{' '}
                7-day trailing means and 30-day backtests quantify realized carry—funding rates can
                invert rapidly during volatility spikes, which is why BasisDesk enforces live
                <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">CAUTION · FLIPPING</code> and <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">SQUEEZE DANGER</code> checks.
              </span>
            </li>
            <li className="flex items-start gap-2.5">
              <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-[#3ea6ff]" aria-hidden="true" />
              <span>
                <strong className="text-[#e8edf3]">Honest data gaps:</strong> Native wrapped SOL
                (<code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">So11111111111111111111111111111111111111112</code>) does not return <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">top_traders</code> from
                CoinGecko and is honestly marked <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">Insufficient data</code>. Likewise, Drift Protocol&apos;s
                legacy APIs returned <code className="rounded bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[12px] text-[#e8edf3]">ENOTFOUND</code> during live verification and are replaced by
                Pacifica rather than simulated.
              </span>
            </li>
            <li className="flex items-start gap-2.5">
              <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-[#3ea6ff]" aria-hidden="true" />
              <span>
                <strong className="text-[#e8edf3]">Mainnet spot swaps are real transactions:</strong>{' '}
                If you connect a wallet and sign a Jupiter Swap V2 spot leg or Solana Blink, you
                are broadcasting a non-custodial Solana Mainnet transaction at your own risk.
              </span>
            </li>
          </ul>
        </div>

        {/* Official Brand Attribution & Computed-By Boundary */}
        <div className="rounded-[12px] border border-[#2a3647] bg-[#0b0f14] p-5">
          <div className="flex flex-wrap items-center gap-4">
            <a
              href="https://www.coingecko.com/en/api?utm_source=basisdesk&utm_medium=referral"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 text-[13px] font-medium text-[#9aa7b6] hover:text-[#e8edf3]"
            >
              <span>Data provided by</span>
              <Image
                src="/brands/coingecko-api-dark.svg"
                alt="CoinGecko API"
                width={104}
                height={20}
                unoptimized
                className="h-5 w-auto"
              />
            </a>
            <span className="text-[#2a3647]" aria-hidden="true">
              |
            </span>
            <a
              href="https://www.geckoterminal.com/?utm_source=basisdesk&utm_medium=referral"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 text-[13px] font-medium text-[#9aa7b6] hover:text-[#e8edf3]"
            >
              <span>On-chain data provided by</span>
              <Image
                src="/brands/geckoterminal-dark.svg"
                alt="GeckoTerminal"
                width={98}
                height={20}
                unoptimized
                className="h-5 w-auto"
              />
            </a>
          </div>
          <p className="mt-3 text-[12.5px] leading-relaxed text-[#9aa7b6]">
            Verdicts, safety gates, backtests, liquidation stress estimates, and workflow explainers
            are computed exclusively by <strong className="text-[#e8edf3]">BasisDesk</strong>, not
            CoinGecko, and are provided for informational and educational purposes only—not
            financial advice.
          </p>
        </div>
      </section>
    </DocsShell>
  );
}
