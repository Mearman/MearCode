# Routes, health and relaying

A machine is one identity with several routes: loopback, local network, Tailscale, T3 Connect, a typed address, or a path through other machines. [Identity is independent of the route](../05_remote.md), and the [connection supervisor](../09_connection-runtime.md) stays the only thing that retries. This page adds what is known about each route, what a person is told, and routes that pass through other machines.

## What is known about a route

For each route: where it came from (typed in, a pairing link, reported by the machine, discovered, T3 Connect, a relayed path), when it last worked, its latest failure with the time and cause, and which route is in use. A failure on one route is kept when another succeeds. The one that failed is what the person needs to see when they ask why their local network is not being used.

## Choosing a route

A machine can have many saved routes of which one works: addresses of networks the device has left, addresses only the machine itself could use, a sleeping relay. The number of dead routes must not decide whether, or how soon, the live one is found.

- **What worked last leads,** on every attempt and not only the first one after a connection was lost, until another route works. The saved order decides between routes nothing is known about.
- **Routes are tried beside each other.** All are asked for the public description at once. Those that answer are signed in to a few at a time, each a little after the one before. A dead route costs the others nothing. Every route gets its turn within one attempt, so waiting between attempts never multiplies with the number of routes.
- **A slow machine is not an absent one.** A machine under load can take seconds to answer. A short wait decides only which route is preferred while others are checked. An answer that comes later still counts, and patience grows with each attempt that ended in silence. A refused or impossible connection is given up at once.
- **A refusal outranks silence.** If one route reached the machine and was refused, that is the result, whatever other routes timed out.

**A machine offers only addresses that another device could use.** It leaves out the range reserved for benchmarking, which some VPN clients use inside the machine, and networks of its own virtual machines and containers. The address of a VPN that it cannot name may be one that only this machine can use, or the only one that works away from home. Nothing on the machine shows which, so it is still reported, after all others and marked, and a client tries it after them. A client applies what it can of the same rule to what an older machine reports. An address a person typed in is always kept.

**The server stays able to answer.** Work that would hold up everything else, such as starting processes from a large server process, is kept from doing so. Each start through the server's process spawner, and each terminal, takes its own turn of the event loop, so requests are answered between starts. On Linux a small helper also does the starting for the spawner. A process that a library wants at once, as the Claude SDK does, is started through that spawner too. The server's other direct starts take a turn where many can be wanted together; a helper that the server keeps one of does not. The public description waits for no other work, so that a busy machine is recognised as busy, and nor does the refusal of a token that is malformed or badly signed. Both are given while the server is still starting, the refusal by the HTTP API routes that declare the session middleware, the session state and the WebSocket. Attachments, media, MCP and every other route wait, and so does a token the server did sign, which is judged from its stored session. The description is served while the server is still starting, so it says that a server is there and not that it takes commands: whatever needs that asks a route that waits, as the desktop does. During an update that the launcher can still roll back, both wait.

## What a person is told

When no route works, **every route is listed with its own failure**, and the one that got furthest explains the whole: a refusal before an error from the machine, before silence. The first failure to arrive is not the reason. This is about the explanation. Routes that may still work go on being tried after another was refused.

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

**Slow is a state of its own**, between connected and lost. It is judged from the round trips of traffic that is flowing anyway, and enters and leaves with a margin so that it does not flicker. A missing label is preferred to a wrong one on a healthy link, so loss shows only once it is heavy enough to hold replies up for a second. It never triggers a reconnect by itself.

**What is on screen says what it is.** Content from a saved copy is marked as saved, with the time the device last knew it to be current. That time moves forward when the machine confirms that nothing changed, not only when something did.

**A first-run check** lists the permissions and folders the machine needs and cannot use, with the same names and fixes. It can be run again at any time, and what was granted leaves the list with that run. Only the server itself can check its folders, since macOS decides by the program that started it, so the command line asks the running server. The device's own permissions are listed beside it. What was never asked for is not missing, and the check never makes the system ask for one of the device's permissions. Looking into project folders can raise a folder prompt on the machine, which is why only a person's check or a client that shows the answer starts it, and an agent's read returns the list as it stands. A check that a hanging place cut short, that failed or that the machine does not offer says so and never that nothing is missing.

## Reachable means the link works

A link is reported as working only after the other machine accepted this link's credential. The check runs whenever a list is opened, so it must not put the credential at risk: it goes only through the channel to the pinned key, or to an address that TLS or Tailscale verifies. **Tailscale verifies an address only when** it is running on the machine that asks with a network interface of the operating system, its own status lists that name or address as another machine on the tailnet, and the connection goes to the tailnet address given there and not to whatever the name resolves to. The form of a name proves nothing: with Tailscale off, anyone on the network can answer for it. The same holds in userspace mode, where Tailscale runs but ordinary connections do not go through it. A status that cannot be read, or does not say that such an interface is used, verifies nothing. A phone or a web page cannot read it, so for them a plain Tailscale address is not verified. The public description can be copied and proves nothing. Where only another kind of address answers, such as a port on this computer that a tunnel forwards, the check sends no credential, and the link says that something answers and that it was not checked. It is never shown as working on that ground.

