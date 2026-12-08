import { useId } from 'react';
import type { VerdictLabel } from '@/lib/types';

export type VerdictTone = 'viable' | 'friction' | 'squeeze' | 'neutral';

const TONE_BY_LABEL: Record<VerdictLabel, VerdictTone> = {
  'VIABLE CARRY': 'viable',
  'CAUTION · FLIPPING': 'friction',
  'LOW LIQUIDITY': 'friction',
  'HIGH FRICTION': 'friction',
  'SQUEEZE DANGER': 'squeeze',
  'SPOT RISK GATE': 'squeeze',
  'NO CARRY': 'neutral',
};

const DISPLAY_LABEL: Record<VerdictLabel, string> = {
  'VIABLE CARRY': 'VIABLE CARRY',
  'CAUTION · FLIPPING': 'CAUTION · FLIPPING',
  'LOW LIQUIDITY': 'LOW LIQUIDITY',
  'HIGH FRICTION': 'HIGH FRICTION',
  'SQUEEZE DANGER': 'SQUEEZE DANGER',
  'SPOT RISK GATE': 'SPOT RISK GATE',
  'NO CARRY': 'NO CARRY',
};

export function verdictTone(label: VerdictLabel): VerdictTone {
  return TONE_BY_LABEL[label];
}

/** CSS class that sets `--tone`, `--tone-soft`, `--tone-ring` for a verdict. */
export function verdictToneClass(label: VerdictLabel): string {
  return `tone-${TONE_BY_LABEL[label]}`;
}

export interface VerdictBadgeProps {
  label: VerdictLabel;
  /** Exact rule that fired — shown in the hover/focus tooltip and, optionally, inline. */
  ruleFired?: string;
  /** Render `ruleFired` as a concise caption right under the badge. */
  showRule?: boolean;
  /** Append the "Computed by BasisDesk · not CoinGecko" tag in the tooltip (default: true). */
  showComputedTag?: boolean;
  /** Also show a concise "Computed by BasisDesk · not CoinGecko" caption inline when `showRule` is enabled (default: true). */
  showComputedInline?: boolean;
  className?: string;
}

/**
 * Calm pill badge for BasisDesk carry verdicts.
 * Palette: VIABLE CARRY (#0f2a22 / #34d399), HIGH FRICTION & SQUEEZE DANGER (#241d0c / #fbbf24),
 * NO CARRY (#0b0f14 / #9aa7b6 with #1f2733 border).
 */
export function VerdictBadge({
  label,
  ruleFired,
  showRule = false,
  showComputedTag = true,
  showComputedInline = true,
  className = '',
}: VerdictBadgeProps) {
  const tone = TONE_BY_LABEL[label];
  const hasTip = Boolean(ruleFired) || showComputedTag;
  const tipId = useId();

  return (
    <div className={`inline-flex min-w-0 max-w-full flex-col items-start gap-1 ${className}`}>
      <span
        className={`bd-pill bd-tip tone-${tone} !text-[12px] tracking-[0.03em]`}
        tabIndex={hasTip ? 0 : undefined}
        aria-describedby={hasTip ? tipId : undefined}
        data-verdict={label}
      >
        {DISPLAY_LABEL[label]}
        {hasTip ? (
          <span id={tipId} role="tooltip" className="bd-tip-body">
            {ruleFired ? (
              <span className="bd-num block text-[13px] leading-snug text-[#e8edf3]">
                {ruleFired}
              </span>
            ) : null}
            {showComputedTag ? (
              <span className="mt-1.5 block text-[12px] font-medium text-[#9aa7b6]">
                Computed by BasisDesk · not CoinGecko
              </span>
            ) : null}
          </span>
        ) : null}
      </span>
      {showRule && ruleFired ? (
        <span className="bd-num max-w-[38ch] text-[13px] leading-snug text-[#9aa7b6]">
          {ruleFired}
          {showComputedTag && showComputedInline ? (
            <span className="mt-0.5 block text-[11px] font-medium text-[#9aa7b6]/80">
              Computed by BasisDesk · not CoinGecko
            </span>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}
