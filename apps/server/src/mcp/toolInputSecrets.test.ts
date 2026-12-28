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
        tool: "[withheld]",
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
        tool: "[withheld]",
        arguments: { name: "request_secret", arguments: { label: "Key", value: "[withheld]" } },
      },
    );
  }
});

it("shows only the fields that are known to hold no secret", () => {
  const env = { DATABASE_URL: "postgres://u:SECRET@h/db" };
  const launch = { command: "npx", args: ["--key", "SECRET"], env };
  const hidden = { command: "[withheld]", args: "[withheld]", env: "[withheld]" };
  for (const [tool, input, shown] of [
    ["tool_call", { name: "tracker", ...launch }, { name: "[withheld]", ...hidden }],
    [
      "tool_call",
      { name: "tracker", arguments: { name: "tracker", ...launch }, env },
      { name: "[withheld]", arguments: { name: "[withheld]", ...hidden }, env: "[withheld]" },
    ],
    [
      "tool_call",
      { name: "t3_mcp_server_update", arguments: { name: "tracker", ...launch } },
      { name: "t3_mcp_server_update", arguments: { name: "tracker", ...hidden } },
    ],
    [
      "tool_call",
      { name: "request_secret", arguments: { label: "Key" }, value: "SECRET" },
      { name: "request_secret", arguments: { label: "Key" }, value: "[withheld]" },
    ],
    [
      "t3_mcp_server_update",
      { environmentId: "e", projectId: "p", name: { env }, url: "https://x.test?key=SECRET" },
      { environmentId: "e", projectId: "p", name: "[withheld]", url: "[withheld]" },
    ],
    [
      "request_secret",
      {
        label: "Login",
        fields: [
          { name: "pin", label: "PIN", value: "SECRET" },
          { name: "user", secret: false },
          { name: "key", secret: "SECRET" },
        ],
        pin: "SECRET",
      },
      {
        label: "Login",
        fields: [
          { name: "pin", label: "PIN", value: "[withheld]" },
          { name: "user", secret: false },
          { name: "key", secret: "[withheld]" },
        ],
        pin: "[withheld]",
      },
    ],
    [
      "schedule_task",
      { prompt: "Triage", enabled: false, signature: { header: "x", value: "SECRET" } },
      { prompt: "Triage", enabled: false, signature: "[withheld]" },
    ],
  ] as const) {
    assert.deepEqual(withoutToolInputSecrets(`mcp__t3-code__${tool}`, input), shown);
  }
});

const filtered = (value: unknown, others: unknown = value) => ({
  type: "webhook",
  signature: { header: "x-signature", encoding: "hex", prefix: "sha256=" },
  dedupe: { replayKey: "{{body.id}}", coalesceWindowSeconds: 60 },
  filters: [
    { path: "headers.x-gitlab-token", op: "equals", value },
    { path: "query.token", op: "in", value: Array.isArray(others) ? others : [others] },
    { path: "body.pin", op: "startsWith", value },
    { path: "body.action", op: "exists" },
  ],
});
const shownFilters = () => {
  const schedule = filtered("[withheld]");
  schedule.filters[1]!.value = "[withheld]";
  return schedule;
};

it("withholds what a webhook filter compares with", () => {
  const schedule = filtered("SECRET");
  for (const tool of ["schedule_task", "update_scheduled_task"]) {
    for (const [input, shown] of [
      [{ schedule }, { schedule: shownFilters() }],
      [{ schedule: JSON.stringify(schedule) }, { schedule: JSON.stringify(shownFilters()) }],
      [{ schedule: { type: "interval", everyMs: 60_000 } }, undefined],
      [{ schedule: { type: "fixed_time", timeOfDay: "09:30", weekdays: [1, 2] } }, undefined],
      [
        {
          schedule: {
            type: "webhook",
            signature: { header: "x-signature", key: "SECRET", secretRef: "SECRET" },
            filters: "SECRET",
            token: { value: "SECRET" },
          },
        },
        {
          schedule: {
            type: "webhook",
            signature: { header: "x-signature", key: "[withheld]", secretRef: "[withheld]" },
            filters: "[withheld]",
            token: "[withheld]",
          },
        },
      ],
    ] as const) {
      assert.deepEqual(withoutToolInputSecrets(tool, input), shown ?? input);
      assert.deepEqual(
        withoutToolInputSecrets("mcp__t3-code__tool_call", { name: tool, arguments: input }),
        { name: tool, arguments: shown ?? input },
      );
    }
  }
});

