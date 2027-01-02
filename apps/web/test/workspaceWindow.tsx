import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { type ReactNode, useEffect, useState } from "react";

import { takeTabDrops } from "../src/components/workspace/tabDrag";
import { createWorkspaceElements } from "../src/components/workspace/workspaceElements";
import { WorkspaceWindows } from "../src/components/workspace/WorkspaceWindow";

/** One window of this page, in place. */
export function WorkspaceWindow({
  windowId,
  threadRef,
  children,
}: {
  readonly windowId: string;
  readonly threadRef: ScopedThreadRef;
  readonly children: ReactNode;
}) {
  const [parts] = useState(() => {
    const mount = document.createElement("div");
    mount.className = "contents";
    return { mount, elements: createWorkspaceElements(document) };
  });
  useEffect(() => takeTabDrops(window), []);
  return (
    <>
      <div className="contents" ref={(host) => void host?.append(parts.mount)} />
      <WorkspaceWindows windows={[{ windowId, view: window, linked: threadRef, ...parts }]}>
        {() => children}
      </WorkspaceWindows>
    </>
  );
}
