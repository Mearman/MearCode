import { assert, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import {
  heedUserDeviceHeader,
  type HostMachine,
  readLastUsedDevice,
  recordDeviceUse,
  userDeviceHeader,
  withLastUsedDeviceNote,
} from "./LastUsedDevice.ts";
import type { MessageDevice } from "./MessageDevices.ts";

const laptop: HostMachine = { environmentId: EnvironmentId.make("a"), os: "macOS", name: "laptop" };
const server: HostMachine = { environmentId: EnvironmentId.make("b"), os: "Linux", name: "box" };
const threadId = ThreadId.make("thread");
const phone: MessageDevice = { machine: "other", deviceType: "mobile", os: "iOS", name: "a-phone" };
const desk: MessageDevice = { machine: "other", deviceType: "desktop", os: "Linux", name: "box" };

const inEnvironment = <A, E>(use: Effect.Effect<A, E, SqlClient.SqlClient>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, default_provider, runtime_mode, interaction_mode, title,
        created_at, updated_at, payload_json
      ) VALUES (${threadId}, 'project', 'codex', 'full-access', 'default', 'Thread', '', '', '{}')
    `;
    return yield* use;
  }).pipe(Effect.provide(SqlitePersistence.layerMemory));

const told = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return withLastUsedDeviceNote("Go", yield* readLastUsedDevice(sql, threadId)).slice(4);
});

/** What agents on `there` are told after `device` was used on `here` and `here` called it. */
const relayed = (here: HostMachine, device: MessageDevice, there: HostMachine) =>
  Effect.gen(function* () {
    const header = yield* inEnvironment(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* recordDeviceUse(sql, here, device);
        yield* TestClock.adjust("20 minutes");
        return yield* userDeviceHeader(sql, threadId);
      }),
    );
    assert.isDefined(header);
    return yield* inEnvironment(
      Effect.gen(function* () {
        yield* heedUserDeviceHeader(yield* SqlClient.SqlClient, there, header!);
        return yield* told;
      }),
    );
  });

it.effect("places the user's device for the agents of a linked environment", () =>
  Effect.gen(function* () {
    assert.strictEqual(
      yield* relayed(laptop, { machine: "this", deviceType: "desktop" }, server),
      '[T3 Code: the user is not at this machine. They were last active on another device (macOS computer "laptop"), about 20 minutes ago.]',
    );
    assert.strictEqual(
      yield* relayed(laptop, desk, server),
      "[T3 Code: the user was last active on this machine, about 20 minutes ago.]",
    );
    assert.strictEqual(
      yield* relayed(laptop, phone, server),
      '[T3 Code: the user is not at this machine. They were last active on another device (iOS phone "a-phone"), about 20 minutes ago.]',
    );
    assert.strictEqual(
      yield* relayed(laptop, { ...desk, name: "elsewhere" }, server),
      '[T3 Code: the user may not be at this machine. They were last active on a device (Linux computer "elsewhere"), about 20 minutes ago.]',
    );
  }),
);

it.effect("keeps the latest use, and tells nobody the device of a thread others can read", () =>
  inEnvironment(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.strictEqual(yield* told, "");
      yield* TestClock.adjust("1 day");
      yield* recordDeviceUse(sql, server, phone);
      const older = encodeURIComponent(
        '{"ageMs":60000,"environmentId":"b","deviceType":"desktop"}',
      );
      yield* heedUserDeviceHeader(sql, server, older);
      yield* heedUserDeviceHeader(sql, server, "%");
      yield* heedUserDeviceHeader(sql, server, encodeURIComponent('{"ageMs":-1}'));
      assert.include(yield* told, 'iOS phone "a-phone"');

      yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json = '{"guestShare":{}}'`;
      assert.isUndefined(yield* userDeviceHeader(sql, threadId));
      assert.strictEqual(
        yield* told,
        "[T3 Code: the user is not at this machine. They were last active on another device, within the last 5 minutes.]",
      );
    }),
  ),
);
