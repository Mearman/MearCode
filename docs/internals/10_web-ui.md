# Web UI

## Primitives

Use [shared controls](../../apps/web/src/components/ui) through their `variant` and `size` props
(e.g. `<Button variant="destructive">` for a delete action).
Put layout classes on the parent. Never restyle a primitive or imitate it with a raw control.
Add reusable variants to the primitive and keep feature-specific treatments in the feature.
Raw elements suit distinct behavior or geometry such as tabs, resize handles and editor surfaces.

## Styles

Use Tailwind on the owning component. Reserve inline styles for runtime values and global CSS
for what classes cannot reach, such as generated Markdown, shadow roots, animation definitions,
theme variables and browser or Electron integration. Use `@variant dark` and `@variant light`.

## Text direction

Names, titles and comments can be right to left in any interface language. `truncate`,
`line-clamp-*`, tooltips, `Input` and `Textarea` already follow the first letter of their text, so a
call site is readable without a `dir`. Code and monospace text stay left to right.

- Set `dir="ltr"` on a path, file name, command or branch that is not monospace, in a field (a
  search over them too) or cut off on screen. Otherwise a right-to-left folder name moves the file
  name in front of it.
- Set `dir="auto"` on cut-off text that people or agents write. The default is only a fallback
  there: on right-to-left text Safari draws its ellipsis over the first letters. A file name alone in
  a narrow spot, such as a tab, also uses `auto`, or its first word is what gets cut. A wrapped
  tooltip has no ellipsis and needs nothing, nor do `Input` and `Textarea`.

Set `dir={textDirection(text)}` where the first letter is a poor guide or the default does not reach:

- Thread, issue and pull request titles, which often open with an English term. `textDirection` goes
  by most of the words.
- A name inside a longer line, as in "project · machine". Wrap it in `<bdi>` so it cannot reorder
  the text around it.
- Prose that wraps without a clamp.

A `dir` on the element or an ancestor below `<body>` turns the default off; `Input`, `Textarea` and
`TooltipPopup` only look at their own. A field's own side padding flips with its text, so space
reserved for an icon beside it uses `pl`/`pr`, not `ps`/`pe`.

## Composition

Compose existing controls. Turn repeated markup and styling into shared variants or slots.
For composer notices use [ComposerBanner](../../apps/web/src/components/chat/ComposerBanner.tsx).
Its slots own styles, merge `className` with `cn` and spread remaining props. `Root` takes variant
and density. Slots that need a control render `Button`.
[ComposerBannerStack](../../apps/web/src/components/chat/ComposerBannerStack.tsx) owns priority,
expansion and dismissal transitions. Put buttons like Retry in the stack item's `actions`.
Pass `onDismiss` and `dismissLabel` for a labeled `ComposerBanner.Dismiss` button.

## Handlers in large components

V8 gives every closure created in one render a single shared scope. A memoized handler keeps
the scope of the render that created it, and that scope holds the other memoized values of that
render. When handlers in one component change at different times, each keeps an older scope that
holds older handlers, and old renders, with their server config and thread data, stay in memory
for as long as the component is mounted. React Compiler's memoized closures do the same.

In large, long-lived components such as `ChatView` and `ChatComposer`, write handlers as plain
functions and wrap them with [`useStableCallback`](../../apps/web/src/hooks/useStableCallback.ts)
only where they leave the component: props, hook dependency arrays, and effect or memo bodies.
Calls inside the component keep the plain function, so work that resumes after an `await` still
acts on the render it started in. A function that a child calls during render, or after an
`await`, comes from a module-level factory memoized on its inputs, so its closure keeps only
those inputs.

## Window panes

[WorkspaceWindow](../../apps/web/src/components/workspace/WorkspaceWindow.tsx) draws a window's chats,
panel, terminal drawer and panes of tabs through the `Workspace` of react-resizable-panels. The
window's layout says which panes there are and which tabs are in them. Mobile draws its columns from
the same model.

A thread's stores say which tabs are open: `rightPanelStore` those of the panel, and
`terminalUiStateStore` the drawer's terminals. Moving a tab changes only the layout, never which store
has it, so closing, splitting and following the server's terminals go on as they were.

- [`workspaceTabs.ts`](../../packages/client-runtime/src/workspaceTabs.ts) has the moves as functions
  from layout to layout, and [`threadTabs.ts`](../../apps/web/src/threadTabs.ts) is how the user and the
  stores make them. Ask it where a tab is. `isOpen` is about the panel, and a tab in another pane is
  on screen without it.
- A pane of tabs has the tabs of one chat, and is there while the chat is. Only chats and panes of
  tabs are split. The panel and the drawer hold the tabs of every chat on screen, and show the
  focused chat's.
