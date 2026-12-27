import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@t3tools/contracts/chatAttachment";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import { SKILL_MENTION_PATTERN } from "@t3tools/shared/composerInlineTokens";
import { graphemePrefix } from "@t3tools/shared/graphemes";

import { firstLineTitle } from "../mcp/firstLineTitle.ts";
import { namesSlashCommand } from "./ContextHandoffDelivery.ts";
import type { ProjectionRecordFilter } from "./ProjectionStore.ts";

/** A parent can hold thousands of tasks, and each child pays for this list in its context. */
const MAX_LISTED_SIBLINGS = 10;
const MAX_TITLE_CHARS = 80;

/** The parent's tasks that a child can still work with. */
export const siblingTaskFilter = {
  omitSettledSubagents: true,
  subagentStatuses: ["pending", "running", "waiting"],
} as const satisfies ProjectionRecordFilter;

// Providers act on `$skill`, `@file`, `@agent`, `/command` and Claude Code's `ultracode` words in
// the middle of a prompt too, and disagree on what may come before one and what its name may hold,
// so a word joiner splits every one, and the `://` of a context link. A slash in a path is safe.
const INVOCATION = /[\p{Sc}@](?=\S)|(?<!\w)\/(?=\S)|ultra(?=code|think|plan|review)/giu;
const inertTitle = (title: string) =>
  graphemePrefix(title, MAX_TITLE_CHARS).replace(INVOCATION, "$&\u2060");

/**
 * Names the parent's other open tasks after a delegated task's first prompt, if there are any and
 * they fit. `reader` is the child here, or the linked environment a child is about to start in.
 * That one is told only of tasks in its own environment, the only ones it is sure to reach, and
 * never sees the prompt of a task without a title.
 */
export const withSiblingTasks = (
  prompt: string,
  tasks: ReadonlyArray<
    Pick<OrchestrationV2Subagent, "origin" | "childThreadId" | "remoteChild" | "title" | "prompt">
  >,
  reader: { readonly threadId: ThreadId } | { readonly environmentId: EnvironmentId },
): string => {
  // A command or skill takes the text after it as its arguments, wherever in the prompt it is found.
  if (namesSlashCommand(prompt) || prompt.search(SKILL_MENTION_PATTERN) !== -1) return prompt;
  // A follow-up to a task's thread is another task with the same thread.
  const siblings = new Map<ThreadId, string>();
  for (const task of tasks) {
    const threadId = task.childThreadId ?? task.remoteChild?.threadId;
    // A provider's internal subagents take no messages.
    if (
      task.origin !== "app_owned" ||
      threadId === undefined ||
      ("threadId" in reader
        ? threadId === reader.threadId
        : task.remoteChild?.environmentId !== reader.environmentId)
    )
      continue;
    const named = firstLineTitle(task.title ?? undefined);
    const title = "threadId" in reader ? (named ?? firstLineTitle(task.prompt)) : named;
    const environmentId = "threadId" in reader ? task.remoteChild?.environmentId : undefined;
    siblings.set(
      threadId,
      `- ${JSON.stringify({
        ...(title === undefined ? {} : { title: inertTitle(title) }),
        threadId,
        ...(environmentId === undefined ? {} : { environmentId }),
      })}`,
    );
  }
  if (siblings.size === 0) return prompt;
  const listed = [...siblings.values()].slice(-MAX_LISTED_SIBLINGS);
  const more = siblings.size - listed.length;
  const text = [
    `${prompt}\n`,
    "[T3 Code: the thread that delegated this task is also running the tasks below. Message one with t3_thread_send only when your work or its work needs it. Your message tells it your thread id, so it can answer. If a send is refused, put what you wanted to say in your result.]",
    ...listed,
    ...(more === 0 ? [] : [`- and ${more} more`]),
  ].join("\n");
  return text.length > PROVIDER_SEND_TURN_MAX_INPUT_CHARS ? prompt : text;
};
