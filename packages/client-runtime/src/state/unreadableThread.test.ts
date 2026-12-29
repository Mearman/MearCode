import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_THREAD_FIELD_CLASSES,
  missingWorkspaceMessage,
  OrchestrationV2DispatchCommandError,
  type OrchestrationV2AppThread,
} from "@t3tools/contracts/orchestrationV2";
import { ProjectListEntriesError } from "@t3tools/contracts/project";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { msg, type M } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import { errorDisplayMessage, thrownErrorMessage } from "../errors/index.ts";
import { vcsActionErrorText } from "./vcsAction.ts";
import { providerErrorPresentation } from "../work-log/presentation.ts";
import { readableThreadPlace, shownFolder, shownThreadFolder } from "./threadPlace.ts";
import {
  savesModelPickAtOnce,
  threadModeNeedsSaving,
  unreadableThreadNotice,
  unreadableThreadRefusal,
  type UnreadableSettingChoice,
} from "./unreadableThread.ts";

const model = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
const providers = [
  {
    instanceId: model.instanceId,
    models: [{ slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: null }],
  },
];

const rootThread = {
  lineage: {
    parentThreadId: null,
    relationshipToParent: null,
    rootThreadId: ThreadId.make("thread"),
  },
  handoff: null,
};
const noticeOf = (
  unreadableFields: ReadonlyArray<string> | undefined,
  shown = model,
  thread: Parameters<typeof unreadableThreadNotice>[0] = rootThread,
) => unreadableThreadNotice({ ...thread, unreadableFields }, shown, providers);

const fieldsSetBy = (choice: UnreadableSettingChoice): ReadonlyArray<string> => {
  switch (choice.type) {
    case "project":
      return ["projectId", "worktreePath", "branch"];
    case "metadata":
      return Object.keys(choice.input).flatMap((field) =>
        field === "modelSelection" ? ["modelSelection", "providerInstanceId"] : [field],
      );
    default:
      return [choice.type];
  }
};

const named = (name: string) =>
  Object.entries(ORCHESTRATION_V2_THREAD_FIELD_CLASSES).flatMap(([field, fieldClass]) =>
    fieldClass === name ? [field] : [],
  );

it("a refusal for unreadable settings is shown in the reader's language", () => {
  const refused = {
    commandId: CommandId.make("resume"),
    commandType: "queue.resume",
    message: "This version cannot read some settings of this thread.",
  };
  const error = new OrchestrationV2DispatchCommandError({
    ...refused,
    reason: "unreadable-settings",
  });
  const translated = "Einige Einstellungen dieses Threads können nicht gelesen werden";
  const catalogue = new Map<unknown, string>([
    [msg("Some settings of this thread cannot be read"), translated],
  ]);
  // The overloads of `M` cannot be inferred from one function.
  const german = ((message: unknown) => catalogue.get(message) ?? String(message)) as M;
  expect(errorDisplayMessage(error, german)).toBe(translated);
  expect(thrownErrorMessage(error, german)).toBe(translated);
  const other = new OrchestrationV2DispatchCommandError({ ...refused, reason: "moved" });
  expect(errorDisplayMessage(other, german)).toBe(refused.message);
});

describe("shownFolder", () => {
  const standIn = "/dev/null/unreadable-folder";
  const german = ((message: unknown) =>
    message === msg("Unreadable folder") ? "Unlesbarer Ordner" : String(message)) as M;

  it("names a folder that cannot be read, and shows every other path as it is", () => {
    expect(shownFolder("/work/shop")).toBe("/work/shop");
    expect(shownFolder(standIn)).toBe("Unreadable folder");
    expect(shownFolder(`${standIn}/src/index.ts`, german)).toBe("Unlesbarer Ordner/src/index.ts");
  });

  it("gives no folder to copy for a thread in a project whose folder cannot be read", () => {
    expect(shownThreadFolder({ worktreePath: null }, standIn)).toBeNull();
    expect(shownThreadFolder({ worktreePath: null }, "/work/shop")).toBe("/work/shop");
  });

  it("keeps the stand-in out of an error", () => {
    const error = new Error(`Git command failed in status (${standIn}): not a repository`);
    const shown = "Git command failed in status (Unlesbarer Ordner): not a repository";
    expect(errorDisplayMessage(error, german)).toBe(shown);
    expect(thrownErrorMessage(error, german)).toBe(shown);
    const listing = new ProjectListEntriesError({
      cwd: standIn,
      failure: "workspace_root_not_found",
    });
    expect(listing.message).toBe("Failed to list workspace entries in 'unreadable folder'.");
    expect(vcsActionErrorText({ error: error.message }, german)).toBe(shown);
  });

  it("keeps the stand-in out of a failed turn, whose stored text still holds it", () => {
    const item = {
      type: "error",
      status: "failed",
      failure: { class: "unknown", message: missingWorkspaceMessage(standIn) },
    } as unknown as Parameters<typeof providerErrorPresentation>[0];
    const shown = missingWorkspaceMessage("Unlesbarer Ordner");
    expect(providerErrorPresentation(item, german).detail).toBe(shown);
    const retry = { attempt: 1, maxAttempts: 2, retryDelayMs: null };
    const retried = { ...item, retry } as typeof item;
    expect(providerErrorPresentation(retried, german).detail).toBe(shown);
  });
});

