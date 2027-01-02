import { useAtomValue } from "@effect/atom-react";
import { isModifiedActivation, openIntentOf } from "@t3tools/client-runtime/activation";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ThreadContextRecord } from "@t3tools/contracts/composerContext";
import { Link, useNavigate } from "@tanstack/react-router";
import { MessagesSquareIcon } from "lucide-react";
import { useGT, useMessages } from "gt-react";

import { useClientSettings } from "~/hooks/useSettings";
import { useProjectIconFallbacks } from "~/state/projects";
import { openSideChatInPopout } from "~/lib/sideChatPane";
import { activationHandlers, activationIntentOf } from "~/activation/activation";
import { threadDestination } from "~/activation/destinations";
import { popOutThread } from "~/threadPopoutActions";
import { threadPopoutsSupported } from "~/threadPopoutStore";
import { textDirection } from "~/textDirection";
import { readThreadShell, useProject } from "~/state/entities";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useEnvironmentQuery } from "~/state/query";
import { environmentThreadShells } from "~/state/threads";
import { ContextChip, ContextChipLabel } from "./ContextChip";
import { ProjectFavicon } from "./ProjectFavicon";
import { ThreadChipHoverCard } from "./ThreadChipHoverCard";
import { ThreadHoverCardPopup } from "./ThreadHoverCard";
import { Tooltip, TooltipTrigger } from "./ui/tooltip";

const selectShellTitle = (shell: EnvironmentThreadShell | null) =>
  shell === null ? null : shell.title.trim();
const selectShellProjectId = (shell: EnvironmentThreadShell | null) =>
  shell === null ? null : shell.projectId;

export function ThreadContextChip(props: {
  record: Pick<ThreadContextRecord, "environmentId" | "threadId" | "title">;
  projectId?: ProjectId | null;
  copyMarkdown?: string;
  unreadable?: boolean;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { environmentId, threadId } = props.record;
  const threadRef = { environmentId, threadId };
  const shellAtom = environmentThreadShells.quietThreadShellAtom(threadRef);
  const shellTitle = useAtomValue(shellAtom, selectShellTitle);
  const shellProjectId = useAtomValue(shellAtom, selectShellProjectId);
  const lookup = useEnvironmentQuery(
    shellTitle === null && props.projectId === undefined
      ? orchestrationEnvironment.threadLinkMetadata({
          environmentId,
          input: { threadIds: [threadId] },
        })
      : null,
  );
  const metadata = lookup.data?.[threadId];
  const projectId = shellProjectId ?? props.projectId ?? metadata?.projectId;
  const project = useProject(projectId ? scopeProjectRef(environmentId, projectId) : null);
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const iconFallbacks = useProjectIconFallbacks(project, groupingSettings);
  const title = shellTitle || metadata?.title.trim() || props.record.title;
  const messages = useMessages();
  const destination = threadDestination(threadRef, {
    // The link's own click opens it in place.
    open: () => {},
    window: () => popOutThread(threadRef, messages),
  });
  const handlers = activationHandlers(destination, { shiftOpensWindow: true });
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ContextChip
            kind="thread"
            {...(props.unreadable ? { state: "invalid" as const } : {})}
            render={
              <Link
                to="/$environmentId/$threadId"
                params={{ environmentId, threadId }}
                onClick={(event) => {
                  const intent = openIntentOf(
                    activationIntentOf(event, { shiftOpensWindow: true }),
                  );
                  if (intent === "background" || intent === "beside") {
                    event.preventDefault();
                    destination(intent);
                    return;
                  }
                  // The desktop app opens no window for its own address, so it makes one here.
                  // A browser follows the link into a new window itself.
                  if (intent === "window" && threadPopoutsSupported) {
                    event.preventDefault();
                    destination(intent);
                    return;
                  }
                  if (event.defaultPrevented || intent !== "open" || isModifiedActivation(event))
                    return;
                  const lineage = readThreadShell(threadRef)?.lineage;
                  if (
                    lineage?.sideChat &&
                    lineage.parentThreadId !== null &&
                    openSideChatInPopout(
                      threadRef,
                      lineage.parentThreadId,
                      (ref) => void navigate({ to: "/$environmentId/$threadId", params: ref }),
                    )
                  ) {
                    event.preventDefault();
                  }
                }}
                onMouseDown={handlers.onMouseDown}
                onAuxClick={handlers.onAuxClick}
                onKeyDown={handlers.onKeyDown}
                draggable={false}
              />
            }
            aria-label={gt`Thread, ${{ title }}`}
            data-markdown-copy={props.copyMarkdown}
            className="no-underline"
          >
            {project ? (
              <ProjectFavicon
                project={project}
                fallbackProjects={iconFallbacks}
                className="size-[1em] self-center"
              />
            ) : (
              <MessagesSquareIcon />
            )}
            <ContextChipLabel dir={textDirection(title)}>{title}</ContextChipLabel>
          </ContextChip>
        }
      />
      <ThreadHoverCardPopup side="top">
        <ThreadChipHoverCard
          threadRef={threadRef}
          title={title}
          project={project}
          iconFallbacks={iconFallbacks}
          unreadable={props.unreadable === true}
        />
      </ThreadHoverCardPopup>
    </Tooltip>
  );
}
