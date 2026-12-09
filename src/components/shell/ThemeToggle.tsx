'use client';

import { Monitor, Moon, Sun } from 'lucide-react';
import { useCallback, useSyncExternalStore } from 'react';

export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

const STORAGE_KEY = 'color-scheme';
const THEME_CHANGE_EVENT = 'basisdesk:color-scheme-change';

function readStoredPreference(): ThemePreference {
  if (typeof window === 'undefined') return 'system';
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === 'light' || raw === 'dark') return raw;
  } catch {
    // Storage unavailable (e.g. private/blocked mode); fall back to meta tag
    const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
    if (meta?.content === 'light' || meta?.content === 'dark') {
      return meta.content;
    }
  }
  return 'system';
}

function getServerPreference(): ThemePreference {
  return 'system';
}

function subscribePreference(onStoreChange: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === STORAGE_KEY) {
      applyMetaContent(readStoredPreference());
      onStoreChange();
    }
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener(THEME_CHANGE_EVENT, onStoreChange);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(THEME_CHANGE_EVENT, onStoreChange);
  };
}

function readSystemTheme(): ResolvedTheme {
  if (typeof window === 'undefined' || !window.matchMedia) return 'dark';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function getServerSystemTheme(): ResolvedTheme {
  return 'dark';
}

function subscribeSystemTheme(onStoreChange: () => void): () => void {
  if (typeof window === 'undefined' || !window.matchMedia) return () => undefined;
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  mq.addEventListener('change', onStoreChange);
  return () => mq.removeEventListener('change', onStoreChange);
}

function applyMetaContent(pref: ThemePreference): void {
  if (typeof document === 'undefined') return;
  let meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = 'color-scheme';
    document.head.prepend(meta);
  }
  meta.content = pref === 'system' ? 'light dark' : pref;
}

export function applyThemePreference(next: ThemePreference): void {
  if (typeof window === 'undefined') return;
  try {
    if (next === 'system') {
      window.localStorage.removeItem(STORAGE_KEY);
    } else {
      window.localStorage.setItem(STORAGE_KEY, next);
    }
  } catch {
    // Still apply theme to document even if localStorage persistence is blocked
  }
  applyMetaContent(next);
  window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
}

function emptySubscribe(): () => void {
  return () => undefined;
}

export function useThemePreference(): {
  preference: ThemePreference;
  systemTheme: ResolvedTheme;
  resolvedTheme: ResolvedTheme;
  hydrated: boolean;
  setPreference: (next: ThemePreference) => void;
} {
  const hydrated = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );
  const storedPreference = useSyncExternalStore(
    subscribePreference,
    readStoredPreference,
    getServerPreference,
  );
  const liveSystemTheme = useSyncExternalStore(
    subscribeSystemTheme,
    readSystemTheme,
    getServerSystemTheme,
  );
  const setPreference = useCallback((next: ThemePreference) => {
    applyThemePreference(next);
  }, []);

  const preference: ThemePreference = hydrated ? storedPreference : 'system';
  const systemTheme: ResolvedTheme = hydrated ? liveSystemTheme : 'dark';
  const resolvedTheme: ResolvedTheme = preference === 'system' ? systemTheme : preference;
  return { preference, systemTheme, resolvedTheme, hydrated, setPreference };
}

export interface ThemeToggleProps {
  /** `compact`: sleek 3-icon segmented pill for TopNav; `labeled`: explicit labels with current OS hint for /docs sidebar. */
  variant?: 'compact' | 'labeled';
}

const OPTIONS: ReadonlyArray<{
  value: ThemePreference;
  label: string;
  Icon: typeof Monitor;
}> = [
  { value: 'light', label: 'Light', Icon: Sun },
  { value: 'dark', label: 'Dark', Icon: Moon },
  { value: 'system', label: 'System', Icon: Monitor },
];

export function ThemeToggle({ variant = 'compact' }: ThemeToggleProps) {
  const { preference, systemTheme, setPreference } = useThemePreference();

  if (variant === 'labeled') {
    return (
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2 px-1">
          <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-2">
            Appearance
          </span>
          <span className="text-[11px] font-medium text-ink-2">
            {preference === 'system' ? `System (${systemTheme})` : preference === 'dark' ? 'Dark' : 'Light'}
          </span>
        </div>
        <div
          role="radiogroup"
          aria-label="Color theme"
          className="grid grid-cols-3 gap-1 rounded-[9px] border border-line bg-canvas p-1"
        >
          {OPTIONS.map(({ value, label, Icon }) => {
            const active = preference === value;
            const title =
              value === 'system'
                ? `System theme (currently ${systemTheme})`
                : `${label} theme`;
            return (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={active}
                title={title}
                onClick={() => setPreference(value)}
                className={`inline-flex min-h-[34px] cursor-pointer items-center justify-center gap-1.5 rounded-[6px] px-2 text-[12px] font-semibold transition-colors ${
                  active
                    ? 'bg-raised text-ink shadow-[inset_0_0_0_1px_var(--accent)]'
                    : 'text-ink-2 hover:text-ink'
                }`}
              >
                <Icon size={13} aria-hidden="true" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div
      role="radiogroup"
      aria-label="Color theme"
      className="inline-flex h-[32px] shrink-0 items-center gap-0.5 rounded-[9px] border border-line-strong bg-surface p-0.5 sm:h-[36px]"
    >
      {OPTIONS.map(({ value, label, Icon }) => {
        const active = preference === value;
        const accessibleLabel =
          value === 'system'
            ? `System theme (currently ${systemTheme})`
            : `${label} theme`;
        return (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={accessibleLabel}
            title={accessibleLabel}
            onClick={() => setPreference(value)}
            className={`inline-flex h-[26px] w-[26px] cursor-pointer items-center justify-center rounded-[6px] transition-colors sm:h-[30px] sm:w-[30px] ${
              active
                ? 'bg-raised text-accent shadow-[inset_0_0_0_1px_var(--accent)]'
                : 'text-ink-2 hover:text-ink'
            }`}
          >
            <Icon size={13} aria-hidden="true" className="sm:h-[14px] sm:w-[14px]" />
          </button>
        );
      })}
    </div>
  );
}
