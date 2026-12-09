'use client';

import { MotionPlayerFrame, seg, segLinear } from './MotionPlayerFrame';

const STEPS = [
  { label: '1. 720-Hour Turso Replay', atSec: 0 },
  { label: '2. Paper Blotter Reconciliation', atSec: 6.5 },
  { label: '3. Auditable CSV / JSONL Log', atSec: 12.5 },
] as const;

export function BacktestBlotterMotion() {
  return (
    <MotionPlayerFrame
      title="720-Hour Historical Backtest -> Paper Blotter -> CSV Audit Trail"
      subtitle="Replay 30 days of settled Hyperliquid prints with zero extra API calls, reconcile live hourly funding in Paper Trading, and export 17-column audit logs."
      durationSec={18}
      steps={STEPS}
    >
      {({ timeSec }) => {
        const curveDraw = segLinear(timeSec, 0.4, 5.6);
        const blotterIn = seg(timeSec, 6.5, 8.2);
        const syncPulse = seg(timeSec, 8.5, 11.2);
        const auditIn = seg(timeSec, 12.5, 14.4);

        const curveLength = 420;
        const dashOffset = curveLength * (1 - curveDraw);
        const accruedPrints = Math.round(syncPulse * 24);
        const accruedUsd = (accruedPrints * 0.11).toFixed(2);

        return (
          <svg
            viewBox="0 0 960 440"
            className="h-full w-full"
            role="img"
            aria-label="Animated 30-day historical carry backtest equity curve flowing into Paper Blotter reconciliation and CSV/JSONL Decision Log export"
          >
            <rect width="960" height="440" fill="#090d13" />

            {/* TOP LEFT: 30-Day Backtest Equity Curve */}
            <g transform="translate(32, 24)" fontFamily="Inter, system-ui, sans-serif">
              <rect
                width="464"
                height="236"
                rx="12"
                fill="#121821"
                stroke={timeSec < 6.5 ? '#34d399' : '#1f2733'}
                strokeOpacity={timeSec < 6.5 ? 0.75 : 1}
              />
              <text x="18" y="28" fill="#9aa7b6" fontSize="11" fontWeight="600" letterSpacing="0.06em">
                01 · 30-DAY HISTORICAL BACKTEST (720 TURSO PRINTS)
              </text>
              <text x="446" y="28" textAnchor="end" fill="#34d399" fontSize="12" fontWeight="700">
                {curveDraw > 0.65 ? 'Net +$19.32' : 'Recovering friction...'}
              </text>

              {/* Zero baseline */}
              <line x1="22" y1="138" x2="442" y2="138" stroke="#2a3647" strokeDasharray="4 4" />
              <text x="24" y="132" fill="#9aa7b6" fontSize="10">
                $0 breakeven line
              </text>

              {/* Equity Curve Path */}
              <path
                d="M 24 196 C 72 186, 112 192, 160 176 C 210 158, 258 144, 304 132 C 350 118, 396 96, 440 76"
                fill="none"
                stroke="#34d399"
                strokeWidth="3"
                strokeLinecap="round"
                strokeDasharray={curveLength}
                strokeDashoffset={dashOffset}
              />

              {/* Start Friction Marker */}
              <circle cx="24" cy="196" r="4" fill="#fbbf24" />
              <text x="34" y="206" fill="#fcd679" fontSize="10.5">
                Day 0: -$37.27 RT friction
              </text>

              {/* Breakeven Crossover Marker */}
              {curveDraw > 0.68 && (
                <g>
                  <circle cx="290" cy="138" r="4.5" fill="#3ea6ff" />
                  <text x="290" y="160" textAnchor="middle" fill="#3ea6ff" fontSize="10" fontWeight="600">
                    Breakeven
                  </text>
                </g>
              )}

              {/* End Positive Dot */}
              {curveDraw > 0.95 && (
                <circle cx="440" cy="76" r="5" fill="#34d399" />
              )}

              {/* Bottom KPI Strip */}
              <g transform="translate(18, 212)" fontSize="10.5" fill="#9aa7b6">
                <text x="0" y="10">
                  Positive hrs: 86.4% (622/720)
                </text>
                <text x="230" y="10">
                  Max DD: -$3.92
                </text>
                <text x="348" y="10" fill="#3ea6ff">
                  0 extra API calls
                </text>
              </g>
            </g>

            {/* TOP RIGHT: Paper Execution Blotter Card */}
            <g
              transform={`translate(516, ${24 + (1 - blotterIn) * 10})`}
              opacity={0.25 + blotterIn * 0.75}
              fontFamily="Inter, system-ui, sans-serif"
            >
              <rect
                width="412"
                height="236"
                rx="12"
                fill="#121821"
                stroke={timeSec >= 6.5 && timeSec < 12.5 ? '#3ea6ff' : '#1f2733'}
                strokeOpacity={timeSec >= 6.5 && timeSec < 12.5 ? 0.85 : 1}
              />
              <text x="18" y="28" fill="#9aa7b6" fontSize="11" fontWeight="600" letterSpacing="0.06em">
                02 · ISOLATED PAPER BLOTTER (/blotter)
              </text>

              <g transform="translate(18, 44)">
                <text x="0" y="18" fill="#e8edf3" fontSize="16" fontWeight="700">
                  PUMP · $10,000 · 2x Short
                </text>
                <rect x="276" y="3" width="100" height="22" rx="6" fill="#0f2a22" />
                <text x="326" y="18" textAnchor="middle" fill="#34d399" fontSize="10.5" fontWeight="700">
                  OPEN · TRACKED
                </text>

                {/* Metrics Grid */}
                <g transform="translate(0, 38)">
                  <rect width="182" height="54" rx="8" fill="#0b0f14" stroke="#1f2733" />
                  <text x="12" y="20" fill="#9aa7b6" fontSize="10.5">
                    Settled HL Funding
                  </text>
                  <text x="12" y="40" fill="#34d399" fontSize="15" fontWeight="700">
                    +${accruedUsd} ({accruedPrints} prints)
                  </text>

                  <rect x="194" width="182" height="54" rx="8" fill="#0b0f14" stroke="#1f2733" />
                  <text x="206" y="20" fill="#9aa7b6" fontSize="10.5">
                    Itemized Costs
                  </text>
                  <text x="206" y="40" fill="#e8edf3" fontSize="14" fontWeight="700">
                    In $18.64 · Out $18.64
                  </text>
                </g>

                {/* Liquidation Distance Bar */}
                <g transform="translate(0, 108)">
                  <text x="0" y="12" fill="#9aa7b6" fontSize="10.5">
                    Distance to short liquidation (5.0% MM tier)
                  </text>
                  <text x="376" y="12" textAnchor="end" fill="#34d399" fontSize="11" fontWeight="700">
                    +42.9% headroom
                  </text>
                  <rect y="20" width="376" height="8" rx="4" fill="#0b0f14" />
                  <rect y="20" width="330" height="8" rx="4" fill="#34d399" />
                </g>

                {/* Sync Pill */}
                <g transform="translate(0, 148)">
                  <rect width="376" height="28" rx="7" fill="#1b2a3d" />
                  <text x="188" y="18" textAnchor="middle" fill="#3ea6ff" fontSize="11" fontWeight="600">
                    1-Click Sync HL Funding -&gt; Idempotent INSERT OR IGNORE
                  </text>
                </g>
              </g>
            </g>

            {/* BOTTOM FULL-WIDTH: Auditable Decision Log & CSV / JSONL Export */}
            <g
              transform={`translate(32, ${278 + (1 - auditIn) * 10})`}
              opacity={0.25 + auditIn * 0.75}
              fontFamily="Inter, system-ui, sans-serif"
            >
              <rect
                width="896"
                height="138"
                rx="12"
                fill="#121821"
                stroke={timeSec >= 12.5 ? '#3ea6ff' : '#1f2733'}
                strokeOpacity={timeSec >= 12.5 ? 0.85 : 1}
              />
              <text x="20" y="28" fill="#9aa7b6" fontSize="11" fontWeight="600" letterSpacing="0.06em">
                03 · AUDITABLE TURSO DECISION LOG · 17 STRUCTURED COLUMNS
              </text>

              {/* Export Buttons */}
              <g transform="translate(652, 10)">
                <rect width="104" height="26" rx="6" fill="#1b2a3d" stroke="#3ea6ff" strokeOpacity="0.65" />
                <text x="52" y="17" textAnchor="middle" fill="#3ea6ff" fontSize="11" fontWeight="700">
                  Export CSV
                </text>
                <rect x="114" width="110" height="26" rx="6" fill="#0b0f14" stroke="#2a3647" />
                <text x="169" y="17" textAnchor="middle" fill="#e8edf3" fontSize="11" fontWeight="600">
                  Export JSONL
                </text>
              </g>

              {/* Table Header */}
              <g transform="translate(20, 46)" fontSize="10.5" fontWeight="600" fill="#9aa7b6">
                <rect width="856" height="26" rx="5" fill="#0b0f14" />
                <text x="12" y="17">timestamp_utc</text>
                <text x="160" y="17">action</text>
                <text x="256" y="17">asset</text>
                <text x="330" y="17">verdict</text>
                <text x="466" y="17">apr_7d / friction</text>
                <text x="626" y="17">gt_score</text>
                <text x="712" y="17">computed_by</text>
              </g>

              {/* Table Row */}
              <g transform="translate(20, 80)" fontSize="11" fill="#e8edf3">
                <rect width="856" height="38" rx="6" fill="#0b0f14" stroke="#1f2733" />
                <text x="12" y="23" fill="#9aa7b6">2026-12-08T19:27Z</text>
                <text x="160" y="23" fill="#3ea6ff" fontWeight="600">open_paper</text>
                <text x="256" y="23" fontWeight="700">PUMP</text>
                <text x="330" y="23" fill="#34d399" fontWeight="700">VIABLE CARRY</text>
                <text x="466" y="23">+9.40% / 37.3 bps</text>
                <text x="626" y="23" fill="#34d399">87.0</text>
                <text x="712" y="23" fill="#9aa7b6">BasisDesk (not CG)</text>
              </g>
            </g>
          </svg>
        );
      }}
    </MotionPlayerFrame>
  );
}
