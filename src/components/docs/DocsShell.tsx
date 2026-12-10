'use client';

import { ChevronDown, ExternalLink } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ThemeToggle } from '@/components/shell/ThemeToggle';

export interface DocsNavSection {
  id: string;
  number: string;
  title: string;
  shortTitle: string;
}

export const DOCS_SECTIONS: readonly DocsNavSection[] = [
  { id: 'demo-video', number: '00', title: 'Demo Video Walkthrough (2:45)', shortTitle: 'Demo Video (2:45)' },
  { id: 'overview', number: '01', title: 'Starter Overview', shortTitle: 'Overview & Benefits' },
  { id: 'carry-matrix', number: '02', title: 'Carry Matrix & 27-Market Scanner', shortTitle: '27-Market Scanner' },
  { id: 'methodology', number: '03', title: 'Exact Formulas & Cost Waterfall', shortTitle: 'Formulas & Waterfall' },
  { id: 'verdicts-safety', number: '04', title: 'Verdicts & Spot Safety Gate', shortTitle: 'Verdicts & Safety' },
  { id: 'backtest-blotter', number: '05', title: 'Backtest, Blotter & Decision Log', shortTitle: 'Backtest & Blotter' },
  { id: 'solana', number: '06', title: 'Solana Execution, Wallet & Blinks', shortTitle: 'Solana & Blinks' },
  { id: 'architecture-api', number: '07', title: 'CoinGecko Cache & API Reference', shortTitle: 'Architecture & API' },
  { id: 'compliance', number: '08', title: 'Scope Boundaries & Attribution', shortTitle: 'Scope & Attribution' },
] as const;

export interface DocsShellProps {
  children: ReactNode;
}

