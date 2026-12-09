'use client';

import { Sparkles } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { WalletCarryScannerPayload } from '@/app/api/solana/wallet-carry/route';
import { formatApr, formatUsd } from '@/components/shell';
import { formatTokenAmount, useBasisWallet } from './index';

export function WalletCarryBanner() {
  const { connected, address } = useBasisWallet();
  const [data, setData] = useState<WalletCarryScannerPayload | null>(null);

  useEffect(() => {
    if (!connected || !address) {
      return;
    }
    const controller = new AbortController();
    fetch(`/api/solana/wallet-carry?wallet=${encodeURIComponent(address)}`, {
      cache: 'no-store',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    })
      .then(async (res) => {
        if (!res.ok) return;
        const body = (await res.json()) as WalletCarryScannerPayload;
        setData(body);
      })
      .catch(() => {
        // Non-fatal: wallet carry banner simply stays hidden if CoinGecko wallet lookup fails
      });

    return () => controller.abort();
  }, [connected, address]);

  if (!connected || !address || !data || data.wallet !== address || data.trackedHoldings.length === 0) {
    return null;
  }

  const topHoldings = data.trackedHoldings.slice(0, 3);
  const holdingsSummary = topHoldings
    .map((h) => `${formatTokenAmount(h.balance, h.symbol)} ${h.symbol} (${formatUsd(h.valueUsd, { digits: 0 })})`)
    .join(' · ');

  const bestImprovement = data.trackedHoldings.reduce<number | null>((best, h) => {
    if (h.breakevenImprovementDays === null) return best;
    return best === null || h.breakevenImprovementDays > best ? h.breakevenImprovementDays : best;
  }, null);

  const anyPositiveLiveFunding = topHoldings.some(
    (h) => h.liveFundingApr !== null && h.liveFundingApr > 0,
  );
  const allNonPositiveLiveFunding =
    topHoldings.length > 0 &&
    topHoldings.every((h) => h.liveFundingApr !== null && h.liveFundingApr <= 0);

  return (
    <section
      aria-label="Wallet spot inventory carry scanner"
      className="rounded-[14px] border border-line-strong bg-surface px-5 py-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-[12px] font-semibold tracking-[0.06em] text-good">
            <Sparkles size={13} aria-hidden="true" />
            WALLET CARRY SCANNER · COINGECKO ON-CHAIN BALANCES
          </div>
          <p className="m-0 mt-1 text-[14px] leading-snug text-ink">
            Your wallet holds <strong className="font-semibold">{holdingsSummary}</strong> —{' '}
            {allNonPositiveLiveFunding ? (
              <>
                hedging existing spot inventory waives buy-leg swap friction,{' '}
                <span className="font-medium text-warn">
                  but live funding is currently negative — wait for positive carry before hedging.
                </span>
              </>
            ) : (
              <>
                hedging existing spot inventory eliminates spot buy friction
                {anyPositiveLiveFunding && bestImprovement !== null && bestImprovement > 0.05
                  ? ` and improves breakeven by up to ${bestImprovement.toFixed(1)} days.`
                  : ' compared to buying spot from USDC.'}
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {topHoldings.map((h) => {
            const isPositive = h.liveFundingApr !== null && h.liveFundingApr > 0;
            return (
              <Link
                key={h.symbol}
                href={`/asset/${h.symbol}`}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[9px] border border-line-strong bg-canvas px-3 text-[12.5px] font-semibold text-ink transition-colors hover:border-accent hover:bg-raised"
              >
                <span>{isPositive ? `Hedge ${h.symbol}` : `Inspect ${h.symbol}`}</span>
                {h.liveFundingApr !== null ? (
                  <span
                    className={`tabular-nums ${
                      isPositive ? 'text-good' : 'text-warn'
                    }`}
                  >
                    {formatApr(h.liveFundingApr, { digits: 1 })}
                  </span>
                ) : null}
              </Link>
            );
          })}
        </div>
      </div>
    </section>
  );
}
