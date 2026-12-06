'use client';

import { RotateCcw, Wallet } from 'lucide-react';
import { useId } from 'react';
import {
  STANDARD_LEVERAGES,
  STANDARD_SIZES_USD,
  type LeverageTier,
  type StandardSizeUsd,
} from '@/lib/types';
import { computeCapitalRequiredUsd } from '@/lib/math';
import { formatLeverage, formatSizeLabel, formatUsd } from '@/components/shell';

export type HorizonDays = 7 | 14 | 30 | 90;

export const HORIZON_OPTIONS: readonly HorizonDays[] = [7, 14, 30, 90] as const;

export interface MatrixControlsProps {
  sizeUsd: StandardSizeUsd;
  onSizeChange: (next: StandardSizeUsd) => void;
  leverage: LeverageTier;
  onLeverageChange: (next: LeverageTier) => void;
  horizonDays: HorizonDays;
  onHorizonChange: (next: HorizonDays) => void;
  fixedCostInput: string;
  fixedCostUsd: number;
  fixedCostValid: boolean;
  onFixedCostChange: (raw: string) => void;
  walletConnected?: boolean;
  walletUsdcBalance?: number | null;
  suggestedWalletTier?: StandardSizeUsd | null;
  onPrefillFromWallet?: () => void;
}

/**
 * Institutional desk parameter bar: Size, Leverage, Horizon, and Fixed/Bridging Cost.
 * Changing horizon or fixed cost recalculates Friction, Breakeven, Net Yield, ROC, and Verdicts
 * immediately on the client via `@/lib/math` with zero extra API requests.
 */
export function MatrixControls({
  sizeUsd,
  onSizeChange,
  leverage,
  onLeverageChange,
  horizonDays,
  onHorizonChange,
  fixedCostInput,
  fixedCostUsd,
  fixedCostValid,
  onFixedCostChange,
  walletConnected = false,
  walletUsdcBalance = null,
  suggestedWalletTier = null,
  onPrefillFromWallet,
}: MatrixControlsProps) {
  const fixedInputId = useId();
  const capitalRequiredUsd = computeCapitalRequiredUsd(sizeUsd, leverage);

  return (
    <section
      aria-label="Carry desk parameters"
      className="bd-card px-4 py-3.5 sm:px-5"
    >
      <div className="flex flex-wrap items-end gap-x-5 gap-y-3.5">
        {/* Size */}
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="bd-eyebrow">Position size (N)</span>
            {walletConnected && suggestedWalletTier !== null && onPrefillFromWallet ? (
              <button
                type="button"
                onClick={onPrefillFromWallet}
                className="inline-flex items-center gap-1 rounded border border-[rgba(56,189,248,0.28)] bg-[rgba(56,189,248,0.08)] px-1.5 py-0.5 font-mono text-[10px] font-medium text-accent transition-colors hover:border-[rgba(56,189,248,0.5)] hover:text-[#e8f7ff]"
                title={
                  walletUsdcBalance !== null
                    ? `Prefill matrix size from connected wallet (${formatUsd(walletUsdcBalance)} USDC → ${formatSizeLabel(suggestedWalletTier)} tier)`
                    : `Prefill ${formatSizeLabel(suggestedWalletTier)} tier from connected wallet`
                }
              >
                <Wallet size={10} aria-hidden="true" />
                <span>Prefill {formatSizeLabel(suggestedWalletTier)}</span>
              </button>
            ) : null}
          </div>
          <div className="bd-seg" role="group" aria-label="Position notional size">
            {STANDARD_SIZES_USD.map((size) => (
              <button
                key={size}
                type="button"
                aria-pressed={sizeUsd === size}
                onClick={() => onSizeChange(size)}
                className="font-mono tabular-nums"
              >
                {formatSizeLabel(size)}
              </button>
            ))}
          </div>
        </div>

        {/* Leverage */}
        <div className="flex flex-col gap-1.5">
          <span className="bd-eyebrow">Short perp leverage (L)</span>
          <div className="bd-seg" role="group" aria-label="Isolated short leverage">
            {STANDARD_LEVERAGES.map((tier) => (
              <button
                key={tier}
                type="button"
                aria-pressed={leverage === tier}
                onClick={() => onLeverageChange(tier)}
                className="font-mono tabular-nums"
              >
                {formatLeverage(tier)}
              </button>
            ))}
          </div>
        </div>

        {/* Horizon */}
        <div className="flex flex-col gap-1.5">
          <span className="bd-eyebrow">Holding horizon (H)</span>
          <div className="bd-seg" role="group" aria-label="Holding horizon in days">
            {HORIZON_OPTIONS.map((days) => (
              <button
                key={days}
                type="button"
                aria-pressed={horizonDays === days}
                onClick={() => onHorizonChange(days)}
                className="font-mono tabular-nums"
              >
                {days}d
              </button>
            ))}
          </div>
        </div>

        {/* Fixed / bridging cost */}
        <div className="flex flex-col gap-1.5">
          <label htmlFor={fixedInputId} className="bd-eyebrow">
            Fixed / bridge cost ($)
          </label>
          <div className="relative flex items-center">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute left-2.5 font-mono text-[12px] text-ink-3"
            >
              $
            </span>
            <input
              id={fixedInputId}
              type="number"
              inputMode="decimal"
              min="0"
              step="1"
              placeholder="0"
              value={fixedCostInput}
              onChange={(event) => onFixedCostChange(event.target.value)}
              aria-invalid={!fixedCostValid}
              aria-label="Optional fixed or bridging cost in USD"
              className="bd-input w-[112px] pl-6 pr-7 font-mono tabular-nums"
            />
            {fixedCostUsd > 0 || fixedCostInput !== '0' ? (
              <button
                type="button"
                onClick={() => onFixedCostChange('0')}
                aria-label="Reset fixed cost to zero"
                title="Reset fixed cost to $0"
                className="absolute right-1.5 inline-flex h-5 w-5 items-center justify-center rounded text-ink-3 transition-colors hover:bg-white/[0.06] hover:text-ink"
              >
                <RotateCcw size={11} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>

        {/* Total capital readout */}
        <div className="ml-auto flex flex-col items-start gap-1 border-l border-line pl-4 sm:items-end">
          <span className="bd-eyebrow">Total capital K = N + N/L</span>
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-[15px] font-semibold tabular-nums text-ink">
              {formatUsd(capitalRequiredUsd, { digits: 0 })}
            </span>
            <span className="font-mono text-[11px] tabular-nums text-ink-3">
              {formatSizeLabel(sizeUsd)} spot + {formatUsd(sizeUsd / leverage, { digits: 0 })} margin
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
