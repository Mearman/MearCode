# Connection runtime

Web, desktop, and mobile share one connection owner per environment in `packages/client-runtime`.
Platform code supplies storage, credentials, network signals, and lifecycle events; React views
consume the runtime. Keeping retry and session ownership here prevents competing reconnect loops.

## One transport retry owner

- The [supervisor](../../packages/client-runtime/src/connection/supervisor.ts) is the sole owner of
  transport retries. Endpoint resolution and opening an RPC session are single attempts. Transient
  failures use jittered, capped exponential backoff that resets only after a connection stays up;
  offline and auth failures wait for an explicit wakeup.
- One attempt gives every saved route its turn. All are asked for the public description at once,
  which sends no credential, and a few at a time of those that answer are signed in to. Silence
  only costs a route its place in the order, because a busy machine is silent too: patience grows
  while attempts end in silence. Do not add a short limit for one kind of address. Once the machine
  has answered on one route, the first attempt soon gives up the silent ones. Later attempts give
  each its whole limit, because the route that answers may never connect. A route
  that failed is asked again while another is silent, so that a long attempt does not miss a server
  that restarts. A refusal ends the retries only once the silent routes had the longest wait.
- Only a reply from its own server shows that the machine is awake. A refused connection, a timeout,
  another web server's answer and the relay's reports about the tunnel do not, though their failures
  name the server as the hop too.
- The route that worked last leads every attempt, with two exceptions. A T3 Connect or SSH route
  saved above it stays first: nothing checks those beside a live session, so they would never be
  moved back to. A route cooling down after it connected and soon dropped goes behind all others.
- A better route connects beside the live session, which ends only once the new one is ready. That
  is what makes it safe to reconnect over the last working route first, whatever the saved order:
  otherwise a LAN address the device has left delays every reconnect.
- Foregrounding, network changes, explicit retries, offline reports, and a request the socket
  leaves unanswered probe the established session rather than blindly reconnecting (OS offline
  reports are often wrong, especially for loopback). Only a failed probe replaces the socket, with
  one exception: a socket that died during suspension can give no close event. On mobile resume
  or desktop system wake, a slow probe races a replacement connection. A successful probe keeps
  the existing subscriptions because the socket has delivered all earlier updates. Desktop uses
  Electron's resume event because the window can stay visible across sleep. Ordinary visibility
  changes still give a busy host time to answer.
- Android stops JS timers while the app is in the background (iOS runs them only during its short
  background grace). Pings, debounces, and periodic checks go quiet there, so anything that must
  reach a host as the app backgrounds is sent from the AppState event, not behind a timer.
- The [registry](../../packages/client-runtime/src/connection/registry.ts) scopes connections by
  environment. An involuntary disconnect keeps the registration and cached projections; explicit
  removal closes the scope and clears credentials, caches, and drafts. Cloud-account changes apply
  only to relay registrations and must never discard directly paired environments.
- The [connection layer](../../packages/client-runtime/src/connection/layer.ts) saves every
  compatible environment the T3 Connect account lists, so clients connect to all of them without
  a manual step. It never adds a T3 Connect route to an environment saved over another route. The
  catalog records each removal so a removed environment is not saved again; registering it by hand
  or the sign-out cleanup forgets the record.

## HTTP authorization vs. socket lifetime

RPC sockets authenticate at upgrade, while HTTP requests pull current credentials from the
[authorization service](../../packages/client-runtime/src/authorization/service.ts). Never tear down
a healthy socket because an HTTP refresh failed—renewal failure belongs to the HTTP operation. Live
sockets whose access token nears expiry renew in place on the same session so open conversations are
not interrupted. Session listings retain unrevoked connected sessions after credential expiry so
active connections stay manageable without extending the credential's lifetime.

## Transport health and data freshness are separate

- An open socket does not mean the environment is usable. The RPC session waits for initial server
  configuration, and shell and thread subscriptions maintain their own sync state. Never label a
  failed subscription "reconnecting" when the transport is healthy.
- A slow link is a flag on a connected environment, not a phase of its own: code that gates sends
  and uploads on `connected` must keep working, and slowness never reconnects.
  [`linkQuality.ts`](../../packages/client-runtime/src/connection/linkQuality.ts) judges it from
  round trips that happen anyway, so nothing may be sent to measure it. Pings stop while frames
  arrive, so a link busy with one long stream is judged only by its few timed requests. Time only a
  request whose handler does no work, or slow work on the host reads as a slow link.
  A wrong label on a healthy link is worse than a missing one. So the limit stays above what a
  radio wake-up, unsteady Wi-Fi or one resent packet adds, which means that loss shows only when it
  is heavy. Comparing replies with the link's usual delay would catch milder loss, but labels some
  healthy link at any setting. A server reached at a loopback address is not judged, because it has
  no link.
