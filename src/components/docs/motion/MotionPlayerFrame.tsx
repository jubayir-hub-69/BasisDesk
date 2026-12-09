'use client';

import { Pause, Play, RotateCcw } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';

export interface MotionStepMarker {
  label: string;
  atSec: number;
}

export interface MotionPlayerFrameProps {
  title: string;
  subtitle: string;
  durationSec: number;
  steps: readonly [MotionStepMarker, MotionStepMarker, MotionStepMarker];
  children: (state: {
    /** Current playback time in seconds (`0 .. durationSec`). */
    timeSec: number;
    /** Normalized progress (`0 .. 1`). */
    progress: number;
    /** Active step index (`0 | 1 | 2`). */
    activeStep: number;
    /** True when user prefers reduced motion and has not manually started playback. */
    reducedMotion: boolean;
  }) => ReactNode;
}

export function clamp01(v: number): number {
  if (v <= 0) return 0;
  if (v >= 1) return 1;
  return v;
}

export function easeOutCubic(t: number): number {
  const x = clamp01(t);
  return 1 - (1 - x) * (1 - x) * (1 - x);
}

export function easeInOutCubic(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

/** Normalized 0..1 progress within `[startSec, endSec]`, with easeOutCubic applied. */
export function seg(timeSec: number, startSec: number, endSec: number): number {
  if (endSec <= startSec) return timeSec >= startSec ? 1 : 0;
  return easeOutCubic((timeSec - startSec) / (endSec - startSec));
}

/** Linear 0..1 progress within `[startSec, endSec]`. */
export function segLinear(timeSec: number, startSec: number, endSec: number): number {
  if (endSec <= startSec) return timeSec >= startSec ? 1 : 0;
  return clamp01((timeSec - startSec) / (endSec - startSec));
}

function formatTimecode(sec: number): string {
  const whole = Math.max(0, Math.floor(sec));
  const m = Math.floor(whole / 60);
  const s = whole % 60;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

function subscribeReducedMotion(onStoreChange: () => void): () => void {
  if (typeof window === 'undefined' || !window.matchMedia) {
    return () => undefined;
  }
  const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
  mq.addEventListener('change', onStoreChange);
  return () => mq.removeEventListener('change', onStoreChange);
}

function getReducedMotionSnapshot(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function getReducedMotionServerSnapshot(): boolean {
  return false;
}

/**
 * Deterministic 60fps SVG motion-graphics player with viewport-aware playback,
 * WCAG 2.2.2 Pause/Play/Restart controls (no `aria-pressed` on toggling labels),
 * scrubbable progress bar, clickable step markers, and `prefers-reduced-motion` support.
 */
export function MotionPlayerFrame({
  title,
  subtitle,
  durationSec,
  steps,
  children,
}: MotionPlayerFrameProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sliderId = useId();
  const reducedMotion = useSyncExternalStore(
    subscribeReducedMotion,
    getReducedMotionSnapshot,
    getReducedMotionServerSnapshot,
  );
  const [inView, setInView] = useState(false);
  const [userPaused, setUserPaused] = useState(false);
  const [manualPlayUnderReduced, setManualPlayUnderReduced] = useState(false);
  const [hasScrubbed, setHasScrubbed] = useState(false);
  const [timeSec, setTimeSec] = useState(0);

  const timeRef = useRef(0);

  // Pause animation automatically when scrolled out of viewport
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) {
          setInView(entry.isIntersecting);
        }
      },
      { threshold: 0.15 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const shouldRun =
    inView && !userPaused && (!reducedMotion || manualPlayUnderReduced);

  useEffect(() => {
    if (!shouldRun) return;
    let rafId = 0;
    let lastTs: number | null = null;

    const tick = (now: number) => {
      if (lastTs !== null) {
        const dt = Math.min(0.1, (now - lastTs) / 1000);
        const next = (timeRef.current + dt) % durationSec;
        timeRef.current = next;
        setTimeSec(next);
      }
      lastTs = now;
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [shouldRun, durationSec]);

  const handleTogglePlay = useCallback(() => {
    if (reducedMotion && !manualPlayUnderReduced) {
      setManualPlayUnderReduced(true);
      setHasScrubbed(true);
      setUserPaused(false);
      timeRef.current = 0;
      setTimeSec(0);
      return;
    }
    setUserPaused((prev) => !prev);
  }, [reducedMotion, manualPlayUnderReduced]);

  const handleRestart = useCallback(() => {
    timeRef.current = 0;
    setTimeSec(0);
    setHasScrubbed(true);
    setUserPaused(false);
    if (reducedMotion) {
      setManualPlayUnderReduced(true);
    }
  }, [reducedMotion]);

  const handleJumpTo = useCallback(
    (sec: number) => {
      const clamped = Math.max(0, Math.min(durationSec - 0.05, sec));
      timeRef.current = clamped;
      setTimeSec(clamped);
      setHasScrubbed(true);
    },
    [durationSec],
  );

  // Under prefers-reduced-motion before manual interaction, display the complete final outcome frame
  const displayTimeSec =
    reducedMotion && !manualPlayUnderReduced && !hasScrubbed
      ? Math.max(0, durationSec - 0.6)
      : timeSec;

  const activeStep =
    displayTimeSec >= steps[2].atSec ? 2 : displayTimeSec >= steps[1].atSec ? 1 : 0;
  const progress = clamp01(displayTimeSec / durationSec);
  const isPlaying = shouldRun;

  return (
    <figure
      ref={containerRef}
      className="my-6 overflow-hidden rounded-[14px] border border-[#1f2733] bg-[#0e141d]"
    >
      {/* Top Broadcast Header */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-[#1f2733] bg-[#121821] px-4 py-2.5 sm:flex-nowrap sm:px-5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className={`h-2 w-2 shrink-0 rounded-full ${
                isPlaying ? 'bg-[#34d399]' : 'bg-[#9aa7b6]'
              }`}
            />
            <span className="truncate text-[13px] font-semibold text-[#e8edf3]">
              {title}
            </span>
          </div>
          <p className="mt-0.5 truncate text-[12px] text-[#9aa7b6]">{subtitle}</p>
        </div>
        <span className="shrink-0 rounded-full border border-[#2a3647] bg-[#0b0f14] px-2.5 py-1 text-[11px] font-medium text-[#9aa7b6]">
          Workflow explainer · live market figures on /
        </span>
      </div>

      {/* 16:7.33 Crisp Vector Canvas */}
      <div className="relative w-full bg-[#090d13]">
        <div className="aspect-[960/440] w-full select-none">
          {children({
            timeSec: displayTimeSec,
            progress,
            activeStep,
            reducedMotion: reducedMotion && !manualPlayUnderReduced,
          })}
        </div>
      </div>

      {/* Minimal Institutional Control Bar */}
      <figcaption className="border-t border-[#1f2733] bg-[#121821] px-4 py-3 sm:px-5">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={handleTogglePlay}
            aria-label={isPlaying ? `Pause ${title}` : `Play ${title}`}
            className="inline-flex min-h-[40px] min-w-[84px] cursor-pointer items-center justify-center gap-1.5 rounded-[8px] border border-[#2a3647] bg-[#0b0f14] px-3 text-[12px] font-semibold text-[#e8edf3] transition-colors hover:border-[#3ea6ff] hover:text-white"
          >
            {isPlaying ? (
              <>
                <Pause size={13} aria-hidden="true" />
                <span>Pause</span>
              </>
            ) : (
              <>
                <Play size={13} aria-hidden="true" />
                <span>Play</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleRestart}
            aria-label={`Restart ${title}`}
            className="inline-flex min-h-[40px] cursor-pointer items-center justify-center gap-1.5 rounded-[8px] border border-[#2a3647] bg-[#0b0f14] px-2.5 text-[12px] font-medium text-[#9aa7b6] transition-colors hover:border-[#3ea6ff] hover:text-[#e8edf3]"
          >
            <RotateCcw size={13} aria-hidden="true" />
            <span className="hidden sm:inline">Restart</span>
          </button>

          {/* Scrubbable Timeline */}
          <div className="flex min-w-[140px] flex-1 items-center gap-2.5">
            <label htmlFor={sliderId} className="sr-only">
              Playback timeline for {title}
            </label>
            <input
              id={sliderId}
              type="range"
              min={0}
              max={durationSec}
              step={0.05}
              value={Number(displayTimeSec.toFixed(2))}
              onChange={(e) => handleJumpTo(Number(e.target.value))}
              className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-[#1f2733] accent-[#3ea6ff]"
            />
            <span className="bd-num shrink-0 text-[12px] font-medium text-[#9aa7b6]">
              {formatTimecode(displayTimeSec)} / {formatTimecode(durationSec)}
            </span>
          </div>
        </div>

        {/* Clickable Step Markers */}
        <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-3">
          {steps.map((step, idx) => {
            const isCurrent = activeStep === idx;
            const isPast = activeStep > idx;
            return (
              <button
                key={step.label}
                type="button"
                onClick={() =>
                  handleJumpTo(
                    isPlaying
                      ? step.atSec + 0.05
                      : Math.min(durationSec - 0.35, step.atSec + 2.4),
                  )
                }
                className={`flex min-h-[38px] cursor-pointer items-center justify-between gap-2 rounded-[8px] border px-3 py-1.5 text-left text-[12px] transition-colors ${
                  isCurrent
                    ? 'border-[#3ea6ff]/70 bg-[#1b2a3d]/70 font-semibold text-[#e8edf3]'
                    : isPast
                      ? 'border-[#1f2733] bg-[#0b0f14]/80 font-medium text-[#cbd5e1] hover:border-[#2a3647]'
                      : 'border-[#1f2733] bg-[#0b0f14]/50 font-medium text-[#9aa7b6] hover:border-[#2a3647] hover:text-[#e8edf3]'
                }`}
              >
                <span className="truncate">{step.label}</span>
                <span className="bd-num shrink-0 text-[11px] text-[#9aa7b6]">
                  {formatTimecode(step.atSec)}
                </span>
              </button>
            );
          })}
        </div>
      </figcaption>
    </figure>
  );
}
