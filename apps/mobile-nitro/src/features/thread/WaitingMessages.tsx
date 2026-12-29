import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { CommandOutboxEntry } from "@t3tools/client-runtime/platform";
import { outboxFailureText, waitingChangeText } from "@t3tools/client-runtime/state/outbox-notices";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { modesToSetBack } from "@t3tools/client-runtime/state/stored-messages";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { restoreComposerDraft } from "../../state/composerDrafts.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentThreadShells, threadEnvironment } from "../../state/threads.ts";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";

async function putBack(threadRef: ScopedThreadRef, entry: CommandOutboxEntry) {
  const taken = await runAtomCommand(appAtomRegistry, threadEnvironment.takeBack, entry.commandId);
  if (taken._tag !== "Success" || taken.value === undefined) return;
  const { action } = taken.value;
  if (!("text" in action)) return;
  // Ahead of what was typed since.
  restoreComposerDraft(scopedThreadKey(threadRef), action.text, action.context?.records ?? []);
}

async function setBack({ environmentId, threadId }: ScopedThreadRef, entry: CommandOutboxEntry) {
  const thread = appAtomRegistry.get(
    environmentThreadShells.threadShellAtom({ environmentId, threadId }),
  );
  const { runtimeMode, interactionMode } = modesToSetBack(entry, thread) ?? {};
  if (runtimeMode !== undefined) {
    await runAtomCommand(appAtomRegistry, threadEnvironment.setRuntimeMode, {
      environmentId,
      input: { threadId, runtimeMode },
    });
  }
  if (interactionMode !== undefined) {
    await runAtomCommand(appAtomRegistry, threadEnvironment.setInteractionMode, {
      environmentId,
      input: { threadId, interactionMode },
    });
  }
}

/** The thread's messages that are still on this device, as on web. */
export function WaitingMessages({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const theme = useTheme();
  const m = useMessages();
  const entries = useAtomValue(threadEnvironment.waitingMessagesAtom(threadRef));
  const thread = useAtomValue(environmentThreadShells.threadShellAtom(threadRef));
  const keeping = useAtomValue(threadEnvironment.outboxKeepingAtom);
  if (entries.length === 0) return null;
  return (
    <View layout={{ gap: 8 }}>
      {entries.map((entry, index) => {
        const { action, commandId, failure } = entry;
        const failed = entry.state === "failed" && failure !== undefined;
        const status = failed
          ? m(outboxFailureText(failure))
          : entry.state === "attempted"
            ? m(msg("Checking whether it arrived"))
            : keeping === "kept"
              ? m(msg("Waiting on this device"))
              : waitingChangeText(keeping, m).detail;
        const run = (command: typeof threadEnvironment.sendAnyway) =>
          void runAtomCommand(appAtomRegistry, command, commandId);
        return (
          <View
            key={commandId}
            layout={{ gap: 8, padding: 12, borderWidth: 1 }}
            style={{ background: theme.screen, borderColor: theme.border, cornerRadius: 16 }}
          >
            <Text fontSize={14} color={theme.foreground} numberOfLines={3}>
              {"text" in action
                ? replaceComposerContextReferences(action.text, (reference) => reference.label)
                : "/compact"}
            </Text>
            <Text fontSize={12} color={theme.muted} numberOfLines={0}>
              {status}
            </Text>
            {failure?.modesBefore === undefined ? null : (
              <Text fontSize={12} color={theme.muted} numberOfLines={0}>
                {m(msg("The environment had already changed the thread’s mode for it."))}
              </Text>
            )}
            {modesToSetBack(entry, thread) === undefined ? null : (
              <Button
                label={m(msg("Set the mode back"))}
                compact
                onPress={() => void setBack(threadRef, entry)}
              />
            )}
            {entry.state === "attempted" ? null : (
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {failed ? (
                  <Button
                    label={m(msg("Send anyway"))}
                    compact
                    onPress={() => run(threadEnvironment.sendAnyway)}
                  />
                ) : null}
                {failed && entry.letsPass !== true && index < entries.length - 1 ? (
                  <Button
                    label={m(msg("Send the ones after it"))}
                    compact
                    onPress={() => run(threadEnvironment.sendTheRest)}
                  />
                ) : null}
                <Button
                  label={m(msg("Put back in the composer"))}
                  compact
                  onPress={() => void putBack(threadRef, entry)}
                />
              </View>
            )}
          </View>
        );
      })}
    </View>
  );
}
