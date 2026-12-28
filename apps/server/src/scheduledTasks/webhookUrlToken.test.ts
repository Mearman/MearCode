import { assert, it } from "@effect/vitest";

import { withoutWebhookUrlToken } from "./webhookUrlToken.ts";

const TOKEN = "Tok3n_-value";
const RELAY = "v1/hooks/0123456789abcdef";

it("withholds the token however the address is written", () => {
  for (const [address, shown] of [
    [`https://box.example.com/api/hooks/task-1/${TOKEN}?a=1`, "task-1/[withheld]?a=1"],
    [`https://relay.example.com/${RELAY}/task-1/${TOKEN}`, "task-1/[withheld]"],
    [`"/api\\/hooks\\/task-1\\/${TOKEN}"`, 'task-1\\/[withheld]"'],
    [`/api\\u002fhooks\\u002ftask-1\\u002f${TOKEN}`, "task-1\\u002f[withheld]"],
    [`/api/hooks/task%2Fone%3Ahook/%41${TOKEN}`, "task%2Fone%3Ahook/[withheld]"],
    [
      `https://a.example.com/?to=https%3A%2F%2Fbox.example.com%2Fapi%2Fhooks%2Ftask-1%2F${TOKEN}`,
      "task-1%2F[withheld]",
    ],
    [
      `https%3a%2f%2frelay.example.com%2f${RELAY.replaceAll("/", "%2f")}%2ftask-1%2f${TOKEN}`,
      "task-1%2f[withheld]",
    ],
    [`%252Fapi%252Fhooks%252Ftask%2525201%252F${TOKEN}`, "task%2525201%252F[withheld]"],
  ] as const) {
    const text = withoutWebhookUrlToken(`before ${address}`);
    assert.notInclude(text, TOKEN);
    assert.isTrue(text.endsWith(shown), text);
  }
});

it("withholds each token and leaves other text alone", () => {
  assert.equal(
    withoutWebhookUrlToken("/api/hooks/a/one /api/hooks/b/two and /api/hooks/a"),
    "/api/hooks/a/[withheld] /api/hooks/b/[withheld] and /api/hooks/a",
  );
  for (const text of [
    "src/hooks/useThing/index.ts",
    "myapi/hooks/a/b",
    "/api/hooks//token",
    "/api/hooks/two words/token",
    "/v1/hooks/nothex/a/b",
    "%2Fapi%2Fhooks%2Fa",
  ]) {
    assert.equal(withoutWebhookUrlToken(text), text);
  }
});

it("reads text of any length", () => {
  const long = "a".repeat(20_000_000);
  assert.equal(withoutWebhookUrlToken(`/api/hooks/a/${long}`), "/api/hooks/a/[withheld]");
  assert.equal(
    withoutWebhookUrlToken(`/api/hooks/${long}/token`).length,
    `/api/hooks/${long}/[withheld]`.length,
  );
  const slashes = `/api${"\\".repeat(5_000_000)}/hooks/a/token`;
  assert.isTrue(withoutWebhookUrlToken(slashes).endsWith("/hooks/a/[withheld]"));
});
