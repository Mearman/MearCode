# Remote environments

Verify environment identity before sending credentials. Routes and repository matches are hints.
Never downgrade HTTPS or fall back to loopback. Changing the route set revokes PR routing trust.
Reordering preserves it. Keep [identity repair state](../../apps/server/src/environment/ServerEnvironment.ts)
across competing initializers.

## Peer links

- [Peer calls](../../apps/server/src/peer/PeerLinks.ts) intersect `T3-Mode-Limit` with the target's grant.
  Namespace retry keys by caller because callers share one target session.
- Below Full access, preserve [linkOrigin](../../apps/server/src/mcp/linkOrigin.ts) through forks,
  children and spawns. Only same-origin threads may be changed. No project, settings, schedule
  or link changes. Skip setup and layout commands. Refuse launches requiring a layout.
  Even Full access needs [layout approval](04_environment-auth.md#non-standard-principals).
- Keep thread relay read-only. Only Full access can mint client pairing on the target.
  Enforce it there. Keep pairing human-triggered and check every delegated scope for new links.
- **The level here is not the level recorded.** A managed policy's `maxRuntimeMode` holds a link
  as it holds a thread, so every check asks
  [`policy/linkAccess.ts`](../../apps/server/src/policy/linkAccess.ts) when it is made and stores no
  answer. Clients are sent the answer as the shell's `linkLimited`, and a shell cursor names the
  policy it was read under, because no event changes a thread when the policy does.

## Route traps

- Hosted pairing keeps the secret in the fragment and strips it from history.
- Chromium ignores PAC for loopback. Remote previews need fixed SOCKS5, renderer-issued media
  tickets per connection and no direct fallback. Tunnel loopback only, never link-local.
  Both listeners must verify the local OS user on Linux and macOS. Windows lacks that check.
- [SSH cleanup](../../packages/ssh/src/tunnel.ts) stops only servers it launched.
  Negotiate capabilities across versions. See [updates](07_server-updates.md).
- The launch script, the disconnect script and the desktop app on the host
  ([DesktopHomeOwner.ts](../../apps/desktop/src/backend/DesktopHomeOwner.ts)) act on the same record
  of a server and have to agree on its state. See [below](#states-of-a-server-launched-over-ssh).

## States of a server launched over SSH

A launch gives its server an ID, `serve --launch-id`, and records it with the PID. A PID alone never
says whose a server is: another process can get it, and a host wrapper can spawn the server instead of
replacing itself, with either outliving the other. Which live processes are a record's server:

1. If the record has an ID, all processes with that ID, whatever has the recorded PID. That includes a
   server restarted by hand with the whole command, ID included.
2. If there are none, the process with the recorded PID, but only if all of this holds:
   - Not both have an ID. A released app writes and passes none, and a launch can be cut short before
     it records its own.
   - It runs the command of a launch with the record's port and this home. One started by hand usually does not.
   - It is not in another managed record: none has its ID, and none that was written later names the
     same PID or another process of that server. A PID has one process at a time, so the server of the
     earlier record is gone.

   Its ID then counts as the record's. If it has none, the server is that process and those below it
   that serve the same port and home; the desktop app takes only that process.

3. Otherwise the server is gone, and a disconnect signals nothing.

| Record     | With its ID | At the recorded PID | Port, home and other records                                            | The record's server                                  |
| ---------- | ----------- | ------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------- |
| ID         | Alive       | Anything or nothing | Not looked at                                                           | The processes with its ID                            |
| ID         | None        | Another ID          | Not looked at                                                           | None                                                 |
| ID or none | None        | No ID               | Its port, this home, no other claim                                     | That process and those below it, from a released app |
| None       |             | An ID               | Its port, this home, no other claim                                     | The processes with that ID                           |
| ID or none | None        | An ID or none       | Another port or home                                                    | None                                                 |
| ID or none | None        | An ID or none       | Claimed by another managed record: it has that ID, or was written later | None                                                 |
| ID or none | None        | No server           | Not looked at                                                           | None                                                 |

Some servers are not told apart from a record's own:

- One restarted by hand with the whole command, ID included (rule 1).
- One started by hand without an ID, for the record's port and this home, that got the recorded PID.
- A released app's server whose wrapper has died, so that its record names no live process, while the
  server has the PID in the older record of a dead server on the same port. That record claims it.

The scripts in `packages/ssh` and `DesktopHomeOwner.ts` each implement this. The cases in
`packages/ssh/src/testing.ts` run against both.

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
