'use client';

import { useCallback, useSyncExternalStore } from 'react';

type Listener = () => void;

interface ClockBucket {
  now: number;
  intervalId: number | null;
  listeners: Set<Listener>;
}

const buckets = new Map<number, ClockBucket>();

function getBucket(intervalMs: number): ClockBucket {
  const key = Math.max(250, Math.floor(intervalMs));
  let bucket = buckets.get(key);
  if (!bucket) {
    bucket = { now: 0, intervalId: null, listeners: new Set() };
    buckets.set(key, bucket);
  }
  return bucket;
}

function getServerSnapshot(): number {
  return 0;
}

/**
 * Hydration-safe live client clock (Unix epoch ms).
 * Returns `0` during SSR and the initial hydration pass so server and client HTML match;
 * after hydration, returns `Date.now()` and updates every `intervalMs` (default 1000ms).
 */
export function useNow(intervalMs = 1000): number {
  const key = Math.max(250, Math.floor(intervalMs));

  const subscribe = useCallback(
    (listener: Listener) => {
      const bucket = getBucket(key);
      if (typeof window !== 'undefined' && bucket.now === 0) {
        bucket.now = Date.now();
      }
      bucket.listeners.add(listener);

      if (bucket.intervalId === null && typeof window !== 'undefined') {
        bucket.intervalId = window.setInterval(() => {
          bucket.now = Date.now();
          bucket.listeners.forEach((fn) => fn());
        }, key);
      }

      return () => {
        bucket.listeners.delete(listener);
        if (bucket.listeners.size === 0 && bucket.intervalId !== null) {
          window.clearInterval(bucket.intervalId);
          bucket.intervalId = null;
        }
      };
    },
    [key],
  );

  const getClientSnapshot = useCallback(() => {
    const bucket = getBucket(key);
    if (bucket.now === 0) {
      bucket.now = Date.now();
    }
    return bucket.now;
  }, [key]);

  return useSyncExternalStore(subscribe, getClientSnapshot, getServerSnapshot);
}
