import type { AuthClientMetadataDeviceType } from "@t3tools/contracts/auth";
import { MessageId, type RuntimeRequestId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { startsWithCommand } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

/**
 * The device a person sent a message from. It stays on this server and in the prompt: a thread's
 * messages go to everyone who can read it, who must not learn which devices the sender has.
 */
export interface MessageDevice {
  /** Where the device is, as seen from the machine the agent runs on. */
  readonly machine: "this" | "other" | "unknown";
  readonly deviceType: AuthClientMetadataDeviceType;
  readonly os?: string | undefined;
  readonly name?: string | undefined;
}

interface MessageDeviceRow {
  readonly message_id: MessageId;
  readonly machine: MessageDevice["machine"];
  readonly device_type: MessageDevice["deviceType"];
  readonly os: string | null;
  readonly name: string | null;
  readonly shared: 0 | 1;
}

/** Whether someone who may not list the user's devices can read `thread`. */
export const othersReadThread = (sql: SqlClient.SqlClient) => sql`(
  json_extract(thread.payload_json, '$.guestShare') IS NOT NULL OR EXISTS (
    SELECT 1 FROM auth_sessions AS session
    WHERE session.revoked_at IS NULL
      AND session.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      -- Agents, and this machine's own commands.
      AND session.subject NOT IN ('mcp-client', 'cli')
      AND session.scopes LIKE '%"orchestration:read"%'
      AND session.scopes NOT LIKE '%"access:read"%'
  )
)`;

/** The devices of these messages, without their details while others can read the thread. */
export const readMessageDevices = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  messageIds: ReadonlyArray<MessageId>,
) {
  if (messageIds.length === 0) return new Map<MessageId, MessageDevice>();
  const rows = yield* sql<MessageDeviceRow>`
    SELECT device.message_id, device.machine, device.device_type, device.os, device.name,
      ${othersReadThread(sql)} AS shared
    FROM fork_message_devices AS device
    JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = ${threadId}
    WHERE ${sql.in("device.message_id", messageIds)}
  `;
  return new Map<MessageId, MessageDevice>(
    rows.map((row) => [
      row.message_id,
      // An agent can repeat what it was told, to a guest or to a client that may not list devices.
      row.shared === 1
        ? { machine: row.machine, deviceType: "unknown" }
        : {
            machine: row.machine,
            deviceType: row.device_type,
            ...(row.os === null ? {} : { os: row.os }),
            ...(row.name === null ? {} : { name: row.name }),
          },
    ]),
  );
});

/** Keeps the first device stored for a message, so sending an id again cannot replace it. */
export const storeMessageDevice = Effect.fn("MessageDevices.store")(function* (
  sql: SqlClient.SqlClient,
  message: { readonly id: MessageId; readonly threadId: ThreadId },
  device: MessageDevice,
) {
  yield* sql`
    INSERT INTO fork_message_devices (message_id, thread_id, machine, device_type, os, name)
    VALUES (
      ${message.id}, ${message.threadId}, ${device.machine}, ${device.deviceType},
      ${device.os ?? null}, ${device.name ?? null}
    )
    ON CONFLICT DO NOTHING
  `;
});

/** The message that carries the answer to a question asked outside a tool call. */
export const asyncAnswerMessageId = (requestId: RuntimeRequestId): MessageId =>
  MessageId.make(`async-answer:${requestId}`);

const DEVICE_NOUNS = {
  desktop: "computer",
  mobile: "phone",
  tablet: "tablet",
  bot: undefined,
  unknown: undefined,
} satisfies Record<AuthClientMetadataDeviceType, string | undefined>;

export const describeDevice = (device: MessageDevice): string =>
  [
    device.os,
    DEVICE_NOUNS[device.deviceType],
    device.name === undefined ? undefined : JSON.stringify(device.name),
  ]
    .filter((part) => part !== undefined)
    .join(" ");

/**
 * The device in a line the model reads after the message, or the text unchanged for a command,
 * whose arguments would swallow it. It follows the message because harnesses name a session after
 * the start of its first prompt.
 */
export function withDeviceNote(
  message: { readonly attachments: ReadonlyArray<unknown> },
  text: string,
  device: MessageDevice | undefined,
): string {
  if (device === undefined || startsWithCommand(text)) return text;
  // A resumed run has an empty prompt, which must stay empty.
  if (text === "" && message.attachments.length === 0) return text;
  const description = describeDevice(device);
  const described = description === "" ? "" : ` (${description})`;
  const note =
    device.machine === "this"
      ? "[T3 Code: the user sent this from this machine.]"
      : device.machine === "other"
        ? `[T3 Code: the user sent this from another device${described}, not from this machine.]`
        : `[T3 Code: the user sent this from a device${described} that may not be this machine.]`;
  return text === "" ? note : `${text}\n\n${note}`;
}
