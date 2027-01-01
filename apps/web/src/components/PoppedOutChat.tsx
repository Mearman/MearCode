import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ComponentProps } from "react";

import { popoutWorkspaceWindowId } from "../workspaceLayoutStore";
import ChatView from "./ChatView";
import { WorkspaceWindow } from "./workspace/WorkspaceWindow";

/** A thread's chat in a window of its own, with that window's layout. */
export function PoppedOutChat(props: ComponentProps<typeof ChatView>) {
  const threadRef = scopeThreadRef(props.environmentId, props.threadId);
  return (
    <WorkspaceWindow
      windowId={popoutWorkspaceWindowId(scopedThreadKey(threadRef))}
      threadRef={threadRef}
    >
      <ChatView {...props} />
    </WorkspaceWindow>
  );
}
