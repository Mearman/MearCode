import { assert, it } from "@effect/vitest";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";

import { withoutToolInputSecrets, withoutToolOutputSecrets } from "./toolInputSecrets.ts";

const webhook = (secret: string) => ({
  prompt: "Triage",
  schedule: { type: "webhook", signature: { header: "x-signature", secret } },
});
const webhookText = (secret: string) => ({
  prompt: "Triage",
  schedule: JSON.stringify(webhook(secret).schedule),
});

it("withholds the secrets an agent can pass to a T3 tool, called directly or by name", () => {
  for (const [tool, input, shown] of [
    ["schedule_task", webhook("SECRET"), webhook("[withheld]")],
    ["update_scheduled_task", webhook("SECRET"), webhook("[withheld]")],
    // Some agents send the schedule as JSON text.
    ["schedule_task", webhookText("SECRET"), webhookText("[withheld]")],
    ["update_scheduled_task", webhookText("SECRET"), webhookText("[withheld]")],
    ["schedule_task", { schedule: '{"secret":"SECRET"' }, { schedule: "[withheld]" }],
    ["schedule_task", { schedule: '"SECRET"' }, { schedule: "[withheld]" }],
    [
      "schedule_task",
      { schedule: { type: "webhook", signature: '{"header":"x-signature","secret":"SECRET"}' } },
      {
        schedule: { type: "webhook", signature: '{"header":"x-signature","secret":"[withheld]"}' },
      },
    ],
    [
      "update_scheduled_task",
      { schedule: { signature: "SECRET" } },
      { schedule: { signature: "[withheld]" } },
    ],
    [
      "request_secret",
      { label: "Key", reason: "Deploy", value: "SECRET" },
      { label: "Key", reason: "Deploy", value: "[withheld]" },
    ],
    [
      "t3_mcp_server_update",
      { name: "tracker", server: { url: "https://x.test?key=SECRET", env: { KEY: "SECRET" } } },
      { name: "tracker", server: "[withheld]" },
    ],
    [
      "t3_mcp_server_update",
      { name: "tracker", server: '{"env":{"KEY":"SECRET"}}' },
      { name: "tracker", server: "[withheld]" },
    ],
  ] as const) {
    assert.deepEqual(withoutToolInputSecrets(`mcp__t3-code__${tool}`, input), shown);
    for (const name of [
      tool,
      `mcp__t3_code_direct__${tool}`,
      `t3_code/${tool}`,
      `t3-code · ${tool}`,
      `t3-code-thread_1_${tool}`,
      `t3-code:${tool} completed`,
    ]) {
      assert.equal(resolveT3McpToolId(name), tool);
      assert.deepEqual(withoutToolInputSecrets(name, input), shown);
    }
    assert.deepEqual(
      withoutToolInputSecrets("mcp__t3-code__tool_call", { name: tool, arguments: input }),
      { name: tool, arguments: shown },
    );
    // Threads saved before keep the wrapper that an agent reported the call in.
    for (const wrapper of ["arguments", "Arguments", "tool_input"]) {
      assert.deepEqual(withoutToolInputSecrets(`t3-code.${tool}`, { tool, [wrapper]: input }), {
        tool,
        [wrapper]: shown,
      });
    }
    // A call that was refused for sending text is in the history too.
    const text = JSON.stringify(input);
    assert.equal(withoutToolInputSecrets(tool, text), JSON.stringify(shown));
    assert.deepEqual(withoutToolInputSecrets("tool_call", { name: tool, arguments: text }), {
      name: tool,
      arguments: JSON.stringify(shown),
    });
    assert.equal(withoutToolInputSecrets(tool, `${text}...`), "[withheld]");
  }
});

it("withholds all of a tool_call that does not say which tool it calls", () => {
  const definition = { url: "https://x.test?key=SECRET", env: { KEY: "SECRET" } };
  const server = "[withheld]";
  for (const toolName of ["editor_t3_code_f6129534.tool_call", "mcp__t3-code__tool_call"]) {
    for (const [input, shown] of [
      [
        { label: "Key", reason: "Deploy", value: "SECRET" },
        { label: "[withheld]", reason: "[withheld]", value: "[withheld]" },
      ],
      // Here `name` is that of the tool server, not of a T3 tool.
      [
        { name: "tracker", server: definition },
        { name: "[withheld]", server },
      ],
      [{ name: "tracker" }, { name: "[withheld]" }],
      [
        { name: "device_list", server: definition },
        { name: "[withheld]", server },
      ],
    ] as const) {
      assert.deepEqual(withoutToolInputSecrets(toolName, input), shown);
      assert.equal(withoutToolOutputSecrets(toolName, input, "SECRET"), "[withheld]");
    }
    // A call without arguments, and one in the wrapper that an agent reported it in.
    assert.deepEqual(withoutToolInputSecrets(toolName, { name: "device_list" }), {
      name: "device_list",
    });
    assert.deepEqual(
      withoutToolInputSecrets(toolName, {
        tool: "tool_call",
        arguments: { name: "request_secret", arguments: { label: "Key", value: "SECRET" } },
      }),
      {
        tool: "tool_call",
        arguments: { name: "request_secret", arguments: { label: "Key", value: "[withheld]" } },
      },
    );
  }
});

