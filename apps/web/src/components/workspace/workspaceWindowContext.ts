import { createContext, use } from "react";

import type { WorkspaceElements } from "./workspaceElements";

export interface WorkspaceWindowValue {
  readonly windowId: string;
  readonly elements: WorkspaceElements;
  /** The row all panes share. Null until the window mounts. */
  readonly root: HTMLElement | null;
}

// Apart from WorkspaceWindow, whose library only a chat needs, so the app's first chunk can read it.
export const WorkspaceWindowContext = createContext<WorkspaceWindowValue | null>(null);

/** The window this is drawn in, or null on a page that has no panes. */
export const useWorkspaceWindow = () => use(WorkspaceWindowContext);
