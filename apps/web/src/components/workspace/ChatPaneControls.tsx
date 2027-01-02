import { workspaceTabId } from "@t3tools/client-runtime/workspace-layout";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useGT } from "gt-react";
import {
  ChevronsUpDownIcon,
  EllipsisIcon,
  Maximize2Icon,
  Minimize2Icon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import {
  closeChat,
  goToChatPane,
  keepOnlyChat,
  moveChat,
  readChatMoves,
  toggleChatMaximized,
  useChatPanes,
} from "~/chatPanes";
import { openCommandPalette } from "~/commandPaletteBus";
import { useQuietThreadShell } from "~/state/entities";
import { textDirection } from "~/textDirection";

import { Button } from "../ui/button";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useWorkspaceWindow, type WorkspaceWindowValue } from "./workspaceWindowContext";

/** The buttons at the end of a chat's header in a window that shows several. */
export function ChatPaneControls() {
  const gt = useGT();
  const workspaceWindow = useWorkspaceWindow();
  if (workspaceWindow === null || !workspaceWindow.chat.split) return null;
  const { windowId } = workspaceWindow;
  const { paneId, solo } = workspaceWindow.chat;
  return (
    <div
      className="flex shrink-0 items-center gap-0.5 [-webkit-app-region:no-drag]"
      data-chat-pane-controls
    >
      {solo === undefined ? null : <ChatSwitcher workspaceWindow={workspaceWindow} />}
      <ChatPaneMenu windowId={windowId} paneId={paneId} />
      {solo === "narrow" ? null : (
        <SharedTooltipTrigger
          label={solo === "maximized" ? gt`Show all panes` : gt`Maximize pane`}
          side="bottom"
          render={
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={solo === "maximized" ? gt`Show all panes` : gt`Maximize pane`}
              onClick={() => toggleChatMaximized(paneId, windowId)}
            />
          }
        >
          {solo === "maximized" ? <Minimize2Icon /> : <Maximize2Icon />}
        </SharedTooltipTrigger>
      )}
      <SharedTooltipTrigger
        label={gt`Close pane`}
        side="bottom"
        render={
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label={gt`Close pane`}
            onClick={() => closeChat(paneId, windowId)}
          />
        }
      >
        <XIcon />
      </SharedTooltipTrigger>
    </div>
  );
}

function ChatPaneMenu({
  windowId,
  paneId,
}: {
  readonly windowId: string;
  readonly paneId: string;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const moves = {
    left: gt`Move left`,
    right: gt`Move right`,
    top: gt`Move up`,
    bottom: gt`Move down`,
  };
  const splitAt = (edge: "right" | "bottom") => {
    goToChatPane(paneId);
    openCommandPalette({ open: "beside", edge });
  };
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <MenuTrigger
        render={<Button variant="ghost-muted" size="icon-xs" aria-label={gt`Pane actions`} />}
      >
        <EllipsisIcon />
      </MenuTrigger>
      <MenuPopup align="end" data-chat-pane-controls>
        <MenuItem onClick={() => splitAt("right")}>{gt`Split right…`}</MenuItem>
        <MenuItem onClick={() => splitAt("bottom")}>{gt`Split down…`}</MenuItem>
        <MenuSeparator />
        {(open ? readChatMoves(paneId, windowId) : []).map((edge) => (
          <MenuItem key={edge} onClick={() => moveChat(edge, paneId, windowId)}>
            {moves[edge]}
          </MenuItem>
        ))}
        <MenuSeparator />
        <MenuItem onClick={() => keepOnlyChat(paneId, windowId)}>{gt`Close other panes`}</MenuItem>
      </MenuPopup>
    </Menu>
  );
}

/** Goes between the chats where the window shows one at a time. */
function ChatSwitcher({ workspaceWindow }: { readonly workspaceWindow: WorkspaceWindowValue }) {
  const gt = useGT();
  const { windowId, chat } = workspaceWindow;
  const panes = useChatPanes(windowId);
  const index = panes.findIndex(({ id }) => id === chat.paneId) + 1;
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            variant="ghost-muted"
            size="xs"
            aria-label={gt`Switch pane, ${{ index }} of ${{ total: panes.length }}`}
          />
        }
      >
        {index}/{panes.length}
        <ChevronsUpDownIcon />
      </MenuTrigger>
      <MenuPopup align="end" data-chat-pane-controls>
        <MenuRadioGroup
          value={chat.paneId}
          onValueChange={(paneId: string) => goToChatPane(paneId, { windowId, takeFocus: true })}
        >
          {panes.map(({ id, tab }) =>
            tab === undefined ? null : (
              <MenuRadioItem key={workspaceTabId(tab.data)} value={id}>
                <ChatTitle {...tab.data} />
              </MenuRadioItem>
            ),
          )}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

function ChatTitle({
  environmentId,
  threadId,
}: {
  readonly environmentId: Parameters<typeof scopeThreadRef>[0];
  readonly threadId: Parameters<typeof scopeThreadRef>[1];
}) {
  const gt = useGT();
  const shell = useQuietThreadShell(scopeThreadRef(environmentId, threadId));
  const title = shell?.title || gt`New thread`;
  return (
    <span className="max-w-64 truncate" dir={textDirection(title)}>
      {title}
    </span>
  );
}
