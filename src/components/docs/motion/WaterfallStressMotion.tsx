'use client';

import { MotionPlayerFrame, seg, segLinear } from './MotionPlayerFrame';

const STEPS = [
  { label: '1. Implied-Mid Waterfall', atSec: 0 },
  { label: '2. L2 Depth & Liquidity Gate', atSec: 6 },
  { label: '3. Liquidation Shock Engine', atSec: 12 },
] as const;

export function WaterfallStressMotion() {
  return (
    <MotionPlayerFrame
      title="Jupiter Implied-Mid Waterfall & Liquidation Stress Engine"
      subtitle="Zero negative swap legs (100.0% attribution), live Hyperliquid L2 order-book depth walk, and dynamic marginTables shock top-ups."
      durationSec={18}
      steps={STEPS}
    >
      {({ timeSec }) => {
        const wBuy = seg(timeSec, 0.5, 2.0);
        const wSell = seg(timeSec, 1.5, 3.0);
        const wPerp = seg(timeSec, 2.5, 4.2);
        const wDiv = seg(timeSec, 3.8, 5.2);

        const l2Fill = seg(timeSec, 6.2, 8.8);
        const l2Warn = seg(timeSec, 9.0, 10.8);

        const shockFrac = segLinear(timeSec, 12.2, 16.5);
        const shockPct = Math.round(shockFrac * 40);
        const lev5Liquidated = shockPct >= 15;
        const lev3Liquidated = shockPct >= 27;

        return (
          <svg
            viewBox="0 0 960 440"
            className="h-full w-full"
            role="img"
            aria-label="Animated cost waterfall summing to 100 percent, L2 orderbook walk, and isolated short liquidation shock simulator"
          >
            <rect width="960" height="440" fill="#090d13" />

            {/* TOP SECTION: Implied-Mid Stacked Cost Waterfall (0..6s focus) */}
            <g transform="translate(32, 22)" fontFamily="Inter, system-ui, sans-serif">
              <rect
                width="896"
                height="154"
                rx="12"
                fill="#121821"
                stroke={timeSec < 6 ? '#3ea6ff' : '#1f2733'}
                strokeOpacity={timeSec < 6 ? 0.75 : 1}
              />
              <text x="20" y="28" fill="#9aa7b6" fontSize="11" fontWeight="600" letterSpacing="0.06em">
                01 · NON-NEGATIVE JUPITER IMPLIED-MID WATERFALL ($10,000 NOTIONAL)
              </text>
              <text x="876" y="28" textAnchor="end" fill="#e8edf3" fontSize="14" fontWeight="700">
                Total: $37.27 (37.3 bps · 100.0%)
              </text>

              {/* Stacked Bar (width 856) */}
              <g transform="translate(20, 44)">
                <rect width="856" height="26" rx="7" fill="#0b0f14" stroke="#1f2733" />
                {/* Buy 27% = 231px */}
                <rect x="0" y="0" width={231 * wBuy} height="26" rx="6" fill="#3ea6ff" />
                {/* Sell 27% = 231px */}
                <rect x={231} y="0" width={231 * wSell} height="26" fill="#34d399" />
                {/* Perp 46% = 394px */}
                <rect x={462} y="0" width={394 * wPerp} height="26" rx="6" fill="#fbbf24" />
              </g>

              {/* Legend + Formula + Detached Oracle Divergence Badge */}
              <g transform="translate(20, 88)" fontSize="11.5">
                <circle cx="6" cy="4" r="4" fill="#3ea6ff" />
                <text x="16" y="8" fill="#e8edf3" fontWeight="600">
                  Jupiter Buy $10.06 (27.0%)
                </text>

                <circle cx="218" cy="4" r="4" fill="#34d399" />
                <text x="228" y="8" fill="#e8edf3" fontWeight="600">
                  Jupiter Sell $10.06 (27.0%)
                </text>

                <circle cx="430" cy="4" r="4" fill="#fbbf24" />
                <text x="440" y="8" fill="#e8edf3" fontWeight="600">
                  Hyperliquid Taker + L2 $17.15 (46.0%)
                </text>

                {/* Formula Pill */}
                <rect x="0" y="24" width="528" height="28" rx="6" fill="#0b0f14" stroke="#1f2733" />
                <text x="12" y="42" fill="#9aa7b6" fontSize="11">
                  P_jupMid = (P_buy + P_sell) / 2 · feeBps already inside outAmount (zero double-counting)
                </text>

                {/* Detached Oracle Divergence Pill */}
                <g transform={`translate(548, ${24 + (1 - wDiv) * 6})`} opacity={wDiv}>
                  <rect width="308" height="28" rx="6" fill="#1b2a3d" stroke="#3ea6ff" strokeOpacity="0.55" />
                  <text x="154" y="18" textAnchor="middle" fill="#3ea6ff" fontSize="11" fontWeight="600">
                    Spot Oracle Divergence +16.8 bps (separate)
                  </text>
                </g>
              </g>
            </g>

            {/* BOTTOM LEFT: Hyperliquid L2 Book Depth Walk (6..12s focus) */}
            <g transform="translate(32, 194)" fontFamily="Inter, system-ui, sans-serif">
              <rect
                width="436"
                height="224"
                rx="12"
                fill="#121821"
                stroke={timeSec >= 6 && timeSec < 12 ? '#3ea6ff' : '#1f2733'}
                strokeOpacity={timeSec >= 6 && timeSec < 12 ? 0.8 : 1}
              />
              <text x="18" y="28" fill="#9aa7b6" fontSize="11" fontWeight="600" letterSpacing="0.06em">
                02 · LIVE HYPERLIQUID L2 ORDERBOOK WALK
              </text>

              {/* Depth Levels */}
              {[
                { lvl: 'L1 Bid', usd: '$4,200', bps: '0.4 bps', w: 120, y: 48 },
                { lvl: 'L2 Bid', usd: '$7,800', bps: '1.9 bps', w: 200, y: 80 },
                { lvl: 'L3 Bid', usd: '$11,400', bps: '4.1 bps', w: 270, y: 112 },
                { lvl: 'L4..20', usd: '$22,000', bps: '9.8 bps', w: 340, y: 144 },
              ].map((b, i) => {
                const fill = seg(timeSec, 6.2 + i * 0.35, 7.2 + i * 0.35);
                return (
                  <g key={b.lvl} transform={`translate(18, ${b.y})`}>
                    <text x="0" y="16" fill="#9aa7b6" fontSize="11" fontWeight="600">
                      {b.lvl}
                    </text>
                    <rect x="56" y="3" width="270" height="18" rx="4" fill="#0b0f14" />
                    <rect
                      x="56"
                      y="3"
                      width={Math.min(270, b.w * 0.78) * fill}
                      height="18"
                      rx="4"
                      fill={i < 3 ? '#34d399' : '#fbbf24'}
                      fillOpacity="0.35"
                    />
                    <text x="64" y="16" fill="#e8edf3" fontSize="10.5" fontWeight="600">
                      {b.usd}
                    </text>
                    <text x="398" y="16" textAnchor="end" fill="#9aa7b6" fontSize="11">
                      {b.bps}
                    </text>
                  </g>
                );
              })}

              {/* Depth Result Callout */}
              <g transform="translate(18, 178)" opacity={0.35 + l2Fill * 0.65}>
                <rect
                  width="400"
                  height="32"
                  rx="7"
                  fill={l2Warn > 0.5 ? '#241d0c' : '#0f2a22'}
                  stroke={l2Warn > 0.5 ? '#fbbf24' : '#34d399'}
                  strokeOpacity="0.6"
                />
                <text
                  x="14"
                  y="20"
                  fill={l2Warn > 0.5 ? '#fcd679' : '#34d399'}
                  fontSize="11"
                  fontWeight="600"
                >
                  {l2Warn > 0.5
                    ? '$50k > $45.4k visible depth -> LOW LIQUIDITY (no fake 2 bps)'
                    : '$10k fills inside L1–L3 -> Exact VWAP L2 Orderbook Slippage'}
                </text>
              </g>
            </g>

            {/* BOTTOM RIGHT: Isolated Short Liquidation Shock Simulator (12..18s focus) */}
            <g transform="translate(488, 194)" fontFamily="Inter, system-ui, sans-serif">
              <rect
                width="440"
                height="224"
                rx="12"
                fill="#121821"
                stroke={timeSec >= 12 ? '#fbbf24' : '#1f2733'}
                strokeOpacity={timeSec >= 12 ? 0.8 : 1}
              />
              <text x="18" y="28" fill="#9aa7b6" fontSize="11" fontWeight="600" letterSpacing="0.06em">
                03 · ISOLATED SHORT SHOCK SIMULATOR (5.0% MM TIER)
              </text>

              {/* Shock Slider */}
              <g transform="translate(18, 44)">
                <text x="0" y="12" fill="#e8edf3" fontSize="12" fontWeight="600">
                  Simulated Spot/Perp Rally: +{shockPct}%
                </text>
                <rect x="0" y="22" width="404" height="8" rx="4" fill="#0b0f14" stroke="#1f2733" />
                <rect x="0" y="22" width={404 * shockFrac} height="8" rx="4" fill="#3ea6ff" />
                <circle cx={404 * shockFrac} cy="26" r="6" fill="#e8edf3" stroke="#3ea6ff" strokeWidth="2" />
              </g>

              {/* 3 Leverage Cards */}
              {[
                {
                  lev: '2x',
                  liq: '+42.9%',
                  liquidated: false,
                  topUp: '$0.00',
                  x: 18,
                },
                {
                  lev: '3x',
                  liq: '+27.0%',
                  liquidated: lev3Liquidated,
                  topUp: lev3Liquidated ? '$1,367' : '$0.00',
                  x: 156,
                },
                {
                  lev: '5x',
                  liq: '+14.3%',
                  liquidated: lev5Liquidated,
                  topUp: lev5Liquidated ? '$2,700' : '$0.00',
                  x: 294,
                },
              ].map((card) => (
                <g key={card.lev} transform={`translate(${card.x}, 94)`}>
                  <rect
                    width="128"
                    height="112"
                    rx="9"
                    fill={card.liquidated ? '#241d0c' : '#0b0f14'}
                    stroke={card.liquidated ? '#fbbf24' : '#34d399'}
                    strokeOpacity={card.liquidated ? 0.85 : 0.45}
                  />
                  <text x="12" y="24" fill="#e8edf3" fontSize="15" fontWeight="700">
                    {card.lev}
                  </text>
                  <rect
                    x="54"
                    y="10"
                    width="64"
                    height="18"
                    rx="5"
                    fill={card.liquidated ? '#3a2a0e' : '#0f2a22'}
                  />
                  <text
                    x="86"
                    y="22"
                    textAnchor="middle"
                    fill={card.liquidated ? '#fcd679' : '#34d399'}
                    fontSize="9.5"
                    fontWeight="700"
                  >
                    {card.liquidated ? 'LIQUIDATED' : 'SURVIVES'}
                  </text>
                  <text x="12" y="54" fill="#9aa7b6" fontSize="10.5">
                    Top-up needed
                  </text>
                  <text
                    x="12"
                    y="76"
                    fill={card.liquidated ? '#fcd679' : '#e8edf3'}
                    fontSize="16"
                    fontWeight="700"
                  >
                    {card.topUp}
                  </text>
                  <text x="12" y="98" fill="#9aa7b6" fontSize="10">
                    Liq at {card.liq}
                  </text>
                </g>
              ))}
            </g>
          </svg>
        );
      }}
    </MotionPlayerFrame>
  );
}
