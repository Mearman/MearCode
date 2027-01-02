import type { EditorView } from "@tiptap/pm/view";

const documents = new WeakMap<EditorView, Document>();

const isWatcher = (value: unknown): value is { stop: () => void; start: () => void } =>
  typeof value === "object" &&
  value !== null &&
  "stop" in value &&
  typeof value.stop === "function" &&
  "start" in value &&
  typeof value.start === "function";

/**
 * Has an editor work in the document it was moved to. ProseMirror's own `updateRoot` leaves it listening to
 * the selection of the document it came from, until it is focused anew.
 */
export function rebindEditor(view: EditorView, document: Document): void {
  const last = documents.get(view);
  documents.set(view, document);
  if (last === undefined || last === document) return;
  view.updateRoot();
  const watcher: unknown = "domObserver" in view ? view.domObserver : undefined;
  if (!isWatcher(watcher)) return;
  watcher.stop();
  watcher.start();
}