export function DocsShell({ children }: DocsShellProps) {
  const [activeId, setActiveId] = useState<string>(DOCS_SECTIONS[0]!.id);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const progressRef = useRef<HTMLDivElement | null>(null);

  // Scroll-spy tracking active documentation section via IntersectionObserver
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const elements = DOCS_SECTIONS.map((s) => document.getElementById(s.id)).filter(
      (el): el is HTMLElement => el !== null,
    );
    if (elements.length === 0) return;

    const visible = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            visible.add(entry.target.id);
          } else {
            visible.delete(entry.target.id);
          }
        }
        if (visible.size > 0) {
          const first = DOCS_SECTIONS.find((s) => visible.has(s.id));
          if (first) setActiveId(first.id);
        }
      },
      {
        rootMargin: '-96px 0px -65% 0px',
        threshold: 0,
      },
    );

    for (const el of elements) observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Fallback for browsers without native CSS Scroll-Driven Animations (`animation-timeline: scroll()`)
  useEffect(() => {
    const bar = progressRef.current;
    if (!bar || typeof window === 'undefined') return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return;
    if (typeof CSS !== 'undefined' && CSS.supports?.('animation-timeline', 'scroll()')) {
      return;
    }

    const update = () => {
      const scrollable = document.documentElement.scrollHeight - window.innerHeight;
      const ratio = scrollable > 0 ? Math.min(1, Math.max(0, window.scrollY / scrollable)) : 0;
      bar.style.transform = `scaleX(${ratio})`;
    };
    update();
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update, { passive: true });
    return () => {
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, []);

  const currentSection = DOCS_SECTIONS.find((s) => s.id === activeId) ?? DOCS_SECTIONS[0]!;

  return (
    <>
      {/* 2px Reading Progress Bar (CSS Scroll-Driven Animation + JS transform fallback) */}
      <div
        ref={progressRef}
        aria-hidden="true"
        className="bd-docs-progress pointer-events-none fixed left-0 top-0 z-50 h-[2px] w-full origin-left bg-accent"
      />

      <div className="bd-wrap py-6 sm:py-8">
        {/* Mobile & Tablet Collapsible Jump-to-Section Bar */}
        <div className="mb-6 lg:hidden">
          <div className="rounded-[12px] border border-line bg-surface">
            <button
              type="button"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              aria-expanded={mobileMenuOpen}
              className="flex min-h-[46px] w-full cursor-pointer items-center justify-between gap-3 px-4 py-2.5 text-left"
            >
              <div className="min-w-0">
                <span className="block text-[11px] font-semibold uppercase tracking-[0.07em] text-ink-2">
                  Jump to section
                </span>
                <span className="block truncate text-[14px] font-semibold text-ink">
                  {currentSection.number} · {currentSection.title}
                </span>
              </div>
              <ChevronDown
                size={18}
                aria-hidden="true"
                className={`shrink-0 text-ink-2 transition-transform ${
                  mobileMenuOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {mobileMenuOpen ? (
              <nav
                aria-label="Documentation sections"
                className="border-t border-line p-2"
              >
                <ul className="space-y-1">
                  {DOCS_SECTIONS.map((sec) => {
                    const active = sec.id === activeId;
                    return (
                      <li key={sec.id}>
                        <a
                          href={`#${sec.id}`}
                          onClick={() => {
                            setActiveId(sec.id);
                            setMobileMenuOpen(false);
                          }}
                          className={`flex min-h-[44px] items-center gap-2.5 rounded-[8px] px-3 text-[13px] transition-colors ${
                            active
                              ? 'bg-raised font-semibold text-ink'
                              : 'font-medium text-ink-2 hover:bg-canvas hover:text-ink'
                          }`}
                        >
                          <span className="bd-num text-[11px] font-bold text-accent">
                            {sec.number}
                          </span>
                          <span>{sec.title}</span>
                        </a>
                      </li>
                    );
                  })}
                </ul>
                <div className="mt-2 border-t border-line px-2 pt-3 pb-1">
                  <ThemeToggle variant="labeled" />
                </div>
              </nav>
            ) : null}
          </div>
        </div>

        {/* Two-Column Institutional Docs Grid */}
        <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-[240px_minmax(0,1fr)]">
          {/* Sticky Desktop Left Sidebar */}
          <aside className="hidden lg:sticky lg:top-[96px] lg:block">
            <div className="rounded-[12px] border border-line bg-surface p-4">
              <div className="flex items-center gap-3 border-b border-line pb-3.5">
                <Image
                  src="/brand/basisdesk-logo-192.png"
                  alt="BasisDesk"
                  width={36}
                  height={36}
                  unoptimized
                  className="h-9 w-9 shrink-0 rounded-[9px] object-cover ring-1 ring-[#d4a373]/35"
                />
                <div className="min-w-0">
                  <div className="truncate text-[14px] font-bold text-ink">
                    BasisDesk Docs
                  </div>
                  <div className="truncate text-[11px] font-medium text-ink-2">
                    v2 · Solana Carry Desk
                  </div>
                </div>
              </div>

              <nav aria-label="Documentation contents" className="mt-3">
                <p className="mb-2 px-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-2">
                  On This Page
                </p>
                <ul className="space-y-1">
                  {DOCS_SECTIONS.map((sec) => {
                    const active = sec.id === activeId;
                    return (
                      <li key={sec.id}>
                        <a
                          href={`#${sec.id}`}
                          onClick={() => setActiveId(sec.id)}
                          aria-current={active ? 'location' : undefined}
                          className={`flex min-h-[38px] items-center gap-2.5 rounded-[8px] border-l-2 px-2.5 py-1.5 text-[13px] transition-colors ${
                            active
                              ? 'border-accent bg-raised/80 font-semibold text-ink'
                              : 'border-transparent font-medium text-ink-2 hover:bg-canvas/70 hover:text-ink'
                          }`}
                        >
                          <span className="bd-num text-[11px] font-bold text-accent">
                            {sec.number}
                          </span>
                          <span className="truncate">{sec.shortTitle}</span>
                        </a>
                      </li>
                    );
                  })}
                </ul>
              </nav>

              <div className="mt-4 border-t border-line pt-3.5">
                <ThemeToggle variant="labeled" />
              </div>

              <div className="mt-4 border-t border-line pt-3.5">
                <p className="mb-2 px-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-2">
                  Live App Shortcuts
                </p>
                <div className="space-y-1">
                  {[
                    { href: '/', label: 'Carry Matrix (27 Markets)' },
                    { href: '/asset/PUMP', label: 'PUMP Breakdown' },
                    { href: '/blotter', label: 'Paper Trading & Log' },
                    { href: 'https://youtu.be/3CzKs8xePzs', label: 'Demo Video (YouTube)', external: true },
                    { href: '/api/health', label: 'Live Health JSON', external: true },
                    { href: '/actions.json', label: 'Solana Blinks Manifest', external: true },
                  ].map((item) =>
                    item.external ? (
                      <a
                        key={item.href}
                        href={item.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center justify-between rounded-[7px] px-2.5 py-1.5 text-[12px] font-medium text-ink-2 transition-colors hover:bg-canvas hover:text-accent"
                      >
                        <span className="truncate">{item.label}</span>
                        <ExternalLink size={12} className="shrink-0" aria-hidden="true" />
                      </a>
                    ) : (
                      <Link
                        key={item.href}
                        href={item.href}
                        className="flex items-center justify-between rounded-[7px] px-2.5 py-1.5 text-[12px] font-medium text-ink-2 transition-colors hover:bg-canvas hover:text-accent"
                      >
                        <span className="truncate">{item.label}</span>
                      </Link>
                    ),
                  )}
                </div>
              </div>
            </div>
          </aside>

          {/* Main Centered Institutional Reading Column */}
          <main className="min-w-0 max-w-4xl space-y-12 pb-6 [&_li_code]:break-all [&_p_code]:break-words">{children}</main>
        </div>
      </div>
    </>
  );
}
