import { assert, it } from "@effect/vitest";

import { withoutToolInputSecrets } from "./toolInputSecrets.ts";

const webhook = (secret: string) => ({
  prompt: "Triage",
  schedule: { type: "webhook", signature: { header: "x-signature", secret } },
});

it("withholds the secrets an agent can pass to a T3 tool, called directly or by name", () => {
  for (const [tool, input, shown] of [
    ["schedule_task", webhook("SECRET"), webhook("[withheld]")],
    ["update_scheduled_task", webhook("SECRET"), webhook("[withheld]")],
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
  ] as const) {
    assert.deepEqual(withoutToolInputSecrets(`mcp__t3-code__${tool}`, input), shown);
    assert.deepEqual(withoutToolInputSecrets(tool, input), shown);
    assert.deepEqual(
      withoutToolInputSecrets("mcp__t3-code__tool_call", { name: tool, arguments: input }),
      { name: tool, arguments: shown },
    );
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
    fields: [{ name: "email", secret: false }],
    file_path: "/home/user/token.txt",
  };
  assert.deepEqual(withoutToolInputSecrets("mcp__other__list", plain), plain);
  assert.deepEqual(
    withoutToolInputSecrets("mcp__t3-code__t3_mcp_server_update", { name: "x", server: null }),
    { name: "x", server: null },
  );
});
