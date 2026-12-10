'use client';

import { ExternalLink, Play, Video } from 'lucide-react';
import Image from 'next/image';
import { useState } from 'react';

const YOUTUBE_VIDEO_ID = '3CzKs8xePzs';
const YOUTUBE_WATCH_URL = `https://youtu.be/${YOUTUBE_VIDEO_ID}`;

export interface DemoChapter {
  timeLabel: string;
  startSec: number;
  title: string;
}

const DEMO_CHAPTERS: readonly DemoChapter[] = [
  { timeLabel: '0:00', startSec: 0, title: 'Intro & APR Trap' },
  { timeLabel: '0:20', startSec: 20, title: '27-Market Scanner' },
  { timeLabel: '0:49', startSec: 49, title: 'Waterfall & 4 Venues' },
  { timeLabel: '1:10', startSec: 70, title: 'Safety & 720h Backtest' },
  { timeLabel: '1:32', startSec: 92, title: 'Tier-1 & Paper Blotter' },
  { timeLabel: '1:50', startSec: 110, title: 'Mainnet Swap & Blinks' },
  { timeLabel: '2:12', startSec: 132, title: '93% Cache & /docs' },
  { timeLabel: '2:32', startSec: 152, title: 'Summary & Live Proof' },
] as const;

/**
 * Responsive 16:9 privacy-enhanced YouTube player with click-to-load facade
 * (zero third-party YouTube JS/cookies before interaction, playsinline on mobile,
 * isolated dark studio framing across Light/Dark/System themes, and 8 chapter jumps).
 */
export function DemoVideoPlayer() {
  const [isPlaying, setIsPlaying] = useState(false);
  const [startSec, setStartSec] = useState(0);
  const [playNonce, setPlayNonce] = useState(0);

  const handlePlayAt = (sec: number) => {
    setStartSec(sec);
    setIsPlaying(true);
    setPlayNonce((n) => n + 1);
  };

  const embedSrc = `https://www.youtube-nocookie.com/embed/${YOUTUBE_VIDEO_ID}?autoplay=1&rel=0&modestbranding=1&playsinline=1&start=${startSec}`;

  return (
    <figure className="overflow-hidden rounded-[14px] border border-line bg-surface">
      {/* Top Broadcast Header */}
      <div className="flex flex-col gap-2.5 border-b border-line bg-surface px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:px-5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <Video size={15} className="shrink-0 text-accent" aria-hidden="true" />
            <span className="text-[13.5px] font-semibold leading-snug text-ink sm:truncate">
              BasisDesk Full Product Walkthrough (2:45 · 1080p 60fps)
            </span>
          </div>
          <p className="mt-0.5 text-[12px] leading-snug text-ink-2">
            Live production walk-through covering 27 Solana perps, Jupiter V2 waterfall, on-chain
            safety gates, real Mainnet swaps, and Solscan verification.
          </p>
        </div>
        <a
          href={YOUTUBE_WATCH_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-[38px] w-fit shrink-0 items-center gap-1.5 rounded-[9px] border border-line-strong bg-canvas px-3 py-1.5 text-[12px] font-semibold text-ink transition-colors hover:border-accent hover:text-accent"
        >
          <span>Watch on YouTube</span>
          <ExternalLink size={12} aria-hidden="true" />
        </a>
      </div>

      {/* 16:9 Responsive Dark Studio Media Stage (consistent across Mobile, Tablet, Desktop & Light/Dark themes) */}
      <div className="bd-dark-stage relative aspect-video w-full overflow-hidden">
        {isPlaying ? (
          <iframe
            key={`${startSec}-${playNonce}`}
            src={embedSrc}
            title="BasisDesk — Institutional Solana Spot-Perp Carry Desk Demo Video"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            referrerPolicy="strict-origin-when-cross-origin"
            allowFullScreen
            className="absolute inset-0 h-full w-full border-0"
          />
        ) : (
          <button
            type="button"
            onClick={() => handlePlayAt(0)}
            aria-label="Play BasisDesk 2 minute 45 second product demo video"
            className="group relative block h-full w-full cursor-pointer text-left focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#3ea6ff]"
          >
            <Image
              src="/brand/demo-video-thumbnail.png"
              alt="BasisDesk — Real Solana Carry Desk demo video preview"
              width={1280}
              height={720}
              unoptimized
              className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.015]"
            />
            <span
              aria-hidden="true"
              className="absolute inset-0 bg-gradient-to-t from-[#080c11]/70 via-[#080c11]/20 to-transparent transition-opacity group-hover:from-[#080c11]/60"
            />
            {/* Centered Play Button */}
            <span
              aria-hidden="true"
              className="absolute inset-0 flex items-center justify-center p-4"
            >
              <span className="flex h-16 w-16 items-center justify-center rounded-full border border-[#d4a373]/75 bg-[#0b0f14]/88 text-[#f7dfc0] shadow-[0_14px_38px_rgba(0,0,0,0.65)] backdrop-blur-sm transition-transform duration-200 group-hover:scale-105 group-hover:border-[#3ea6ff] group-hover:text-white sm:h-20 sm:w-20">
                <Play size={28} className="translate-x-0.5 fill-current sm:h-8 sm:w-8" />
              </span>
            </span>
            {/* Bottom-Right Duration Pill */}
            <span
              aria-hidden="true"
              className="bd-num absolute right-3 bottom-3 rounded-[7px] border border-white/15 bg-[#0b0f14]/90 px-2.5 py-1 text-[11.5px] font-semibold text-[#eef2f6] shadow-md sm:right-4 sm:bottom-4 sm:text-[12px]"
            >
              2:45 · 1080p60
            </span>
          </button>
        )}
      </div>

      {/* Responsive 8-Chapter Quick-Jump Grid */}
      <figcaption className="border-t border-line bg-surface px-4 py-3.5 sm:px-5">
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-2">
            Jump to Chapter
          </span>
          <span className="text-[11.5px] text-ink-2">
            Click any chapter to play directly from that timestamp
          </span>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {DEMO_CHAPTERS.map((chapter) => {
            const active = isPlaying && startSec === chapter.startSec;
            return (
              <button
                key={chapter.timeLabel}
                type="button"
                onClick={() => handlePlayAt(chapter.startSec)}
                className={`flex min-h-[42px] cursor-pointer items-center justify-between gap-2 rounded-[9px] border px-3 py-2 text-left text-[12px] transition-colors ${
                  active
                    ? 'border-accent/70 bg-raised/80 font-semibold text-ink'
                    : 'border-line bg-canvas/70 font-medium text-ink-body hover:border-line-strong hover:bg-canvas hover:text-ink'
                }`}
              >
                <span className="truncate">{chapter.title}</span>
                <span className="bd-num shrink-0 text-[11px] font-semibold text-accent">
                  {chapter.timeLabel}
                </span>
              </button>
            );
          })}
        </div>
      </figcaption>
    </figure>
  );
}
