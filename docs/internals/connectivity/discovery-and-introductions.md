# Discovery and introductions

Four things are kept apart: **finding** a machine, **approving** it, **telling** others about it, and **removing** it. Finding never leads to access by itself.

## Finding

Every way of finding puts machines into one list, which says how each was found and what it claims to be called. An entry disappears when the machine stops answering. The list is an offer to link. Until a person links, a found machine receives nothing except a request for its public description.

| Way                       | Finds                                                                                           | Limits                                                                                        |
| ------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Local network             | Machines on the same network, by DNS-SD                                                         | Networks that block multicast. On macOS the server needs Local Network permission             |
| Tailscale                 | Online machines on the tailnet that answer as an environment, looked up when the list is opened | Only the usual port. Other people's machines on a shared tailnet are labelled and listed last |
| T3 Connect                | Machines on the same account                                                                    | Needs an account and a signed-in app or host                                                  |
| A linked machine's report | Machines it is linked with                                                                      | What it says about others is hearsay                                                          |

Each way works without the others and has its own switch. Local network and Tailscale discovery are off by default and need no account or hosted service. A web page cannot search a network, so it shows what a machine it is connected to has found. A phone can search the local network itself, which matters when it knows no machine yet.

**DNS-SD and not a custom multicast protocol.** On iPhone, Bonjour needs only the local network permission and a declared service type, while custom multicast also needs [an entitlement Apple grants on request](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy). The older mesh signed its announcements, but that is not needed here: an announcement is not trusted, and the channel proves identity. The open risk is a responder of ours sharing a port with the system's. Where the two do not coexist, the system's own responder is used.

**A failed look is not an empty one.** If Tailscale's answer cannot be read, or permission is denied, the list says so.

### Being found

By default a server listens only on its own computer, so an announcement alone would offer a machine nobody can reach. Turning discovery on therefore also listens on private network addresses.

- That listener offers the public description and the encrypted channel, and refuses everything else. No sign-in, pairing code or content can cross it in clear. Stock clients cannot use it and lose nothing, because it was not there before.
- It closes when discovery is turned off, unless something else needs it.
- An explicitly chosen listening address wins. If that keeps the machine on its own computer, discovery says it can find others but cannot be found.
- Machines on public clouds are not opened to addresses outside private ranges.

**What it discloses.** Anyone on the same network can learn that a MearCode machine is there and, by asking it, its name, stable identifier and key, and so can recognise it on another network. The announcement itself carries only a random name, a port and a version. The setting says all this. That disclosure is why the setting is off by default.

## Linking a found machine

