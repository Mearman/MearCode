import {
  AVAILABLE_CONNECTION_STATE,
  connectionErrorText,
  type ConnectionDiagnosis,
  connectionRoutes,
  connectionStatusText,
  diagnosableState,
  type EnvironmentConnectionPresentation,
  type EnvironmentPresentation,
  hasRelayRoute,
  presentConnectionDiagnosis,
} from "@t3tools/client-runtime/connection";
import type { SupervisorConnectionState } from "@t3tools/client-runtime/connection";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import type { MessageResolver } from "../../i18n/messages.ts";
import { t3Platform } from "../../platform/native.ts";

import type { Theme } from "../../ui/theme.ts";

type Phase = EnvironmentPresentation["connection"]["phase"];

/** apps/mobile's ConnectionStatusDot colors. */
export function phaseColor(theme: Theme, phase: Phase): string {
  switch (phase) {
    case "connected":
      return theme.online;
    case "connecting":
    case "reconnecting":
      return theme.warningForeground;
    case "error":
    case "offline":
      return theme.danger;
    case "available":
    case "unsupported":
      return theme.iconMuted;
  }
}

/** apps/mobile's environmentStatusText: an unsupported client names its error, others their phase. */
export function environmentStatusText(
  connection: EnvironmentConnectionPresentation,
  resolve: MessageResolver,
): string {
  const error = connectionErrorText(connection, resolve);
  return connection.phase === "unsupported" && error !== null
    ? error
    : connectionStatusText(connection, resolve);
}

export function connectionState(
  result: AsyncResult.AsyncResult<SupervisorConnectionState, unknown>,
): SupervisorConnectionState {
  return AsyncResult.getOrElse(result, () => AVAILABLE_CONNECTION_STATE);
}

/** apps/mobile's useConnectionDiagnosis: null while connected, off, or not failed. */
export function connectionDiagnosis(
  presentation: EnvironmentPresentation | null,
  state: SupervisorConnectionState,
  resolve: MessageResolver,
): ConnectionDiagnosis | null {
  const diagnosable = presentation === null ? null : diagnosableState(presentation, state);
  if (presentation === null || diagnosable === null) return null;
  const relayOnly =
    connectionRoutes(presentation.entry).length === 1 && hasRelayRoute(presentation.entry);
  return presentConnectionDiagnosis(
    {
      hostLabel: presentation.entry.target.label,
      state: diagnosable,
      via: relayOnly ? "relay" : "direct",
      clientVersion: t3Platform().appVersion(),
      serverVersion: presentation.serverConfig?.environment.serverVersion,
      blockedPaths: presentation.serverConfig?.blockedPaths,
    },
    resolve,
  );
}
