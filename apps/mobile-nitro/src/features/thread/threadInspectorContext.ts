import type { WorkspaceSurface } from "@t3tools/client-runtime/workspace-layout";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { createContext, useContext } from "react";

export type ThreadInspectorPreviewTarget =
  | {
      readonly type: "thread";
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
      readonly title: string;
      readonly fromAgents?: boolean;
    }
  | {
      readonly type: "linkedThread";
      readonly viaEnvironmentId: EnvironmentId;
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
      readonly label: string;
      readonly title?: string | undefined;
      readonly fromAgents?: boolean;
    }
  | {
      readonly type: "localPreview";
      readonly environmentId: EnvironmentId;
      readonly url: string;
    };

/** The tab that shows what a preview target does, or undefined where no tab can. */
export function threadInspectorSurface(
  target: ThreadInspectorPreviewTarget,
): WorkspaceSurface | undefined {
  switch (target.type) {
    case "thread":
      return { kind: "thread", threadId: target.threadId };
    case "linkedThread":
      return {
        kind: "linked-thread",
        viaEnvironmentId: target.viaEnvironmentId,
        environmentId: target.environmentId,
        threadId: target.threadId,
        label: target.label,
        title: target.title ?? null,
      };
    case "localPreview":
      return undefined;
  }
}

/**
 * Provided by ThreadScreen on expanded split views so subagents, side chats, linked threads, and
 * localhost links open directly in the native 3rd Inspector column instead of pushing full screen.
 */
export const ThreadInspectorPreviewContext = createContext<
  ((target: ThreadInspectorPreviewTarget) => void) | null
>(null);

export function useThreadInspectorPreviewOpener():
  | ((target: ThreadInspectorPreviewTarget) => void)
  | null {
  return useContext(ThreadInspectorPreviewContext);
}
