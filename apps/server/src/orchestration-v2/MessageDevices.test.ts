import { assert, it } from "@effect/vitest";
import { MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { type MessageDevice, readMessageDevices, storeMessageDevice } from "./MessageDevices.ts";

const phone: MessageDevice = { machine: "other", deviceType: "mobile", os: "iOS", name: "a-phone" };
const threadId = ThreadId.make("thread");
const id = MessageId.make("message");

it.effect("gives a device's details only while nobody else can read the thread", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const read = Effect.map(readMessageDevices(sql, threadId, [id]), (devices) => devices.get(id));
    const shareWithGuest = (share: string | null) => sql`
      UPDATE orchestration_v2_projection_threads
      SET payload_json = json_object('guestShare', json(${share}))
    `;
    const pair = (session: string, scopes: string) => sql`
      INSERT INTO auth_sessions (session_id, subject, scopes, method, issued_at, expires_at)
      VALUES (${session}, 'one-time-token', ${scopes}, 'bearer-access-token',
        '2026-01-01T00:00:00.000Z', '9999-01-01T00:00:00.000Z')
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, default_provider, runtime_mode, interaction_mode, title,
        created_at, updated_at, payload_json
      ) VALUES (${threadId}, 'project', 'codex', 'full-access', 'default', 'Thread', '', '', '{}')
    `;
    yield* storeMessageDevice(sql, { id, threadId }, phone);
    yield* storeMessageDevice(sql, { id, threadId }, { machine: "this", deviceType: "desktop" });
    yield* pair("own", '["orchestration:read","access:read"]');
    assert.deepStrictEqual(yield* read, phone);

    const withheld = { machine: "other", deviceType: "unknown" } as const;
    yield* shareWithGuest("{}");
    assert.deepStrictEqual(yield* read, withheld);
    yield* shareWithGuest("null");
    assert.deepStrictEqual(yield* read, phone);
    yield* pair("teammate", '["orchestration:read","orchestration:operate"]');
    assert.deepStrictEqual(yield* read, withheld);

    yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at = '2026-01-01'`;
    assert.isUndefined(yield* read);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
