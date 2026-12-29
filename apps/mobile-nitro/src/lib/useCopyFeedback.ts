import { makeCopyFeedback } from "@t3tools/client-runtime/copy-feedback";
import { useState } from "react";

/** What was just copied, for a moment, and the call that says so. */
export function useCopyFeedback(): readonly [
  copied: string | null,
  showCopied: (copied: string) => void,
] {
  const [copied, setCopied] = useState<string | null>(null);
  const [showCopied] = useState(() => makeCopyFeedback(setCopied));
  return [copied, showCopied];
}