- Cached projections stay readable offline, but must never imply a live connection or overwrite
  newer live data on reconnect.
- When a saved copy was last in step is stored beside it, not in it, so that a server with no
  changes moves the time without rewriting the copy. The
  [stamp](../../packages/client-runtime/src/platform/syncStamp.ts) counts only for the exact
  position it names, and the time in memory is published on synchronisation and disconnect, not
  on each live update.
- **Shell snapshots are intentionally partial.** Servers omit idle subagent children and older
  settled threads on demand; left-out rows load via thread-family, shelf, and search queries. A
  missing shell row therefore never proves a thread is deleted—code that deletes data or worktrees
  on absence must verify with the family or server first. A `thread.removed` item proves it only
  when marked `deleted`: archiving a thread sends one too. Clients commit a cursor after each
  delta, so the shell stream sends a live child row only after every row its walk to a listed
  ancestor meets. Each row keeps its own event's sequence. When the stream cannot show that the
  client holds a chain (a dormant chain wakes, or a resumed stream has not sent it), it sends an
  authoritative snapshot in place of the child. A resumed stream trusts only the root.

## Machines that are often offline

- A server measures its own uptime and sets
  [`alwaysOn`](../../packages/contracts/src/environment.ts) on its descriptor. `false` marks a
  machine that is often offline, such as a laptop. Clients read it from the cached server
  configuration, because the answer matters most while the machine does not answer.
- Code that waits for every environment, or reports one that fails to connect, must skip an
  `alwaysOn: false` machine that is connecting or retrying, as long as another machine is
  connected or can connect. Treat an absent value as always on. Blocked connections (sign-in,
  version), a device that is offline itself, and environments the user opened stay as they are.
- Automatic update downloads do the opposite with an absent value: they run only on `true`,
  because a wrong guess spends a traveler's data.

## Subscriptions, caching, and mutations

- [Thread detail](../../packages/client-runtime/src/state/threads.ts) separates subscription
  lifetime from cache lifetime: mounted consumers share one live stream (stopping when the last
  unmounts), while a short-lived cache retains state and its replay cursor for fast back navigation.
- Commit cached state and replay cursor together only after an update completes. Cancellation must
  not advance the cursor past applied data, and an old scope must not overwrite a newer scope's
  cache.
- A replay cursor is a sequence number plus the `eventLogId` it came with. A database restored from
  a backup hands out the same numbers again, so a number alone can name a history the server no
  longer has. Keep, save and send the two together; the server answers a pair it does not hold
  with a snapshot.
- Loading a thread nobody is reading must not subscribe to it. The server counts each thread
  subscriber as a viewer and keeps that thread's provider session loaded for it, so a background
  load fetches the bounded snapshot over HTTP
  ([`saveLatestPage`](../../packages/client-runtime/src/state/environmentThreads.ts)).
- A background load writes the saved copy and nothing else. It never installs its page in memory
  and skips a thread that has a reader or a resume snapshot: that state, not the saved copy, seeds
  the next open, and a reader saves it without a sequence check when it leaves, so a page the
  store refused could be written over a newer copy. The store replaces only an absent or older
  copy, or one with another `eventLogId`, checked at the write, because another tab can save in between.
- [The page saver](../../packages/client-runtime/src/state/threadPageSaver.ts) decides which pages
  to load ahead, and which copies to remove when they take too much room, by one order. Keep it
  one: with two, a copy that is removed is the next to be fetched, and the budget goes on it for
  ever. Whether a copy is current is read from a note beside it and never from the copy, so a store
  must write both. A row that names a new run or request makes its copy old; streaming does not, or
  a thread at work would be fetched with every change.
- Work that nobody asked for goes through
  [`lowData.ts`](../../packages/client-runtime/src/state/lowData.ts). Gate the reader and not the
  subscription or query it reads: the same atom also serves a view that a person opens, which must
  load at once. Commands and the outbox never ask it. A reader that a composer needs before it can
  send, such as a project's clone state, must not wait either.
- Automatic low-data mode outlasts the slow label. A lost connection or a change of network drops
  the label at once, and the work let through by that would land on the same poor link.
- The transfer budget counts decompressed bytes, because a browser does not say what the link
  carried. That is never less than what it did.
- Attachment bytes travel on their own HTTP request, so a running upload must outlive a lost socket:
  on a link that drops often, an upload that starts over each time never finishes. Only its start
  needs the connection.
- Durable subscriptions follow replacement sessions automatically. Reconnection never auto-replays
  mutations—retry and idempotency belong to each operation.
