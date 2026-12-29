import { AuthClientMetadataDeviceType } from "@t3tools/contracts/auth";
import { EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { startsWithCommand } from "@t3tools/contracts/orchestrationV2";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import { deviceName, HOST_OS } from "../auth/messageDevice.ts";
import { describeDevice, type MessageDevice, othersReadThread } from "./MessageDevices.ts";

/** A device as any environment can place it: "this machine" on one is another machine elsewhere. */
interface PlacedDevice extends Omit<MessageDevice, "machine"> {
  /** The environment on whose machine the device is, when that is known. */
  readonly environmentId?: EnvironmentId | undefined;
  /** Environments whose machine it is known not to be. */
  readonly notOn?: EnvironmentId | undefined;
}

/** This environment, as its machine is described to others. */
export interface HostMachine {
  readonly environmentId: EnvironmentId;
  readonly os?: string | undefined;
  readonly name?: string | undefined;
}

export interface LastUsedDevice extends MessageDevice {
  readonly minutesAgo: number;
}

interface LastUsedRow {
  readonly used_at: number;
  readonly machine: MessageDevice["machine"];
  readonly environment_id: EnvironmentId | null;
  readonly not_on: EnvironmentId | null;
  readonly device_type: MessageDevice["deviceType"];
  readonly os: string | null;
  readonly name: string | null;
  readonly shared: 0 | 1;
}

const MINUTE_MS = 60_000;

/** Records a use unless a later one is known. There is one user, so one row. */
const store = (
  sql: SqlClient.SqlClient,
  machine: MessageDevice["machine"],
  device: PlacedDevice,
  usedAt: number,
) => sql`
  INSERT INTO fork_last_used_device (
    id, used_at, machine, environment_id, not_on, device_type, os, name
  ) VALUES (
    1, ${usedAt}, ${machine}, ${device.environmentId ?? null}, ${device.notOn ?? null}, ${device.deviceType},
    ${device.os ?? null}, ${device.name ?? null}
  )
  ON CONFLICT (id) DO UPDATE SET
    used_at = excluded.used_at, machine = excluded.machine, environment_id = excluded.environment_id,
    not_on = excluded.not_on, device_type = excluded.device_type, os = excluded.os,
    name = excluded.name
  WHERE excluded.used_at > fork_last_used_device.used_at
`;

/** This server's machine. */
export const readHostMachine = Effect.fnUntraced(function* (environmentId: EnvironmentId) {
  const os = HOST_OS[yield* HostProcess.Platform];
  const name = deviceName(yield* HostProcess.Hostname);
  return {
    environmentId,
    ...(os === undefined ? {} : { os }),
    ...(name === undefined ? {} : { name }),
  } satisfies HostMachine;
});

/** Records that the user is using `device` now. */
export const recordDeviceUse = Effect.fn("LastUsedDevice.record")(function* (
  sql: SqlClient.SqlClient,
  host: HostMachine,
  { machine, ...device }: MessageDevice,
) {
  yield* store(
    sql,
    machine,
    machine === "this"
      ? { deviceType: "desktop", ...host }
      : { ...device, ...(machine === "other" ? { notOn: host.environmentId } : {}) },
    yield* Clock.currentTimeMillis,
  );
});

const read = Effect.fnUntraced(function* (sql: SqlClient.SqlClient, threadId: ThreadId) {
  const rows = yield* sql<LastUsedRow>`
    SELECT used.*, ${othersReadThread(sql)} AS shared
    FROM fork_last_used_device AS used
    JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = ${threadId}
  `;
  const row = rows[0];
  if (row === undefined) return undefined;
  return { row, ageMs: Math.max(0, (yield* Clock.currentTimeMillis) - row.used_at) };
});

/** Places a device a linked environment told of, which knows only its own machine. */
const machineOf = (device: PlacedDevice, host: HostMachine): MessageDevice["machine"] => {
  if (device.environmentId !== undefined) {
    return device.environmentId === host.environmentId ? "this" : "other";
  }
  if (device.notOn === host.environmentId) return "other";
  if (device.deviceType === "mobile" || device.deviceType === "tablet") return "other";
  // A machine's host name and its name on the network can differ, so another name proves nothing.
  if (device.name !== undefined && device.name.toLowerCase() === host.name?.toLowerCase()) {
    return "this";
  }
  return device.os !== undefined && host.os !== undefined && device.os !== host.os
    ? "other"
    : "unknown";
};

/** The device the user last used, for the prompt of a thread's agent. */
export const readLastUsedDevice = Effect.fn("LastUsedDevice.read")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
) {
  const found = yield* read(sql, threadId);
  if (found === undefined) return undefined;
  const { row, ageMs } = found;
  return {
    machine: row.machine,
    // An agent can repeat what it was told, to a guest or to a client that may not list devices.
    ...(row.shared === 1
      ? { deviceType: "unknown" as const }
      : {
          deviceType: row.device_type,
          ...(row.os === null ? {} : { os: row.os }),
          ...(row.name === null ? {} : { name: row.name }),
        }),
    minutesAgo: Math.floor(ageMs / MINUTE_MS),
  } satisfies LastUsedDevice;
});

