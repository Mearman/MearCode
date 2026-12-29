/**
 * Closes what is presented outside navigation once the app shows another thread than the one it
 * was opened over, or none. `close` closes everything presented that way except menus, which
 * `closeMenus` closes and which report nothing.
 */
export function createPresentedOverThread(native: {
  readonly close: () => void;
  readonly closeMenus: () => void;
}) {
  const open = new Map<symbol, string | null>();
  let shown: string | null = null;
  let readShownThread = (): string | null => null;
  /** Records something that opened; call the result once it is gone. */
  const opened = (): (() => void) => {
    const id = Symbol("presented");
    open.set(id, readShownThread());
    return () => void open.delete(id);
  };
  return {
    opened,
    untilAnswered: <T>(answer: Promise<T>): Promise<T> => answer.finally(opened()),
    /** `read` gives the key of the thread on screen at the time of the call, or null for none. */
    readShownThreadWith(read: () => string | null) {
      readShownThread = read;
    },
    showing(thread: string | null) {
      if (thread !== shown) {
        shown = thread;
        native.closeMenus();
      }
      if (![...open.values()].some((over) => over !== thread)) return;
      // Forgotten at once: closing again could take a sheet of the page being opened.
      open.clear();
      native.close();
    },
  };
}