**A refusal of a real call counts too.** When the other machine refuses the link's credential on any call, the link says so from then on, on every list, until a later call is accepted or the link is made again. An answer to the public description does not clear it. So a revoked link shows as revoked as soon as the list is opened where the address is verified, and otherwise after the next call that uses it. Until that call it says "not checked". What a refusal at an unverified address says is shown and not acted on: the link is kept and the next call is still tried, because the refusal could come from someone else.

**A link that works keeps working.** The calls that links already make go to the stored addresses of an existing link as they always have, with a stock machine too: linking again, unlinking, an agent's call, delegated tasks and workflows, reading a linked thread, pairing an app with the other machine, and moving a thread into a new one with its files. What a moved thread may start once it is there is a separate decision of the machine that receives it, and [below full access it waits for a person](ownership-and-replication.md#what-arrives-and-can-run). That includes a port on this computer, another environment on this same computer, and plain Tailscale where the status cannot be read. It ends for a machine only when its key is pinned and it is [known to offer the channel](identity-and-channel.md#no-silent-downgrade). From then on these calls go through the channel, which proves who answers, and such an address needs no other proof. If that machine stops offering it, they [go back](identity-and-channel.md#no-silent-downgrade) to what they did before. A key alone changes nothing for a machine that does not offer the channel.

**The limit of that:** before such a call the other side is only asked for its public description, which can be copied. Whoever takes over a stored address that nothing verifies can therefore receive the link's credential and what is sent with it, a moved thread included, also with nobody present. This is the exposure these links have without any of this. The link's row says that its address does not prove who answers, and offers the ways to end it: confirm the other machine's key where it offers the channel, or link again with only an address that has TLS, which replaces the stored ones. A stock machine has no channel, so there only the second helps.

