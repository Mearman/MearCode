import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { T3_HOME } from "../e2e.config.ts";
import { SECOND_HOME, startSecondServer } from "./second-server.ts";
import { makeState, rpcClient, runPromise, test, WEB } from "./t3.ts";

const decodePairing = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ credential: Schema.String })),
);
const decodeSessions = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        sessionId: Schema.String,
        client: Schema.Struct({ label: Schema.optional(Schema.String) }),
      }),
    ),
  ),
);

test("A revoked link says so and can be made again", WEB, async ({ t3, app, screen }) => {
  await t3.project("primary");
  const origin = app.baseUrl ?? "";
  const server = startSecondServer(origin);
  try {
    const { host } = await server.ready;
    const remote = makeState(SECOND_HOME);
    const pairingCode = Effect.gen(function* () {
      const pairing = yield* remote.cli(["auth", "pairing", "create", "--json"]);
      return (yield* decodePairing(pairing.stdout)).credential;
    });
    const linked = await runPromise(
      Effect.gen(function* () {
        const primary = yield* rpcClient(T3_HOME, origin);
        const link = yield* primary["peerLinks.link"]({
          url: host,
          pairingCode: yield* pairingCode,
          access: "approval-required",
        });
        return link.environmentId;
      }).pipe(Effect.scoped),
    );
    // As a person does in Sharing & access on the other machine.
    await runPromise(
      Effect.gen(function* () {
        const listed = yield* remote.cli(["auth", "session", "list", "--json"]);
        const links = (yield* decodeSessions(listed.stdout)).filter(({ client }) =>
          client.label?.endsWith(" · Scenario"),
        );
        expect(links.length).toBe(1);
        for (const { sessionId } of links) {
          yield* remote.cli(["auth", "session", "revoke", sessionId]);
        }
      }),
    );

    const showLinks = async () => {
      await t3.open("/settings/connections");
      await screen.getByRole("button", "List", { exact: true }).tap();
      await screen.getByText(host, { exact: true }).first().waitFor();
    };
    await showLinks();
    await app.screenshot("revoked-and-not-used-since");

    // Its address proves nothing, so only a call that is refused shows that the link is over.
    await runPromise(
      Effect.gen(function* () {
        const primary = yield* rpcClient(T3_HOME, origin);
        yield* primary["peerLinks.subscribeThread"]({
          environmentId: linked,
          threadId: ThreadId.make("thread:any"),
        }).pipe(Stream.runHead, Effect.ignore);
      }).pipe(Effect.scoped),
    );
    await showLinks();
    await app.screenshot("after-a-refused-call");
    const again = screen.getByRole("button", "Link again…", { exact: true });
    await expect(again).toBeVisible();
    await expect(screen.getByText(/no longer accepts this link/)).toBeVisible();

    await again.tap();
    await screen.getByPlaceholder("Paste the code").fill(await runPromise(pairingCode));
    await app.screenshot("link-again");
    await screen.getByRole("button", "Link", { exact: true }).last().tap();
    await expect(screen.getByText("Linked Scenario", { exact: true })).toBeVisible();
    await expect(screen.getByText(/no longer accepts this link/)).toBeHidden();
    await expect(screen.getByPlaceholder("Paste the code")).toBeHidden();
    await app.screenshot("linked-again");
  } finally {
    await server.stop();
  }
});
