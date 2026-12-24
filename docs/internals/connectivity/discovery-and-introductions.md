# Discovery and introductions

Four things are kept apart: **finding** a machine, **approving** it, **telling** others about it, and **removing** it. Finding never leads to access by itself.

## Finding

Every way of finding puts machines into one list, which says how each was found and what it claims to be called. An entry disappears when the machine stops answering. The list is an offer to link. Until a person links, a found machine receives nothing except a request for its public description.

| Way                       | Finds                                                                                                                | Limits                                                                                        |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Local network             | Machines on the same network, by DNS-SD                                                                              | Networks that block multicast. On macOS the server needs Local Network permission             |
| Tailscale                 | Online machines on the tailnet that answer as an environment, stock ones included, looked up when the list is opened | Only the usual port. Other people's machines on a shared tailnet are labelled and listed last |
| T3 Connect                | Machines on the same account                                                                                         | Needs an account and a signed-in app or host                                                  |
| A linked machine's report | Machines it is linked with                                                                                           | What it says about others is hearsay                                                          |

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

Linking is explicit and has its own access level. The pairing code comes from the machine being linked to and carries its key, and the code is spent inside a channel to that key. A code without a key needs the person to confirm that the fingerprints match ([pins](identity-and-channel.md#where-a-pin-comes-from)). A code is never sent to a found address that has not proved its identity. A machine without a key, such as a stock release found on a tailnet, is linked with its pairing code as it is without discovery, at an address that [Tailscale verifies](routes-and-health.md#reachable-means-the-link-works).

**Same account, no access between machines.** Two machines on one T3 Connect account have no access to each other until someone links them. For a signed-in app it is different: the account and its operator can already admit an app to a machine, and the machine's setting that asks for approval of each new device is the control. Nothing here widens that. A tunnel address in a pairing link already lets a link cross networks and survive local address changes. What is added is that a signed-in host can offer the account's machines without an app open, and that existing links learn a tunnel address when the machine reports it.

## T3 Connect in MearCode builds

- Desktop signs in by email code, inside the app. Provider sign-in returns through upstream's own link scheme, which MearCode does not register, so it is not offered. The command line signs in and returns to itself. MearCode and upstream's app on one computer are separate environments under one account, and each counts towards the account's host limit.
- **The hosted account service refuses sign-in from a web origin it does not know, so a MearCode web page cannot sign in.** Only the operator of that service can change this. A machine that is signed in lists the account's machines for the web client. **It only lists them.** The page opens those it already has permission for, by pairing or introduction, and offers to pair with the rest. The machine never obtains or passes on a credential for the page, since a page with limited access to one machine would then have full access to all.
- Passkeys are tied to upstream's application signing and are not offered.
- Upstream could object to or block a distributed fork using its service. Everything else on these pages must work without T3 Connect, which is why local discovery and relaying never depend on it.

## Link reports

Each machine can state which machines it links to, in which direction, at which access level, and whether each link works. The statement is signed and numbered. A machine keeps the newest statement from each origin it knows and passes them on when a linked machine asks, so a whole set of machines can be seen through one of them. Merging by origin and number means that cycles settle without special handling.

- A report covers links, and not machines that were merely found. Passing on what a machine sees on its network would tell every linked machine about other people's computers.
- A report contains names, identities, directions, access levels, states and times. It never contains addresses, credentials or error text, because error text can contain addresses.
- A machine that cannot be asked is shown as unknown, with when it was last heard. Unknown is not the same as having no links.
- **A signature helps only a reader who has pinned the signer.** Any machine can invent another together with its key and its links. Statements from machines the reader has not pinned are shown as reported by whoever passed them on, may suggest a path to try, and never create a pin or grant.
- **Numbers survive a restore.** Before it signs, a machine learns from its peers the highest number of its own that they hold, and goes past it. Two different reports with one number mean that two machines share an identity, which is shown.
- A machine keeps a bounded number of unpinned origins for each linked machine, so that inventing them cannot fill its storage.
- Reporting grants no access. It does tell every linked machine, even one with read-only access, the names of all the others. The setting says so and is off by default.

The same reports draw the map and the list, and find relay paths. Removals travel separately ([below](#removal)) and do not depend on this setting.

## Introducers

An introducer is a linked and pinned machine that a person marks, **on each receiving machine**, as allowed to add others up to a chosen access level. The preselected level is the lowest. Approving a new machine once on the introducer then links it both ways with every machine that marked the introducer.

**The new machine marks the introducer too.** When it is first linked with one, the person, who is already acting on both, is asked there whether to mark it and up to which level. Without that mark only half the links can be made: the new machine can reach the others, but nothing may reach it, because no machine accepts an introduction it did not ask for.

1. The introducer signs a statement to each side naming the receiver, the other's key, the level asked for and how to reach it: the addresses its own link uses, or itself as the first machine on a path. Each statement has an identity of its own, ends after a short time and is used once. One made before the receiver dropped, lowered or removed that machine is refused, so an old statement cannot be played back.
2. Each side checks that the statement is addressed to it and still good and that it marked this introducer, lowers the level to the cap and to the introducer's own level there, and issues a credential that only the named key can use, inside the channel.
3. Two one-way links result, one in each direction, each with its own level and a record of who introduced it.

An app's saved connection is covered in the same way (below). Two machines that share no direct route are linked in the same way once linked servers can use [relayed paths](routes-and-health.md#relaying). Until then each says that the other cannot be reached.

- **An existing link stays as it is.** An introduction that names a machine this one is already linked with, in either direction, changes nothing and issues nothing, and is shown as a conflict for a person. A link that has run out counts as existing, and so does an environment identifier that a removal record, a kept copy or an ownership statement here names with another key. The one exception is a machine whose confirmed pin is the introduced key. The introducer is then recorded, a working link keeps its level, credential and addresses, and only a direction that is missing or has ended is made. A link that a person made does not come to rest on the introducer.
- **Marked by hand, never inherited.** An introduced machine is an ordinary linked machine. An introducer's introducer has no standing.
- **Separate from access.** Being an introducer does not need full access, and full access does not make a machine an introducer.
- **Visible.** Every introduction appears on the receiving machine with who introduced it.
- **From an unmarked machine** an introduction is only a suggestion in the list.
- An introducer cannot introduce at a level above its own.

### Covering the apps

An app has its own key on the device. Desktop, mobile and web pages served securely have one, and it can bind a session. **A web page served over an unencrypted address has none, because browsers withhold the means there.** It cannot be introduced, since its credential could be used by whoever carried it. It is told to use the app, a secure address, or a pairing link for each machine.

Approving an app on an introducer sends the same signed statement, naming the app's key and the access it asked for. The receiving machine applies a cap that the person sets separately for apps, because an app is of little use without writing while an introduced machine should start with the least. **An app also gets no more than the introducer itself has on that machine,** since a receiver cannot tell an app's key from one the introducer made. The setting says so when the cap for apps is above that level. The machine issues a credential only that key can use, so a relay or introducer that carries it cannot use it.

**The app chooses too.** It asks once whether to accept machines from this introducer. After that it receives each machine's pin, and with it a saved machine and every route that machine reports. Each such machine shows who vouched for it. As between machines, an introduction never replaces or merges with a saved machine or a pin the app already has, so a compromised introducer cannot pass its own machine off as one of them.

The order does not matter: an app approved later gets every machine, and a machine approved later appears in every app that was approved before it.

This is also how an app gets [read-only permission through a relay](routes-and-health.md#permission-through-a-relay) for a machine it has never met directly.

## Removal

Removing a machine or an introduced app ends its sessions, links, channels and introductions, here and at once. **It also ends what it created.** A machine with a full-access link can have paired apps of its own, whose sessions are separate. Every way of letting someone in records who did it: a pairing link, a code that links another machine, the approval of an agent's sign-in, whether by a session or with a pairing code, the approval of a T3 Connect device, and a guest link. It also records what a session could read that works without a session: **the address of a webhook,** of a scheduled task or a workflow, starts work for whoever has it. Removal ends unspent codes, the sessions that came from them and everything issued from those sessions in turn, closes the guest links, asks again for the approval of the devices, and lists each. Every webhook address that the removed party, or a session issued from one of its own, was ever allowed to read gets a new secret. The old one stops at once, and the list says which senders need the new address. Undoing a removal does not bring an old address back. The scheduled tasks and workflows it created or changed are listed for a person to keep or delete, because they are work here and no longer its access. Sessions from before this was recorded are listed as unknown and count as having read every address. An address for a file or an upload that was already handed out works until it expires, which is soon. The T3 Connect account keeps its own list of apps, and one that is still signed in there goes on getting the account's notifications until it is taken off in the account; the list says so.

Removal leaves a signed record against the identity that is kept permanently.

| Who removed it                                 | On another machine                                                                         |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------ |
| A person at that machine                       | Applied                                                                                    |
| A machine that machine marked as an introducer | Applied and shown, with a way to undo it there                                             |
| Any other linked machine                       | Suggested, not applied. A suggestion is taken from the machine that made it, not passed on |

Marking an introducer turns on the exchange of its removal records, whatever the setting for reports. Any linked machine can carry them, since they are signed, and a machine stores and passes on only its own and those of introducers it marked. Applying an introducer's removals is the safe direction. The cost is that a compromised introducer can cut machines off, which is visible and can be undone where it happened. An undone record is remembered as undone, so the same one arriving again does nothing, and only a newer one acts.

- **Offline machines** learn of a removal when they next talk to an introducer they marked, or to anyone who has its record. On returning, a machine asks the introducers it marked for new records before it accepts any linked machine's request, until one has answered or none can be reached.
- **Access ends without news.** A link's session normally renews itself for as long as it is used. On a machine that marked an introducer, it renews only if a marked introducer has answered since the last renewal, and the linked machine being admitted never counts as that answer. A removed machine that is the only one in reach therefore loses access when its session runs out, and the machine shows since when removals could not be checked. The price is that every link there runs out if all introducers stay away that long, and that the webhooks its sessions could read pause with them. An introducer's own link counts on another introducer if there is one, and otherwise renews as an ordinary link. The same rule covers the session of an app that was introduced, such as a phone that is lost later. **It also covers every session made from one of these,** directly or through others, such as an app that the linked machine paired. Such a session, or a guest link, starts with no more time than the one it came from has left, and an answer from any machine it came through does not count. When any of these sessions ends for this reason, the webhook addresses it could read stop answering too, until an introducer has answered: then they work again, or have been changed by a removal. The session of an app that a person paired there directly renews as before, and so does one from before its origin was recorded, which is why those are listed.
- **Without an introducer** nothing could give that answer, so links renew as they always have. A removal made on another machine does not arrive, and the removed machine keeps its access for as long as it uses it, until a person removes it there.
- **A restored machine** has forgotten removals and gets them back in the same way. Records are kept by their own identity and never dropped because a report was replaced.
- **Machines without a recorded identity.** A stock release has no key, and a link made before keys may have none recorded. No removal record can name them, so each machine that still links to one shows it as needing to be removed there by hand.
- **Removal sticks.** No introduction restores a removed identity, from any introducer, including the one that removed it. Only a person at a receiving machine can add it back there. Two introducers therefore cannot keep restoring each other's machines.
- **Removing or unmarking an introducer.** Unmarking stops new introductions and offers to remove the ones it made. Removing it also suspends every link that rests on it alone until the person keeps or drops each. A machine that a second marked introducer also introduced stays.
- Neither takes away links to other machines that a person made directly. A removal record that names a machine does end a direct link with that machine, since that is what removing it everywhere means.

### If an introducer is compromised

It cannot take the place of a machine that is already linked, restore a removed identity, raise a level above its cap or its own level there, whether for a machine or an app, make another introducer, or reach a machine that did not mark it. **It can introduce new identities of its own, up to those limits, until it is unmarked or removed.** Removing one of them does not stop the next. The defence is a low level for the introducer, low caps for machines and apps, notice of each introduction, and one action that removes the introducer and everything resting on it. If the introducer also holds a full-access link, it already runs software as that machine's user, and none of these limits bind it. The interface warns before one machine is given both.
