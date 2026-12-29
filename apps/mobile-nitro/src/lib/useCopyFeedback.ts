import { makeCopyFeedback } from "@t3tools/client-runtime/copy-feedback";
import { useState } from "react";

/** What was just copied, or null once its time is up, and a function to call after each copy. */
export function useCopyFeedback(): readonly [
  copied: string | null,
  showCopied: (copied: string) => void,
] {
  const [copied, setCopied] = useState<string | null>(null);
  const [showCopied] = useState(() => makeCopyFeedback(setCopied));
  return [copied, showCopied];
}
