import {
  ORCHESTRATION_V2_THREAD_FIELD_CLASSES,
  type OrchestrationV2AppThread,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import {
  readableThreadPlace,
  savesModelPickAtOnce,
  threadModeNeedsSaving,
  unreadableThreadNotice,
  type UnreadableSettingChoice,
} from "./unreadableThread.ts";

const model = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
const providers = [
  {
    instanceId: model.instanceId,
    models: [{ slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: null }],
  },
];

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
    const notice = unreadableThreadNotice({ unreadableFields: [field] }, model, providers);
    expect(notice?.choices.flatMap(fieldsSetBy)).toContain(field);
  });

  it("sets every setting of a thread with nothing left to read", () => {
    const fields = named("setting");
    const notice = unreadableThreadNotice({ unreadableFields: fields }, model, providers);
    expect(new Set(notice?.choices.flatMap(fieldsSetBy))).toEqual(new Set(fields));
  });

  it("offers no choice while something that nobody can set is unreadable", () => {
    const notice = unreadableThreadNotice(
      { unreadableFields: ["runtimeMode", "linkOrigin"] },
      model,
      providers,
    );
    expect(notice?.choices).toEqual([]);
  });

  it("never offers a model that no provider has", () => {
    const standIn = { instanceId: ProviderInstanceId.make("unreadable-provider"), model: "none" };
    const thread = { unreadableFields: ["modelSelection"] };
    expect(unreadableThreadNotice(thread, standIn, providers)?.choices).toEqual([]);
  });

  it("says nothing about a thread that can run", () => {
    expect(unreadableThreadNotice({}, model, providers)).toBeNull();
    expect(unreadableThreadNotice({ unreadableFields: ["title"] }, model, providers)).toBeNull();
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
});
