# Working with threads

## Start a thread

Choose **New thread** and a project. On web or desktop, Shift-click to use the current project. Mobile reuses the last project unless you turn off **Settings → General → Use last project**.

Threads in one checkout share files and a branch. Choose **New worktree** for isolation, or **New thread in this worktree** in the branch toolbar to share one. On web and desktop, Shift-click several models in a new Git thread to give each the same prompt in its own worktree.

Press `Cmd/Ctrl+Enter` to send and open another draft or, from an idle thread, advance to the next thread. Add Shift if that's already your send shortcut.

### Start without a project

Pick **No project** (`mod+alt+n` on web or desktop). **Turn into project** keeps the scratch folder in place. Use [Git actions](./source-control.md#show-git-actions) → **Initialize Git** for version control. Deleting the thread leaves its folder under `~/.mearcode/scratch`. Scratch threads aren't available inside a Git-managed T3 data directory.

- **Show more or less of a group**: An open group lists the threads that need you or are idle, with its **Working**, **Snoozed**, and **Settled** shelves underneath. Each shelf shows a count, starts closed, and opens on its own; a closed shelf still lists the thread you have open. Click or tap the group's heading to step through collapsed, open with the shelves closed, the Working shelf open, and every shelf open (marked by a double chevron), skipping steps that would look the same. A collapsed group shows the heading and the thread you have open, and its snoozed and settled threads are listed in the sidebar's **Snoozed** and **Settled** sections. With the **Working** section turned off, working threads stay with the others and there is no Working shelf. Groups in **Snoozed** and **Settled** only open and close, and start collapsed. With a keyboard, `Right` and `Left` step up and down. On web and desktop, a collapsed group shows its most urgent thread status.
- Threads in a group (beta) or project folder that are running stay under it, on its own **Working** shelf.

## Move or repair a thread

Choose **Move to project…** on an idle thread. The conversation and link follow you. Files stay behind. [Moving between machines](./remote-access.md#continue-a-thread-on-another-machine) can transfer files too.

For a missing workspace, restore it and choose **Check again**, **Choose folder** for a worktree, or **Continue without project** for an empty folder. **Change project folder** affects every thread using that project folder.

A project folder heading in the boring sidebar has the same shelves and steps as a group, for its project's threads. On web and desktop, drop a thread on another project's folder to open **Move to project…** with that project chosen.

## Find and organize work

- Search by title, branch, PR, project or message with `Cmd/Ctrl+K` or mobile thread search. Quote an exact phrase. Missing results? On web or desktop check **Projects → All environments** beside Search. Drag the left window edge to restore a hidden sidebar.
- **Copy reference** prefers the PR. Use **Copy link** (**Copy thread** on mobile) for the conversation or **Copy other → Thread ID** for scripts.
- Pin or drag threads to reorder them. On mobile use **Arrange threads**. **Settings → General → Working section** moves busy threads out of Active until they finish or need you. **Boring sidebar (group by project)** disables this and manual thread ordering.
- Enable **Settings → Labs → Thread groups** on each machine. From the thread menu choose **Add to group**, **Move to group** or **Remove from group** (long-press → **More** on mobile). Use the group menu to start a thread, edit or ungroup. Reopen a settled member to find a fully settled group. Joining an entirely snoozed group can snooze the new member too.

## Open threads in new windows and select several

- **New window** (web/desktop): `Cmd+click` (macOS) or `Ctrl+click` (Windows/Linux) a thread link or sidebar row, or press the same modifier with `Enter` on it. The desktop app opens a thread window, even with pop-out windows turned off; a browser opens a new tab.
- **Select one at a time**: `Option+click` or `Alt+click` a row, or choose **Select** from its menu. While threads are selected, `Cmd/Ctrl+click` adds and removes rows too.
- **Select a range**: `Shift+click`.

## View threads side by side

Put several threads on screen at once, each with its own composer.

- **Split**: Press `mod+\` (right) or `mod+shift+\` (down) and pick a thread, or start a new one. You can also choose **Split** from the thread's title menu, or **Open in split pane** from another thread's menu in the sidebar.
- **Drag** a thread from the sidebar or the command palette to an edge of a pane. Drop it in the middle to open it as a [tab](#keep-several-threads-in-one-pane) of that pane, or on a composer to add it as context. Dragging a thread that is already open moves its pane.
- **Go between panes**: Click one, press `mod+alt+]` or `mod+alt+[`, or use `F6`. Shortcuts, the address, the right panel and the terminal drawer belong to the pane you are in, which has a line over its title. Choosing a thread in the sidebar opens it there, unless another pane has it already.
- **Resize** by dragging the line between two panes. Double-click it to make them equal, or focus it and use the arrow keys.
- **Maximize** one pane with `mod+alt+\` or its button, and press it again to see them all. Maximized, or in a window too narrow for all panes, the title bar has a switcher.
- **Move or close**: The `…` menu on a pane moves it or closes the others. Close a pane with its `×`, or `mod+alt+w` on desktop. The thread keeps running.

A window opens with the panes it had. A thread is in one place at a time, so its tab in another thread's panel offers **Go to pane**.

On mobile, choose **Split right**, **Split down** or **Open another chat** from a thread's menu. A tablet shows two chats, and the **Open chats** menu in the title bar switches between them. A phone shows one at a time.

## Keep several threads in one pane

A pane can hold several threads as tabs, as an editor holds files. It shows one of them, and the others wait in its strip of tabs beside the shown thread's diff, files and terminals.

- **Choosing a thread** in the sidebar opens it in the pane you are in, in place of a thread opened the same way. That one is a preview, shown in italics in the strip. A thread you keep stays, and the next one opens in a tab beside it, so tabs pile up only when you ask for them.
- **Open in a new tab**: Middle-click a thread in the sidebar, choose **Open in new tab** from its menu, drop it in the middle of a pane, or choose **Open thread in new tab…** in the command palette. These keep the tab open.
- **Keep** a preview with a double-click on its tab, **Keep open** in its menu, or **Keep tab open** in the palette.
- **Go between tabs**: Click one, or press `Ctrl+PageDown` and `Ctrl+PageUp` in the desktop app. The palette has **Show next chat tab** and **Show previous chat tab** everywhere.
- **Move** a tab by dragging it along the strip, into another pane's strip or middle, or to a pane's edge for a pane of its own. **Move tab** in its menu (right-click, or `Shift+F10`) and the `tab.*` commands do the same while you are in that thread.
- **Close** a tab with its `×`, a middle click, or `mod+w` on desktop, and reopen it where it was with `mod+shift+t`. The thread keeps running.

A thread is in one tab at a time, so opening it again shows that tab. A thread behind another tab is not drawn: it keeps its draft and where you had read to, and its other tabs come back when you show it. A tab shows whether its thread is working, waiting for you or has an unread reply.

On mobile, **Open in new tab…** in a thread's menu or the command palette opens a thread as a tab of the pane you are in. On a tablet, a pane with several threads shows them as tabs above its composer, each with its thread's status. A long press on one keeps, moves, splits out or closes it. **Reopen closed chat** in the thread's menu or the palette opens the last thread you closed where it was. The **Open chats** menu lists every open thread, and `Cmd+Option+]` goes through all of them, which is how a phone switches between them.

## Arrange a thread's tabs

What you open beside a thread is a tab: its diff, files, browser, device, pull requests, issues, side chats and terminals. Tabs open in the right panel and terminals in the drawer below the chat, and any of them can go to another place.

- **Drag** a tab along its strip to reorder it, into another strip, or to an edge of the chat for a pane of its own. Drop it in the middle of the chat to put it next to the chat's own tab. `Shift`-click selects several to move together, and `Esc` cancels.
- **From the menu**: Right-click a tab, or press `Shift+F10` on it, and choose **Move tab**. The command palette has the same moves for the tab you were in last, and you can give them [shortcuts](./keybindings.md).
- **New tabs** open beside the tab you are in, with the `+` of its strip or `mod+t`. What you open from the chat goes to the panel.
- **Close** the part of the window you are in with `mod+w` on desktop: a terminal, a tab, a thread's tab in its pane, or the window of a popped-out thread. The main window stays open.
- **Reopen** the last closed tab where it was with `mod+shift+t`. A terminal comes back as a new shell in the same folder, without its history.
- **Maximize** a pane of tabs with the button at the end of its strip. **Put all tabs back**, in the menu and the palette, undoes every move.

The panel and drawer buttons show and hide those two, and leave tabs in other places alone. Each thread remembers its arrangement. A move that would leave a pane too small to use is not offered. A window too narrow for its panes shows all their tabs in the panel until there is room again.

On a tablet, several panels can be open at once beside the thread, such as files, Git, agents and side chats. **Open panels** in the thread's menu, or in the title bar, goes between the open ones, changes their order, and closes and reopens them. The command palette can do so too. Which panels are open is kept until you quit the app.

## Settle, snooze, and archive

Use the thread menu. On web and desktop, `mod+z` undoes a change while the notice is visible.

- **Snooze** until a preset time, **Custom…** or **Indefinitely**. Work continues. Input requests, errors and messages can wake it early. Expand **Snoozed** in the sidebar and choose **Wake thread**. Edit presets in **Settings → Threads → Snooze options**.
- **Settle** keeps the thread searchable. Reopen from **Settled** or send a message. Idle terminals close and [settle actions](./t3-json.md) can run. Check [worktree cleanup](./project-settings.md#storage-cleanup) before leaving uncommitted work.
- **Archive** removes it from search and blocks messages, including scheduled tasks. Restore in **Settings → Archive**.

On web and desktop, drag from **Settle**, **Un-settle** or **Wake** across several rows. Press `Esc` to cancel.

- **Running commands and PR watches**: Settling ends the agent's background commands, monitors and [PR watches](./source-control.md). If any are running, the app lists them and asks first.
- **Threads still at work**: A thread with a running turn, or with background work the agent is waiting for, does not settle. Choose **Settle when finished** to settle it once that work ends, or **Stop and settle** to stop the work now. While a thread waits to settle, it shows **Settles when finished** with **Cancel**. It stays open if the turn fails or you send another message. Both choices need an up-to-date server.
- **Offline settle/snooze**: A settle or snooze made while its environment is out of reach, or whose reply was lost, is stored on this device, shows as **Pending** and is sent on reconnect, also after a restart. If the thread changed in the meantime, the snooze has ended or the environment refuses it, it is not applied and a notice says why. A T3 Code server cannot always say whether it applied a change whose reply was lost. The change is then not sent again, and the notice says that it may already have been applied. **May be lost** in place of **Pending** means that the browser or app does not promise to keep the change until it is sent, and a private window loses it when it closes. **Not saved** means that this browser keeps nothing: the change is lost when you close the page. <!-- product-name: keep -->

![Dragging down from one thread's Settle button selects the threads below it; releasing settles all of them and the Settled count goes up](./images/drag-to-settle.webp)

## Link a pull request

Open PRs matching the branch link automatically. Right-click a PR link on web or desktop to link or unlink it. By default, seven idle days or a merged or closed PR can settle a thread. Other open linked PRs prevent PR-based settlement. Active work, pending input and unread results block automatic settlement. A subagent's result counts as unread only once you have written to the subagent.

Change the rules in **Settings → Threads** or choose the thread title → **Auto-settle behavior → Never**. See [PR watching](./source-control.md#linked-pull-requests-and-watching).

## Resume after a usage limit

Choose **Resume** in an empty composer after reset. If the provider gives a reset time, choose **Resume at reset** or **Snooze until reset**. Set defaults in **Settings → Threads**. Choose **Cancel auto-resume** to stop retries.

- **Delegated work** can wait up to five minutes for a known quota reset. For longer waits, the parent receives the limit and reset time. Settling or archiving the parent prevents automatic retries of its local subagents. A **Resume at reset** choice on the child still applies. Cancel a task you’ve replaced so it stays stopped.
- **Workflow steps** follow the workflow’s retry policy. You can still choose **Resume at reset** on a specific step.

## Use several windows

In the desktop app, threads, tabs and whole panes can be in windows of their own, on any display.

- **Drag** a tab out of the window and let go to open it in a new one, or drop it on another window of the app: on a strip, in a pane, or at a pane's edge. It works between any two windows, in both directions.
- **A thread alone in its pane**, which has no tab, and **a whole pane** with all its tabs are dragged by the dotted grip at the start of the title bar or strip.
- **From the menu**: **Move tab** in a tab's menu lists the other windows and **To a new window**. Clicking the grip, or pressing `Enter` on it, lists them for the pane. The command palette has the same moves, and `tab.moveToNewWindow`, `tab.moveToNextWindow`, `pane.moveToNewWindow` and `pane.moveToNextWindow` can be given [shortcuts](./keybindings.md).

What you move keeps its state: a draft with its undo history, scroll positions, a terminal with its selection, and a browser tab with its page, history and what you typed. Rendered HTML, document previews and app frames load again.

A tab can be in a window without its thread's chat, and stays there when the main window goes to another thread. Opening a thread that has its chat in another window goes to that window.

In a window with no room for both, a tab from another thread covers the chat. **Show all panes** shows them side by side again, and the switcher in the chat's title bar goes from one to the other.

Closing a window returns its tabs to the main one. Windows that are open when you quit open again with the app, where they were, or on a display that is there.

## Side chats

On web or desktop send `/side <question>` or `/btw <question>`, or select reply text and choose **Ask in side chat**. The side chat shares the parent's folder, permissions and starting context. Find it under **Side chats** in thread details or above the mobile composer. Choose **Add to chat** to bring back results. Deleting or archiving the parent also affects its side chats.

![The right panel, highlighted, open beside a thread. Its + button opens a new tab: Browser, Terminal, Files, Diff, Pull request, Linked items, Device, or Side chat](./images/right-panel.webp)

Side chats and [subagents](./subagents.md) open beside the thread. Cmd/Ctrl-click to open in the main view. Change the default in **Settings → Chat**. For a separate desktop window enable **Settings → Labs → Thread pop-out windows** and choose **Pop out into window** from the thread menu.

- A link to a side chat opens it in its parent’s panel when the parent is popped out, or as its own page otherwise. Choosing a thread above the one you are in from the title bar or **Lineage** opens its own view. The title bar shows the chain of parents, and right-clicking a name there opens that thread's menu.
- Opening an already popped-out thread brings its window forward, including when it is minimised, and keeps the main window where it is. Turn off **Settings → Chat → Opening threads → Focus popped-out threads** to see the placeholder in the main window when selecting the thread there. If the window cannot come forward, use **Bring back here** on the placeholder.
- A pop-out has the thread’s details, terminal, and right panel. Files, diffs, pull requests, browser tabs, and commands you open or run there stay in that window. It has no thread list. It can hold [more than one thread](#use-several-windows).
- To bring a thread back, choose **Return to main window** from the pop-out's title menu, or **Bring back here** in the main window. Closing the pop-out also returns the thread, and leaves the main window where it is. Running turns and open terminals continue, and side chat tabs come back with the thread.
- In a desktop pop-out, a side chat opens in that window. **Ask in side chat** also works on your own messages and an HTML preview.
