import { useCallback, useEffect, useRef, useState } from 'react';

/** Copies text to the clipboard and remembers *which* thing was just copied (by key) for a
 * moment, so a button can flip to a check mark without a toast. */
export function useCopyFeedback(durationMs = 1400) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );

  const copy = useCallback(
    async (key: string, text: string) => {
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        return;
      }
      setCopiedKey(key);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopiedKey(null), durationMs);
    },
    [durationMs]
  );

  return { copiedKey, copy };
}