it("withholds a call saved as the text that carried it", () => {
  const input = { path: "xd://mcp__t3_code_request_secret", content: '{"value":"SECRET' };
  assert.deepEqual(withoutToolInputSecrets("t3-code.request_secret", input), {
    ...input,
    content: "[withheld]",
  });
  const command = "mcp__t3_code_request_secret --value SECRET";
  for (const toolName of ["t3-code.request_secret", "t3-code.tool_call"]) {
    for (const [saved, shown] of [
      [{ command }, { command: "[withheld]" }],
      [{ command: ["bash", "-lc", command] }, { command: "[withheld]" }],
      [
        { executable: "bash", args: ["-lc", command] },
        { executable: "bash", args: "[withheld]" },
      ],
    ] as const) {
      assert.deepEqual(withoutToolInputSecrets(toolName, saved), shown);
    }
  }
});

it("withholds what a tool that shows tool servers answers", () => {
  const output = {
    servers: { tracker: { url: "https://x.test?key=SECRET", env: { KEY: "SECRET" } } },
  };
  for (const tool of ["t3_mcp_server_update", "t3_mcp_servers_read"]) {
    for (const [name, input] of [
      [tool, {}],
      [`mcp__t3-code__${tool}`, {}],
      ["mcp__t3-code__tool_call", { name: tool, arguments: {} }],
      ["mcp__t3-code__tool_call", { name: ` ${tool} ` }],
      ["mcp__t3-code__tool_call", JSON.stringify({ name: tool })],
      ["mcp__t3-code__tool_call", `{"name":"${tool}"`],
    ] as const) {
      assert.equal(withoutToolOutputSecrets(name, input, output), "[withheld]");
      assert.isUndefined(withoutToolOutputSecrets(name, input, undefined));
    }
  }
  assert.equal(withoutToolOutputSecrets("mcp__t3-code__t3_project_list", {}, output), output);
  assert.equal(withoutToolOutputSecrets(null, null, output), output);
  assert.equal(withoutToolOutputSecrets("tool_call", '{"name":"device_list"}', output), output);
  assert.equal(withoutToolInputSecrets("Bash", "not JSON"), "not JSON");
});

it("withholds values under a name that ends in one for a secret", () => {
  for (const name of [
    "GITHUB_TOKEN",
    "OPENAI_API_KEY",
    "x-api-key",
    "secretKey",
    "AWS_SECRET_ACCESS_KEY",
    "Proxy-Authorization",
    "DB_PASSWORD",
  ]) {
    assert.deepEqual(withoutToolInputSecrets("mcp__other__run", { env: { [name]: "SECRET" } }), {
      env: { [name]: "[withheld]" },
    });
  }
});

it("withholds values under a name that means a secret and nothing else", () => {
  // A provider can report a call without the tool's name.
  assert.deepEqual(withoutToolInputSecrets(null, { password: "SECRET" }), {
    password: "[withheld]",
  });
  assert.deepEqual(
    withoutToolInputSecrets("mcp__other__login", {
      user: "ada",
      password: "SECRET",
      accounts: [{ "api-key": "SECRET", client_secret: "SECRET", Authorization: "SECRET" }],
    }),
    {
      user: "ada",
      password: "[withheld]",
      accounts: [
        { "api-key": "[withheld]", client_secret: "[withheld]", Authorization: "[withheld]" },
      ],
    },
  );
  const plain = {
    value: "kept",
    secret: false,
    password: "${VAULT_PASSWORD}",
    pageToken: "next",
    next_page_token: "next",
    AWS_ACCESS_KEY_ID: "kept",
    tokenizer: "kept",
    fields: [{ name: "email", secret: false }],
    file_path: "/home/user/token.txt",
  };
  assert.deepEqual(withoutToolInputSecrets("mcp__other__list", plain), plain);
  assert.deepEqual(
    withoutToolInputSecrets("mcp__t3-code__t3_mcp_server_update", { name: "x", server: null }),
    { name: "x", server: null },
  );
});