/**
 * `T3-User-Device: <URI-encoded JSON>`: the device the user last used, for the agents of a linked
 * environment the user's own client does not reach. It carries an age, because clocks differ.
 */
export const USER_DEVICE_HEADER = "t3-user-device";

const UserDeviceHeader = Schema.fromJsonString(
  Schema.Struct({
    ageMs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    environmentId: Schema.optionalKey(EnvironmentId),
    notOn: Schema.optionalKey(EnvironmentId),
    deviceType: AuthClientMetadataDeviceType,
    os: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(32))),
    name: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[a-z0-9-]{1,63}$/i))),
  }),
);
const encodeHeader = Schema.encodeSync(UserDeviceHeader);
const decodeHeader = Schema.decodeUnknownOption(UserDeviceHeader);

/** The header for a call a thread's agent makes, or undefined when there is nothing it may say. */
export const userDeviceHeader = Effect.fn("LastUsedDevice.header")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
) {
  const found = yield* read(sql, threadId);
  if (found === undefined || found.row.shared === 1) return undefined;
  const { row, ageMs } = found;
  return encodeURIComponent(
    encodeHeader({
      ageMs,
      ...(row.environment_id === null ? {} : { environmentId: row.environment_id }),
      ...(row.not_on === null ? {} : { notOn: row.not_on }),
      deviceType: row.device_type,
      ...(row.os === null ? {} : { os: row.os }),
      ...(row.name === null ? {} : { name: row.name }),
    }),
  );
});

/** Keeps what a linked environment says, unless a later use is known here. A malformed header says nothing. */
export const heedUserDeviceHeader = Effect.fn("LastUsedDevice.heed")(function* (
  sql: SqlClient.SqlClient,
  host: HostMachine,
  header: string,
) {
  const text = yield* Effect.option(
    Effect.try({ try: () => decodeURIComponent(header), catch: () => "malformed" as const }),
  );
  const heard = Option.flatMap(text, decodeHeader);
  if (Option.isNone(heard)) return;
  const { ageMs, ...device } = heard.value;
  yield* store(sql, machineOf(device, host), device, (yield* Clock.currentTimeMillis) - ageMs);
});

/** Coarse, because the exact time changes nothing for the agent. */
const ago = (minutes: number): string => {
  if (minutes < 5) return "within the last 5 minutes";
  if (minutes < 60) return `about ${Math.round(minutes / 5) * 5} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours === 1 ? "about an hour ago" : `about ${hours} hours ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "about a day ago" : `about ${days} days ago`;
};

/** Where the user last was, in a line after a prompt they did not send. */
export function withLastUsedDeviceNote(text: string, device: LastUsedDevice | undefined): string {
  if (device === undefined || text === "" || startsWithCommand(text)) return text;
  const when = ago(device.minutesAgo);
  const description = describeDevice(device);
  const described = description === "" ? "" : ` (${description})`;
  // Said first, because agents pass over a line that only reports a past use.
  const note =
    device.machine === "this"
      ? `[T3 Code: the user was last active on this machine, ${when}.]`
      : device.machine === "other"
        ? `[T3 Code: the user is not at this machine. They were last active on another device${described}, ${when}.]`
        : `[T3 Code: the user may not be at this machine. They were last active on a device${described}, ${when}.]`;
  return `${text}\n\n${note}`;
}
