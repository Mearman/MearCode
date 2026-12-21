import type { AcpToolCallState } from "@t3tools/provider-acp/server/runtimeModel";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { AcpRegistrySettings } from "../settings.ts";
import {
  ANTIGRAVITY_FLAVOR,
  antigravityCommandOutlivesPrompt,
  antigravityToolOutlivesPrompt,
  isAntigravityAgent,
} from "./antigravityAcp.ts";

const decodeSettings = Schema.decodeSync(AcpRegistrySettings);
const settings = (input: Partial<typeof AcpRegistrySettings.Encoded>) =>
  decodeSettings({ enabled: true, ...input });

const toolCall = (fields: {
  readonly kind?: string;
  readonly title?: string;
  readonly rawInput?: unknown;
}): AcpToolCallState => ({
  toolCallId: "call-1",
  status: "inProgress",
  ...(fields.kind === undefined ? {} : { kind: fields.kind }),
  ...(fields.title === undefined ? {} : { title: fields.title }),
  data: { rawInput: fields.rawInput },
});

describe("isAntigravityAgent", () => {
  it.each([
    ["the registry antigravity-acp agent", { agentId: "antigravity-acp" }, true],
    ["a local agy command", { source: "local", commandPath: "/usr/local/bin/agy" }, true],
    [
      "a local antigravity.cmd command",
      { source: "local", commandPath: "C:\\bin\\antigravity.cmd" },
      true,
    ],
    ["another registry agent", { agentId: "devin" }, false],
    ["another local command", { source: "local", commandPath: "/usr/local/bin/opencode" }, false],
    [
      "a local command that leaves a stale antigravity-acp agent id behind",
      { source: "local", agentId: "antigravity-acp", commandPath: "/usr/local/bin/opencode" },
      false,
    ],
  ] as const)("is %s: %s", (_name, input, expected) => {
    expect(isAntigravityAgent(settings(input))).toBe(expected);
  });
});

describe("Antigravity tool lifetime", () => {
  it.each([
    ["a foreground command", { kind: "execute" }, true, true],
    ["a daemon command", { kind: "execute", rawInput: { IsDaemon: true } }, false, false],
    ["a schedule", { kind: "other", title: "Running schedule" }, true, false],
    ["a schedule typed as execute", { kind: "execute", title: "Run schedule" }, true, false],
    ["another native tool", { kind: "other", title: "Run list_dir" }, false, false],
  ] as const)("treats %s", (_name, fields, outlives, holdsAsCommand) => {
    expect(antigravityToolOutlivesPrompt(toolCall(fields))).toBe(outlives);
    expect(antigravityCommandOutlivesPrompt(toolCall(fields))).toBe(holdsAsCommand);
  });
});

describe("ANTIGRAVITY_FLAVOR", () => {
  it("carries the detached-wake and background-command behaviour", () => {
    expect(ANTIGRAVITY_FLAVOR.wakeOnDetachedRequest).toBe(true);
    expect(ANTIGRAVITY_FLAVOR.replyEndsWithUsageUpdate).toBe(true);
    expect(ANTIGRAVITY_FLAVOR.toolOutlivesPrompt).toBe(antigravityToolOutlivesPrompt);
    expect(ANTIGRAVITY_FLAVOR.postSettleCommandHold.isCommand).toBe(
      antigravityCommandOutlivesPrompt,
    );
  });
});