**Everything new needs a verified address or the channel:** the check itself, every kind of call that these pages add, such as [copying](ownership-and-replication.md#copies), reports, ownership statements and a move that keeps the thread's identity, and every address that was learned or found and not given by a person, with a pairing code that would go there. The call goes over the connection that was verified and does not look the name up again. **Linking at an address that a person gives stays as it is today,** the first time and again, with TLS, on this computer and at a Tailscale address, whatever its status says. Two environments on one computer, or a machine behind a forwarded port, could otherwise not be linked while every optional feature is off. Before the code is sent, a MearCode client says that the address does not prove who answers, and the link's row goes on saying so. A key that the pairing link names is compared first, and a machine [known to offer the channel](identity-and-channel.md#no-silent-downgrade) is linked through it. **A request to delete a copy is taken only from a machine verified in this way.**

Results are kept briefly so that opening a list does not contact every machine every time, and a slow machine cannot delay the list.

Refused, expired, revoked and unreachable are separate results. A refused, expired or revoked link offers to link again in place with the machine filled in. **What is filed under a link starts afresh when it is made again,** since the environment identifier is public. A move that was under way over the old one asks the person before it goes on. A delegated task or a workflow step goes on being followed, unless the new link shows [another key](identity-and-channel.md#which-machine-is-meant). Copies stay with the link they were [taken over](ownership-and-replication.md#copies). This works when the other machine runs a stock release, because it uses a request that machine already answers. Newer detail is added beside the existing status and not as a new value of it, since a stock client could not read the list otherwise. The existing status of a link that was not checked stays what it is without the check, because moves are offered by it.

## Pairing with a machine that is already saved

Opening a pairing link for a saved machine offers two choices in the same dialog.

- **Add this address as another route.** The existing pairing is untouched.
- **Pair again.** The new credential replaces the old one, and routes the machine has refused are removed. Routes that merely did not answer stay, because the machine may be elsewhere.

The dialog shows the address and the name it claims. Any address can claim to be a saved machine, so nothing happens without a choice, and no existing credential is ever sent to the new address. If a pin exists and the address shows another key, both fingerprints come first, and the person can [accept the new key](identity-and-channel.md#identity) and then pair again. Adding the address as a route is not offered then. The one-time code is spent only after the choice.

## A blocked read must not stop a server

A read behind a privacy prompt or a stalled network mount may never return, and a timeout frees the caller without freeing what is stuck. Therefore:

- Reads of places outside the server's own data happen where they can be abandoned completely, and only a bounded number run at once.
- Reads of the server's own secrets are shared by everyone who asks for the same one and fail after a limit. A place known to be stuck is not tried again while the first attempt is still stuck.
- However many places are stuck, enough capacity stays free to answer unrelated requests.
- **A secret that cannot be read is an error, never an absent secret.** Treating it as absent would create a new signing or identity key.
- What is blocked is reported by path, operation and duration, to people allowed to manage the machine, and clears when it recovers. Others see that something is blocked and not what. A place inside another that is blocked for the same reason is not listed apart, since one fix clears both.
- A device that is gone may hang a call or answer it with an error, depending on the mount, so both count as blocked. A blocked place is asked again until it answers or no longer exists; a call that merely ends does not clear it. These repeats run one at a time, and none runs while any call hangs, so that a dead mount cannot take the threads that healthy folders and secrets need. While one hangs, another place that has recovered stays listed. A mount that never answers therefore keeps such places listed until the server restarts.
- A project's folders are looked into when a client that shows blocked places connects, not only when work starts there: a share that died since is what the person needs to see. The round stops at a call that hangs, because each hanging call keeps one of the few threads that a turn elsewhere needs.
- A session scan that times out may have met a slow query and not a dead path. The path alone is then asked for in a process of its own, and only a path that does not answer there is reported.
- What macOS has to allow is the program that started the server, so a privacy refusal carries how that was.
- A refusal is reported only for a project's own folders and the server's secrets. Any other folder may be unreadable on purpose. macOS lets a folder it protects be inspected and refuses only its listing, so the check lists it, and then enters it, since a folder may allow one without the other.

## Keeping a link's addresses current

After an exchange over a verified connection, a link learns the addresses that machine reports for itself, so it keeps working when a local address or tunnel changes.

- Only addresses that prove who answers are taken: those with TLS, and plain ones, Tailscale's included, only through the channel, since Tailscale may be off when the address is used. A reported address never makes a credential travel in clear. Loopback, link-local and cloud metadata addresses are refused, since the other machine would be choosing what this one contacts.
- A new address replaces a working one only after it has been used with success.
- This cannot help when every stored address has changed while the machines were apart. A new address found by [discovery](discovery-and-introductions.md#finding) or in the account's list is then added, once the machine has proved the pinned key there. Without a pin the person links again.
- Without a verified connection the stored addresses never change. Otherwise a stranger at an old address could redirect the link.

## Relaying

Relaying is not a role. Every machine with the feature on forwards to machines it is linked with, for clients and machines it is linked with, and for no one else. There is no chosen relay, election or coordinator. Relaying works over the local network and Tailscale with no account, and T3 Connect is one more way to reach the first machine on a path.

- **The client chooses.** It knows which machine can reach which from [link reports](discovery-and-introductions.md#link-reports) and names the whole path, each machine by its key. It prefers a direct route, then fewer hops, then the better-measured path, and it can use a different machine for each target at the same time.
- **Any length, never a loop.** A path names each machine at most once, which also bounds its length. Every machine on it checks this for itself, checks that it is linked with the next one, and refuses otherwise, before contacting anyone.
- **Nothing is learned or kept.** A relay passes on ciphertext, adds no credential of its own, writes nothing durable, and ends the connection when the caller's session ends or its link is removed. It connects only to addresses in its own links, never to an address a caller supplied. A guest cannot use it.
- **Linked servers use paths too.** An agent's call, a link check or an introduction reaches a machine through others under the same rules, with the access of the link it belongs to.
- **One connection per relay.** Everything a client sends through the same first machine shares one connection, with separate flow control for each target.
- **Moving.** When a machine on the path goes, or a better route has been steady for a while, the client opens the new route beside the old one and then switches. Subscriptions continue from their position without gaps or repeats, and commands are settled by the [outbox](outbox.md).
- **Fair use.** One caller cannot take all of a relay's capacity, and a machine's own clients come before traffic it relays.

Without the feature, without linked environments, or without a machine that is linked with the target, direct routes work as they do without it.

### Permission through a relay

Holding a target's key gives privacy, not permission. The target authenticates the client as always.

- **First stage, read only.** Relayed connections use a separate session that the target issued for reading only. The client never presents a broader credential on a relayed route, so a flaw in the channel would expose a credential that can only read. The client also states, inside the channel, that the connection is relayed, and the target then allows reading only, whatever the credential. A target cannot otherwise tell, because a dishonest relay can hide itself. "Reading" is a list of methods allowed on a relayed session, not whatever carries a read permission: some of those have effects, such as refreshing providers or starting a sync. A new method is refused until it is listed. Reading onward through the target's own links is not on the list.
- **Where the session comes from.** A client gets it while it has a direct, authorised connection to the target. **It belongs to the session that obtained it:** it is bound to the same key where there is one, never holds or shows more than that session does at the time, and ends when that session is revoked or runs out. For a machine it has never met, it comes from an [introduction](discovery-and-introductions.md#covering-the-apps), with the limits that apply there. This is why relaying to machines already paired comes first and relaying to introduced ones depends on introductions.
- **Second stage, writes.** The target's own setting allows its relayed clients to write, and the client then holds a session with the grant the target gave, tied to its own session in the same way. Relays cannot see or change what is sent. Commands are safe to repeat after a path change because of their receipts. Actions without receipts, such as terminal input, opening previews and forced stops, are never repeated automatically: the client reports the outcome as unknown. An upload continues or starts again and is attached only once.
