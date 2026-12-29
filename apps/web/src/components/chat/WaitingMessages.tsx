import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { CommandOutboxEntry, OutboxKeeping } from "@t3tools/client-runtime/platform";
import { outboxFailureText, waitingChangeText } from "@t3tools/client-runtime/state/outbox-notices";
import { modesToSetBack } from "@t3tools/client-runtime/state/stored-messages";
import type { CommandId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { composerFileLinksToPlainText } from "@t3tools/shared/composerInlineTokens";
import { trimMessageText } from "@t3tools/shared/model";
import { useGT, useMessages } from "gt-react";

import { composerDraftHasUserContent, useComposerDraftStore } from "../../composerDraftStore";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { hydrateQueuedEditContext } from "./queuedMessageEdit";

const plainText = (text: string) =>
  trimMessageText(
    composerFileLinksToPlainText(
      replaceComposerContextReferences(text, (reference) => reference.label),
    ),
  );

/** Puts a message that was taken back into the empty composer of its thread. */
function restoreToComposer(entry: CommandOutboxEntry) {
  const { action, threadId } = entry;
  if (!("text" in action)) return;
  const target = scopeThreadRef(entry.environmentId, threadId);
  const hydrated = hydrateQueuedEditContext({
    threadId,
    sentText: action.text,
    context: action.context,
  });
  const store = useComposerDraftStore.getState();
  store.setPrompt(target, hydrated.text);
  store.setThreadContexts(target, hydrated.threadContexts);
  store.setEnvironmentContexts(target, hydrated.environmentContexts);
  store.setTerminalContexts(target, hydrated.terminalContexts);
  store.setReviewComments(target, hydrated.reviewComments);
  store.setPreviewAnnotations(target, hydrated.previewAnnotations);
  if (hydrated.reply) store.setReplyTo(target, hydrated.reply);
}

/**
 * The thread's messages that are still on this device: ones that wait for the link or for an answer
 * from the server, and ones that the server refused or that the person has to decide about.
 */
export function WaitingMessages({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const target = scopeThreadRef(environmentId, threadId);
  const entries = useAtomValue(threadEnvironment.waitingMessagesAtom(target));
  const composerIsEmpty = useComposerDraftStore(
    (state) => !composerDraftHasUserContent(state.getComposerDraft(target)),
  );
  const keeping = useAtomValue(threadEnvironment.outboxKeepingAtom);
  const sendAnyway = useAtomCommand(threadEnvironment.sendAnyway);
  const sendTheRest = useAtomCommand(threadEnvironment.sendTheRest);
  const takeBack = useAtomCommand(threadEnvironment.takeBack);
  const setRuntimeMode = useAtomCommand(threadEnvironment.setRuntimeMode);
  const setInteractionMode = useAtomCommand(threadEnvironment.setInteractionMode);
  const thread = useAtomValue(environmentThreadShells.threadShellAtom(target));
  const setBack = async (entry: CommandOutboxEntry) => {
    const { runtimeMode, interactionMode } = modesToSetBack(entry, thread) ?? {};
    if (runtimeMode !== undefined) {
      await setRuntimeMode({ environmentId, input: { threadId, runtimeMode } });
    }
    if (interactionMode !== undefined) {
      await setInteractionMode({ environmentId, input: { threadId, interactionMode } });
    }
  };
  const restore = async (commandId: CommandId) => {
    const result = await takeBack(commandId);
    if (result._tag === "Success" && result.value !== undefined) restoreToComposer(result.value);
  };
  return (
    <WaitingMessageList
      entries={entries}
      keeping={keeping}
      canRestore={composerIsEmpty}
      canSetBack={(entry) => modesToSetBack(entry, thread) !== undefined}
      onSetBack={(entry) => void setBack(entry)}
      onSendAnyway={(commandId) => void sendAnyway(commandId)}
      onSendTheRest={(commandId) => void sendTheRest(commandId)}
      onRestore={(commandId) => void restore(commandId)}
    />
  );
}

export function WaitingMessageList({
  entries,
  keeping,
  canRestore,
  canSetBack,
  onSetBack,
  onSendAnyway,
  onSendTheRest,
  onRestore,
}: {
  readonly entries: ReadonlyArray<CommandOutboxEntry>;
  readonly keeping: OutboxKeeping;
  /** Only into an empty composer: the text would replace what is there. */
  readonly canRestore: boolean;
  readonly canSetBack: (entry: CommandOutboxEntry) => boolean;
  readonly onSetBack: (entry: CommandOutboxEntry) => void;
  readonly onSendAnyway: (commandId: CommandId) => void;
  readonly onSendTheRest: (commandId: CommandId) => void;
  readonly onRestore: (commandId: CommandId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  if (entries.length === 0) return null;
  return (
    <ol className="flex flex-col items-end gap-3" aria-label={gt`Messages waiting on this device`}>
      {entries.map((entry, index) => {
        const { action, commandId, failure } = entry;
        const failed = entry.state === "failed" && failure !== undefined;
        const status = failed
          ? m(outboxFailureText(failure))
          : entry.state === "attempted"
            ? gt`Checking whether it arrived`
            : keeping === "kept"
              ? gt`Waiting on this device`
              : waitingChangeText(keeping, m).detail;
        return (
          <li key={commandId} className="flex w-full flex-col items-end gap-1">
            <p className="max-w-[80%] rounded-2xl border border-dashed px-3 py-2 text-sm break-words whitespace-pre-wrap">
              {"text" in action ? plainText(action.text) : "/compact"}
            </p>
            <p className="text-muted-foreground text-xs" role={failed ? "alert" : "status"}>
              {status}
            </p>
            {failure?.modesBefore === undefined ? null : (
              <p className="text-muted-foreground text-xs">
                {gt`The environment had already changed the thread’s mode for it.`}
              </p>
            )}
            {canSetBack(entry) ? (
              <Button size="xs" variant="outline" onClick={() => onSetBack(entry)}>
                {gt`Set the mode back`}
              </Button>
            ) : null}
            {entry.state === "attempted" ? null : (
              <div className="flex gap-1">
                {failed ? (
                  <Button size="xs" variant="outline" onClick={() => onSendAnyway(commandId)}>
                    {gt`Send anyway`}
                  </Button>
                ) : null}
                {failed && entry.letsPass !== true && index < entries.length - 1 ? (
                  <Button size="xs" variant="ghost" onClick={() => onSendTheRest(commandId)}>
                    {gt`Send the ones after it`}
                  </Button>
                ) : null}
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={!canRestore}
                  onClick={() => onRestore(commandId)}
                >
                  {gt`Put back in the composer`}
                </Button>
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
