import { useRef, useState } from "react";

export const COPY_FEEDBACK_MS = 1200;

/** The text that was just copied, for a moment that starts again with each copy. */
export function useCopyFeedback(): readonly [
  copiedText: string | null,
  showCopied: (text: string) => void,
] {
  const [copiedText, setCopiedText] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showCopied = (text: string) => {
    if (timer.current !== null) clearTimeout(timer.current);
    setCopiedText(text);
    timer.current = setTimeout(() => setCopiedText(null), COPY_FEEDBACK_MS);
  };
  return [copiedText, showCopied];
}