describe("unreadableThreadNotice", () => {
  it.each(named("setting"))("offers a way to set %s again", (field) => {
    const notice = noticeOf([field]);
    expect(notice?.choices.flatMap(fieldsSetBy)).toContain(field);
  });

  it("sets every setting of a thread with nothing left to read", () => {
    const fields = named("setting");
    const notice = noticeOf(fields);
    expect(new Set(notice?.choices.flatMap(fieldsSetBy))).toEqual(new Set(fields));
  });

  it("offers no choice while something that nobody can set is unreadable", () => {
    const notice = noticeOf(["runtimeMode", "linkOrigin"]);
    expect(notice?.choices).toEqual([]);
  });

  it("offers no project to a side chat, which stays in the one of its parent", () => {
    const sideChat = { ...rootThread, lineage: { ...rootThread.lineage, sideChat: true } };
    expect(noticeOf(["projectId"], model, sideChat)?.choices).toEqual([]);
    expect(noticeOf(["runtimeMode"], model, sideChat)?.choices).toHaveLength(1);
  });

  it("never offers a model that no provider has", () => {
    const standIn = { instanceId: ProviderInstanceId.make("unreadable-provider"), model: "none" };
    expect(noticeOf(["modelSelection"], standIn)?.choices).toEqual([]);
  });

  it("says nothing about a thread that can run", () => {
    expect(noticeOf(undefined)).toBeNull();
    expect(noticeOf(["title"])).toBeNull();
  });
});

describe("a setting that could not be read", () => {
  it("is saved also when the choice equals its stand-in", () => {
    const thread: Pick<
      OrchestrationV2AppThread,
      "runtimeMode" | "interactionMode" | "unreadableFields"
    > = { runtimeMode: "approval-required", interactionMode: "default" };
    expect(threadModeNeedsSaving(thread, "runtimeMode", "approval-required")).toBe(false);
    const unreadable = { ...thread, unreadableFields: ["runtimeMode"] };
    expect(threadModeNeedsSaving(unreadable, "runtimeMode", "approval-required")).toBe(true);
    expect(threadModeNeedsSaving(unreadable, "interactionMode", "default")).toBe(false);
  });

  it("takes a model pick at once from any provider", () => {
    const thread = {
      modelSelection: { instanceId: ProviderInstanceId.make("unreadable-provider"), model: "none" },
    };
    expect(savesModelPickAtOnce(thread, model)).toBe(false);
    expect(savesModelPickAtOnce({ ...thread, unreadableFields: ["modelSelection"] }, model)).toBe(
      true,
    );
  });

  it("gives no path and no branch to work with", () => {
    const place = { branch: "main", worktreePath: "/dev/null/unreadable-folder" };
    expect(readableThreadPlace({ ...place, unreadableFields: ["worktreePath"] })).toEqual({
      branch: "main",
      worktreePath: null,
    });
    expect(readableThreadPlace(place)).toEqual(place);
  });

  it("shows no folder rather than the stand-in or the project's own", () => {
    const thread = { worktreePath: "/dev/null/unreadable-folder" };
    expect(
      shownThreadFolder({ ...thread, unreadableFields: ["worktreePath"] }, "/project"),
    ).toBeNull();
    expect(shownThreadFolder({ worktreePath: null }, "/project")).toBe("/project");
  });

  it("words only a refusal whose settings this client can see", () => {
    const refusal = (reason: string) =>
      new OrchestrationV2DispatchCommandError({
        commandId: CommandId.make("send"),
        commandType: "message.dispatch",
        message: "Refused",
        reason,
      });
    const thread = { unreadableFields: ["toolOverrides"] };
    expect(unreadableThreadRefusal(refusal("unreadable-settings"), thread)).toBe(
      "The message was not sent. Set the thread's settings again first.",
    );
    expect(unreadableThreadRefusal(refusal("not-allowed"), thread)).toBeNull();
    expect(unreadableThreadRefusal(refusal("unreadable-settings"), {})).toBeNull();
  });
});
