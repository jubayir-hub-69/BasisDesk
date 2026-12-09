'use client';

import { MotionPlayerFrame, seg, segLinear } from './MotionPlayerFrame';

const STEPS = [
  { label: '1. Headline APR Trap', atSec: 0 },
  { label: '2. Live 4-Source Pipeline', atSec: 6 },
  { label: '3. Net Carry Verdict', atSec: 12 },
] as const;

export function OverviewMotion() {
  return (
    <MotionPlayerFrame
      title="Headline APR Trap vs. BasisDesk Net Carry"
      subtitle="Why raw perpetual funding rates mislead traders — and how BasisDesk computes true execution-adjusted yield."
      durationSec={18}
      steps={STEPS}
    >
      {({ timeSec }) => {
        const s1Card = seg(timeSec, 0.2, 1.3);
        const s1Strip1 = seg(timeSec, 1.8, 2.8);
        const s1Strip2 = seg(timeSec, 2.8, 3.8);
        const s1Strip3 = seg(timeSec, 3.8, 4.8);
        const strippedApr = 10.95 - s1Strip1 * 3.1 - s1Strip2 * 2.6 - s1Strip3 * 1.9;

        const s2Pipe = seg(timeSec, 6.0, 7.6);
        const s2Pulse = segLinear(timeSec, 6.8, 11.5);
        const s2Engine = seg(timeSec, 7.5, 9.2);

        const s3Card = seg(timeSec, 12.0, 13.6);
        const s3Badge = seg(timeSec, 13.4, 14.8);

        const dotX = (startX: number, endX: number, offset: number) => {
          const p = (s2Pulse * 1.6 + offset) % 1;
          return startX + (endX - startX) * p;
        };

        return (
          <svg
            viewBox="0 0 960 440"
            className="h-full w-full"
            role="img"
            aria-label="Animated workflow comparing misleading headline funding APR with BasisDesk net carry computation"
          >
            <defs>
              <radialGradient id="ov-bg" cx="50%" cy="45%" r="65%">
                <stop offset="0%" stopColor="#132033" />
                <stop offset="100%" stopColor="#090d13" />
              </radialGradient>
              <linearGradient id="ov-blue" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="#3ea6ff" stopOpacity="0.2" />
                <stop offset="100%" stopColor="#3ea6ff" stopOpacity="0.9" />
              </linearGradient>
              <linearGradient id="ov-emerald" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="#34d399" stopOpacity="0.2" />
                <stop offset="100%" stopColor="#34d399" stopOpacity="0.95" />
              </linearGradient>
            </defs>

            <rect width="960" height="440" fill="url(#ov-bg)" />

            {/* Subtle institutional grid */}
            <g stroke="#1f2733" strokeOpacity="0.45" strokeWidth="1">
              <line x1="0" y1="88" x2="960" y2="88" />
              <line x1="0" y1="176" x2="960" y2="176" />
              <line x1="0" y1="264" x2="960" y2="264" />
              <line x1="0" y1="352" x2="960" y2="352" />
              <line x1="320" y1="0" x2="320" y2="440" />
              <line x1="640" y1="0" x2="640" y2="440" />
            </g>

            {/* Stage Phase Labels */}
            <g fontFamily="Inter, system-ui, sans-serif" fontSize="11" fontWeight="600">
              <text x="36" y="34" fill={timeSec < 6 ? '#fbbf24' : '#9aa7b6'} letterSpacing="0.08em">
                01 · THE HEADLINE APR TRAP
              </text>
              <text x="348" y="34" fill={timeSec >= 6 && timeSec < 12 ? '#3ea6ff' : '#9aa7b6'} letterSpacing="0.08em">
                02 · BASISDESK LIVE ENGINE
              </text>
              <text x="676" y="34" fill={timeSec >= 12 ? '#34d399' : '#9aa7b6'} letterSpacing="0.08em">
                03 · DECISION OUTPUT
              </text>
            </g>

            {/* COLUMN 1: Headline APR Trap */}
            <g
              transform={`translate(36, ${54 + (1 - s1Card) * 14})`}
              opacity={s1Card}
              fontFamily="Inter, system-ui, sans-serif"
            >
              <rect
                width="260"
                height="346"
                rx="12"
                fill="#121821"
                stroke={timeSec < 6 ? '#fbbf24' : '#1f2733'}
                strokeOpacity={timeSec < 6 ? 0.65 : 1}
              />
              <text x="20" y="32" fill="#9aa7b6" fontSize="11" fontWeight="600">
                EXCHANGE HEADLINE RATE
              </text>
              <text x="20" y="68" fill="#e8edf3" fontSize="30" fontWeight="700">
                +{strippedApr.toFixed(2)}%
              </text>
              <text x="160" y="66" fill="#9aa7b6" fontSize="12">
                est. APR
              </text>
              <line x1="20" y1="86" x2="240" y2="86" stroke="#1f2733" />

              {/* Hidden Cost Wedges peeling yield away */}
              <g transform={`translate(20, ${102 + (1 - s1Strip1) * 10})`} opacity={s1Strip1}>
                <rect width="220" height="58" rx="8" fill="#241d0c" stroke="#fbbf24" strokeOpacity="0.45" />
                <text x="12" y="23" fill="#fcd679" fontSize="12" fontWeight="600">
                  Hidden Jupiter Spot Impact
                </text>
                <text x="12" y="43" fill="#9aa7b6" fontSize="11">
                  Buy + sell DEX spread eats early carry
                </text>
              </g>

              <g transform={`translate(20, ${172 + (1 - s1Strip2) * 10})`} opacity={s1Strip2}>
                <rect width="220" height="58" rx="8" fill="#241d0c" stroke="#fbbf24" strokeOpacity="0.45" />
                <text x="12" y="23" fill="#fcd679" fontSize="12" fontWeight="600">
                  Perp Taker + Thin L2 Slippage
                </text>
                <text x="12" y="43" fill="#9aa7b6" fontSize="11">
                  9 bps fees + orderbook depth walk
                </text>
              </g>

              <g transform={`translate(20, ${242 + (1 - s1Strip3) * 10})`} opacity={s1Strip3}>
                <rect width="220" height="58" rx="8" fill="#241d0c" stroke="#fbbf24" strokeOpacity="0.45" />
                <text x="12" y="23" fill="#fcd679" fontSize="12" fontWeight="600">
                  SPL Mint Risk &amp; Live Flip
                </text>
                <text x="12" y="43" fill="#9aa7b6" fontSize="11">
                  Whale concentration or negative funding
                </text>
              </g>

              <text x="20" y="328" fill="#fbbf24" fontSize="11" fontWeight="600" opacity={s1Strip3}>
                Raw APR alone hides true breakeven.
              </text>
            </g>

            {/* Connectors Col 1 -> Col 2 */}
            <g opacity={s2Pipe}>
              <path d="M296 140 L348 140" stroke="url(#ov-blue)" strokeWidth="2" fill="none" />
              <path d="M296 226 L348 226" stroke="url(#ov-blue)" strokeWidth="2" fill="none" />
              <path d="M296 312 L348 312" stroke="url(#ov-blue)" strokeWidth="2" fill="none" />
              {timeSec >= 6 && (
                <>
                  <circle cx={dotX(296, 348, 0)} cy="140" r="3.5" fill="#3ea6ff" />
                  <circle cx={dotX(296, 348, 0.35)} cy="226" r="3.5" fill="#3ea6ff" />
                  <circle cx={dotX(296, 348, 0.7)} cy="312" r="3.5" fill="#3ea6ff" />
                </>
              )}
            </g>

            {/* COLUMN 2: BasisDesk 4-Source Pipeline */}
            <g
              transform={`translate(348, ${54 + (1 - s2Pipe) * 12})`}
              opacity={0.25 + s2Pipe * 0.75}
              fontFamily="Inter, system-ui, sans-serif"
            >
              <rect
                width="264"
                height="346"
                rx="12"
                fill="#121821"
                stroke={timeSec >= 6 && timeSec < 12 ? '#3ea6ff' : '#1f2733'}
                strokeOpacity={timeSec >= 6 && timeSec < 12 ? 0.8 : 1}
              />

              {[
                { label: 'CoinGecko Pro + WS G1', sub: '27 SPL prices · Safety · Pacifica', y: 20, tone: '#34d399' },
                { label: 'Jupiter Swap V2 Quotes', sub: 'Live $1k / $10k / $50k implied mid', y: 92, tone: '#3ea6ff' },
                { label: 'Hyperliquid Info + L2', sub: '168h funding · L2 · marginTables', y: 164, tone: '#3ea6ff' },
                { label: 'On-Chain Safety + Hurdle', sub: 'GT >= 60 · Ex-LP <= 60% · 4% USDC', y: 236, tone: '#fbbf24' },
              ].map((src, idx) => {
                const active = seg(timeSec, 6.3 + idx * 0.45, 7.4 + idx * 0.45);
                return (
                  <g key={src.label} transform={`translate(18, ${src.y})`} opacity={0.4 + active * 0.6}>
                    <rect
                      width="228"
                      height="58"
                      rx="9"
                      fill="#0b0f14"
                      stroke={active > 0.7 ? src.tone : '#1f2733'}
                      strokeOpacity={active > 0.7 ? 0.75 : 1}
                    />
                    <circle cx="16" cy="22" r="4" fill={src.tone} />
                    <text x="28" y="26" fill="#e8edf3" fontSize="12" fontWeight="600">
                      {src.label}
                    </text>
                    <text x="28" y="44" fill="#9aa7b6" fontSize="11">
                      {src.sub}
                    </text>
                  </g>
                );
              })}

              {/* Status pill */}
              <g transform="translate(18, 306)" opacity={s2Engine}>
                <rect width="228" height="24" rx="6" fill="#1b2a3d" />
                <text x="114" y="16" textAnchor="middle" fill="#3ea6ff" fontSize="11" fontWeight="600">
                  Deterministic Math · Zero Mock Data
                </text>
              </g>
            </g>

            {/* Connectors Col 2 -> Col 3 */}
            <g opacity={s3Card}>
              <path d="M612 226 L672 226" stroke="url(#ov-emerald)" strokeWidth="2.5" fill="none" />
              {timeSec >= 12 && (
                <circle cx={dotX(612, 672, 0.2)} cy="226" r="4" fill="#34d399" />
              )}
            </g>

            {/* COLUMN 3: Clean Decision Output */}
            <g
              transform={`translate(672, ${54 + (1 - s3Card) * 14})`}
              opacity={0.2 + s3Card * 0.8}
              fontFamily="Inter, system-ui, sans-serif"
            >
              <rect
                width="252"
                height="346"
                rx="12"
                fill="#121821"
                stroke={timeSec >= 12 ? '#34d399' : '#1f2733'}
                strokeOpacity={timeSec >= 12 ? 0.8 : 1}
              />

              <text x="20" y="32" fill="#9aa7b6" fontSize="11" fontWeight="600">
                ILLUSTRATIVE EXECUTION VERDICT
              </text>

              {/* Verdict Badge */}
              <g transform={`translate(20, 46)`} opacity={s3Badge}>
                <rect width="128" height="28" rx="7" fill="#0f2a22" stroke="#34d399" strokeOpacity="0.65" />
                <text x="64" y="18" textAnchor="middle" fill="#34d399" fontSize="11" fontWeight="700">
                  VIABLE CARRY
                </text>
              </g>

              {/* Metric Rows */}
              {[
                { k: 'Net 30d Profit', v: '+$39.95', tone: '#34d399', y: 102 },
                { k: 'Round-Trip Friction', v: '$37.27 (37.3 bps)', tone: '#e8edf3', y: 148 },
                { k: 'Breakeven Horizon', v: '12.6 days <= 14d', tone: '#3ea6ff', y: 194 },
                { k: '2x Liq. Headroom', v: '+42.9% buffer', tone: '#34d399', y: 240 },
                { k: 'Spot Safety Gate', v: 'PASSED (GT 87)', tone: '#34d399', y: 286 },
              ].map((m) => (
                <g key={m.k} transform={`translate(20, ${m.y})`} opacity={s3Card}>
                  <rect width="212" height="36" rx="7" fill="#0b0f14" stroke="#1f2733" />
                  <text x="12" y="22" fill="#9aa7b6" fontSize="11">
                    {m.k}
                  </text>
                  <text x="200" y="22" textAnchor="end" fill={m.tone} fontSize="12" fontWeight="700">
                    {m.v}
                  </text>
                </g>
              ))}

              <text x="20" y="336" fill="#9aa7b6" fontSize="10">
                Computed by BasisDesk · not CoinGecko
              </text>
            </g>
          </svg>
        );
      }}
    </MotionPlayerFrame>
  );
}
