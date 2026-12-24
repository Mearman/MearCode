# Routes, health and relaying

A machine is one identity with several routes: loopback, local network, Tailscale, T3 Connect, a typed address, or a path through other machines. [Identity is independent of the route](../05_remote.md), and the [connection supervisor](../09_connection-runtime.md) stays the only thing that retries. This page adds what is known about each route, what a person is told, and routes that pass through other machines.

## What is known about a route

For each route: where it came from (typed in, a pairing link, reported by the machine, discovered, T3 Connect, a relayed path), when it last worked, its latest failure with the time and cause, and which route is in use. A failure on one route is kept when another succeeds. The one that failed is what the person needs to see when they ask why their local network is not being used.

## What a person is told

Each cause has a name, the place where it happened and the next step. Causes that look alike are kept apart:

| Cause                                                  | How sure it is                                                          | What is offered                                     |
| ------------------------------------------------------ | ----------------------------------------------------------------------- | --------------------------------------------------- |
| The machine does not answer                            | Certain that it did not answer, not why                                 | When it was last reached, by which route            |
| Local network access denied on this computer           | Likely, from the platform, the kind of address and the kind of failure  | The system setting to change                        |
| Untrusted certificate                                  | Certain in apps. A web page cannot see it and says it may be the reason | Open the address to inspect it, or pair again       |
| Versions that cannot work together                     | Certain                                                                 | Which side to update                                |
| Link still being prepared                              | Certain                                                                 | Wait, with the step it has reached                  |
| Sign-in refused, or revoked                            | Certain                                                                 | Pair or link again                                  |
| Pinned key does not match                              | Certain                                                                 | Both fingerprints, and nothing sent                 |
| A file, folder or secret on the machine cannot be read | Certain, reported by the machine                                        | The path, for people allowed to manage that machine |

A likely cause is worded as likely.

**Slow is a state of its own**, between connected and lost. It is judged from the round trips and losses of traffic that is flowing anyway, and enters and leaves with a margin so that it does not flicker. It never triggers a reconnect by itself.

**What is on screen says what it is.** Content from a saved copy is marked as saved, with the time the device last knew it to be current. That time moves forward when the machine confirms that nothing changed, not only when something did.

**A first-run check** lists the permissions and folders the machine needs and cannot use, with the same names and fixes. It can be run again at any time.

## Reachable means the link works

A link is reported as working only after the other machine accepted this link's credential, and the credential goes only to an address that has proved to be that machine. An answer from the public description shows that something is there, and is reported as only that. Results are kept briefly so that opening a list does not contact every machine every time, and a slow machine cannot delay the list.

Refused, expired, revoked and unreachable are separate results. A refused, expired or revoked link offers to link again in place with the machine filled in. This works when the other machine runs a stock release, because it uses a request that machine already answers. Newer detail is added beside the existing status and not as a new value of it, since a stock client could not read the list otherwise.

## Pairing with a machine that is already saved

Opening a pairing link for a saved machine offers two choices in the same dialog.

- **Add this address as another route.** The existing pairing is untouched.
- **Pair again.** The new credential replaces the old one, and routes the machine has refused are removed. Routes that merely did not answer stay, because the machine may be elsewhere.

The dialog shows the address and the name it claims. Any address can claim to be a saved machine, so nothing happens without a choice, and no existing credential is ever sent to the new address. If a pin exists, the address must prove it before either choice is offered. The one-time code is spent only after the choice.

## A blocked read must not stop a server

A read behind a privacy prompt or a stalled network mount may never return, and a timeout frees the caller without freeing what is stuck. Therefore:

- Reads of places outside the server's own data happen where they can be abandoned completely, and only a bounded number run at once.
- Reads of the server's own secrets are shared by everyone who asks for the same one and fail after a limit. A place known to be stuck is not tried again while the first attempt is still stuck.
- However many places are stuck, enough capacity stays free to answer unrelated requests.
- **A secret that cannot be read is an error, never an absent secret.** Treating it as absent would create a new signing or identity key.
- What is blocked is reported by path, operation and duration, to people allowed to manage the machine, and clears when it recovers.

## Keeping a link's addresses current

After an exchange with a machine whose identity is proved, a link takes the addresses that machine reports for itself, so it keeps working when a local address or tunnel changes. Without a proved identity the stored addresses never change. Otherwise a stranger at an old address could redirect the link.

## Relaying

Relaying is not a role. Every machine with the feature on forwards to machines it is linked with, for clients and machines it is linked with, and for no one else. There is no chosen relay, election or coordinator. Relaying works over the local network and Tailscale with no account, and T3 Connect is one more way to reach the first machine on a path.

- **The client chooses.** It knows which machine can reach which from [link reports](discovery-and-introductions.md#link-reports) and names the whole path. It prefers a direct route, then fewer hops, then the better-measured path, and it can use a different machine for each target at the same time.
- **Any length, never a loop.** A path names each machine at most once, which also bounds its length. Every machine on it checks this for itself, checks that it is linked with the next one, and refuses otherwise, before contacting anyone.
- **Nothing is learned or kept.** A relay passes on ciphertext, adds no credential of its own, writes nothing durable, and ends the connection when the caller's session ends or its link is removed. It connects only to addresses in its own links, never to an address a caller supplied.
- **One connection per relay.** Everything a client sends through the same first machine shares one connection, with separate flow control for each target.
- **Moving.** When a machine on the path goes, or a better route has been steady for a while, the client opens the new route beside the old one and then switches. Subscriptions continue from their position without gaps or repeats, and commands are settled by the [outbox](outbox.md).
- **Fair use.** One caller cannot take all of a relay's capacity, and a machine's own clients come before traffic it relays.

Without the feature, without linked environments, or without a machine that is linked with the target, direct routes work as they do without it.

### Permission through a relay

Holding a target's key gives privacy, not permission. The target authenticates the client as always.

- **First stage, read only.** Relayed connections use a separate session that the target issued for reading only. The client never presents a broader credential on a relayed route, so a flaw in the channel would expose a credential that can only read. The client also states, inside the channel, that the connection is relayed, and the target then allows reading only, whatever the credential. A target cannot otherwise tell, because a dishonest relay can hide itself.
- **Where the session comes from.** A client gets it while it has a direct, authorised connection to the target. For a machine it has never met, it comes from an [introduction](discovery-and-introductions.md#covering-the-apps). This is why relaying to machines already paired comes first and relaying to introduced ones depends on introductions.
- **Second stage, writes.** The target's own setting allows its relayed clients to write, and the client then holds a session with the grant the target gave. Relays cannot see or change what is sent. Commands are safe to repeat after a path change because of their receipts. Actions without receipts, such as terminal input, opening previews and forced stops, are never repeated automatically: the client reports the outcome as unknown. An upload continues or starts again and is attached only once.
