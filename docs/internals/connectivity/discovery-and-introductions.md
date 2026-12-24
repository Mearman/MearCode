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
- **Each approval, mark and cap records who made it,** so that [removing that party](#what-the-party-caused) takes it back.

### Covering the apps

An app has its own key on the device. Desktop, mobile and web pages served securely have one, and it can bind a session. **A web page served over an unencrypted address has none, because browsers withhold the means there.** It cannot be introduced, since its credential could be used by whoever carried it. It is told to use the app, a secure address, or a pairing link for each machine.

Approving an app on an introducer sends the same signed statement, naming the app's key and the access it asked for. The receiving machine applies a cap that the person sets separately for apps, because an app is of little use without writing while an introduced machine should start with the least. **An app also gets no more than the introducer's own link allows on that machine,** since a receiver cannot tell an app's key from one the introducer made. A link below full access is held by limits that an app's session does not have: an app that may write can start a thread in any mode and approve its own requests. Therefore:

- **An app can get more than reading only where the introducer has full access there,** and no managed policy holds it lower. The cap for apps applies as well.
- **From any other introducer the app only reads, and what it reads is limited as for a link.** Webhook addresses are [withheld](#secrets-the-party-could-have-read), it sees no [copies](ownership-and-replication.md#what-a-holder-can-read-and-taking-it-back), and it cannot read other machines through this one's links. It may use only a named list of ways to read, [the one for relayed sessions](routes-and-health.md#permission-through-a-relay). Every session made from it has the same limits.
- **This is settled when the app is introduced.** Changing the introducer's level later changes neither the access nor the limits, as with a machine it introduced. An app that already has a working session there keeps that one as it is.
- **For more, a person pairs the app on that machine directly,** as without introductions. The setting says so when the cap for apps allows more than the introducer's link does.

The machine issues a credential only that key can use, so a relay or introducer that carries it cannot use it.

**The app chooses too.** It asks once whether to accept machines from this introducer. After that it receives each machine's pin, and with it a saved machine and every route that machine reports. Each such machine shows who vouched for it. As between machines, an introduction never replaces or merges with a saved machine or a pin the app already has, so a compromised introducer cannot pass its own machine off as one of them.

The order does not matter: an app approved later gets every machine, and a machine approved later appears in every app that was approved before it.

This is also how an app gets [read-only permission through a relay](routes-and-health.md#permission-through-a-relay) for a machine it has never met directly.

## Removal

**"Remove this machine or app" is an action of its own, which a person chooses by that name.** In these pages a removal is that action, or its record applied on another machine. It ends the party's sessions, links, channels and introductions at once, takes back [what the party caused](#what-the-party-caused), and [replaces the secrets](#secrets-the-party-could-have-read) that would still work without a session. Before the person confirms, it shows what will stop: which senders need a new webhook address, which codes and guest links end, and which agents are running.

### Revoking is not removing

**Revoking and unlinking do what they do today and nothing more.** That covers revoking a client, a T3 Connect device or an agent's sign-in, alone or all others at once, unlinking, and lowering a party's access, from any client, the CLI, a tool or a managed policy. No webhook address, code, guest link or agent's credential changes, nothing is taken back, and no record is made. A person who signs out an old browser should not find that a webhook sender or a running agent has stopped.

- **The replacement is offered as a choice.** A MearCode client that revokes, unlinks or lowers offers to [replace this machine's own secrets](#secrets-the-party-could-have-read) as well. It is not selected beforehand, and it names what will stop working: the webhook senders that need a new address, the unspent codes, the unopened guest links, and the tools of agents that are running. Without it nothing else changes.
- **It says what it leaves.** A webhook address, a code, a guest link or an agent's credential that the party read goes on working, for the party too. So does what it approved, set or started, and an app that it paired keeps its access. An app that is signed in to the T3 Connect account connects again by itself where new devices are not approved, as today. Other machines are not told. If the device was lost or is not trusted, removing it is the right action, and the dialog offers that beside revoking.
- **Removing is possible afterwards.** What a party caused is recorded whether or not anyone removes it, so a party that was revoked or unlinked stays in a list from which it can still be removed. A stock client can only revoke. The replacement and the removal then wait in that list for a MearCode client.
- **It holds against introductions here.** After a person has revoked or unlinked a party on this machine, an introduction of it is only a suggestion here until a person adds it back. Unlinking an introducer also unmarks it.

A session that runs out, a party that signs itself out, and pairing or linking again in place are neither. Taking a machine off an app's own list of saved machines changes nothing on that machine beyond what it does today.

### What the party caused

**One rule: whatever goes on having effect after the request that made it records who caused it, if it lets someone in, raises what someone may do, decides who is believed, sends something elsewhere or starts work. Removing the party takes it back.** The rule covers a new kind of action without being told of it, because an action that is not classified does not build. What an agent does counts as done by whoever started its turn, and what a scheduled run does as done by whoever last changed the task. The chain has no end: what was caused by an app that the party let in is taken back too, also when the sessions in between ended long ago. These are the kinds there are:

| Caused by the party                                                                                                                                                                                                                | On removal                                                                                                                                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Access:** a pairing link or code, a code that links another machine, a link made in either direction, the approval of an agent's sign-in, by a session or with a pairing code, the approval of a T3 Connect device, a guest link | Ended, with the sessions that came from it. The device has to be approved again where approval is on. Where it is off, the device's own sign-in to the account admits it, and not the party |
| **An introduction** it approved on an introducer, of a machine or an app                                                                                                                                                           | Withdrawn on every machine (below)                                                                                                                                                          |
| **Who is believed or given content:** the mark of an introducer, a key it confirmed or accepted, a holder it chose, a removed machine it added back or whose removal it undid                                                      | As it was before. Links that rest on that mark alone end. A holder is asked to delete its copies                                                                                            |
| **A limit it raised or a guard it lifted:** a cap, an access level, writing over a relay, the approval of each new device, a listener                                                                                              | The value from before. Links above it are lowered                                                                                                                                           |
| **Permission to run something:** trusted files, an approved script or layout command, a lasting approval                                                                                                                           | Withdrawn, and asked again                                                                                                                                                                  |
| **Where content or a credential goes, and how a provider is started:** a provider's address or program, an export of traces, a sign-in it replaced                                                                                 | The value from before. A replaced credential is not kept, so the party's is cleared and the person signs in again                                                                           |
| **Work:** a scheduled task, a workflow or a tool server it added or changed, a message it left waiting, a turn it started                                                                                                          | Held until a person keeps it. A turn that is running is stopped                                                                                                                             |

- **A withdrawn introduction** is a signed record like a removal. It names the introduction and not the machine, travels in the same way and is applied by the same machines. There the introduced party loses the links and sessions that rest on that introduction alone, what it caused there is taken back in turn, and an app drops the machine it had been given. A person may approve the same machine again, because it was not removed itself. The introduction counts as caused by the party that approved it. The links that rest on an introducer which is itself removed are suspended instead, for a person to decide ([below](#on-other-machines)).
- **The person can keep things.** The machine where the removal is made shows the list first, with everything set to be taken back. A device that was only replaced by a new one may have approved half of what the person owns, so any entry, or all, can be kept. It then counts as caused by the person who kept it. On a machine that applies a record there is nobody to ask. What is held there can be kept later, and what was ended is approved or paired again.
- **A device that came from the removed one** can remove it but keep nothing, and loses its own access with it. Otherwise a stolen phone could pair a second device and use that to make itself respectable. It says so first.
- **What cannot be taken back is said.** Content that was read, a copy that was made, a thread that was moved away, a commit or a message sent elsewhere stay as they are. Removals that the party made itself are listed, each with a way to undo it.
- What was made before causes were recorded is listed as unknown, for a person to keep or end.

### Secrets the party could have read

Nobody can say what a party read: a secret that was shown once is also in a thread's tool output, in a copy, a log or an export. **So nothing depends on what it was allowed to read.** The secrets fall into three groups.

- **This machine's own, which work for whoever has them.** Every one is replaced or ended on every removal, whoever made it and whatever the party's access was, once for each removal: the addresses of all webhooks, of scheduled tasks and workflows, all unspent pairing and link codes, all guest links that nobody has opened yet, and the credentials with which running agents call this machine's tools. The old ones stop at once. A turn that is running goes on without those tools, and its provider is started again with a new credential for the next one. The list says which senders need a new webhook address. That is the price of removing, and why revoking only offers it: a removal always means updating the senders. An address for a file, an upload or audio that was already handed out works until it runs out, which is soon.
- **Secrets that others issued,** which this machine cannot replace: provider and tool sign-ins and keys, source control and issue tracker tokens, a webhook's signing secret, and whatever a person or a tool wrote into a thread. The list names each that is stored here, with where to change it, and reminds the person of what was written into threads. A signing secret alone starts nothing once the address has changed.
- **What a party that could run commands could read.** An app or link that may operate a machine, or use its terminal, can have run software as this user, and that software can have read every file: this machine's signing and identity keys, its credentials for other machines, the person's own keys. **No removal undoes that, or finds software it left behind.** The list says so for such a party and offers to renew this machine's own keys. That signs out every app and link here and makes it a new machine for the others, which must remove the old one. If the party was hostile, the person should also change the secrets of the second group and set the machine up afresh.

**Other machines' secrets.** Through a link or a copy, a party can read threads of a machine that never admitted it. Webhook addresses are therefore withheld from everything that a link, a guest or a copy receives of a thread, and so from an app that [counts as a link here](#covering-the-apps). That is decided by who receives it and not by a list of fields: titles, newest messages, errors, questions, goals and task descriptions in a list are covered like tool output, and so is a provider's session that goes along. An agent may have written one in a form that is not recognised, or into a file, so this does not replace the rule above: a machine that applies a removal replaces its own secrets even if it never knew the party. Linked machines that will not apply it are named in the list, as ones to do by hand.

The T3 Connect account keeps its own list of apps. A removed key is [refused here](#on-other-machines) also when the account sends it. But whoever is still signed in to the account goes on getting its notifications, and can come back with a new key unless this machine asks for approval of each new device, which it does not by default. The list says so, says to sign the device out in the account, and offers to turn the approval on here.

**Undoing a removal** releases what is held, puts back the marks, limits and settings, and lets the party in again. It brings back no ended session or code and no old address.

### On other machines

Removal leaves a signed record against the identity, if there is one, that is kept permanently.

| Who removed it                                 | On another machine                                                                         |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------ |
| A person at that machine                       | Applied                                                                                    |
| A machine that machine marked as an introducer | Applied and shown, with a way to undo it there                                             |
| Any other linked machine                       | Suggested, not applied. A suggestion is taken from the machine that made it, not passed on |

Applying a record does all that a removal does at that machine. Marking an introducer turns on the exchange of its removal records, whatever the setting for reports. Any linked machine can carry them, since they are signed, and a machine stores and passes on only its own and those of introducers it marked. Applying an introducer's removals is the safe direction. The cost is that a compromised introducer can cut machines off and force webhook addresses to change, which is visible. The removal can be undone where it happened. An undone record is remembered as undone, so the same one arriving again does nothing, and only a newer one acts.

- **Offline machines** learn of a removal when they next talk to an introducer they marked, or to anyone who has its record. On returning, a machine asks the introducers it marked for new records before it accepts any linked machine's request, until one has answered or none can be reached. Whether an answer counts for that request follows the rule below.
- **Access ends without news.** A link's session normally renews itself for as long as it is used. On a machine that marked an introducer, it renews only if a marked introducer has answered since the last renewal, and the linked machine being admitted never counts as that answer. **Neither does anyone it vouched for:** for each party, the introducers are those there would be without the changes that this party, or anything it let in, made to the marks. One that it marked cannot answer for it, and one that it unmarked still has to, and its records about that party are still applied. A removed machine that is the only one in reach therefore loses access when its session runs out, and the machine shows since when removals could not be checked. The price is that every link there runs out if all introducers stay away that long, and that all webhooks on that machine pause with them. An introducer's own link counts on another introducer if there is one, and otherwise renews as an ordinary link. The same rule covers the session of an app that was introduced, such as a phone that is lost later. **It also covers every session made from one of these,** directly or through others, such as an app that the linked machine paired. Such a session, or a guest link, starts with no more time than the one it came from has left, and an answer from any machine it came through does not count. When any of these sessions runs out without such an answer, whether it was refused or merely no longer used, everything that a removal would take back or replace is held, webhook addresses included, until an introducer has answered: then it works again, or a removal has taken it back. Until then the key is refused by every other way in too, as a removed one is. A session that a person revoked is not one of these, and nothing is held for it. The session of an app that a person paired there directly renews as before, and so does one from before its origin was recorded, which is why those are listed.
- **Without an introducer** nothing could give that answer, so links renew as they always have. A removal made on another machine does not arrive, and the removed machine keeps its access for as long as it uses it, until a person removes or unlinks it there.
- **A restored machine** has forgotten removals and gets them back in the same way. Records are kept by their own identity and never dropped because a report was replaced.
- **Machines without a recorded identity.** A stock release has no key, and a link made before keys may have none recorded. No removal record can name them, so each machine that still links to one shows it as needing to be removed there by hand.
- **Removal sticks.** While a removal is in force, a machine gives the removed key no session, link or trust, by any way in: an introduction from anyone, the one that removed it included, the T3 Connect account whatever the setting for approving devices, a pairing or link code, or a sign-in that was still waiting. Only a person at that machine can add it back there, as a step of its own. A code does not do that, because whoever makes one does not see which key will spend it. The attempt is refused without spending the code, and is shown with the offer to add the key back. Two introducers therefore cannot keep restoring each other's machines. The check is on the key, so whoever can get in with a new one, by a code or through the account, is a new party. The server's own startup link and the desktop app that runs it are not checked, since whoever can use them is already on that computer.
- **Removing or unmarking an introducer.** Unmarking stops new introductions and offers to remove the ones it made. Removing it also suspends every link that rests on it alone until the person keeps or drops each. A machine that a second marked introducer also introduced stays.
- Neither takes away links to other machines that a person made directly, unless the machine that is removed caused them. A removal record that names a machine does end a direct link with that machine, since that is what removing it everywhere means.

### If an introducer is compromised

It cannot take the place of a machine that is already linked, restore a removed identity, raise a level above its cap or beyond what its own link there allows, whether for a machine or an app, make another introducer, or reach a machine that did not mark it. **It can introduce new identities of its own, up to those limits, until it is unmarked or removed.** Unless it has full access, an app of its own can only read, and no more than its link can. Removing one of them does not stop the next. It can also remove machines, with the effects described above. The defence is a low level for the introducer, low caps for machines and apps, notice of each introduction, and one action that removes the introducer and everything resting on it. If the introducer also holds a full-access link, it already runs software as that machine's user, and none of these limits bind it. The interface warns before one machine is given both.
