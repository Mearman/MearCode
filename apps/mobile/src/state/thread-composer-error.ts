import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "./atom-registry";

/** What has to end before the message can be sent, when the refusal says so. */
export type ThreadComposerErrorCause = "background-work" | "unreadable-settings";

interface ThreadComposerError {
  readonly message: string;
  readonly messageId: string | null;
  readonly cause: ThreadComposerErrorCause | null;
}

/** Draining can fail after navigation away; retain errors per thread until dismissed, retried, or delivered. */
export const threadComposerErrorsAtom = Atom.make<Readonly<Record<string, ThreadComposerError>>>(
  {},
).pipe(Atom.keepAlive, Atom.withLabel("mobile:thread-composer-errors"));

export function setThreadComposerError(
  threadKey: string,
  message: string,
  messageId: string | null = null,
  cause: ThreadComposerErrorCause | null = null,
): void {
  appAtomRegistry.set(threadComposerErrorsAtom, {
    ...appAtomRegistry.get(threadComposerErrorsAtom),
    [threadKey]: { message, messageId, cause },
  });
}

export function clearThreadComposerError(threadKey: string, messageId?: string): void {
  const current = appAtomRegistry.get(threadComposerErrorsAtom);
  const error = current[threadKey];
  if (!error || (messageId !== undefined && error.messageId !== messageId)) {
    return;
  }
  const next = { ...current };
  delete next[threadKey];
  appAtomRegistry.set(threadComposerErrorsAtom, next);
}

export function clearThreadComposerErrorsForEnvironment(environmentId: string): void {
  const current = appAtomRegistry.get(threadComposerErrorsAtom);
  const prefix = `${environmentId}:`;
  const keys = Object.keys(current).filter((key) => key.startsWith(prefix));
  if (keys.length === 0) {
    return;
  }
  const next = { ...current };
  for (const key of keys) {
    delete next[key];
  }
  appAtomRegistry.set(threadComposerErrorsAtom, next);
}
