'use client';

import { MotionPlayerFrame, seg, segLinear } from './MotionPlayerFrame';

const STEPS = [
  { label: '1. Wallet Carry Scanner', atSec: 0 },
  { label: '2. Non-Custodial Sign & Blink', atSec: 5.5 },
  { label: '3. Solscan Receipt + Paper Hedge', atSec: 11 },
] as const;

export function SolanaBlinkMotion() {
  return (
    <MotionPlayerFrame
      title="Non-Custodial Solana Spot Execution & Blink Flow"
      subtitle="Zero private keys on server: Wallet Standard + Jupiter Swap V2 VersionedTransaction signing + Solana Actions / Blinks + 4-venue perp pairing."
      durationSec={16}
      steps={STEPS}
    >
      {({ timeSec }) => {
        const s1 = seg(timeSec, 0.2, 1.8);
        const s2 = seg(timeSec, 5.5, 7.2);
        const s3 = seg(timeSec, 11.0, 12.6);
        const pulse = segLinear(timeSec, 0.5, 15.8);

        const x1 = 292 + ((pulse * 2.2) % 1) * 52;
        const x2 = 616 + ((pulse * 2.2 + 0.4) % 1) * 52;

        return (
          <svg
            viewBox="0 0 960 440"
            className="h-full w-full"
            role="img"
            aria-label="Animated non-custodial Solana Mainnet Jupiter Swap V2 and Blink execution flow"
          >
            <rect width="960" height="440" fill="#090d13" />

            {/* Top Security Guarantee Ribbon */}
            <g transform="translate(32, 22)" fontFamily="Inter, system-ui, sans-serif">
              <rect width="896" height="38" rx="9" fill="#0f2a22" stroke="#34d399" strokeOpacity="0.5" />
              <text x="448" y="23" textAnchor="middle" fill="#34d399" fontSize="11.5" fontWeight="700">
                100% NON-CUSTODIAL · MAINNET-ONLY GUARD (403 ON DEVNET) · $25 SAFE DEFAULT · &gt;= $500 CONFIRMATION
              </text>
            </g>

            {/* STEP 1 CARD: Wallet Standard & Carry Scanner */}
            <g transform="translate(32, 82)" opacity={s1} fontFamily="Inter, system-ui, sans-serif">
              <rect
                width="260"
                height="328"
                rx="12"
                fill="#121821"
                stroke={timeSec < 5.5 ? '#3ea6ff' : '#1f2733'}
                strokeOpacity={timeSec < 5.5 ? 0.85 : 1}
              />
              <text x="18" y="30" fill="#3ea6ff" fontSize="11" fontWeight="700" letterSpacing="0.06em">
                01 · WALLET &amp; SCANNER
              </text>
              <text x="18" y="56" fill="#e8edf3" fontSize="14" fontWeight="700">
                Phantom / Solflare / Backpack
              </text>
              <text x="18" y="76" fill="#9aa7b6" fontSize="11">
                Wallet Standard auto-discovery
              </text>

              <g transform="translate(18, 98)">
                <rect width="224" height="64" rx="8" fill="#0b0f14" stroke="#1f2733" />
                <text x="12" y="22" fill="#9aa7b6" fontSize="10.5">
                  /api/solana/balances (15s RPC)
                </text>
                <text x="12" y="46" fill="#e8edf3" fontSize="12" fontWeight="700">
                  USDC · SOL · JUP · BONK · WIF
                </text>
              </g>

              <g transform="translate(18, 176)">
                <rect width="224" height="74" rx="8" fill="#0b0f14" stroke="#34d399" strokeOpacity="0.45" />
                <text x="12" y="22" fill="#34d399" fontSize="10.5" fontWeight="700">
                  /api/solana/wallet-carry (60s CG)
                </text>
                <text x="12" y="42" fill="#e8edf3" fontSize="11.5" fontWeight="600">
                  Detects idle held SPL tokens
                </text>
                <text x="12" y="60" fill="#9aa7b6" fontSize="10.5">
                  Hedge existing spot -&gt; $0 buy leg
                </text>
              </g>

              <g transform="translate(18, 266)">
                <rect width="224" height="44" rx="8" fill="#1b2a3d" />
                <text x="112" y="26" textAnchor="middle" fill="#3ea6ff" fontSize="11" fontWeight="600">
                  Binds isolated wallet:&lt;pubkey&gt;
                </text>
              </g>
            </g>

            {/* Arrow 1 -> 2 */}
            <g opacity={s2}>
              <line x1="292" y1="246" x2="344" y2="246" stroke="#3ea6ff" strokeWidth="2" />
              <circle cx={x1} cy="246" r="4" fill="#3ea6ff" />
            </g>

            {/* STEP 2 CARD: Non-Custodial Sign & Solana Blink */}
            <g
              transform={`translate(344, ${82 + (1 - s2) * 10})`}
              opacity={0.25 + s2 * 0.75}
              fontFamily="Inter, system-ui, sans-serif"
            >
              <rect
                width="272"
                height="328"
                rx="12"
                fill="#121821"
                stroke={timeSec >= 5.5 && timeSec < 11 ? '#3ea6ff' : '#1f2733'}
                strokeOpacity={timeSec >= 5.5 && timeSec < 11 ? 0.85 : 1}
              />
              <text x="18" y="30" fill="#3ea6ff" fontSize="11" fontWeight="700" letterSpacing="0.06em">
                02 · JUPITER V2 &amp; BLINKS
              </text>

              <g transform="translate(18, 48)">
                <rect width="236" height="66" rx="8" fill="#0b0f14" stroke="#1f2733" />
                <text x="12" y="22" fill="#e8edf3" fontSize="12" fontWeight="700">
                  POST /api/swap/order
                </text>
                <text x="12" y="40" fill="#9aa7b6" fontSize="10.5">
                  Gated by Redis rl:jup (&lt;= 1 RPS)
                </text>
                <text x="12" y="56" fill="#3ea6ff" fontSize="10.5">
                  Returns unsigned VersionedTx
                </text>
              </g>

              <g transform="translate(18, 128)">
                <rect width="236" height="68" rx="8" fill="#0f2a22" stroke="#34d399" strokeOpacity="0.6" />
                <text x="12" y="22" fill="#34d399" fontSize="12" fontWeight="700">
                  Local Client Wallet Sign
                </text>
                <text x="12" y="42" fill="#e8edf3" fontSize="11">
                  wallet.signTransaction(tx)
                </text>
                <text x="12" y="58" fill="#9aa7b6" fontSize="10.5">
                  Private keys never leave browser
                </text>
              </g>

              <g transform="translate(18, 210)">
                <rect width="236" height="98" rx="8" fill="#0b0f14" stroke="#2a3647" />
                <text x="12" y="22" fill="#fcd679" fontSize="11.5" fontWeight="700">
                  Solana Actions / Blinks (v2.1.3)
                </text>
                <text x="12" y="42" fill="#9aa7b6" fontSize="10.5">
                  GET /actions.json (ACAO: *)
                </text>
                <text x="12" y="60" fill="#9aa7b6" fontSize="10.5">
                  GET/POST /api/actions/spot-leg
                </text>
                <text x="12" y="80" fill="#3ea6ff" fontSize="10.5" fontWeight="600">
                  1-Click Copy Blink on every asset
                </text>
              </g>
            </g>

            {/* Arrow 2 -> 3 */}
            <g opacity={s3}>
              <line x1="616" y1="246" x2="668" y2="246" stroke="#34d399" strokeWidth="2" />
              <circle cx={x2} cy="246" r="4" fill="#34d399" />
            </g>

            {/* STEP 3 CARD: Solscan + 4-Venue Paper Short Hedge */}
            <g
              transform={`translate(668, ${82 + (1 - s3) * 10})`}
              opacity={0.25 + s3 * 0.75}
              fontFamily="Inter, system-ui, sans-serif"
            >
              <rect
                width="260"
                height="328"
                rx="12"
                fill="#121821"
                stroke={timeSec >= 11 ? '#34d399' : '#1f2733'}
                strokeOpacity={timeSec >= 11 ? 0.85 : 1}
              />
              <text x="18" y="30" fill="#34d399" fontSize="11" fontWeight="700" letterSpacing="0.06em">
                03 · RECEIPT &amp; HEDGE
              </text>

              <g transform="translate(18, 48)">
                <rect width="224" height="74" rx="8" fill="#0f2a22" stroke="#34d399" strokeOpacity="0.65" />
                <text x="12" y="22" fill="#34d399" fontSize="12" fontWeight="700">
                  Mainnet Spot Filled
                </text>
                <text x="12" y="42" fill="#e8edf3" fontSize="11">
                  POST /api/swap/execute
                </text>
                <text x="12" y="60" fill="#3ea6ff" fontSize="10.5" fontWeight="600">
                  solscan.io/tx/&lt;signature&gt; -&gt;
                </text>
              </g>

              <g transform="translate(18, 136)">
                <rect width="224" height="76" rx="8" fill="#0b0f14" stroke="#1f2733" />
                <text x="12" y="22" fill="#e8edf3" fontSize="12" fontWeight="700">
                  Pair Paper Short Hedge
                </text>
                <text x="12" y="42" fill="#9aa7b6" fontSize="10.5">
                  Locks matching short perp in /blotter
                </text>
                <text x="12" y="60" fill="#9aa7b6" fontSize="10.5">
                  Zero CEX/Perp API keys requested
                </text>
              </g>

              <g transform="translate(18, 226)">
                <rect width="224" height="84" rx="8" fill="#0b0f14" stroke="#2a3647" />
                <text x="12" y="22" fill="#e8edf3" fontSize="11.5" fontWeight="700">
                  4 Normalized Perp Venues
                </text>
                <text x="12" y="42" fill="#34d399" fontSize="10.5">
                  Hyperliquid (1h) · Pacifica Solana (1h)
                </text>
                <text x="12" y="60" fill="#9aa7b6" fontSize="10.5">
                  Binance (4h/8h) · Bybit (4h/8h)
                </text>
              </g>
            </g>
          </svg>
        );
      }}
    </MotionPlayerFrame>
  );
}
