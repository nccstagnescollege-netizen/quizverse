import { useEffect, useRef } from 'react';

/**
 * Adds random jitter (default ±20%) to a polling interval in milliseconds
 * so concurrent clients spread out requests instead of hitting the API together.
 */
export function withJitter(baseMs: number, spreadRatio: number = 0.2): number {
  const factor = 1 - spreadRatio + Math.random() * (spreadRatio * 2);
  return Math.max(500, Math.round(baseMs * factor));
}

/**
 * Runs a polling callback on a jittered schedule, pausing automatically when
 * `document.hidden` is true and refreshing when the tab becomes visible again.
 */
export function useVisibilityPolling(
  callback: (isInitial: boolean) => void | Promise<void>,
  baseIntervalMs: number,
  deps: React.DependencyList = []
) {
  const callbackRef = useRef(callback);
  callbackRef.current = callback;

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const scheduleNext = () => {
      if (!active) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(async () => {
        if (!active) return;
        if (typeof document === 'undefined' || !document.hidden) {
          await callbackRef.current(false);
        }
        scheduleNext();
      }, withJitter(baseIntervalMs));
    };

    const handleVisibilityChange = () => {
      if (!active || typeof document === 'undefined') return;
      if (!document.hidden) {
        callbackRef.current(false);
        scheduleNext();
      } else if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };

    callbackRef.current(true);
    scheduleNext();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      active = false;
      if (timer) clearTimeout(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseIntervalMs, ...deps]);
}
