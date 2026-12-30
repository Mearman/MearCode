# Agent outputs

Use **Outputs** in a thread to find what its agent delivered. **Outputs** beside the thread list brings together results from your connected threads, newest first. Open a result's source to see the surrounding conversation. Mark a result read to clear its unread indicator, or mark it done once you have finished with it. New declarations can notify you while the client is open.

MearCode servers support declarations automatically. For a stock T3 Code server, install the MearCode CLI on the machine that runs that server or its agent, and make sure the agent can run `mearcode outputs-mcp` from its service PATH. Keep running T3 Code as your server. In the MearCode client, select that environment under **Settings → Tools** and choose **Enable output declarations**. Do this once per stock environment where you want the tool. Start a new agent session if the current session has already loaded its MCP tools. <!-- product-name: keep -->

The external MCP server offers `declare_output` and sends the title, summary and optional links through the thread's ordinary tool call. A stock T3 Code client shows the tool call as usual. For a stock server, MearCode remembers what you have marked read or done on the device where you did it. MearCode servers keep that state on the server. <!-- product-name: keep -->
