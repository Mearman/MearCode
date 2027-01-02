# Keybindings

Customize keyboard shortcuts in **Settings → Keybindings** on web and desktop. That page lists every available command ID and default binding.

To free a default shortcut, choose **Unassign** from its row menu (**Reset to default** restores it).

> Note: `mod` means `Cmd` on macOS and `Ctrl` on Windows and Linux.

Holding `mod` while you click something that opens or creates, or while you press `Enter` on it, opens it in a background tab. `mod+shift` opens it in a split, or in a focused tab when there is no room. On web and desktop this covers threads, new threads, files, terminals, browser pages, pull requests and issues. A page with no tab of its own, such as Settings, opens in a new browser tab, and the desktop app simply goes there. On mobile with a hardware keyboard, hold `mod` while you tap or click a thread, or press `mod+Return` on a command palette result; `Cmd` or `Ctrl` counts on Android. See [Thread sidebar](./thread-sidebar.md#open-threads-in-new-windows-and-select-several).

## Keyboard focus

On web and desktop, `F6` and `Shift+F6` cycle workspace or Settings areas. Add `mod` if your browser takes F6. Use arrows to browse, `Enter` to open, `Tab` for actions, `F2` to rename and `Shift+F10` for the menu.

`mod+f` searches the focused thread, diff, PDF or desktop browser page. Only loaded diff files are searched. `mod+shift+c` copies the open PR URL or thread link. `mod+shift+k` copies the PR number.

`mod+\` and `mod+shift+\` [split the window](./thread-sidebar.md#view-threads-side-by-side), `mod+alt+]` and `mod+alt+[` go between its panes, and `mod+alt+\` maximizes one. In the desktop app `ctrl+pagedown` and `ctrl+pageup` (`pane.nextTab`, `pane.previousTab`) go between the [threads that share a pane](./thread-sidebar.md#keep-several-threads-in-one-pane); `pane.openTab` and `tab.keepOpen` have no default key. The commands that move a pane, such as `pane.moveLeft`, have no default key. Neither have those that move a [tab](./thread-sidebar.md#arrange-a-threads-tabs), such as `tab.moveLeft`, `tab.splitRight` and `tab.moveToDrawer`.

In the command palette on web and desktop, `mod+c` copies the highlighted thread link and closes the palette. If you select any search text, `mod+c` copies just that text and leaves the palette open.

Set **Settings → Chat → Send shortcut** for Enter. Shift+Enter inserts a newline. See [queueing and steering](./composer.md#send-while-the-agent-is-working).

## Hardware keyboards on iPad and Android

Mobile lets you change Return behavior. The web and desktop shortcut editor and F6 navigation are unavailable here.

- **iPad**: `Cmd+1`–`Cmd+9` open the first nine visible threads. Hold `Cmd` to see each thread's number; the numbers stay put until you let go, even if new activity reorders the list. `Cmd+K` opens the command palette (prefix with `>` for actions only); `Cmd+Shift+H` cycles host on a new thread. `Cmd+Option+O` opens **Arrange threads**. `Cmd+Shift+\` opens another chat beside this one, `Cmd+Option+]` and `Cmd+Option+[` go between open chats, and `Cmd+Option+W` closes one. Beside a thread, `Cmd+Shift+]` goes to the next open panel, `Cmd+W` closes the panel and `Cmd+Option+T` opens the last closed one again. `Return` sends (`Shift+Return` for newline; `Cmd+Return` for opposite follow-up). Change Return behavior in **Settings → Keyboard**.
- **Android**: `Ctrl+1`–`Ctrl+9` open threads the same way, and holding `Ctrl` shows their numbers. `Ctrl+Alt+O` opens **Arrange threads**. `Ctrl+Shift+\`, `Ctrl+Alt+]`, `Ctrl+Alt+[` and `Ctrl+Alt+W` open, switch and close chats as on iPad, and `Ctrl+Shift+]`, `Ctrl+Shift+W` and `Ctrl+Alt+T` do the same for panels. Same composer Return behavior using `Ctrl` instead of `Cmd`. The on-screen keyboard's Return always inserts a newline.

## Edit the configuration file

Keybindings are stored on the environment's machine at `~/.mearcode/userdata/keybindings.json` as a JSON array:

```json
[
  { "key": "mod+g", "command": "terminal.toggle" },
  { "key": "mod+shift+g", "command": "terminal.new", "when": "terminalFocus" }
]
```

New default bindings are added on startup without overwriting customized commands. Invalid rules are ignored and listed at the top of **Settings → Keybindings**, where you can see what is wrong and remove them. An unparseable file falls back to defaults.

### Rule shape and key syntax

Each rule requires `key` and `command`, plus an optional `when` condition. Project scripts use `script.{id}.run` (e.g. `script.test.run`).

Join modifiers and keys with `+` (`mod`, `cmd`/`meta`, `ctrl`/`control`, `alt`/`option`, `shift`).

### When conditions

Available context keys: `terminalFocus`, `terminalOpen`, `previewFocus`, `previewOpen`, `rightPanelOpen`, `modelPickerOpen`, `usagePageOpen`, `composerFocus`, `draftThreadRoute`, `turnRunning`, `composerEmpty`, `editableFocus`, `isMac`, `isWeb`, `isDesktop`. Unknown keys evaluate to `false`.

Combine with `!`, `&&`, `||`, and parentheses:

```json
{ "key": "mod+j", "command": "terminal.toggle", "when": "terminalOpen && !terminalFocus" }
```

> Tip: `mod+1`–`mod+9` default to `isDesktop` so they don't hijack browser tabs. Remove that condition in Settings if you want thread jumps on web.

## Precedence

The last matching rule in `keybindings.json` wins, even across different commands. Place more specific rules after general ones.

- `chat.citeSelection`: Cites the text selected in a message, like clicking **Cite** (unbound by default).

## Reserved and platform shortcuts

- `mod+w` (desktop) closes the part of the window you are in: the focused terminal, the selected range of tabs, or the active tab. In a chat it closes that thread's tab, and with it a pane that has no other thread, or the window of a popped-out thread, and does nothing in a main window with one chat. On web, browsers intercept `mod+w`. Rebind `rightPanel.close` and `terminal.close` to a shortcut such as `alt+w`.
- `mod+shift+t`: Reopens the last closed tab (files, diffs, PRs, browsers, devices, terminals) in order, where it was. Browser tabs reopen as fresh sessions, and terminals as new shells. Rebind on web if your browser intercepts it.
- Keep `!terminalFocus` when remapping shortcuts that shouldn't intercept terminal input. `sidebar.toggle` ignores `Ctrl+B` inside terminals so `tmux` keeps its prefix (`Cmd+B` still works on macOS).

## Desktop quit shortcut

`Cmd+Q` (macOS) or `Ctrl+Q` (Windows/Linux) defaults to **Hold** mode: hold for 1.2 seconds or press twice within 500 ms. Change this in **Settings → General → Confirmations → Quit shortcut** to **Direct** or **Double press**. Quitting from the application menu always exits immediately.
