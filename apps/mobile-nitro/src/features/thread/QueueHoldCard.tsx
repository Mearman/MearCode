import { useAtomValue } from "@effect/atom-react";
import {
  cancelHeldRuns,
  heldRunIdsReleasedBySend,
  heldSendNotice,
  queueHoldNotice,
} from "@t3tools/client-runtime/state/queue-hold";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { releaseHold } from "../../state/threadRun.ts";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads.ts";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";
import { showAlert } from "../../ui/uikit.ts";
import { useMissingWorkspace } from "./useThreadWorkspace.ts";

type HoldTarget = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

/** apps/mobile's QueueHoldCard: why an idle thread's queue does not go on, and the way on. */
export function QueueHoldCard(props: {
  readonly target: HoldTarget;
  /** Closes the sheet the card is in before another page opens. */
  readonly onLeave?: () => void;
}) {
  const { target } = props;
  const { environmentId } = target;
  const theme = useTheme();
  const m = useMessages();
  const shell = useAtomValue(environmentThreadShells.threadShellAtom(target));
  const workspaceMissing = useMissingWorkspace(shell) !== null;
  const projection = useAtomValue(environmentThreadDetails.quietThreadAtom(target))?.projection;
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [busy, setBusy] = useState(false);
  const notice = projection ? queueHoldNotice(projection, serverConfig, workspaceMissing, m) : null;
  if (notice === null) return null;
  const { action } = notice;

  const press = async () => {
    if (action === null || busy) return;
    if (action.kind === "open_provider_settings") {
      props.onLeave?.();
      openAppLink({ kind: "settings", screen: { name: "Providers" } });
      return;
    }
    setBusy(true);
    const result = await releaseHold(target, action);
    setBusy(false);
    if (result?._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    void showAlert(mNow(msg("Could not resume queue")), atomCommandFailureMessage(result, mNow));
  };

  return (
    <View
      layout={{ gap: 8, padding: 12, borderWidth: 1 }}
      style={{ background: theme.screen, borderColor: theme.border, cornerRadius: 16 }}
    >
      <Text fontSize={14} fontWeight="medium" color={theme.foreground} numberOfLines={0}>
        {notice.title}
      </Text>
      {notice.hint === null ? null : (
        <Text fontSize={14} color={theme.muted} numberOfLines={0}>
          {notice.hint}
        </Text>
      )}
      {action !== null && canOperate ? (
        <Button label={action.label} compact disabled={busy} onPress={() => void press()} />
      ) : null}
    </View>
  );
}

/** apps/mobile's HeldSendNotice: the held messages that the draft's send also runs. */
export function HeldSendNotice(props: { readonly target: HoldTarget }) {
  const { environmentId, threadId } = props.target;
  const theme = useTheme();
  const m = useMessages();
  const projection = useAtomValue(
    environmentThreadDetails.threadOutlineAtom(props.target),
  )?.projection;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [cancelling, setCancelling] = useState(false);
  const runIds = projection ? heldRunIdsReleasedBySend(projection) : [];
  if (runIds.length === 0) return null;
  const notice = heldSendNotice(runIds.length, m);
  const cancelAll = async () => {
    setCancelling(true);
    const failure = await cancelHeldRuns({
      environmentId,
      threadId,
      runIds,
      cancel: (request) =>
        runAtomCommand(appAtomRegistry, threadEnvironment.cancelQueuedRun, request),
    });
    setCancelling(false);
    if (failure?._tag !== "Failure" || isAtomCommandInterrupted(failure)) return;
    void showAlert(
      mNow(msg("Could not cancel held messages")),
      atomCommandFailureMessage(failure, mNow),
    );
  };
  return (
    <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Text fontSize={12} color={theme.muted} numberOfLines={0} layout={{ flex: 1 }}>
        {notice.text}
      </Text>
      {canOperate ? (
        <Button
          label={notice.cancelLabel}
          compact
          disabled={cancelling}
          onPress={() => void cancelAll()}
        />
      ) : null}
    </View>
  );
}
