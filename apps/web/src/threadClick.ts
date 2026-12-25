export type ThreadClickAction = "open" | "window" | "toggle" | "range" | "ignore";

export interface ThreadClickModifiers {
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

/** Cmd on macOS, Ctrl elsewhere. */
export const isThreadWindowModifier = (event: ThreadClickModifiers, mac: boolean): boolean =>
  mac ? event.metaKey : event.ctrlKey;

/**
 * What a click or Enter on a sidebar thread row asks for. Ctrl+click on macOS is the context
 * menu, so it does nothing here.
 */
export function resolveThreadClick(
  event: ThreadClickModifiers,
  mac: boolean,
  hasSelection: boolean,
): ThreadClickAction {
  if (mac && event.ctrlKey && !event.metaKey) return "ignore";
  if (event.altKey) return "toggle";
  if (isThreadWindowModifier(event, mac)) return hasSelection ? "toggle" : "window";
  return event.shiftKey ? "range" : "open";
}
