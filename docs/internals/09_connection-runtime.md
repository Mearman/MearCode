# Connection runtime

- Only the [supervisor](../../packages/client-runtime/src/connection/supervisor.ts) retries transport.
  Connect a better route before replacing a live one. Probe first on network changes.
  After suspension a socket can die silently, so a slow probe may race a replacement.
- Phone timers can stop at backgrounding. Send urgent updates on AppState changes.
  Suspend retries unless [background work](../../packages/client-runtime/src/connection/backgroundUse.ts)
  still needs the host.
- Keep connection health separate from subscription freshness. HTTP renewal failures and
  in-flight uploads are independent of sockets. Restore subscriptions on reconnect.
  Never replay mutations automatically.
- Disconnect preserves drafts, credentials and caches. Explicit removal clears them.
  Account changes must spare independent pairings. Only a listing authenticated as the
  current account may drop absent Connect routes. Preserve explicit removals across refresh.
- Exclude connecting or retrying `alwaysOn: false` machines from fleet waits when another host
  can connect. Keep explicit opens and blocked connections visible.
  Missing means always on for waits. Automatic downloads require explicit true.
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

## Replay and retention

Shell snapshots omit threads. Archive also emits `thread.removed`. Verify deletion before
destroying data or worktrees. Send ancestors before children or replace the chain with a snapshot.

Commit applied state, sequence and `eventLogId` together. Restores reuse sequence numbers.
Prevent cancelled or older scopes from overwriting newer data.

A subscription keeps a provider alive. [Background reads](../../packages/client-runtime/src/state/environmentThreads.ts)
use bounded HTTP. Skip active readers, wait for pending saves and check freshness at write time.
Preserve loaded history when refreshing the latest page.

- When a saved copy was last in step is stored beside it, not in it, so that a server with no
  changes moves the time without rewriting the copy. The
  [stamp](../../packages/client-runtime/src/platform/syncStamp.ts) counts only for the exact
  position it names, and the time in memory is published on synchronisation and disconnect, not
  on each live update.
- [The page saver](../../packages/client-runtime/src/state/threadPageSaver.ts) decides which pages
  to load ahead, and which copies to remove when they take too much room, by one order. Keep it
  one: with two, a copy that is removed is the next to be fetched, and the budget goes on it for
  ever. Whether a copy is current is read from a note beside it and never from the copy, so a store
  must write both. A row that names a new run or request makes its copy old; streaming does not, or
  a thread at work would be fetched with every change.
- The transfer budget counts decompressed bytes, because a browser does not say what the link
  carried. That is never less than what it did.