Linking is explicit and has its own access level. The pairing code comes from the machine being linked to and carries its key, and the code is spent inside a channel to that key. A code without a key needs the person to confirm that the fingerprints match ([pins](identity-and-channel.md#where-a-pin-comes-from)). A code is never sent to an address that has not proved its identity.

**Same account, no access.** Two machines on one T3 Connect account have no access to each other until someone links them. A tunnel address in a pairing link already lets a link cross networks and survive local address changes. What is added is that a signed-in host can offer the account's machines without an app open, and that existing links learn a tunnel address when the machine reports it.

## T3 Connect in MearCode builds

- Desktop and command line sign in and return to MearCode. MearCode and upstream's app on one computer are separate environments under one account, and each counts towards the account's host limit.
- **The hosted account service refuses sign-in from a web origin it does not know, so a MearCode web page cannot sign in.** Only the operator of that service can change this. The web client reaches account machines through a machine that is signed in, which lists them for it.
- Passkeys are tied to upstream's application signing and are not offered.
- Upstream could object to or block a distributed fork using its service. Everything else on these pages must work without T3 Connect, which is why local discovery and relaying never depend on it.

## Link reports

Each machine can state which machines it links to, in which direction, at which access level, and whether each link works. The statement is signed and numbered. A machine keeps the newest statement from each origin it knows and passes them on when a linked machine asks, so a whole set of machines can be seen through one of them. Merging by origin and number means that cycles settle without special handling.

- A report contains names, identities, directions, access levels, states and times. It never contains addresses, credentials or error text, because error text can contain addresses.
- A machine that cannot be asked is shown as unknown, with when it was last heard. Unknown is not the same as having no links.
- **A signature helps only a reader who has pinned the signer.** Any machine can invent another together with its key and its links. Statements from machines the reader has not pinned are shown as reported by whoever passed them on, may suggest a path to try, and never create a pin or grant.
- Reporting grants no access. It does tell every linked machine, even one with read-only access, the names of all the others. The setting says so and is off by default.

The same reports draw the map and the list, find relay paths, and carry removals.

## Introducers

An introducer is a linked and pinned machine that a person marks, **on each receiving machine**, as allowed to add others up to a chosen access level. The preselected level is the lowest. Approving a new machine once on the introducer then links it both ways with every machine that marked the introducer.

**The new machine marks the introducer too.** When it is first linked with one, the person, who is already acting on both, is asked there whether to mark it and up to which level. Without that mark only half the links can be made: the new machine can reach the others, but nothing may reach it, because no machine accepts an introduction it did not ask for.

1. The introducer signs a statement to each side naming the other's key and the level asked for.
2. Each side checks that it marked this introducer, lowers the level to the cap and to the introducer's own level there, and issues a credential that only the named key can use, inside the channel.
3. Two one-way links result, one in each direction, each with its own level and a record of who introduced it.

An app's saved connection is covered in the same way (below).

- **Marked by hand, never inherited.** An introduced machine is an ordinary linked machine. An introducer's introducer has no standing.
- **Separate from access.** Being an introducer does not need full access, and full access does not make a machine an introducer.
- **Visible.** Every introduction appears on the receiving machine with who introduced it.
- **From an unmarked machine** an introduction is only a suggestion in the list.
- An introducer cannot introduce at a level above its own.

### Covering the apps

An app has its own key on the device. Desktop, mobile and web pages served securely have one, and it can bind a session. **A web page served over an unencrypted address has none, because browsers withhold the means there.** It cannot be introduced, since its credential could be used by whoever carried it. It is told to use the app, a secure address, or a pairing link for each machine. Approving an app on an introducer sends the same signed statement, naming the app's key and the access it asked for. The receiving machine applies the same cap and issues a credential only that key can use, so a relay or introducer that carries it cannot use it. The app receives the machine's pin in the same step, and with it a saved machine and every route that machine reports. This is also how an app gets [read-only permission through a relay](routes-and-health.md#permission-through-a-relay) for a machine it has never met directly.

## Removal

Removing a machine ends its sessions, links, channels, introductions and permission to hold copies, here and at once. It leaves a signed record against the machine's identity that is kept permanently and travels with the reports.

| Who removed it                                 | On another machine                             |
| ---------------------------------------------- | ---------------------------------------------- |
| A person at that machine                       | Applied                                        |
| A machine that machine marked as an introducer | Applied and shown, with a way to undo it there |
| Any other machine                              | Offered, not applied                           |

Applying an introducer's removals is the safe direction. The cost is that a compromised introducer can cut machines off, which is visible and can be undone where it happened.

- **Offline machines** learn of a removal when they next talk to anyone who has the record. On returning, a machine asks the machines it can reach for new records before it accepts a linked machine's request. If it can reach none, the removed machine can still use its session there until that session expires. Nothing can shorten this for a machine that nobody else can reach.
- **Machines without a recorded identity.** A stock release has no key, and a link made before keys may have none recorded. No removal record can name them, so each machine that still links to one shows it as needing to be removed there by hand.
- **Removal sticks.** No introduction restores a removed identity, from any introducer, including the one that removed it. Only a person at a receiving machine can add it back there. Two introducers therefore cannot keep restoring each other's machines.
- **Removing or unmarking an introducer.** Unmarking stops new introductions and offers to remove the ones it made. Removing it also suspends every link that rests on it alone until the person keeps or drops each. A machine that a second marked introducer also introduced stays.
- Neither takes away links to other machines that a person made directly. A removal record that names a machine does end a direct link with that machine, since that is what removing it everywhere means.

### If an introducer is compromised

It cannot restore a removed identity, raise a level above its cap, make another introducer, or reach a machine that did not mark it. **It can introduce new identities of its own, up to its cap, until it is unmarked or removed.** Removing one of them does not stop the next. The defence is a low cap, notice of each introduction, and one action that removes the introducer and everything resting on it. If the introducer also holds a full-access link, it already runs software as that machine's user, and none of these limits bind it. The interface warns before one machine is given both.