- [`showPageInLayout`](../../packages/client-runtime/src/workspaceLayout.ts) puts a tab it does not know
  in the panel or the drawer. Where a thread's tabs were is kept by thread, for when it opens again.
- Draw a tab's content with `WorkspaceTab` in the one list of its chat, outside the panes, and say
  only which place it is in. Drawn inside a pane it would mount again with each move.
- The panes are always there, empty or not. React or the library moving the chat to another place in
  the page costs Safari its scroll positions, its focus and the pages of its frames.
- `closest()`, CSS inheritance and `inert` follow the page. React events and contexts follow the
  component tree, so the Workspace does not hear focus or presses inside a pane.
- The panel and the drawer size, animate and maximize themselves. The library's own sizes are shares
  of the window, and its maximized pane is drawn in another part of the page.
- A hosted browser page is in a fixed layer over its tab, and follows it through
  `WorkspaceElements.onMoved`. No ResizeObserver reports a pane that only changes place.
- The library swaps neighbouring panes with a plain DOM move, which loads their frames again.

A window can have several chats. Each is a full `ChatView` in a pane of its own.

- [`chatPanes.ts`](../../apps/web/src/chatPanes.ts) is how the user arranges them, and changes only the
  layout. The pane the user is in is set at once and the link follows, so nothing that reads the route
  may decide which chat a key or a click is for.
- One chat is focused. It alone has the window's panel, drawer, title bar controls, keys, paste and
  composer focus. The others run as `BackgroundThreadContext`. Ask `useWorkspaceWindow()?.chat` when a
  feature assumes one chat in the window.
- A press counts when it ends. Going to a chat can open or close the panel, which moves what is under
  the pointer.
- A chat off screen is unmounted. Its draft and reading position are kept by thread. Panes re-nest when
  the window is split, and `moveInto` puts scroll positions back after that.
- A thread's chat is in one place. `useIsChatShown()` says whether a pane has it, as
  `useThreadPopout()` does for a window.
- A chat pane can hold several chats as tabs. It shows the chat that owns its selected tab, which is
  what `chatPanes().tab` and `chatPaneOf` mean; `paneWithChat` also finds a chat waiting behind another.
  A waiting chat has only its own tab in the layout: its other tabs leave when it is hidden and come back
  from its arrangement when shown, so a pane of tabs still holds one chat's tabs, all on screen.
- A chat tab without `kept` is a preview, which `showPageInLayout` replaces with the next thread opened
  in its pane. Layouts saved before chat tabs have previews only, so threads open as they did.

## Extra desktop windows

An extra window (a pop-out, in names from when it held one thread) is an empty desktop window this page
draws into, so connections, drafts and pending sends stay shared. Keep main-window background throttling
off while one is open. Otherwise Chromium can freeze them all when the main page is covered. Browsers
offer no equivalent control.

- [WorkspaceHost](../../apps/web/src/components/WorkspaceHost.tsx) draws the chats of every window in one
  React list, beside the pages. A chat or tab that changes window keeps its key and its element, and only
  the element moves. Drawn by the window it is in, it would mount again.
- Everything around it has to follow without changing the tree: `WindowScope` has the same providers for
  every window, with other values. What a part binds to its document by itself, it has to bind again when
  `useOwnerWindow()` changes, as the editor and the terminal do. `ResizeObserver` follows by itself.
- A chat is in one window. Its other tabs can be in windows without it, as guests in panes of their own:
  the panel and the drawer show only tabs of chats in their window. `guestThreads()` names them. Their
  chat's `ChatView` draws them, with `tabsOnly` while the chat itself is not on screen.
- The layouts say where everything is. `tabWindowOf()` and `isThreadPoppedOut()` read them, and a move
  saves both layouts in one step with `saveWindowLayouts`.
- The main window keeps a place for its last chat when that goes to another window, with a way back.
- [`extraWindows.ts`](../../apps/web/src/extraWindows.ts) opens, closes and restores windows. Closing one
  empties its layout, and the native window goes once nothing is drawn in it. The main process asks the
  page before it closes a window, except while the app quits, which leaves the window to open again.
- A mouse drags tabs with the browser's own drag, since pointer events end at the edge of a window, and
  native Wayland tells no window where it is. Touch and pen drags cannot leave their window.

A linked environment's thread has a window without a layout, which
[ThreadPopoutHost](../../apps/web/src/components/ThreadPopoutHost.tsx) draws.

- Side chats leave panels to their parent. Pop-outs hide but retain
  tabs for other conversations. Check `isThreadPoppedOut()` before opening such a tab and open
  the conversation's own page when hidden.
