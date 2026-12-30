import { AgentOutputTitle, DeclareOutputInput } from "@t3tools/contracts/agentOutput";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { compactDynamicToolOutput } from "./toolOutput.ts";
import { resolveT3McpToolId } from "./t3McpToolPresentation.ts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const NativeInput = Schema.Struct({ output: AgentOutputTitle, message: Schema.String });
const decodeNative = Schema.decodeUnknownOption(NativeInput);
const decodeDeclaration = Schema.decodeUnknownOption(DeclareOutputInput);
type OutputContents = typeof DeclareOutputInput.Type;

export function agentOutputContents(item: OrchestrationV2TurnItem): OutputContents | undefined {
  if (item.type !== "dynamic_tool" || item.status !== "completed" || item.toolName === null) return;
  const native = resolveT3McpToolId(item.toolName) === "send_to_user";
  const name = item.toolName.toLowerCase().replaceAll("-", "_");
  const external = /^(?:mcp(?:__|[._]))?mearcode_outputs(?:__|[.:/_]| · )declare_output$/u.test(
    name,
  );
  if ((!native && !external) || compactDynamicToolOutput(item.output)?.isError === true) return;
  if (external) return Option.getOrUndefined(decodeDeclaration(item.input));
  const input = Option.getOrUndefined(decodeNative(item.input));
  return input === undefined ? undefined : { title: input.output, summary: input.message };
}
