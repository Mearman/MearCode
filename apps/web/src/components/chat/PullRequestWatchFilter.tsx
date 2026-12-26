import {
  editedMutedAuthors,
  PULL_REQUEST_WATCH_REMARKS,
  PULL_REQUEST_WATCH_REMARKS_LABELS,
  pullRequestWatchFilter,
  pullRequestWatchFilterInput,
  pullRequestWatchFilterSummary,
} from "@t3tools/client-runtime/pull-request-watch-filter";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useServerConfigs } from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { InlineButton } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";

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
  const watch = useAtomCommand(threadEnvironment.watchPullRequest, { reportFailure: true });
  const filter = pullRequestWatchFilter(link);
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const supported =
    useServerConfigs().get(threadRef.environmentId)?.environment.capabilities
      .threadPullRequestWatchMute === true;
  if (!supported || !canOperate || link.watch === undefined) return null;
  const change = (next: Parameters<typeof pullRequestWatchFilterInput>[2]) =>
    void watch({
      environmentId: threadRef.environmentId,
      input: pullRequestWatchFilterInput(threadRef.threadId, link, next),
    });
  return (
    <div className="grid justify-items-start gap-1.5 px-2 pb-1 text-xs">
      <InlineButton tone="muted" aria-expanded={open} onClick={() => setOpen(!open)}>
        {pullRequestWatchFilterSummary(link, m)}
      </InlineButton>
      {open ? (
        <div className="grid w-full gap-1.5">
          <ToggleGroup
            aria-label={gt`Comments that wake the agent`}
            value={[filter.remarksFrom]}
            onValueChange={(next) => {
              const remarksFrom = PULL_REQUEST_WATCH_REMARKS.find((value) => value === next[0]);
              if (remarksFrom !== undefined) change({ remarksFrom });
            }}
          >
            {PULL_REQUEST_WATCH_REMARKS.map((value) => (
              <ToggleGroupItem key={value} value={value}>
                {m(PULL_REQUEST_WATCH_REMARKS_LABELS[value])}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <DraftInput
            size="compact"
            aria-label={gt`Muted authors`}
            placeholder={gt`Muted authors, separated by commas`}
            value={filter.mutedAuthors.join(", ")}
            onCommit={(text) => {
              const mutedAuthors = editedMutedAuthors(text, filter.mutedAuthors);
              if (mutedAuthors !== null) change({ mutedAuthors });
            }}
          />
        </div>
      ) : null}
    </div>
  );
}
