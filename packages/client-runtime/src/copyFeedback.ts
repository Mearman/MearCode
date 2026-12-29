/** How long a copy button says Copied. */
const COPY_FEEDBACK_MS = 1200;

/**
 * Tells `show` what was just copied, and null once its time is up. Each copy starts that time
 * again, so the end of an earlier one never cuts it short.
 */
export function makeCopyFeedback(show: (copied: string | null) => void): (copied: string) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (copied) => {
    clearTimeout(timer);
    show(copied);
    // oxlint-disable-next-line effecttsgo/global-timers -- Press handlers call this outside an Effect runtime.
    timer = setTimeout(() => show(null), COPY_FEEDBACK_MS);
  };
}
