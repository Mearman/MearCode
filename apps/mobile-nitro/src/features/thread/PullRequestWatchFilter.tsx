import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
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
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import { msg } from "gt-i18n";
import { useRef, useState } from "react";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { useEnvironmentScope } from "../../state/server.ts";
import { environmentServerConfigsAtom } from "../../state/threadList.ts";
import { threadEnvironment } from "../../state/threads.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { showAlert } from "../../ui/uikit.ts";

/**
 * Which comments wake one watch: a line saying so, which opens the choices. Renders nothing for a pull request that is not watched, or where the server or this client cannot change the filter.
 */
export function PullRequestWatchFilter(props: {
  readonly threadRef: ScopedThreadRef;
  readonly link: ThreadPullRequestLink;
}) {
  const theme = useTheme();
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const filter = pullRequestWatchFilter(props.link);
  const muted = filter.mutedAuthors.join(", ");
  const { environmentId } = props.threadRef;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const supported = useAtomValue(
    environmentServerConfigsAtom,
    (configs) =>
      configs.get(environmentId)?.environment.capabilities.threadPullRequestWatchMute === true,
  );
  if (!supported || !canOperate || props.link.watch === undefined) return null;
  const change = async (next: Parameters<typeof pullRequestWatchFilterInput>[2]) => {
    const result = await runAtomCommand(
      appAtomRegistry,
      threadEnvironment.watchPullRequest,
      {
        environmentId: props.threadRef.environmentId,
        input: pullRequestWatchFilterInput(props.threadRef.threadId, props.link, next),
      },
      { reportFailure: false },
    );
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    const cause = squashAtomCommandFailure(result);
    showAlert(
      m(msg("Couldn't change watching")),
      errorDisplayMessage(cause, m) ?? m(msg("Try again.")),
    );
  };
  return (
    <View layout={{ gap: 8, paddingBottom: 4 }}>
      <Pressable
        onPress={() => setOpen(!open)}
        layout={{ minHeight: 44, justifyContent: "center" }}
      >
        <Text fontSize={12} color={theme.muted}>
          {pullRequestWatchFilterSummary(props.link, m)}
        </Text>
      </Pressable>
      {open ? (
        <View layout={{ gap: 8 }}>
          <SegmentedControl
            options={PULL_REQUEST_WATCH_REMARKS.map((value) => ({
              value,
              label: m(PULL_REQUEST_WATCH_REMARKS_LABELS[value]),
            }))}
            selected={filter.remarksFrom}
            onSelect={(remarksFrom) => void change({ remarksFrom })}
          />
          <MutedAuthorsField
            // Remounts when the server's list changes, so neither the field nor its draft is stale.
            key={muted}
            stored={filter.mutedAuthors}
            onSave={(mutedAuthors) => void change({ mutedAuthors })}
          />
        </View>
      ) : null}
    </View>
  );
}

/** The draft lives with the input, so both go when the choices close. */
function MutedAuthorsField(props: {
  readonly stored: ReadonlyArray<string>;
  readonly onSave: (mutedAuthors: ReadonlyArray<string>) => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const muted = props.stored.join(", ");
  // Kept after a save, so a failed one can be tried again with the text still on screen.
  const draft = useRef(muted);
  const save = () => {
    const mutedAuthors = editedMutedAuthors(draft.current, props.stored);
    if (mutedAuthors !== null) props.onSave(mutedAuthors);
  };
  return (
    <View
      layout={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12 }}
      style={{ background: theme.subtle, cornerRadius: 12 }}
    >
      <TextInput
        layout={{ flex: 1, height: 44 }}
        placeholder={m(msg("Muted authors, separated by commas"))}
        defaultValue={muted}
        verbatim
        onTextChanged={({ text }) => {
          draft.current = text;
        }}
      />
      <Pressable onPress={save} layout={{ minHeight: 44, justifyContent: "center" }}>
        <Text fontSize={13} fontWeight="medium" color={theme.foreground}>
          {m(msg("Save"))}
        </Text>
      </Pressable>
    </View>
  );
}
