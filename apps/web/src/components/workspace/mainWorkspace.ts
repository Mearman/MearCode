import { createWorkspaceElements } from "./workspaceElements";

// The page with the chats comes and goes with the route, and what it shows is drawn from outside of it, as
// that of the extra windows is.

/** Where the main window's panes draw. The page with the chats puts it on screen. */
export const mainWorkspaceMount = document.createElement("div");
mainWorkspaceMount.className = "contents";

export const mainWorkspaceElements = createWorkspaceElements(document);
