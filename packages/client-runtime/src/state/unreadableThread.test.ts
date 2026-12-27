import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_THREAD_FIELD_CLASSES,
  OrchestrationV2DispatchCommandError,
  type OrchestrationV2AppThread,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { readableThreadPlace, shownThreadFolder } from "./threadPlace.ts";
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
