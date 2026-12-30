import {
  AGENT_OUTPUT_SERVER,
  DECLARE_OUTPUT_TOOL,
  DeclareOutputInput,
} from "@t3tools/contracts/agentOutput";
import * as NodeStdio from "@effect/platform-node/NodeStdio";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as McpProtocol from "effect/ai/McpProtocol";
import * as McpServer from "effect/ai/McpServer";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

export const OUTPUTS_MCP_INSTRUCTIONS =
  "Use declare_output when you have a deliverable to hand over or a result that requires the user's action. Give it a short title, a useful summary, and links to anything the user should open. Use ordinary messages for progress. Declaring an output does not end the turn.";

export const AgentOutputsToolkit = Toolkit.make(
  Tool.make(DECLARE_OUTPUT_TOOL, {
    description: OUTPUTS_MCP_INSTRUCTIONS,
    parameters: DeclareOutputInput,
    success: Schema.String,
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.OpenWorld, false),
);

export const runAgentOutputsMcp = McpServer.runStdio({
  name: AGENT_OUTPUT_SERVER,
  version: "1.0.0",
  instructions: OUTPUTS_MCP_INSTRUCTIONS,
  protocols: [McpProtocol.v2025_06_18],
  registrations: Layer.effectDiscard(McpServer.registerToolkit(AgentOutputsToolkit)).pipe(
    Layer.provide(
      AgentOutputsToolkit.toLayer({
        declare_output: () => Effect.succeed("Output declared. Continue with any remaining work."),
      }),
    ),
  ),
}).pipe(Effect.provide([McpServer.McpServer.layer, NodeStdio.layer]));
