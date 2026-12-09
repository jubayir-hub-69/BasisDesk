'use client';

import { MotionPlayerFrame, seg, segLinear } from './MotionPlayerFrame';

const STEPS = [
  { label: '1. 7-Gate Precedence Stack', atSec: 0 },
  { label: '2. Blocked at Gate 3 (GRASS)', atSec: 5.5 },
  { label: '3. Cleared to VIABLE CARRY', atSec: 10.8 },
] as const;

const GATES = [
  { num: '01', name: 'NO CARRY', rule: '7d avg hourly rate <= 0 or null' },
  { num: '02', name: 'SQUEEZE DANGER', rule: '30d pct > 95th OR 24h OI > +25%' },
  { num: '03', name: 'SPOT RISK GATE', rule: 'Mint/Freeze active · GT < 60 · Top10 > 60%' },
  { num: '04', name: 'LOW LIQUIDITY', rule: 'HL L2 depth < requested notional' },
  { num: '05', name: 'HIGH FRICTION', rule: 'BE > min(14d, H) OR RoC < USDC hurdle' },
  { num: '06', name: 'CAUTION FLIPPING', rule: '7d avg > 0 while live rate <= 0' },
  { num: '07', name: 'VIABLE CARRY', rule: 'All 6 hard risk & friction gates passed' },
];

