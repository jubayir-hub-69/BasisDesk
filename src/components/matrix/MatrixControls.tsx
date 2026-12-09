'use client';

import { useId, useState } from 'react';
import {
  STANDARD_LEVERAGES,
  STANDARD_SIZES_USD,
  type AssetSymbol,
  type LeverageTier,
  type StandardSizeUsd,
} from '@/lib/types';
import { computeCapitalRequiredUsd } from '@/lib/math';
import { formatLeverage, formatSizeLabel, formatUsd } from '@/components/shell';

export type HorizonDays = 7 | 14 | 30 | 90;

export const HORIZON_OPTIONS: readonly HorizonDays[] = [7, 14, 30, 90] as const;
export const HURDLE_RATE_OPTIONS: readonly number[] = [0, 4, 6, 8] as const;

export interface MatrixControlsProps {
  featuredSymbol: AssetSymbol;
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
  hurdleRatePct?: number;
  onHurdleRateChange?: (next: number) => void;
  walletConnected?: boolean;
  walletUsdcBalance?: number | null;
  suggestedWalletTier?: StandardSizeUsd | null;
  onPrefillFromWallet?: () => void;
}

/**
 * Step `1 · Set up your trade` card matching `basisdesk-carry-matrix-reference.html`.
 * Changing horizon or fixed cost recalculates all figures live via `@/lib/math`.
 */
export function MatrixControls({
  featuredSymbol,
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
  hurdleRatePct = 4,
  onHurdleRateChange,
  walletConnected = false,
  walletUsdcBalance = null,
  suggestedWalletTier = null,
  onPrefillFromWallet,
}: MatrixControlsProps) {
  const fixedInputId = useId();
  const [showAdvanced, setShowAdvanced] = useState(false);

  const capitalRequiredUsd = computeCapitalRequiredUsd(sizeUsd, leverage);
  const marginRequiredUsd = sizeUsd / leverage;

  return (
    <section aria-label="Set up your trade" className="bd-wrap mt-8">
      <div className="bd-card p-5 sm:p-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="m-0 text-[20px] font-bold text-ink">1 · Set up your trade</h2>
          <span className="bd-lbl bd-num">
            Capital needed:{' '}
            <strong className="font-bold text-ink">
              {formatUsd(capitalRequiredUsd, { digits: 0 })}
            </strong>{' '}
            ({formatSizeLabel(sizeUsd)} in {featuredSymbol} +{' '}
            {formatUsd(marginRequiredUsd, { digits: 0 })} margin)
          </span>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-[1fr_1fr_1.3fr]">
          {/* How much to invest */}
          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="bd-lbl">How much to invest</div>
              {walletConnected && suggestedWalletTier !== null && onPrefillFromWallet ? (
                <button
                  type="button"
                  onClick={onPrefillFromWallet}
                  className="cursor-pointer text-[13px] font-medium text-accent hover:underline"
                  title={
                    walletUsdcBalance !== null
                      ? `Prefill from connected wallet (${formatUsd(walletUsdcBalance)} USDC)`
                      : `Prefill ${formatSizeLabel(suggestedWalletTier)} from wallet`
                  }
                >
                  Use wallet ({formatSizeLabel(suggestedWalletTier)})
                </button>
              ) : null}
            </div>
            <div className="bd-seg" role="group" aria-label="How much to invest">
              {STANDARD_SIZES_USD.map((size) => (
                <button
                  key={size}
                  type="button"
                  aria-pressed={sizeUsd === size}
                  onClick={() => onSizeChange(size)}
                >
                  {formatSizeLabel(size)}
                </button>
              ))}
            </div>
          </div>

          {/* Leverage on the short */}
          <div>
            <div className="bd-lbl mb-2">Leverage on the short</div>
            <div className="bd-seg" role="group" aria-label="Leverage on the short">
              {STANDARD_LEVERAGES.map((tier) => (
                <button
                  key={tier}
                  type="button"
                  aria-pressed={leverage === tier}
                  onClick={() => onLeverageChange(tier)}
                >
                  {formatLeverage(tier)}
                </button>
              ))}
            </div>
          </div>

          {/* How long to hold */}
          <div>
            <div className="bd-lbl mb-2">How long to hold</div>
            <div
              className="bd-seg !grid !grid-cols-4 sm:!flex"
              role="group"
              aria-label="How long to hold"
            >
              {HORIZON_OPTIONS.map((days) => (
                <button
                  key={days}
                  type="button"
                  aria-pressed={horizonDays === days}
                  onClick={() => onHorizonChange(days)}
                  className="!min-w-0 !px-1.5 sm:!px-3"
                >
                  <span className="sm:hidden">{days}d</span>
                  <span className="hidden sm:inline">{days} days</span>
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="mt-2">
          <button
            type="button"
            onClick={() => setShowAdvanced((open) => !open)}
            aria-expanded={showAdvanced}
            className="inline-flex min-h-[44px] cursor-pointer items-center text-[14px] font-medium text-accent hover:underline"
          >
            {showAdvanced
              ? 'Hide advanced controls'
              : `Advanced: ${hurdleRatePct > 0 ? `${hurdleRatePct.toFixed(1)}% USDC hurdle` : 'no hurdle'}${fixedCostUsd > 0 ? ` · ${formatUsd(fixedCostUsd)} fixed cost` : ' · fixed / bridge cost'}`}
          </button>

          {showAdvanced ? (
            <div className="mt-2 flex flex-wrap items-end gap-5 border-t border-line pt-4">
              {onHurdleRateChange ? (
                <div className="flex flex-col gap-1.5">
                  <div className="bd-lbl">Minimum annualized RoC hurdle (USDC benchmark)</div>
                  <div className="bd-seg" role="group" aria-label="Risk-free USDC hurdle rate">
                    {HURDLE_RATE_OPTIONS.map((rate) => (
                      <button
                        key={rate}
                        type="button"
                        aria-pressed={hurdleRatePct === rate}
                        onClick={() => onHurdleRateChange(rate)}
                      >
                        {rate === 0 ? 'Off (0%)' : `${rate}%`}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="flex flex-col gap-1.5">
                <label htmlFor={fixedInputId} className="bd-lbl">
                  Fixed or bridge cost (USD, one-off)
                </label>
                <div className="relative flex items-center">
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute left-3 text-[15px] text-ink-2"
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
                    className="bd-input w-[160px] pl-7 pr-3"
                  />
                </div>
              </div>

              {fixedCostUsd > 0 || fixedCostInput !== '0' ? (
                <button
                  type="button"
                  className="bd-btn px-4 text-[14px]"
                  onClick={() => onFixedCostChange('0')}
                >
                  Reset to $0
                </button>
              ) : null}

              {!fixedCostValid ? (
                <p className="m-0 text-[13px] text-warn">
                  Enter zero or a positive dollar amount.
                </p>
              ) : (
                <p className="bd-lbl m-0 max-w-[46ch]">
                  Trades below the USDC hurdle or that fail to break even inside your {horizonDays}-day
                  hold horizon are gated out of VIABLE CARRY.
                </p>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
