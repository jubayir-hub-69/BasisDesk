import { useId } from 'react';
import type { VerdictLabel } from '@/lib/types';

export type VerdictTone = 'viable' | 'friction' | 'squeeze' | 'neutral';

const TONE_BY_LABEL: Record<VerdictLabel, VerdictTone> = {
  'VIABLE CARRY': 'viable',
  'HIGH FRICTION': 'friction',
  'SQUEEZE DANGER': 'squeeze',
  'NO CARRY': 'neutral',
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
  /** Append the "BasisDesk computed" tag in the tooltip (default: true). */
  showComputedTag?: boolean;
  className?: string;
}

/**
 * Institutional verdict pill. Verdicts are always computed by BasisDesk — never by CoinGecko.
 */
export function VerdictBadge({
  label,
  ruleFired,
  showRule = false,
  showComputedTag = true,
  className = '',
}: VerdictBadgeProps) {
  const tone = TONE_BY_LABEL[label];
  const hasTip = Boolean(ruleFired) || showComputedTag;
  const tipId = useId();

  return (
    <div className={`inline-flex min-w-0 max-w-full flex-col items-start gap-1.5 ${className}`}>
      <span
        className={`bd-pill bd-tip tone-${tone}`}
        tabIndex={hasTip ? 0 : undefined}
        aria-describedby={hasTip ? tipId : undefined}
        data-verdict={label}
      >
        <span className="bd-dot" aria-hidden="true" />
        {label}
        {hasTip ? (
          <span id={tipId} role="tooltip" className="bd-tip-body">
            {ruleFired ? (
              <span className="block font-mono tabular-nums text-[11.5px] leading-snug text-ink">
                {ruleFired}
              </span>
            ) : null}
            {showComputedTag ? (
              <span className="mt-1.5 block text-[10.5px] font-medium uppercase tracking-[0.08em] text-ink-3">
                BasisDesk computed · not CoinGecko
              </span>
            ) : null}
          </span>
        ) : null}
      </span>
      {showRule && ruleFired ? (
        <span className="max-w-[26ch] font-mono tabular-nums text-[11.5px] leading-snug text-ink-3">
          {ruleFired}
        </span>
      ) : null}
    </div>
  );
}
