import {
  editedMutedAuthors,
  PULL_REQUEST_WATCH_REMARKS,
  PULL_REQUEST_WATCH_REMARKS_LABELS,
  pullRequestWatchFilter,
  pullRequestWatchFilterInput,
  pullRequestWatchFilterSummary,
} from "@t3tools/client-runtime/pull-request-watch-filter";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { useServerConfigs } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

/**
 * Which comments wake one watch: a line saying so, which opens the choices. Renders nothing for a pull request that is not watched, or where the server or this client cannot change the filter.
 */
export function PullRequestWatchFilter({
  threadRef,
  link,
}: {
  threadRef: ScopedThreadRef;
  link: ThreadPullRequestLink;
}) {
  const gt = useGT();
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const watch = useAtomCommand(threadEnvironment.watchPullRequest, { reportFailure: false });
  const filter = pullRequestWatchFilter(link);
  const muted = filter.mutedAuthors.join(", ");
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const supported =
    useServerConfigs().get(threadRef.environmentId)?.environment.capabilities
      .threadPullRequestWatchMute === true;
  if (!supported || !canOperate || link.watch === undefined) return null;
  const change = async (next: Parameters<typeof pullRequestWatchFilterInput>[2]) => {
    const result = await watch({
      environmentId: threadRef.environmentId,
      input: pullRequestWatchFilterInput(threadRef.threadId, link, next),
    });
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    const cause = squashAtomCommandFailure(result);
    Dialog.alert(gt`Couldn't change watching`, errorDisplayMessage(cause, m) ?? gt`Try again.`);
  };
  return (
    <View className="gap-2 pb-1">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        className="min-h-11 justify-center active:opacity-60"
        onPress={() => setOpen(!open)}
      >
        <Text className="text-xs text-foreground-muted">
          {pullRequestWatchFilterSummary(link, m)}
        </Text>
      </Pressable>
      {open ? (
        <View className="gap-2" accessibilityLabel={gt`Comments that wake the agent`}>
          <SegmentedControl
            options={PULL_REQUEST_WATCH_REMARKS.map((value) => ({
              value,
              label: m(PULL_REQUEST_WATCH_REMARKS_LABELS[value]),
            }))}
            selected={filter.remarksFrom}
            onSelect={(remarksFrom) => void change({ remarksFrom })}
          />
          <AppTextInput
            // Remounts when the server's list changes, so the field never shows a stale one.
            key={muted}
            accessibilityLabel={gt`Muted authors`}
            placeholder={gt`Muted authors, separated by commas`}
            defaultValue={muted}
            autoCapitalize="none"
            autoCorrect={false}
            onEndEditing={(event) => {
              const mutedAuthors = editedMutedAuthors(event.nativeEvent.text, filter.mutedAuthors);
              if (mutedAuthors !== null) void change({ mutedAuthors });
            }}
          />
        </View>
      ) : null}
    </View>
  );
}
