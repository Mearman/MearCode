import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  blockingUnreadableFields,
  canSetUnreadableFields,
  OrchestrationV2DispatchCommandError,
  type OrchestrationV2RefusalReason,
  type OrchestrationV2AppThread,
} from "@t3tools/contracts/orchestrationV2";
import type { ServerProvider } from "@t3tools/contracts/server";
import { formatModelSlugName } from "@t3tools/shared/model";
import * as Schema from "effect/Schema";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { type M, mSource, msg } from "gt-i18n";

import type {
  SetThreadInteractionModeInput,
  SetThreadRuntimeModeInput,
  SetThreadToolOverridesInput,
  UpdateThreadMetadataInput,
} from "../operations/index.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { threadCanChangeProject } from "./peerLinks.ts";
import { type AtomCommand, runAtomCommand } from "./runtime.ts";

type UnreadableThread = Pick<OrchestrationV2AppThread, "unreadableFields">;

const isUnreadable = (thread: UnreadableThread, field: keyof OrchestrationV2AppThread) =>
  thread.unreadableFields?.includes(field) === true;

/**
 * Whether a chosen mode has to be sent to the thread. A mode that could not be read shows a
 * stand-in, and choosing the same value is still a choice that the thread waits for.
 */
export const threadModeNeedsSaving = <Field extends "runtimeMode" | "interactionMode">(
  thread: UnreadableThread & Pick<OrchestrationV2AppThread, Field>,
  field: Field,
  chosen: OrchestrationV2AppThread[Field],
): boolean => thread[field] !== chosen || isUnreadable(thread, field);

/**
 * Whether a model pick is saved on the thread when it is made. Another provider instance replaces
 * the live session, which may hold an open question, so that pick waits for a sent message. A
 * thread whose model cannot be read takes no message until the pick is saved.
 */
export const savesModelPickAtOnce = (
  thread: UnreadableThread & Pick<OrchestrationV2AppThread, "modelSelection">,
  pick: ModelSelection,
): boolean =>
  thread.modelSelection.instanceId === pick.instanceId ||
  isUnreadable(thread, "modelSelection") ||
  isUnreadable(thread, "providerInstanceId");

/** The thread's place, without the path and branch that stand in for ones that cannot be read. */
export const readableThreadPlace = (
  thread: UnreadableThread & Pick<OrchestrationV2AppThread, "branch" | "worktreePath">,
) => ({
  branch: isUnreadable(thread, "branch") ? null : thread.branch,
  worktreePath: isUnreadable(thread, "worktreePath") ? null : thread.worktreePath,
});

/** The branch that a new thread can start on beside this one, or null when its place is not known. */
export const branchForNewThread = (thread: Parameters<typeof readableThreadPlace>[0]) =>
  isUnreadable(thread, "worktreePath") ? null : readableThreadPlace(thread).branch;

/**
 * The folder to show or copy as the thread's, or null when it cannot be read. The project's folder
 * is no answer then, since the thread may run somewhere else.
 */
export const shownThreadFolder = (
  thread: UnreadableThread & Pick<OrchestrationV2AppThread, "worktreePath">,
  projectFolder: string | null | undefined,
): string | null =>
  isUnreadable(thread, "worktreePath") ? null : (thread.worktreePath ?? projectFolder ?? null);

const isDispatchCommandError = Schema.is(OrchestrationV2DispatchCommandError);
const UNREADABLE_SETTINGS: OrchestrationV2RefusalReason = "unreadable-settings";

/** Whether a refusal of `unreadableThreadRefusal` still holds. */
export const threadHasUnreadableSettings = (thread: UnreadableThread): boolean =>
  blockingUnreadableFields(thread).length > 0;

/**
 * What to say when the server refused a message because settings of the thread cannot be read, or
 * null for any other failure. The caller shows it only while `threadHasUnreadableSettings`. It is
 * also null while this client knows of no such setting, so that the failure is not hidden at once.
 */
export function unreadableThreadRefusal(
  error: unknown,
  thread: UnreadableThread | null | undefined,
  resolve: M = mSource,
): string | null {
  if (!isDispatchCommandError(error) || error.reason !== UNREADABLE_SETTINGS) return null;
  if (!thread || !threadHasUnreadableSettings(thread)) return null;
  return canSetUnreadableFields(thread)
    ? resolve(msg("The message was not sent. Set the thread's settings again first."))
    : resolve(msg("This thread can only be read here"));
}

/** One press that sets what could not be read. `project` opens the client's project picker. */
export type UnreadableSettingChoice = { readonly label: string } & (
  | { readonly type: "project" }
  | {
      readonly type: "metadata";
      readonly key: "place" | "branch" | "model";
      readonly input: Pick<UpdateThreadMetadataInput, "branch" | "worktreePath" | "modelSelection">;
    }
  | { readonly type: "runtimeMode" }
  | { readonly type: "interactionMode" }
  | { readonly type: "toolOverrides" }
);

