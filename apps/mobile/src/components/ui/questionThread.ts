let read = (): string | null => null;

/** App.tsx gives the key of the thread on screen here, so dialogs need no navigation import. */
export function readShownThreadWith(shownThread: () => string | null): void {
  read = shownThread;
}

/** Notes the thread a question is asked over; the result says whether it is still on screen. */
export function askedOverShownThread(): () => boolean {
  const over = read();
  return () => read() === over;
}
