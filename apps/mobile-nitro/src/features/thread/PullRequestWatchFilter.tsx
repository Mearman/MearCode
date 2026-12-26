import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  parseMutedAuthors,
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
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import { msg } from "gt-i18n";
import { useRef, useState } from "react";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { threadEnvironment } from "../../state/threads.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { showAlert } from "../../ui/uikit.ts";

/** Which comments wake one watch: a line saying so, which opens the choices. */
export function PullRequestWatchFilter(props: {
  readonly threadRef: ScopedThreadRef;
  readonly link: ThreadPullRequestLink;
}) {
  const theme = useTheme();
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const filter = pullRequestWatchFilter(props.link);
  const muted = filter.mutedAuthors.join(", ");
  // What the person has typed since the field last showed the server's list.
  const draft = useRef<string | null>(null);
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
  const save = () => {
    if (draft.current === null) return;
    const mutedAuthors = parseMutedAuthors(draft.current);
    draft.current = null;
    void change({ mutedAuthors });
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
          <View
            layout={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12 }}
            style={{ background: theme.subtle, cornerRadius: 12 }}
          >
            <TextInput
              // Remounts when the server's list changes, so the field never shows a stale one.
              key={muted}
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
        </View>
      ) : null}
    </View>
  );
}