export interface UnreadableThreadNotice {
  readonly title: string;
  readonly detail: string;
  readonly choices: ReadonlyArray<UnreadableSettingChoice>;
}

/**
 * What to say above the composer of a thread that cannot run because a setting could not be read,
 * with a way to set each one, or null for any other thread. `shownModel` is the model that the
 * composer shows, which the user can change first.
 */
export function unreadableThreadNotice(
  thread: UnreadableThread & Pick<EnvironmentThreadShell, "lineage" | "handoff">,
  shownModel: ModelSelection | null,
  providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "models">>,
  resolve: M = mSource,
): UnreadableThreadNotice | null {
  const fields = blockingUnreadableFields(thread);
  if (fields.length === 0) return null;
  // A side chat or a subagent stays in the project of its parent.
  if (
    !canSetUnreadableFields(thread) ||
    (fields.includes("projectId") && !threadCanChangeProject(thread))
  ) {
    return {
      title: resolve(msg("This thread can only be read here")),
      detail: resolve(msg("Some settings of this thread cannot be read")),
      choices: [],
    };
  }
  const choices: Array<UnreadableSettingChoice> = [];
  // Moving to a project also sets the folder and the branch.
  if (fields.includes("projectId")) {
    choices.push({ type: "project", label: resolve(msg("Choose a project")) });
  } else if (fields.includes("worktreePath")) {
    choices.push({
      type: "metadata",
      key: "place",
      label: resolve(msg("Use the project folder")),
      input: { branch: null, worktreePath: null },
    });
  } else if (fields.includes("branch")) {
    choices.push({
      type: "metadata",
      key: "branch",
      label: resolve(msg("Continue without a branch")),
      input: { branch: null },
    });
  }
  const provider = providers.find((entry) => entry.instanceId === shownModel?.instanceId);
  if (
    shownModel !== null &&
    provider !== undefined &&
    (fields.includes("modelSelection") || fields.includes("providerInstanceId"))
  ) {
    const model =
      provider.models.find((entry) => entry.slug === shownModel.model)?.name ??
      formatModelSlugName(shownModel.model);
    choices.push({
      type: "metadata",
      key: "model",
      label: resolve(msg({ context: "button, picks a model" })`Use ${{ model }}`),
      input: { modelSelection: shownModel },
    });
  }
  if (fields.includes("runtimeMode")) {
    choices.push({ type: "runtimeMode", label: resolve(msg("Use Supervised")) });
  }
  if (fields.includes("interactionMode")) {
    choices.push({ type: "interactionMode", label: resolve(msg("Turn plan mode off")) });
  }
  if (fields.includes("toolOverrides")) {
    choices.push({ type: "toolOverrides", label: resolve(msg("Use the default tools")) });
  }
  return {
    title: resolve(msg("Some settings of this thread cannot be read")),
    detail: resolve(msg("The thread cannot run until you set them again.")),
    choices,
  };
}

type Command<Input, E> = AtomCommand<
  { readonly environmentId: EnvironmentId; readonly input: Input },
  unknown,
  E
>;

/** Sends a choice of the notice. Its caller opens the project picker for a `project` one. */
export function sendUnreadableSettingChoice<E>(
  registry: AtomRegistry.AtomRegistry,
  commands: {
    readonly updateMetadata: Command<UpdateThreadMetadataInput, E>;
    readonly setRuntimeMode: Command<SetThreadRuntimeModeInput, E>;
    readonly setInteractionMode: Command<SetThreadInteractionModeInput, E>;
    readonly setToolOverrides: Command<SetThreadToolOverridesInput, E>;
  },
  ref: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
  choice: Exclude<UnreadableSettingChoice, { readonly type: "project" }>,
) {
  const { environmentId, threadId } = ref;
  const options = { reportFailure: false };
  switch (choice.type) {
    case "metadata":
      return runAtomCommand(
        registry,
        commands.updateMetadata,
        { environmentId, input: { threadId, ...choice.input } },
        options,
      );
    case "runtimeMode":
      return runAtomCommand(
        registry,
        commands.setRuntimeMode,
        { environmentId, input: { threadId, runtimeMode: "approval-required" } },
        options,
      );
    case "interactionMode":
      return runAtomCommand(
        registry,
        commands.setInteractionMode,
        { environmentId, input: { threadId, interactionMode: "default" } },
        options,
      );
    case "toolOverrides":
      return runAtomCommand(
        registry,
        commands.setToolOverrides,
        { environmentId, input: { threadId, toolOverrides: {} } },
        options,
      );
  }
}
