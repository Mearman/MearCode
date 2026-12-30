import { AGENT_OUTPUT_COMMAND } from "@t3tools/contracts/agentOutput";
import * as Command from "effect/cli/Command";

import { runAgentOutputsMcp } from "../mcp/AgentOutputsMcp.ts";

export const agentOutputsMcpCommand = Command.make(AGENT_OUTPUT_COMMAND).pipe(
  Command.withDescription("Run the MearCode Outputs MCP server over standard input and output."),
  Command.unlisted,
  Command.withHandler(() => runAgentOutputsMcp),
);