export function VerdictFirewallMotion() {
  return (
    <MotionPlayerFrame
      title="7-Gate Deterministic Verdict & Spot Safety Firewall"
      subtitle="Strict precedence order from src/lib/math/verdict.ts — blocking active mint authorities and thin books before a trade is ever recommended."
      durationSec={16}
      steps={STEPS}
    >
      {({ timeSec }) => {
        const isRiskPhase = timeSec >= 5.5 && timeSec < 10.8;
        const isCleanPhase = timeSec >= 10.8;

        const riskProgress = segLinear(timeSec, 5.6, 8.2);
        const cleanProgress = segLinear(timeSec, 10.9, 14.8);

        // Gate Y positions: 64 + i * 48
        const riskBeamY = 64 + Math.min(2, riskProgress * 2.4) * 48 + 20;
        const cleanBeamY = 64 + Math.min(6, cleanProgress * 6.3) * 48 + 20;

        return (
          <svg
            viewBox="0 0 960 440"
            className="h-full w-full"
            role="img"
            aria-label="Animated 7-gate deterministic verdict firewall blocking a risky SPL token at Gate 3 and passing a clean asset to VIABLE CARRY"
          >
            <rect width="960" height="440" fill="#090d13" />

            {/* Left Candidate Panel */}
            <g transform="translate(32, 32)" fontFamily="Inter, system-ui, sans-serif">
              <rect width="268" height="376" rx="12" fill="#121821" stroke="#1f2733" />
              <text x="18" y="30" fill="#9aa7b6" fontSize="11" fontWeight="600" letterSpacing="0.06em">
                CANDIDATE EVALUATION
              </text>

              {/* Candidate A: GRASS */}
              <g
                transform="translate(18, 48)"
                opacity={isRiskPhase ? 1 : timeSec < 5.5 ? 0.85 : 0.45}
              >
                <rect
                  width="232"
                  height="144"
                  rx="10"
                  fill={isRiskPhase ? '#241d0c' : '#0b0f14'}
                  stroke={isRiskPhase ? '#fbbf24' : '#1f2733'}
                  strokeOpacity={isRiskPhase ? 0.85 : 1}
                />
                <text x="14" y="26" fill="#e8edf3" fontSize="14" fontWeight="700">
                  GRASS · +10.46% 7d APR
                </text>
                <text x="14" y="48" fill="#9aa7b6" fontSize="11">
                  Mint Authority: ACTIVE
                </text>
                <text x="14" y="66" fill="#9aa7b6" fontSize="11">
                  GT Score: 57.0 / 100 (&lt; 60)
                </text>
                <text x="14" y="84" fill="#9aa7b6" fontSize="11">
                  Headline looks tempting...
                </text>
                <rect x="14" y="102" width="136" height="26" rx="6" fill="#3a2a0e" stroke="#fbbf24" strokeOpacity="0.6" />
                <text x="82" y="119" textAnchor="middle" fill="#fcd679" fontSize="10.5" fontWeight="700">
                  BLOCKED · GATE 03
                </text>
              </g>

              {/* Candidate B: Clean Asset */}
              <g
                transform="translate(18, 210)"
                opacity={isCleanPhase ? 1 : timeSec < 5.5 ? 0.85 : 0.45}
              >
                <rect
                  width="232"
                  height="148"
                  rx="10"
                  fill={isCleanPhase ? '#0f2a22' : '#0b0f14'}
                  stroke={isCleanPhase ? '#34d399' : '#1f2733'}
                  strokeOpacity={isCleanPhase ? 0.85 : 1}
                />
                <text x="14" y="26" fill="#e8edf3" fontSize="14" fontWeight="700">
                  PUMP · +9.40% 7d APR
                </text>
                <text x="14" y="48" fill="#9aa7b6" fontSize="11">
                  Mint &amp; Freeze: Revoked (safe)
                </text>
                <text x="14" y="66" fill="#9aa7b6" fontSize="11">
                  GT Score: 87.0 · Top-10 ex-LP: 59.7%
                </text>
                <text x="14" y="84" fill="#9aa7b6" fontSize="11">
                  L2 Fillable · BE 12.6d · Live +10.95%
                </text>
                <rect x="14" y="104" width="144" height="26" rx="6" fill="#0b2019" stroke="#34d399" strokeOpacity="0.7" />
                <text x="86" y="121" textAnchor="middle" fill="#34d399" fontSize="10.5" fontWeight="700">
                  CLEARED · VIABLE CARRY
                </text>
              </g>
            </g>

            {/* Right 7-Gate Sequential Firewall */}
            <g transform="translate(324, 32)" fontFamily="Inter, system-ui, sans-serif">
              <rect width="604" height="376" rx="12" fill="#121821" stroke="#1f2733" />
              <text x="20" y="28" fill="#9aa7b6" fontSize="11" fontWeight="600" letterSpacing="0.06em">
                STRICT PRECEDENCE ENGINE · COMPUTED BY BASISDESK (NOT COINGECKO)
              </text>

              {GATES.map((gate, idx) => {
                const intro = seg(timeSec, 0.2 + idx * 0.3, 1.0 + idx * 0.3);
                const y = 42 + idx * 46;

                let stroke = '#1f2733';
                let fill = '#0b0f14';
                let statusText = 'ARMED';
                let statusColor = '#9aa7b6';

                if (isRiskPhase) {
                  if (idx < 2 && riskProgress > idx * 0.35 + 0.15) {
                    stroke = '#34d399';
                    statusText = 'PASS';
                    statusColor = '#34d399';
                  } else if (idx === 2 && riskProgress >= 0.7) {
                    stroke = '#fbbf24';
                    fill = '#241d0c';
                    statusText = 'HALTED';
                    statusColor = '#fcd679';
                  }
                } else if (isCleanPhase) {
                  const gateHit = cleanProgress >= (idx + 0.4) / 7;
                  if (gateHit) {
                    stroke = '#34d399';
                    fill = idx === 6 ? '#0f2a22' : '#0b0f14';
                    statusText = idx === 6 ? 'VIABLE' : 'PASS';
                    statusColor = '#34d399';
                  }
                }

                return (
                  <g key={gate.num} transform={`translate(18, ${y})`} opacity={intro}>
                    <rect
                      width="568"
                      height="38"
                      rx="8"
                      fill={fill}
                      stroke={stroke}
                      strokeOpacity={stroke === '#1f2733' ? 1 : 0.85}
                    />
                    <text x="14" y="23" fill="#3ea6ff" fontSize="11" fontWeight="700">
                      {gate.num}
                    </text>
                    <text x="42" y="23" fill="#e8edf3" fontSize="12" fontWeight="700">
                      {gate.name}
                    </text>
                    <text x="196" y="23" fill="#9aa7b6" fontSize="11">
                      {gate.rule}
                    </text>
                    <text
                      x="554"
                      y="23"
                      textAnchor="end"
                      fill={statusColor}
                      fontSize="10.5"
                      fontWeight="700"
                    >
                      {statusText}
                    </text>
                  </g>
                );
              })}

              {/* Moving Scanner Dot along left track */}
              {isRiskPhase && (
                <circle cx="10" cy={riskBeamY} r="4.5" fill="#fbbf24" />
              )}
              {isCleanPhase && (
                <circle cx="10" cy={cleanBeamY} r="4.5" fill="#34d399" />
              )}
            </g>
          </svg>
        );
      }}
    </MotionPlayerFrame>
  );
}
