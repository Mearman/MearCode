# Remote architecture

Each connection joins a client to one environment over HTTP and WebSocket. Direct access, Tailscale,
SSH, and T3 Connect change how the client reaches the server; they do not introduce a different
execution model.

## Identity is independent of the route

- An environment keeps its ID across restarts and endpoint changes. Repository identity can
  correlate clones across environments (preferring `upstream` for PR features, grouping forks by
  `origin`), but work never silently crosses environments.
- [Environment ID initialization](../../apps/server/src/environment/ServerEnvironment.ts) publishes
  atomically and retains repair state so concurrent initializers choose the same winner; do not
  sweep that recovery state as temp cleanup.
- **Routes are untrusted hints.** Only the connecting client can prove reachability. Never fall back
  to loopback when a shareable endpoint is unavailable (loopback names the client's own machine).
  Verify a direct or learned route answers as the expected environment before sending credentials,
  and never let a token paired over HTTPS downgrade to plain HTTP.
- Pull request routing trust covers the saved route set: adding or changing a route revokes trust;
  reordering does not.

## Peer links

A [peer link](../../apps/server/src/peer/PeerLinks.ts) lets one environment's agents work in another
by signing in to the target's `/mcp` as an ordinary OAuth client (`t3code-peer-link`). The receiving
side lists and revokes it in Sharing & access like any other session, and owns its expiry/renewal.

- **Mode ceilings always narrow.** Forwarded calls carry the calling agent's modes in
  `T3-Mode-Limit`, which the receiving `/mcp` can only intersect downward with the link's approved
  access.
- **Links below full access here are fenced by `linkOrigin`.** Threads launched by a peer link (and their
  derived forks, subagents, and spawned threads) carry an immutable `linkOrigin` stamp enforced in
  shared access rules ([`mcp/linkOrigin.ts`](../../apps/server/src/mcp/linkOrigin.ts)). Below full
  access, linked work can mutate only threads with the same origin, cannot touch projects, settings,
  scheduled tasks, or further links, and skips project setup scripts and worktree layout commands
  (in a project that declares a layout, a worktree launch or handoff for such a thread fails;
  restoring a missing folder brings back plain checkouts). Links with full access here are not fenced
  because their agents already run as the receiving OS user. Being unfenced only answers who asked: a
  layout command still runs only with a person's approval of its text, and for an agent only from
  a thread in Full access, both checked in
  [`TaskFolders`](../../apps/server/src/workspace/TaskFolders.ts) at every run.
- **The level here is not the level recorded.** A managed policy's `maxRuntimeMode` holds a link
  as it holds a thread, so every check asks
  [`policy/linkAccess.ts`](../../apps/server/src/policy/linkAccess.ts) when it is made and stores no
  answer. Clients are sent the answer as the shell's `linkLimited`, and a shell cursor names the
  policy it was read under, because no event changes a thread when the policy does.
- **Namespace idempotency keys.** All callers on the linking side share one session on the receiving
  side, so idempotency keys must be hashed with the caller's namespace before forwarding.
- **Clients read linked threads as standard thread streams.**
  [`PeerThreadRelay`](../../apps/server/src/peer/PeerThreadRelay.ts) proxies the same stream format
  read-only so there is no second transcript schema to maintain.

## Hosted web is a client

The hosted web app stores its connection catalog in the browser and connects directly to each
environment without proxying traffic. A [hosted pairing URL](../../apps/web/src/hostedPairing.ts)
puts the backend target in the query and the pairing secret in the URL fragment so the secret never
reaches the hosted origin, then strips it from history.

## Desktop previews tunnel loopback

A desktop webview for a remote environment keeps `localhost` URLs and tunnels loopback connections
through `/api/preview/tunnel` on the environment's own origin:

- **Fixed SOCKS5 proxy, not PAC.** Chromium ignores PAC scripts for loopback hosts. Use a fixed
  proxy that routes only loopback through the tunnel (excluding link-local addresses) and never
  falls back directly—a failed or disabled tunnel must error rather than silently load the
  reviewer's own localhost.
- **Media tickets and local-owner check.** Desktop main holds no environment credentials, so the
  renderer supplies a media ticket per connection (also tracking route switches). Because Chromium
  cannot authenticate to SOCKS5 and a forwarded port is a plain local port, on Linux and macOS both
  listeners serve only connections the system attributes to the current OS user (`/proc/net/tcp`
  on Linux, `lsof` on macOS), and a connection whose owner cannot be read is refused. On Windows
  the listeners do not check the owner.

## Access and process ownership are separate

- Tailscale supplies an endpoint for normal pairing; auth remains the environment's responsibility.
- [SSH cleanup](../../packages/ssh/src/tunnel.ts) stops a remote server only if the launcher started
  it; a server discovered already running must survive client disconnect.
- The launch script, the disconnect script and the desktop app on the host
  ([DesktopHomeOwner.ts](../../apps/desktop/src/backend/DesktopHomeOwner.ts)) act on the same record
  of a server and have to agree on its state. See [below](#states-of-a-server-launched-over-ssh).
- Remote servers outlive client releases. Clients negotiate features via advertised capabilities
  rather than assuming version parity. Process replacement uses the
  [update protocol](./07_server-updates.md).

## States of a server launched over SSH

A launch gives its server an ID, `serve --launch-id`, and records it. The recorded server is every
process with that ID in its arguments. A host wrapper can spawn the server instead of replacing
itself, and either can outlive the other, so the recorded PID and its children are not enough. Home
and port are not enough either: after a server is gone, another connection's server can get the same
ones. A server launched by a release without the ID is the recorded process, and for the two scripts also
those below it; the desktop app takes only the recorded one. A PID can be reused, so a recorded
process is not the server if its ID is in the managed record of another connection.

The server's runtime record is what says that it has answered: it is written after the first answer
and removed on a clean exit.

| State                                                      | Disconnect                            | Launch                                                                                                            | Desktop app on the host         |
| ---------------------------------------------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Starting: no runtime record                                | SIGTERM, then SIGKILL                 | Waits, then leaves it and marks it out of time; a newer app replaces it at once                                   | Leaves it                       |
| Out of time: marked, no runtime record                     | SIGTERM, then SIGKILL                 | Waits once more, then replaces it if it has had its time; a newer app replaces it at once, an older one leaves it | SIGKILL; leaves a newer version |
| Upgrading the database: its log says so, no runtime record | SIGTERM only, and fails while it runs | Leaves it; a newer app waits for the upgrade and then replaces it                                                 | Leaves it                       |
| Answered, in time or late                                  | SIGTERM only, and fails while it runs | Reuses it; a newer app replaces it with SIGTERM, then SIGKILL                                                     | SIGTERM; leaves a newer version |
| Answered, now silent                                       | SIGTERM only, and fails while it runs | Waits, then leaves it                                                                                             | SIGTERM; leaves a newer version |
| Closing: runtime record, port refuses                      | SIGTERM only, and fails while it runs | Waits, then SIGKILL and starts another; another connection waits until the home is free                           | SIGTERM; leaves a newer version |

Only a server that has never answered holds no work, so only that one may be killed without time to
shut down. A server that another desktop launched is left alone by a disconnect and borrowed by a
launch, which replaces it only when it is out of time. A disconnect ends this desktop's launches
before it reads the record, since a launch that still runs could start a server afterwards.
