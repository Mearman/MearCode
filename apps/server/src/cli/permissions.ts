import * as NodeWS from "@effect/platform-node/NodeWS";
import { blockedPathNotices } from "@t3tools/client-runtime/connection/blocked-paths";
import { AuthEnvironmentMaintainScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import {
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
} from "@t3tools/contracts/environment";
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import {
  type ServerConfig as ServerConfigSnapshot,
  ServerPermissionCheckResult,
} from "@t3tools/contracts/server";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";
import { initializeGT } from "gt-i18n";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { readLiveServerRuntimeState } from "../serverRuntimeState.ts";
import { baseDirFlag, resolveCliAuthConfig } from "./config.ts";

class PermissionsCommandError extends Schema.TaggedError<PermissionsCommandError>()(
  "PermissionsCommandError",
  { message: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override readonly [Runtime.errorReported] = false;
}
const isPermissionsCommandError = Schema.is(PermissionsCommandError);

const encodeResult = Schema.encodeEffect(Schema.fromJsonString(ServerPermissionCheckResult));

/** In the clients' words, which their own source marks for translation. The command line is English. */
const formatPermissionCheck = (
  { complete, blockedPaths }: ServerPermissionCheckResult,
  environment: ServerConfigSnapshot["environment"],
  nowMs: number,
) =>
  [
    ...blockedPathNotices(environment.label, { blockedPaths, environment }, nowMs).map(
      ({ title, fix, detail }) => [title, fix, detail].filter(Boolean).join("\n  "),
    ),
    ...(complete
      ? blockedPaths.length === 0
        ? [`Nothing is missing: T3 Code can use every folder it needs on ${environment.label}.`]
        : []
      : ["A place does not answer, so not everything was checked. Fix it, then run this again."]),
  ].join("\n\n");

/** Through the server, since macOS decides by the program that started it and not by this one. */
const askServer = Effect.fn("cli.permissions.askServer")(function* (origin: string) {
  const url = new URL("/ws", origin);
  url.searchParams.set(ORCHESTRATION_PROTOCOL_QUERY_PARAM, String(ORCHESTRATION_PROTOCOL_VERSION));
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* Effect.acquireRelease(
    auth.issueSession({
      // Below maintain access the server leaves the paths out.
      scopes: [AuthOrchestrationReadScope, AuthEnvironmentMaintainScope],
      subject: "cli",
      label: "t3 permissions cli",
      ttl: Duration.minutes(2),
    }),
    ({ sessionId }) => auth.revokeSession(sessionId).pipe(Effect.ignore({ log: true })),
  );
  const layerProtocol = RpcClient.layerProtocolSocket().pipe(
    Layer.provide(
      Socket.layerWebSocket(url.toString(), {
        headers: { authorization: `Bearer ${session.token}` },
      }).pipe(Layer.provide(NodeWS.layerWebSocketConstructor)),
    ),
    Layer.provide(RpcSerialization.layerJson),
  );
  return yield* Effect.gen(function* () {
    const client = yield* RpcClient.make(WsRpcGroup);
    const { environment } = yield* client[WS_METHODS.serverGetConfig]({});
    if (environment.capabilities.permissionCheck !== true) {
      return yield* new PermissionsCommandError({
        message:
          "The running T3 Code server is older than this command. Restart it, then run this again.",
      });
    }
    const result = yield* client[WS_METHODS.serverCheckPermissions]({});
    return { environment, result };
  }).pipe(
    Effect.provide(layerProtocol),
    Effect.timeout("60 seconds"),
    Effect.mapError((cause) =>
      isPermissionsCommandError(cause)
        ? cause
        : new PermissionsCommandError({
            cause,
            message: "The running T3 Code server did not answer. Check that it is running.",
          }),
    ),
  );
}, Effect.scoped);

const runPermissions = Effect.fn("cli.permissions")(
  function* (flags: { readonly baseDir: Option.Option<string>; readonly json: boolean }) {
    const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel, {
      quietLogs: true,
      prepareDirectories: false,
    });
    const state = yield* readLiveServerRuntimeState(config.serverRuntimeStatePath);
    if (Option.isNone(state)) {
      return yield* new PermissionsCommandError({
        message:
          "T3 Code is not running. Only the running server can tell what it may use: start it, then run this again.",
      });
    }
    const { environment, result } = yield* askServer(state.value.origin).pipe(
      Effect.provide(
        EnvironmentAuth.layerRuntime.pipe(
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(ServerConfig.layer(config)),
        ),
      ),
      Effect.provideService(Logger.LogToStderr, true),
    );
    if (flags.json) return yield* Console.log(yield* encodeResult(result));
    yield* Effect.promise(async () => initializeGT({ defaultLocale: "en" }));
    yield* Console.log(formatPermissionCheck(result, environment, yield* Clock.currentTimeMillis));
  },
  Effect.tapError((error) =>
    isPermissionsCommandError(error) ? Console.error(error.message) : Effect.void,
  ),
);

export const permissionsCommand = Command.make("permissions", {
  baseDir: baseDirFlag,
  json: Flag.Boolean("json").pipe(
    Flag.withDescription("Emit JSON instead of human-readable output."),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withDescription(
    "List the folders and permissions the running server needs and cannot use, each with its fix.",
  ),
  Command.withHandler(runPermissions),
);
