import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { RegistryContext } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  sendUnreadableSettingChoice,
  unreadableThreadNotice,
  type UnreadableSettingChoice,
} from "@t3tools/client-runtime/state/unreadable-thread";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";
import { useGT, useMessages } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";
import { useContext, useState } from "react";

import { threadEnvironment } from "~/state/threads";
import { openThreadWorkspaceDialog } from "~/state/threadWorkspace";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

/** The notice of a thread that cannot run until settings that could not be read are set again. */
export function useUnreadableThreadBannerItem(
  thread: EnvironmentThreadShell | null,
  shownModel: ModelSelection | null,
  providers: ReadonlyArray<ServerProvider>,
  canOperate: boolean,
): ComposerBannerStackItem | null {
  const gt = useGT();
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const [saving, setSaving] = useState(false);
  const notice = thread && unreadableThreadNotice(thread, shownModel, providers, m);
  if (!thread || !notice) return null;
  const ref = scopeThreadRef(thread.environmentId, thread.id);
  const choose = async (choice: UnreadableSettingChoice) => {
    if (choice.type === "project") {
      openThreadWorkspaceDialog(ref, "project");
      return;
    }
    setSaving(true);
    const result = await sendUnreadableSettingChoice(registry, threadEnvironment, ref, choice);
    setSaving(false);
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Could not save the setting`,
        ...(error instanceof Error
          ? { description: thrownErrorMessage(error, m) ?? error.message }
          : {}),
      }),
    );
  };
  return {
    id: `unreadable-thread:${thread.id}`,
    variant: "warning",
    icon: <TriangleAlertIcon />,
    title: notice.title,
    description: notice.detail,
    ...(canOperate && notice.choices.length > 0
      ? {
          children: (
            <div className="flex flex-wrap gap-1.5 px-2 pb-2">
              {notice.choices.map((choice) => (
                <Button
                  key={choice.label}
                  size="xs"
                  variant="outline"
                  disabled={saving}
                  onClick={() => void choose(choice)}
                >
                  {choice.label}
                </Button>
              ))}
            </div>
          ),
        }
      : {}),
  };
}
