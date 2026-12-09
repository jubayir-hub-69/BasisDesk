'use client';

import { MotionPlayerFrame, seg, segLinear } from './MotionPlayerFrame';

const STEPS = [
  { label: '1. Collector & rl:jup Bucket', atSec: 0 },
  { label: '2. Redis Hot Cache + Turso', atSec: 5.5 },
  { label: '3. 1,000+ Users -> <10ms', atSec: 11 },
] as const;

export function ArchitectureCacheMotion() {
  return (
    <MotionPlayerFrame
      title="Zero-Rate-Limit Collector & Cache Architecture"
      subtitle="Decoupled upstream ingestion via single-flight locks and Redis Lua rl:jup <= 1 RPS serves 1,000+ concurrent users with zero upstream blocking."
      durationSec={16}
      steps={STEPS}
    >
      {({ timeSec }) => {
        const s1 = seg(timeSec, 0.2, 1.8);
        const s2 = seg(timeSec, 5.5, 7.2);
        const s3 = seg(timeSec, 11.0, 12.6);
        const flow = segLinear(timeSec, 0, 16);

        const p1 = (flow * 2.5) % 1;
        const p2 = (flow * 2.5 + 0.35) % 1;
        const p3 = (flow * 3.0) % 1;

        return (
          <svg
            viewBox="0 0 960 440"
            className="h-full w-full"
            role="img"
            aria-label="Animated system architecture showing CoinGecko Pro, Hyperliquid, and Jupiter feeding Redis and Turso to serve concurrent web traffic without rate limits"
          >
            <rect width="960" height="440" fill="#090d13" />

            {/* Column Headers */}
            <g fontFamily="Inter, system-ui, sans-serif" fontSize="10.5" fontWeight="700" letterSpacing="0.07em">
              <text x="32" y="30" fill="#9aa7b6">UPSTREAM APIS (SERVER-ONLY)</text>
              <text x="278" y="30" fill={timeSec < 5.5 ? '#3ea6ff' : '#9aa7b6'}>COLLECTOR &amp; GUARDS</text>
              <text x="518" y="30" fill={timeSec >= 5.5 && timeSec < 11 ? '#34d399' : '#9aa7b6'}>HOT CACHE &amp; DB</text>
              <text x="748" y="30" fill={timeSec >= 11 ? '#34d399' : '#9aa7b6'}>CONCURRENT WEB</text>
            </g>

            {/* COL 1: Upstreams */}
            <g transform="translate(32, 46)" opacity={s1} fontFamily="Inter, system-ui, sans-serif">
              {[
                { name: 'CoinGecko Pro + WS G1', detail: '5.1 calls/min (1% limit)', y: 0, color: '#34d399' },
                { name: 'Hyperliquid Info API', detail: '60 wt/min (5% limit)', y: 102, color: '#3ea6ff' },
                { name: 'Jupiter Swap V2 API', detail: '60 quotes / 120s cycle', y: 204, color: '#fbbf24' },
                { name: 'Solana Mainnet RPC', detail: '15s cached balance proxy', y: 306, color: '#9aa7b6' },
              ].map((u) => (
                <g key={u.name} transform={`translate(0, ${u.y})`}>
                  <rect width="206" height="74" rx="10" fill="#121821" stroke="#1f2733" />
                  <circle cx="16" cy="26" r="4" fill={u.color} />
                  <text x="28" y="30" fill="#e8edf3" fontSize="12" fontWeight="700">
                    {u.name}
                  </text>
                  <text x="16" y="52" fill="#9aa7b6" fontSize="11">
                    {u.detail}
                  </text>
                </g>
              ))}
            </g>

            {/* Arrows Col 1 -> Col 2 */}
            <g opacity={s1}>
              {[83, 185, 287].map((y, idx) => (
                <g key={y}>
                  <line x1="238" y1={y} x2="278" y2={y} stroke="#2a3647" strokeWidth="2" />
                  <circle cx={238 + ((p1 + idx * 0.25) % 1) * 40} cy={y} r="3.5" fill={idx === 2 ? '#fbbf24' : '#3ea6ff'} />
                </g>
              ))}
            </g>

            {/* COL 2: Collector + Guards */}
            <g transform="translate(278, 46)" opacity={s1} fontFamily="Inter, system-ui, sans-serif">
              <rect
                width="200"
                height="380"
                rx="12"
                fill="#121821"
                stroke={timeSec < 5.5 ? '#3ea6ff' : '#1f2733'}
                strokeOpacity={timeSec < 5.5 ? 0.8 : 1}
              />
              <text x="16" y="28" fill="#e8edf3" fontSize="13" fontWeight="700">
                Daemon + Vercel 15m
              </text>
              <text x="16" y="46" fill="#9aa7b6" fontSize="10.5">
                + Non-blocking after() SWR
              </text>

              <g transform="translate(14, 68)">
                <rect width="172" height="74" rx="8" fill="#0b0f14" stroke="#3ea6ff" strokeOpacity="0.55" />
                <text x="12" y="24" fill="#3ea6ff" fontSize="11.5" fontWeight="700">
                  Single-Flight Locks
                </text>
                <text x="12" y="44" fill="#9aa7b6" fontSize="10.5">
                  lock:* SET NX PX
                </text>
                <text x="12" y="60" fill="#9aa7b6" fontSize="10.5">
                  Zero duplicate polls
                </text>
              </g>

              <g transform="translate(14, 158)">
                <rect width="172" height="94" rx="8" fill="#241d0c" stroke="#fbbf24" strokeOpacity="0.65" />
                <text x="12" y="24" fill="#fcd679" fontSize="11.5" fontWeight="700">
                  Lua Token Bucket
                </text>
                <text x="12" y="44" fill="#e8edf3" fontSize="11" fontWeight="600">
                  rl:jup &lt;= 1 RPS
                </text>
                <text x="12" y="62" fill="#9aa7b6" fontSize="10">
                  Shared by collector, Tier-1,
                </text>
                <text x="12" y="78" fill="#9aa7b6" fontSize="10">
                  Swap V2 &amp; Solana Blinks
                </text>
              </g>

              <g transform="translate(14, 268)">
                <rect width="172" height="94" rx="8" fill="#0b0f14" stroke="#1f2733" />
                <text x="12" y="24" fill="#e8edf3" fontSize="11.5" fontWeight="700">
                  Hourly Cache Jobs
                </text>
                <text x="12" y="44" fill="#34d399" fontSize="10.5">
                  0 Turso scans / 60s build
                </text>
                <text x="12" y="62" fill="#9aa7b6" fontSize="10">
                  ~5.2% free tier (daemon)
                </text>
                <text x="12" y="78" fill="#9aa7b6" fontSize="10">
                  ~2.0% free tier (Vercel)
                </text>
              </g>
            </g>

            {/* Arrows Col 2 -> Col 3 */}
            <g opacity={s2}>
              <line x1="478" y1="150" x2="518" y2="150" stroke="#34d399" strokeWidth="2" />
              <line x1="478" y1="316" x2="518" y2="316" stroke="#3ea6ff" strokeWidth="2" />
              <circle cx={478 + p2 * 40} cy="150" r="3.5" fill="#34d399" />
              <circle cx={478 + ((p2 + 0.5) % 1) * 40} cy="316" r="3.5" fill="#3ea6ff" />
            </g>

            {/* COL 3: Redis & Turso */}
            <g transform="translate(518, 46)" opacity={0.25 + s2 * 0.75} fontFamily="Inter, system-ui, sans-serif">
              {/* Redis */}
              <rect
                width="192"
                height="200"
                rx="12"
                fill="#121821"
                stroke={timeSec >= 5.5 && timeSec < 11 ? '#34d399' : '#1f2733'}
                strokeOpacity={timeSec >= 5.5 && timeSec < 11 ? 0.85 : 1}
              />
              <text x="16" y="28" fill="#34d399" fontSize="13" fontWeight="700">
                Upstash Redis Hot Cache
              </text>
              {[
                'carry:matrix · 1200s',
                'jup:quote:* · 420s',
                'cg:safety:* · 6h',
                'cg:megafilter · 600s',
                'asset:ondemand:* · 180s',
                'ledger · 500 capped',
              ].map((line, i) => (
                <text key={line} x="16" y={56 + i * 23} fill="#cbd5e1" fontSize="11">
                  {line}
                </text>
              ))}

              {/* Turso */}
              <g transform="translate(0, 218)">
                <rect width="192" height="162" rx="12" fill="#121821" stroke="#3ea6ff" strokeOpacity="0.5" />
                <text x="16" y="28" fill="#3ea6ff" fontSize="13" fontWeight="700">
                  Turso libSQL Durable DB
                </text>
                {[
                  'funding_snapshot (720h)',
                  'quote_snapshot',
                  'paper_position + funding',
                  'decision_log (CSV/JSONL)',
                  'matrix_snapshot fallback',
                ].map((line, i) => (
                  <text key={line} x="16" y={54 + i * 21} fill="#9aa7b6" fontSize="10.5">
                    {line}
                  </text>
                ))}
              </g>
            </g>

            {/* Arrows Col 3 -> Col 4 */}
            <g opacity={s3}>
              {[108, 150, 192].map((y, idx) => (
                <g key={y}>
                  <line x1="710" y1={y} x2="748" y2={y} stroke="#34d399" strokeWidth="2" />
                  <circle cx={710 + ((p3 + idx * 0.3) % 1) * 38} cy={y} r="3.5" fill="#34d399" />
                </g>
              ))}
              {/* Failover dashed line from Turso */}
              <path d="M 710 340 L 748 340" stroke="#fbbf24" strokeWidth="1.5" strokeDasharray="4 3" />
            </g>

            {/* COL 4: Concurrent Web Traffic */}
            <g transform="translate(748, 46)" opacity={0.25 + s3 * 0.75} fontFamily="Inter, system-ui, sans-serif">
              <rect
                width="180"
                height="380"
                rx="12"
                fill="#121821"
                stroke={timeSec >= 11 ? '#34d399' : '#1f2733'}
                strokeOpacity={timeSec >= 11 ? 0.85 : 1}
              />
              <text x="16" y="28" fill="#e8edf3" fontSize="13" fontWeight="700">
                1,000+ Live Users
              </text>
              <text x="16" y="46" fill="#34d399" fontSize="11" fontWeight="600">
                0 blocking upstream calls
              </text>

              {[
                { route: 'GET /api/matrix', note: 'Redis HIT · <10ms' },
                { route: 'GET /api/assets/SOL', note: 'Tier-2 zero fetch' },
                { route: 'GET /api/ledger', note: 'Live 500-call proof' },
                { route: 'GET /docs', note: 'Static prerendered' },
              ].map((r, i) => (
                <g key={r.route} transform={`translate(14, ${68 + i * 58})`}>
                  <rect width="152" height="46" rx="8" fill="#0b0f14" stroke="#1f2733" />
                  <text x="10" y="20" fill="#e8edf3" fontSize="10.5" fontWeight="700">
                    {r.route}
                  </text>
                  <text x="10" y="36" fill="#34d399" fontSize="10">
                    {r.note}
                  </text>
                </g>
              ))}

              {/* Stale Fallback Resilience Box */}
              <g transform="translate(14, 304)">
                <rect width="152" height="62" rx="8" fill="#241d0c" stroke="#fbbf24" strokeOpacity="0.6" />
                <text x="10" y="22" fill="#fcd679" fontSize="10.5" fontWeight="700">
                  Turso Stale Fallback
                </text>
                <text x="10" y="38" fill="#9aa7b6" fontSize="9.5">
                  HTTP 200 even if Redis
                </text>
                <text x="10" y="52" fill="#9aa7b6" fontSize="9.5">
                  expires (amber banner)
                </text>
              </g>
            </g>
          </svg>
        );
      }}
    </MotionPlayerFrame>
  );
}
