import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";

import { advertisedJsonSchema } from "./advertisedJsonSchema.ts";
import { THREAD_ID_PARAMETERS } from "./threadTargets.ts";
import { AttachmentToolkit } from "./toolkits/attachment/tools.ts";
import { DeviceToolkit } from "./toolkits/device/tools.ts";
import { EnvironmentToolkit } from "./toolkits/environment/tools.ts";
import { FeedbackToolkit } from "./toolkits/feedback/tools.ts";
import { HomeWidgetToolkit } from "./toolkits/homeWidgets/tools.ts";
import { HtmlToolkit } from "./toolkits/html/tools.ts";
import { IssuesToolkit } from "./toolkits/issues/tools.ts";
import { MessageToolkit } from "./toolkits/message/tools.ts";
import { OrchestratorToolkit } from "./toolkits/orchestrator/tools.ts";
import { PreviewToolkit } from "./toolkits/preview/tools.ts";
import { PreviewControlsToolkit } from "./toolkits/previewControls/tools.ts";
import { ProjectToolkit } from "./toolkits/project/tools.ts";
import { PullRequestsToolkit } from "./toolkits/pullRequests/tools.ts";
import { ThemeToolkit } from "./toolkits/theme/tools.ts";
import { ThreadToolkit } from "./toolkits/thread/tools.ts";
import { ToolSearchToolkit } from "./toolkits/toolSearch/tools.ts";
import { WorkflowToolkit } from "./toolkits/workflow/tools.ts";
import { WorktreeToolkit } from "./toolkits/worktree/tools.ts";

it("drops JSON noise, merges tagged unions, and keeps null where it is required", () => {
  const Every = Schema.Struct({ ms: Schema.Int });
  const tool = Tool.make("example", {
    parameters: Schema.Struct({
      threadId: Schema.optional(Schema.NullOr(Schema.String)),
      beforeRunId: Schema.NullOr(Schema.String),
      limit: Schema.optional(Schema.Int),
      every: Schema.Union([Every, Schema.fromJsonString(Every)]),
      target: Schema.optional(
        Schema.NullOr(
          Schema.Union([
            Schema.Struct({ kind: Schema.Literal("url"), url: Schema.String }),
            Schema.Struct({ kind: Schema.Literal("number"), number: Schema.Int }),
          ]),
        ),
      ),
    }),
  });

  expect(advertisedJsonSchema(tool)).toEqual({
    type: "object",
    properties: {
      threadId: { type: "string" },
      beforeRunId: { anyOf: [{ type: "string" }, { type: "null" }] },
      limit: { type: "integer" },
      every: { type: "object", properties: { ms: { type: "integer" } }, required: ["ms"] },
      target: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["url", "number"] },
          url: { type: "string" },
          number: { type: "integer" },
        },
        required: ["kind"],
      },
    },
    required: ["beforeRunId", "every"],
  });
});

it("advertises only string enum values, which Gemini requires", () => {
  const enumValues: Array<unknown> = [];
  const collect = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(collect);
    if (typeof node !== "object" || node === null) return;
    for (const [key, value] of Object.entries(node)) {
      if (key === "enum" && Array.isArray(value)) enumValues.push(...value);
      else collect(value);
    }
  };
  collect(advertisedJsonSchema(ThemeToolkit.tools.t3_theme_set));

  expect(enumValues.filter((value) => typeof value !== "string")).toEqual([]);
});

const advertisedOptions = (
  tool: Parameters<typeof advertisedJsonSchema>[0],
  path: ReadonlyArray<string>,
) => {
  let node: unknown = advertisedJsonSchema(tool);
  for (const key of path) {
    node =
      typeof node === "object" && node !== null && "properties" in node
        ? (node as { properties?: Record<string, unknown> }).properties?.[key]
        : undefined;
  }
  return node;
};

const optionObjectMap = {
  type: "object",
  additionalProperties: { anyOf: [{ type: "string" }, { type: "boolean" }] },
};

it("advertises target.options and modelSelection.options as an object map, not an array-or-object union", () => {
  const delegate = advertisedOptions(OrchestratorToolkit.tools.delegate_task, [
    "target",
    "options",
  ]);
  expect(delegate).toEqual({
    description:
      "Ids vary by provider; see `orchestrator_capabilities`. Given values override inherited. [] or {} clears.",
    ...optionObjectMap,
  });
  expect(delegate).not.toHaveProperty("anyOf");

  for (const tool of [
    ProjectToolkit.tools.t3_thread_launch,
    ThreadToolkit.tools.t3_thread_configure,
  ]) {
    const options = advertisedOptions(tool, ["modelSelection", "options"]);
    expect(options, tool.name).toMatchObject({ type: "object" });
    expect(options, tool.name).not.toHaveProperty("anyOf");
    expect(options, tool.name).not.toHaveProperty("items");
  }
});

