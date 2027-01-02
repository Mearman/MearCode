import { useAtomValue } from "@effect/atom-react";
import { threadDestination } from "~/activation/destinations";
import { activationHandlers } from "~/activation/activation";
import {
  agentOutputWebLink,
  agentOutputsMcpSettings,
  jumpToAgentOutput,
} from "@t3tools/client-runtime/state/agent-outputs";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AGENT_OUTPUT_SERVER } from "@t3tools/contracts/agentOutput";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { useState } from "react";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { agentOutputs } from "../state/agentOutputs";
import { serverEnvironment } from "../state/server";
import { Button } from "./ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "./ui/dialog";
import { toastManager } from "./ui/toast";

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
    <div className="space-y-2">
      <p>{gt`Install the MearCode CLI on this server before enabling output declarations.`}</p>
      <Button
        disabled={!writable}
        onClick={() =>
          void runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
            environmentId,
            input: { patch: agentOutputsMcpSettings },
          })
        }
      >{gt`Enable output declarations`}</Button>
    </div>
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
      : all.filter(
          ({ ref }) =>
            ref.environmentId === thread.environmentId && ref.threadId === thread.threadId,
        );
  const unread = outputs.filter(({ key }) => (states[key] ?? "unread") === "unread").length;
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        {gt`Outputs`}
        {unread > 0 ? ` (${unread})` : ""}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>{gt`Outputs`}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            {thread ? <EnableAgentOutputs environmentId={thread.environmentId} /> : null}
            {outputs.length === 0 ? <p>{gt`No outputs yet.`}</p> : null}
            {outputs.map((output) => (
              <article key={output.key} className="space-y-2 border-b pb-3">
                <h3 className="font-medium">{output.title}</h3>
                <p className="whitespace-pre-wrap break-words">{output.summary}</p>
                {output.links?.map((link) => {
                  const href = agentOutputWebLink(link);
                  return href === undefined ? (
                    <p key={link} className="break-all">
                      {link}
                    </p>
                  ) : (
                    <a
                      key={link}
                      href={href}
                      target="_blank"
                      rel="noreferrer"
                      className="block break-all underline"
                    >
                      {link}
                    </a>
                  );
                })}
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    {...activationHandlers(
                      threadDestination(output.ref, {
                        open: () => {
                          setOpen(false);
                          jumpToAgentOutput(output);
                          openThread?.(output.ref);
                        },
                      }),
                    )}
                  >{gt`Go to source`}</Button>
                  {states[output.key] !== "done" ? (
                    <Button
                      variant="ghost"
                      disabled={!writableEnvironments.has(output.ref.environmentId)}
                      size="sm"
                      onClick={() => {
                        void agentOutputs
                          .setState(output, states[output.key] === "read" ? "unread" : "read")
                          .catch(() =>
                            toastManager.add({ title: gt`Could not save output state` }),
                          );
                      }}
                    >
                      {states[output.key] === "read" ? gt`Mark unread` : gt`Mark read`}
                    </Button>
                  ) : null}
                  <Button
                    variant="ghost"
                    disabled={!writableEnvironments.has(output.ref.environmentId)}
                    size="sm"
                    onClick={() => {
                      void agentOutputs
                        .setState(output, states[output.key] === "done" ? "unread" : "done")
                        .catch(() => toastManager.add({ title: gt`Could not save output state` }));
                    }}
                  >
                    {states[output.key] === "done" ? gt`Mark unread` : gt`Mark done`}
                  </Button>
                </div>
              </article>
            ))}
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </>
  );
}