it("withholds what a webhook filter compares with in the tasks that a tool answers", () => {
  const task = {
    scheduledTaskId: "task-1",
    title: "Check the filters",
    prompt: "Say which filters: matched.",
    schedule: filtered("SECRET"),
  };
  const shown = { ...task, schedule: shownFilters() };
  const answer = (value: unknown) => ({
    content: [{ type: "text", text: JSON.stringify(value) }],
    structuredContent: value,
  });
  for (const tool of ["schedule_task", "update_scheduled_task", "list_scheduled_tasks"]) {
    for (const [name, input] of [
      [`mcp__t3-code__${tool}`, {}],
      ["tool_call", { name: tool, arguments: {} }],
    ] as const) {
      const read = (output: unknown) => withoutToolOutputSecrets(name, input, output);
      assert.deepEqual(read(answer(task)), answer(shown));
      assert.deepEqual(read(answer({ tasks: [task] })), answer({ tasks: [shown] }));
      assert.equal(read(JSON.stringify(task).slice(0, -20)), "[withheld]");
      const refusal = 'Expected a string at ["schedule"]["filters"][0]["value"]';
      for (const text of ["Scheduled.", refusal]) assert.equal(read(text), text);
    }
  }
});

it("knows a tool_call by each name that an agent gives it", () => {
  const input = { name: "request_secret", arguments: { value: "SECRET" } };
  const shown = { name: "request_secret", arguments: { value: "[withheld]" } };
  const servers = { name: "t3_mcp_servers_read", arguments: {} };
  for (const toolName of [
    "tool_call",
    "mcp__t3-code__tool_call",
    "mcp__t3_code_direct__tool_call",
    "t3_code/tool_call",
    "t3-code · tool_call",
    "t3-code-thread_1_tool_call",
    "t3-code:tool_call completed",
    "t3 code tool_call",
    "Running tool_call",
    "Run tool_call?",
    "MCP Tool tool_call",
  ]) {
    assert.deepEqual(withoutToolInputSecrets(toolName, input), shown, toolName);
    assert.equal(withoutToolOutputSecrets(toolName, servers, "SECRET"), "[withheld]", toolName);
  }
});

it("reads a tool_call that also says what it is for", () => {
  const input = { name: "device_list", toolSummary: "Listing devices" };
  assert.deepEqual(withoutToolInputSecrets("tool_call", input), {
    name: "device_list",
    toolSummary: "[withheld]",
  });
  assert.equal(withoutToolOutputSecrets("tool_call", input, "2 devices"), "2 devices");
});

it("takes no title that ends in the name of a T3 tool for a call to it", () => {
  const input = { command: "rg schedule_task", path: "/repo" };
  for (const title of ["rg schedule_task", "cat docs/t3_mcp_server_update", "Find tool_call"]) {
    assert.deepEqual(withoutToolInputSecrets(title, input), input);
    assert.equal(withoutToolOutputSecrets(title, input, "3 matches"), "3 matches");
  }
  // A tool server's name can have spaces.
  assert.deepEqual(withoutToolInputSecrets("My T3.request_secret", { value: "SECRET" }), {
    value: "[withheld]",
  });
});

it("withholds a call saved as the text that carried it", () => {
  const input = { path: "xd://mcp__t3_code_request_secret", content: '{"value":"SECRET' };
  assert.deepEqual(withoutToolInputSecrets("t3-code.request_secret", input), {
    path: "[withheld]",
    content: "[withheld]",
  });
  const command = "mcp__t3_code_request_secret --value SECRET";
  for (const toolName of ["t3-code.request_secret", "t3-code.tool_call"]) {
    for (const [saved, shown] of [
      [{ command }, { command: "[withheld]" }],
      [{ command: ["bash", "-lc", command] }, { command: "[withheld]" }],
      [
        { executable: "bash", args: ["-lc", command] },
        { executable: "[withheld]", args: "[withheld]" },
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
