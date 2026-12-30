import { useAtomValue } from "@effect/atom-react";
import {
  agentOutputWebLink,
  agentOutputsMcpSettings,
  jumpToAgentOutput,
} from "@t3tools/client-runtime/state/agent-outputs";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { AGENT_OUTPUT_SERVER } from "@t3tools/contracts/agentOutput";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { AppState, Linking, Modal, ScrollView, View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Toast } from "../../components/ui/Toast";
import { agentOutputs } from "../../state/agentOutputs";
import { appAtomRegistry } from "../../state/atom-registry";
import { serverEnvironment } from "../../state/server";

export function AgentOutputNotifications() {
  const [title, setTitle] = useState<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribes to output declarations while the app is open.
  useEffect(
    () =>
      agentOutputs.start((output) => {
        if (AppState.currentState === "active") setTitle(output.title);
      }),
    [],
  );
  if (title === null) return null;
  return (
    <View className="absolute inset-x-4 bottom-16 z-50">
      <Toast message={title} onDismiss={() => setTitle(null)} />
    </View>
  );
}

export function AgentOutputs({
  thread,
  openThread,
}: {
  readonly thread?: ScopedThreadRef;
  readonly openThread?: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const all = useAtomValue(agentOutputs.outputsAtom);
  const states = useAtomValue(agentOutputs.statesAtom);
  const writableEnvironments = useAtomValue(agentOutputs.writableEnvironmentsAtom);
  const outputs =
    thread === undefined
      ? all
      : all.filter(({ ref }) => scopedThreadKey(ref) === scopedThreadKey(thread));
  const unread = outputs.filter(({ key }) => (states[key] ?? "unread") === "unread").length;
  const [error, setError] = useState(false);
  return (
    <>
      <Button
        label={gt`Outputs` + (unread === 0 ? "" : " (" + unread + ")")}
        onPress={() => setOpen(true)}
      />
      <Modal
        visible={open}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setOpen(false)}
      >
        <ScrollView className="flex-1 bg-background px-4 pt-12">
          <Button label={gt`Close`} onPress={() => setOpen(false)} />
          {thread ? <EnableAgentOutputs environmentId={thread.environmentId} /> : null}
          {error ? <AppText>{gt`Could not save output state`}</AppText> : null}
          {outputs.length === 0 ? <AppText>{gt`No outputs yet.`}</AppText> : null}
          {outputs.map((output) => (
            <View key={output.key} className="gap-2 border-b border-border py-3">
              <AppText>{output.title}</AppText>
              <AppText>{output.summary}</AppText>
              {output.links?.map((link) => {
                const href = agentOutputWebLink(link);
                return href === undefined ? (
                  <AppText key={link} selectable>
                    {link}
                  </AppText>
                ) : (
                  <Button key={link} label={link} onPress={() => void Linking.openURL(href)} />
                );
              })}
              <Button
                label={gt`Go to source`}
                onPress={() => {
                  setOpen(false);
                  jumpToAgentOutput(output);
                  openThread?.(output.ref);
                }}
              />
              {states[output.key] !== "done" ? (
                <Button
                  disabled={!writableEnvironments.has(output.ref.environmentId)}
                  label={states[output.key] === "read" ? gt`Mark unread` : gt`Mark read`}
                  onPress={() => {
                    void agentOutputs
                      .setState(output, states[output.key] === "read" ? "unread" : "read")
                      .catch(() => setError(true));
                  }}
                />
              ) : null}
              <Button
                disabled={!writableEnvironments.has(output.ref.environmentId)}
                label={states[output.key] === "done" ? gt`Mark unread` : gt`Mark done`}
                onPress={() => {
                  void agentOutputs
                    .setState(output, states[output.key] === "done" ? "unread" : "done")
                    .catch(() => setError(true));
                }}
              />
            </View>
          ))}
        </ScrollView>
      </Modal>
    </>
  );
}

export function EnableAgentOutputs({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const writable = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  if (
    !config ||
    config.environment.capabilities.agentOutputs ||
    config.settings.mcpServers[AGENT_OUTPUT_SERVER]?.enabled
  )
    return null;
  return (
    <View className="gap-2 py-2">
      <AppText>{gt`Install the MearCode CLI on this server before enabling output declarations.`}</AppText>
      <Button
        disabled={!writable}
        label={gt`Enable output declarations`}
        onPress={() =>
          void runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
            environmentId,
            input: { patch: agentOutputsMcpSettings },
          })
        }
      />
    </View>
  );
}