it("advertises instanceId as a required string wherever an agent picks a model", () => {
  for (const [tool, key] of [
    [ProjectToolkit.tools.t3_thread_launch, "modelSelection"],
    [ThreadToolkit.tools.t3_thread_configure, "modelSelection"],
    [ProjectToolkit.tools.t3_project_create, "defaultModelSelection"],
    [ProjectToolkit.tools.t3_project_update, "defaultModelSelection"],
  ] as const) {
    const selection = advertisedOptions(tool, [key]);
    expect(selection, tool.name).toMatchObject({
      properties: { instanceId: { type: "string" }, model: { type: "string" } },
      required: ["instanceId", "model"],
    });
    expect(selection, tool.name).not.toHaveProperty("properties.provider");

    const fields: Record<string, Schema.Codec<unknown, unknown>> = tool.parametersSchema.fields;
    const decode = Schema.decodeUnknownSync(Schema.toCodecJson(fields[key]!));
    expect(decode({ provider: "codex", model: "gpt-6-astra" }), tool.name).toEqual({
      instanceId: "codex",
      model: "gpt-6-astra",
    });
  }
});

it("tells agents which attachment ids t3_thread_launch accepts", () => {
  expect(advertisedOptions(ProjectToolkit.tools.t3_thread_launch, ["attachments"])).toMatchObject({
    description: expect.stringContaining("t3_attachment_prepare_upload"),
  });
});

it("advertises null for t3_queue beforeRunId, which moves a queued message to the end", () => {
  const schema = advertisedJsonSchema(ThreadToolkit.tools.t3_queue) as {
    properties: Record<string, unknown>;
  };
  expect(schema.properties.beforeRunId).toEqual({
    anyOf: [{ type: "string" }, { type: "null" }],
  });
});

it("advertises null for the nested model selection ids t3_thread_import accepts as null", () => {
  expect(
    advertisedOptions(ProjectToolkit.tools.t3_thread_import, ["modelSelection"]),
  ).toMatchObject({
    properties: {
      provider: { anyOf: [{ type: "string" }, { type: "null" }] },
      instanceId: { anyOf: [{ type: "string" }, { type: "null" }] },
      model: { type: "string" },
    },
    required: ["model"],
  });
});

const toolkits: Record<string, { readonly tools: Record<string, Tool.Any> }> = {
  attachment: AttachmentToolkit,
  device: DeviceToolkit,
  environment: EnvironmentToolkit,
  feedback: FeedbackToolkit,
  homeWidgets: HomeWidgetToolkit,
  html: HtmlToolkit,
  issues: IssuesToolkit,
  message: MessageToolkit,
  orchestrator: OrchestratorToolkit,
  preview: PreviewToolkit,
  previewControls: PreviewControlsToolkit,
  project: ProjectToolkit,
  pullRequests: PullRequestsToolkit,
  theme: ThemeToolkit,
  thread: ThreadToolkit,
  toolSearch: ToolSearchToolkit,
  workflow: WorkflowToolkit,
  worktree: WorktreeToolkit,
};

// A thread link is turned into an id only in the parameters `resolveThreadTargets` knows.
it.effect("names every parameter that takes a thread id", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const directory = new URL("./toolkits/", import.meta.url).pathname;
    const declared: Array<string> = [];
    for (const name of yield* fileSystem.readDirectory(directory)) {
      // Beside the toolkit folders sit their shared files, which have no `tools.ts` inside.
      if (name.includes(".")) continue;
      if (yield* fileSystem.exists(`${directory}${name}/tools.ts`)) declared.push(name);
    }
    expect(Object.keys(toolkits).toSorted()).toEqual(declared.toSorted());
    const found = new Set<string>();
    const collect = (node: unknown, path: ReadonlyArray<string>): void => {
      if (typeof node !== "object" || node === null) return;
      for (const [key, value] of Object.entries(node)) {
        if (path.at(-1) === "properties" && /threadids?$/i.test(key)) {
          found.add([...path.filter((part) => part !== "properties"), key].join("."));
        }
        collect(value, [...path, key]);
      }
    };
    for (const toolkit of Object.values(toolkits)) {
      for (const tool of Object.values(toolkit.tools)) {
        collect(advertisedJsonSchema(tool), [tool.name]);
      }
    }
    // Set by a linked environment to name a thread of its own, never a link a person passes on.
    const sentByMachines = [
      "t3_thread_launch.delegatedFrom.threadId",
      "t3_thread_import.source.threadId",
      "t3_thread_import.relayedQuestions.items.threadId",
      "t3_thread_import.messages.items.sender.senderThreadId",
      "t3_thread_import.messages.items.sender.linkedSender.threadId",
    ];
    const unknown = [...found].filter(
      (parameter) =>
        !sentByMachines.includes(parameter) &&
        // A review thread belongs to a pull request on the forge.
        !parameter.endsWith(".reviewThreadId") &&
        !THREAD_ID_PARAMETERS.some((name) => parameter.split(".").slice(1).join(".") === name),
    );
    expect(found.size).toBeGreaterThan(0);
    expect(unknown).toEqual([]);
  }).pipe(Effect.provide(NodeServices.layer)),
);
