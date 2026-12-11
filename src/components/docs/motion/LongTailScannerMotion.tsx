'use client';

import { MotionPlayerFrame, seg, segLinear } from './MotionPlayerFrame';

const STEPS = [
  { label: '1. Screen 27 Solana Perps', atSec: 0 },
  { label: '2. Tier-2 Deep vs. Tier-1', atSec: 5.5 },
  { label: '3. On-Demand Quote Hydration', atSec: 11 },
] as const;

const SCANNER_ROWS = [
  { sym: 'SOL', tier: 'Core', apr: '-4.8%', positive: false },
  { sym: 'JUP', tier: 'Core', apr: '-12.0%', positive: false },
  { sym: 'BONK', tier: 'Core', apr: '-19.0%', positive: false },
  { sym: 'PUMP', tier: 'Deep LT', apr: '+10.95%', positive: true },
  { sym: 'FARTCOIN', tier: 'Deep LT', apr: '+10.95%', positive: true },
  { sym: 'GRASS', tier: 'Deep LT', apr: '+10.95%', positive: true },
  { sym: 'TRUMP', tier: 'Tier-1', apr: '+8.40%', positive: true },
  { sym: 'GOAT', tier: 'Tier-1', apr: '+10.95%', positive: true },
];

export function LongTailScannerMotion() {
  return (
    <MotionPlayerFrame
      title="Two-Tier 27-Market Long-Tail Discovery"
      subtitle="Screen 27 Solana perps in 1 CoinGecko batch call while precomputing 60 Jupiter quotes for the top 10 and hydrating 17 long-tail tokens live on click."
      durationSec={16}
      steps={STEPS}
    >
      {({ timeSec }) => {
        const s1Scan = seg(timeSec, 0.2, 2.2);
        const scanSweepY = 74 + segLinear(timeSec, 0.5, 4.8) * 290;
        const s2Split = seg(timeSec, 5.5, 7.3);
        const s3Click = seg(timeSec, 11.0, 12.2);
        const s3Hydrate = seg(timeSec, 12.0, 14.2);

        return (
          <svg
            viewBox="0 0 960 440"
            className="h-full w-full"
            role="img"
            aria-label="Animated workflow showing two-tier 27-market Solana perp screening and on-demand Tier-1 hydration"
          >
            <defs>
              <linearGradient id="lt-bg" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#0f1724" />
                <stop offset="100%" stopColor="#090d13" />
              </linearGradient>
            </defs>

            <rect width="960" height="440" fill="url(#lt-bg)" />

            {/* Top Ingestion Ribbon */}
            <g transform="translate(32, 22)" fontFamily="Inter, system-ui, sans-serif">
              <rect width="896" height="40" rx="9" fill="#121821" stroke="#1f2733" />
              <circle cx="20" cy="20" r="4" fill="#34d399" />
              <text x="34" y="24" fill="#e8edf3" fontSize="12" fontWeight="600">
                1 Batch Call: CoinGecko /tokens/multi (27 SPL mints) + /coins/markets (27 IDs) + Hyperliquid metaAndAssetCtxs
              </text>
              <rect x="782" y="9" width="100" height="22" rx="6" fill="#0f2a22" />
              <text x="832" y="24" textAnchor="middle" fill="#34d399" fontSize="11" fontWeight="700">
                27 / 27 LIVE
              </text>
            </g>

            {/* LEFT PANEL: 27-Market Universe Grid */}
            <g transform="translate(32, 78)" fontFamily="Inter, system-ui, sans-serif">
              <rect width="418" height="334" rx="12" fill="#121821" stroke="#1f2733" />
              <text x="18" y="28" fill="#9aa7b6" fontSize="11" fontWeight="600" letterSpacing="0.06em">
                LIVE SOLANA PERP UNIVERSE (SAMPLE OF 27)
              </text>

              {SCANNER_ROWS.map((row, idx) => {
                const rowAppear = seg(timeSec, 0.3 + idx * 0.2, 1.0 + idx * 0.2);
                const y = 44 + idx * 34;
                const isSelected = row.sym === 'TRUMP' && s3Click > 0.2;
                return (
                  <g
                    key={row.sym}
                    transform={`translate(16, ${y})`}
                    opacity={rowAppear}
                  >
                    <rect
                      width="386"
                      height="28"
                      rx="6"
                      fill={isSelected ? '#1b2a3d' : '#0b0f14'}
                      stroke={
                        isSelected
                          ? '#3ea6ff'
                          : row.positive && timeSec > 2.2
                            ? '#34d399'
                            : '#1f2733'
                      }
                      strokeOpacity={isSelected ? 1 : row.positive ? 0.45 : 0.9}
                    />
                    <text x="12" y="18" fill="#e8edf3" fontSize="12" fontWeight="700">
                      {row.sym}
                    </text>
                    <rect x="112" y="5" width="62" height="18" rx="4" fill="#121821" stroke="#2a3647" />
                    <text x="143" y="18" textAnchor="middle" fill="#9aa7b6" fontSize="10" fontWeight="600">
                      {row.tier}
                    </text>
                    <text
                      x="266"
                      y="18"
                      textAnchor="end"
                      fill={row.positive ? '#34d399' : '#fbbf24'}
                      fontSize="12"
                      fontWeight="700"
                    >
                      {row.apr}
                    </text>
                    <text
                      x="374"
                      y="18"
                      textAnchor="end"
                      fill={row.tier === 'Tier-1' ? '#3ea6ff' : '#9aa7b6'}
                      fontSize="10"
                      fontWeight="600"
                    >
                      {row.tier === 'Tier-1' ? 'Quote live ->' : 'Precomputed'}
                    </text>
                  </g>
                );
              })}

              {/* Radar Scan Line during Step 1 */}
              {timeSec < 5.3 && s1Scan > 0.1 && (
                <line
                  x1="12"
                  y1={Math.min(315, scanSweepY - 60)}
                  x2="406"
                  y2={Math.min(315, scanSweepY - 60)}
                  stroke="#3ea6ff"
                  strokeOpacity="0.65"
                  strokeWidth="2"
                />
              )}
            </g>

            {/* RIGHT TOP: Tier 2 vs Tier 1 Split */}
            <g
              transform={`translate(476, ${78 + (1 - s2Split) * 10})`}
              opacity={0.25 + s2Split * 0.75}
              fontFamily="Inter, system-ui, sans-serif"
            >
              {/* Tier 2 Card */}
              <rect width="218" height="156" rx="12" fill="#121821" stroke="#34d399" strokeOpacity={s2Split * 0.65} />
              <rect x="14" y="14" width="110" height="22" rx="5" fill="#0f2a22" />
              <text x="69" y="29" textAnchor="middle" fill="#34d399" fontSize="10" fontWeight="700">
                TIER 2 · 10 DEEP
              </text>
              <text x="14" y="54" fill="#e8edf3" fontSize="12" fontWeight="700">
                SOL · JUP · BONK · WIF
              </text>
              <text x="14" y="71" fill="#34d399" fontSize="10.5" fontWeight="600">
                PUMP · FART · GRASS · PYTH
              </text>
              <text x="14" y="86" fill="#34d399" fontSize="10.5" fontWeight="600">
                JTO · MET (6 Deep Long-Tail)
              </text>
              <text x="14" y="108" fill="#9aa7b6" fontSize="11">
                60 Jupiter V2 quotes / 180s
              </text>
              <text x="14" y="125" fill="#9aa7b6" fontSize="11">
                10 L2 books · 720h Turso history
              </text>
              <text x="14" y="142" fill="#34d399" fontSize="11" fontWeight="600">
                0 upstream calls on /asset/[sym]
              </text>

              {/* Tier 1 Card */}
              <g transform="translate(234, 0)">
                <rect width="218" height="156" rx="12" fill="#121821" stroke="#3ea6ff" strokeOpacity={s2Split * 0.65} />
                <rect x="14" y="14" width="128" height="22" rx="5" fill="#1b2a3d" />
                <text x="78" y="29" textAnchor="middle" fill="#3ea6ff" fontSize="10" fontWeight="700">
                  TIER 1 · 17 ON-DEMAND
                </text>
                <text x="14" y="58" fill="#e8edf3" fontSize="12" fontWeight="700">
                  TRUMP · PENGU · RENDER
                </text>
                <text x="14" y="76" fill="#9aa7b6" fontSize="11">
                  GOAT · POPCAT · PNUT · W · +10
                </text>
                <text x="14" y="106" fill="#9aa7b6" fontSize="11">
                  0 background Jupiter quotes
                </text>
                <text x="14" y="124" fill="#9aa7b6" fontSize="11">
                  Full live spot, mark, OI &amp; APR
                </text>
                <text x="14" y="142" fill="#3ea6ff" fontSize="11" fontWeight="600">
                  Hydrates on click · 180s cache
                </text>
              </g>
            </g>

            {/* RIGHT BOTTOM: On-Demand Hydration Drawer */}
            <g
              transform={`translate(476, ${252 + (1 - s3Click) * 12})`}
              opacity={0.25 + s3Click * 0.75}
              fontFamily="Inter, system-ui, sans-serif"
            >
              <rect
                width="452"
                height="160"
                rx="12"
                fill="#121821"
                stroke={s3Hydrate > 0.5 ? '#3ea6ff' : '#1f2733'}
                strokeOpacity={s3Hydrate > 0.5 ? 0.85 : 1}
              />
              <text x="18" y="28" fill="#3ea6ff" fontSize="11" fontWeight="700" letterSpacing="0.06em">
                ON-DEMAND HYDRATION · GET /api/assets/TRUMP
              </text>

              <g transform="translate(18, 44)">
                {[
                  { label: 'Jupiter $1k/$10k/$50k (rl:jup)', w: 200, done: seg(timeSec, 12.1, 13.0) },
                  { label: 'Hyperliquid L2 + 720h History', w: 200, done: seg(timeSec, 12.5, 13.4) },
                  { label: 'CoinGecko On-Chain Safety Gate', w: 200, done: seg(timeSec, 12.9, 13.8) },
                  { label: 'Redis on-demand cache (180s TTL)', w: 200, done: seg(timeSec, 13.3, 14.3) },
                ].map((item, idx) => {
                  const col = idx % 2;
                  const row = Math.floor(idx / 2);
                  return (
                    <g key={item.label} transform={`translate(${col * 214}, ${row * 52})`}>
                      <rect
                        width="202"
                        height="42"
                        rx="7"
                        fill="#0b0f14"
                        stroke={item.done > 0.8 ? '#34d399' : '#1f2733'}
                        strokeOpacity={item.done > 0.8 ? 0.7 : 1}
                      />
                      <rect
                        x="2"
                        y="36"
                        width={Math.round(198 * item.done)}
                        height="3"
                        rx="1.5"
                        fill={item.done > 0.8 ? '#34d399' : '#3ea6ff'}
                      />
                      <text x="10" y="24" fill="#e8edf3" fontSize="10.5" fontWeight="600">
                        {item.label}
                      </text>
                    </g>
                  );
                })}
              </g>
            </g>
          </svg>
        );
      }}
    </MotionPlayerFrame>
  );
}