- Call [`resolveThreadOpenRoute(threadRef, thread, fromPopout)`](../../apps/web/src/lib/sideChatPane.ts)
  with the click origin. Focus can change. The helper checks which windows are open. Side chats
  open as tabs unless the parent is popped out or a pop-out links to a side chat with its own window.
  With **Focus popped-out threads** on, the main window also goes straight to the popped-out side chat.
- The URL belongs to the main window. An extra window's router raises the destination window, falling
  back to the main one. Keep local quotes in `threadPopoutStore`. From either origin,
  `openAssistantCitation` sends a quote to its thread's window without navigating the source.

The code runs in one window and the nodes live in another, so:

- The pop-out's document makes its nodes with the main document's `createElement` and similar
  methods, so nodes that React or a library makes stay instances of the main window's `Element`, and
  `instanceof` checks keep working. Markup parsed from `innerHTML` and events do not: a key pressed
  in a pop-out is a `KeyboardEvent` of that window. Key routing uses `isElementOfAnyWindow()`.
  A shadow root can lose its class too: Chromium may collect its JavaScript object and recreate it
  as the pop-out's `ShadowRoot`. Check roots with `isShadowRootOfAnyWindow()`.
- The globals `window` and `document` are the main window's. Code a pop-out can show reads sizes,
  selection, focus and listeners from `useOwnerWindow()` or from an element's `ownerDocument`.
  A shortcut scope a pop-out registers passes its window as `view`.
- A `ResizeObserver` made by the main window reports a pop-out's resize only when the main window
  next draws, which an idle one never does. `observeResize()` uses the element's own window.
- Two chats are mounted at once, each for a different checkout. A listener on the global `window`
  in code both can show makes a key in the main window act on the pop-out's thread. Listen on the
  owner window. A pop-out is not a background thread (`BackgroundThreadContext`): it is in the
  front of its own window.
- State that was one-per-app is one-per-window where a window acts on it: thread find, area focus
  (`workspaceFocus`) and the preview action bus.
- Every portal mounts in `usePortalContainer()`. The `components/ui` popups already do. A bare
  `createPortal(…, document.body)` opens in the main window.
- Toasts draw in the last active window if that window also holds any anchor. Root dialogs
  use `DialogWindow` to stay in the window that opened them and cancel when it closes.
  Each window hosts its own confirmation queue. A terminal close passes its window explicitly
  because focus can move while the app reads settings.
- `openPopout` loads the chat before it lists the window, and the host mounts it without
  `Suspense`. React can delay committing a suspended tree, and
  Tiptap destroys an editor that is not committed right after its first render. A lazy chat
  crashed the composer on the first pop-out of each launch.
- Electron ends the page of a `<webview>` that changes document, and loses a page's full-size
  captures and its Tab order when a `WebContentsView` holds the page directly. So a desktop-hosted
  page is in a [stage](../../apps/web/src/browser/stage.ts): a native view whose document this page
  draws into, and which [the main process](../../apps/desktop/src/window/Stages.ts) moves to the
  window of the page's `BrowserSurfaceSlot`.
  - A stage is above everything its window draws, whatever the `z-index`. A page steps aside for a
    picture of itself while something [floats over it](../../apps/web/src/browser/pageCovers.ts).
    That sees only what mounts outside the app's tree: the `components/ui` popups, and anything else
    fixed through `WindowOverlay`. Prefer a side that does not open over the page.
  - Controls over a page are children of its slot, which draws them in the stage. `useOwnerWindow()`
    there is the stage. `visibleWindow()` is the window the user sees it in, whose shortcut scopes
    its keys run.
  - Each native view has a keyboard focus of its own. `element.focus()` does not bring the keyboard
    into a stage or out of it; `enterStage()` and `leaveStage()` do.
  - A drag that moves a stage has to use `dragPoint()`, because positions inside it stand still.

## React Compiler

Every component and hook in `apps/web/src` must compile. Reading refs during render or setting
state in an effect can silently disable optimization for the whole function.
[The coverage test](../../apps/web/src/reactCompilerCoverage.test.ts) catches skips lint misses.

- Do not use manual `useMemo`, `useCallback` or `"use memo"`. If plain calls use a value on both sides
  of a hook, the compiler can withhold its cache. Move plain uses before the hook or inline the helper.
- A `use*` function without a hook caches nothing. Let a derived-value hook read its source hook.
- `try` with `finally` and `throw` inside `try` can cause bailouts. Atom commands resolve to results,
  so cleanup can usually follow the `await`.
- Keep [large-component handlers](#handlers-in-large-components) stable where they leave the component.
