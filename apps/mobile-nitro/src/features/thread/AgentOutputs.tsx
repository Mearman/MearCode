import { openUrl } from "../../platform/native.ts";
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  agentOutputWebLink,
  agentOutputsMcpSettings,
  jumpToAgentOutput,
} from "@t3tools/client-runtime/state/agent-outputs";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AGENT_OUTPUT_SERVER } from "@t3tools/contracts/agentOutput";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-i18n";
import { useState } from "react";
import { ScrollView, Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { agentOutputs } from "../../state/agentOutputs.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";

export function AgentOutputs({
  thread,
  openThread,
}: {
  readonly thread?: ScopedThreadRef;
  readonly openThread?: (ref: ScopedThreadRef) => void;
}) {
  const m = useMessages();
  const theme = useTheme();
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
    <View>
      <Button
        compact
        label={
          open
            ? m(msg("Close outputs"))
            : m(msg("Outputs")) + (unread === 0 ? "" : " (" + unread + ")")
        }
        onPress={() => setOpen(!open)}
      />
      {open ? (
        <ScrollView layout={{ maxHeight: 320 }}>
          <View layout={{ gap: 12, padding: 12 }}>
            {thread ? <EnableAgentOutputs environmentId={thread.environmentId} /> : null}
            {error ? (
              <Text color={theme.foreground}>{m(msg("Could not save output state"))}</Text>
            ) : null}
            {outputs.length === 0 ? (
              <Text color={theme.foreground}>{m(msg("No outputs yet."))}</Text>
            ) : null}
            {outputs.map((output) => (
              <View key={output.key} layout={{ gap: 6 }}>
                <Text color={theme.foreground}>{output.title}</Text>
                <Text color={theme.foreground}>{output.summary}</Text>
                {output.links?.map((link) => {
                  const href = agentOutputWebLink(link);
                  return href === undefined ? (
                    <Text key={link} color={theme.foreground}>
                      {link}
                    </Text>
                  ) : (
                    <Button key={link} compact label={link} onPress={() => openUrl(href)} />
                  );
                })}
                <Button
                  compact
                  label={m(msg("Go to source"))}
                  onPress={() => {
                    setOpen(false);
                    jumpToAgentOutput(output);
                    openThread?.(output.ref);
                  }}
                />
                {states[output.key] !== "done" ? (
                  <Button
                    compact
                    disabled={!writableEnvironments.has(output.ref.environmentId)}
                    label={
                      states[output.key] === "read" ? m(msg("Mark unread")) : m(msg("Mark read"))
                    }
                    onPress={() => {
                      void agentOutputs
                        .setState(output, states[output.key] === "read" ? "unread" : "read")
                        .catch(() => setError(true));
                    }}
                  />
                ) : null}
                <Button
                  compact
                  disabled={!writableEnvironments.has(output.ref.environmentId)}
                  label={
                    states[output.key] === "done" ? m(msg("Mark unread")) : m(msg("Mark done"))
                  }
                  onPress={() => {
                    void agentOutputs
                      .setState(output, states[output.key] === "done" ? "unread" : "done")
                      .catch(() => setError(true));
                  }}
                />
              </View>
            ))}
          </View>
        </ScrollView>
      ) : null}
    </View>
  );
}

export function EnableAgentOutputs({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const theme = useTheme();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const writable = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  if (
    !config ||
    config.environment.capabilities.agentOutputs ||
    config.settings.mcpServers[AGENT_OUTPUT_SERVER]?.enabled
  )
    return null;
  return (
    <View layout={{ gap: 8 }}>
      <Text color={theme.foreground}>
        {m(msg("Install the MearCode CLI on this server before enabling output declarations."))}
      </Text>
      <Button
        disabled={!writable}
        label={m(msg("Enable output declarations"))}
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
