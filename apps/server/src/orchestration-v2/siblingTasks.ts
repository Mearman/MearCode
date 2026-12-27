import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@t3tools/contracts/chatAttachment";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { SKILL_MENTION_PATTERN } from "@t3tools/shared/composerInlineTokens";
import { graphemePrefix } from "@t3tools/shared/graphemes";

import { firstLineTitle } from "../mcp/firstLineTitle.ts";
import { isSlashCommandMessage } from "./ContextHandoffDelivery.ts";
import type { ProjectionRecordFilter } from "./ProjectionStore.ts";

/** A parent can hold thousands of tasks, and each child pays for this list in its context. */
const MAX_LISTED_SIBLINGS = 10;
const MAX_TITLE_CHARS = 80;

/** The parent's tasks that a child can still work with. */
export const siblingTaskFilter = {
  omitSettledSubagents: true,
  subagentStatuses: ["pending", "running", "waiting"],
} as const satisfies ProjectionRecordFilter;

// A name after a slash, ended by a space or punctuation. In a path of several parts or a link, a
// slash comes before or after the name.
const NAME_CHAR = String.raw`(?:[^\s/\p{P}\p{Sm}\p{Sc}\p{Sk}]|[-_:.])`;
const COMMAND_SLASH = String.raw`(?<![\w/])\/(?=${NAME_CHAR}+(?!${NAME_CHAR}|\/))`;
const COMMAND = new RegExp(COMMAND_SLASH, "u");

/** Whether a provider that runs a command anywhere in a prompt could find one in the text. */
export const namesCommand = (text: string): boolean => COMMAND.test(text);

/** Whether text after a command in the middle of the prompt could become its arguments. */
const runsCommandAnywhere = (driver: ProviderDriverKind | undefined) =>
  driver === undefined ||
  driver === "antigravity" ||
  // Runs whichever agent it is set up with, Antigravity's own CLI included.
  driver === "acpRegistry";

// Providers act on `$skill`, `@file`, `@agent`, `/command` and Claude Code's `ultracode` words in
// the middle of a prompt too, so a word joiner splits every one, and the `://` of a context link.
const INVOCATION = new RegExp(
  String.raw`[\p{Sc}@](?=\S)|${COMMAND_SLASH}|:(?=\/\/)|ultra(?=code|think|plan|review)`,
  "giu",
);
const inertTitle = (title: string) =>
  graphemePrefix(title, MAX_TITLE_CHARS).replace(INVOCATION, "$&\u2060");

/**
 * The list is the only place a child learns which machine a sibling is on. On a linked machine the
 * note above the prompt names the parent's environment, which a child otherwise passes for them. A
 * sibling that started first has that note and no list, so the message itself must tell it.
 */
const whereToSend = (
  listed: ReadonlyArray<{ readonly elsewhere: boolean }>,
  parentElsewhere: boolean,
): string => {
  if (parentElsewhere)
    return "They all run on your own machine, so leave environmentId out. The linked environment named above is only where the thread that delegated this task runs. Say in your message that you are on the same machine, so an answer needs no environmentId either.";
  if (!listed.some(({ elsewhere }) => elsewhere))
    return "They all run on your own machine, so leave environmentId out.";
  if (listed.every(({ elsewhere }) => elsewhere))
    return "Each runs on another machine, so pass the environmentId listed with it.";
  return "For one on another machine, pass the environmentId listed with it. One listed without an environmentId runs on your own machine, so leave environmentId out.";
};

/**
 * Names the parent's other open tasks after a delegated task's first prompt, if any and they fit.
 * `reader` is the child here, or the linked environment a child is about to start in: told only of
 * tasks there, the only ones it is sure to reach, and never of the prompt of a task without a title.
 * `driver` is the child's, or undefined when it is not known.
 */
export const withSiblingTasks = (
  prompt: string,
  tasks: ReadonlyArray<
    Pick<OrchestrationV2Subagent, "origin" | "childThreadId" | "remoteChild" | "title" | "prompt">
  >,
  reader: { readonly threadId: ThreadId } | { readonly environmentId: EnvironmentId },
  driver: ProviderDriverKind | undefined,
): string => {
  // A command or skill takes the text after it as its arguments.
  if (
    isSlashCommandMessage({ role: "user", text: prompt }) ||
    (runsCommandAnywhere(driver) && namesCommand(prompt)) ||
    prompt.search(SKILL_MENTION_PATTERN) !== -1
  )
    return prompt;
  // A follow-up to a task's thread is another task with the same thread.
  const siblings = new Map<ThreadId, { readonly entry: string; readonly elsewhere: boolean }>();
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
    siblings.set(threadId, {
      entry: `- ${JSON.stringify({
        ...(title === undefined ? {} : { title: inertTitle(title) }),
        threadId,
        ...(environmentId === undefined ? {} : { environmentId }),
      })}`,
      elsewhere: environmentId !== undefined,
    });
  }
  if (siblings.size === 0) return prompt;
  const listed = [...siblings.values()].slice(-MAX_LISTED_SIBLINGS);
  const more = siblings.size - listed.length;
  const text = [
    `${prompt}\n`,
    `[T3 Code: the thread that delegated this task is also running the tasks below. Message one with t3_thread_send only when your work or its work needs it. ${whereToSend(listed, "environmentId" in reader)} Your message tells it your thread id, so it can answer. If a send is refused, put what you wanted to say in your result.]`,
    ...listed.map(({ entry }) => entry),
    ...(more === 0 ? [] : [`- and ${more} more`]),
  ].join("\n");
  return text.length > PROVIDER_SEND_TURN_MAX_INPUT_CHARS ? prompt : text;
};
