import { useState, useEffect, useRef } from 'react';

function isShallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) {
    return false;
  }
  const keysA = Object.keys(a as Record<string, unknown>);
  const keysB = Object.keys(b as Record<string, unknown>);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (
      !Object.prototype.hasOwnProperty.call(b, key) ||
      !Object.is((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Debounces rapid state changes (search keystrokes, multi-dropdown filter adjustments)
 * so list/analytics queries fire once after user activity settles (default 350ms).
 */
export function useDebouncedValue<T>(value: T, delayMs: number = 350): T {
  const [debouncedValue, setDebouncedValue] = useState<T>(value);
  const latestCommittedRef = useRef<T>(value);

  useEffect(() => {
    if (isShallowEqual(latestCommittedRef.current, value)) {
      return;
    }
    const timer = setTimeout(() => {
      latestCommittedRef.current = value;
      setDebouncedValue(value);
    }, delayMs);

    return () => {
      clearTimeout(timer);
    };
  }, [value, delayMs]);

  return debouncedValue;
}
