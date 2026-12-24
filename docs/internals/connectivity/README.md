# Connectivity: slow, unstable and offline machines

How MearCode behaves when the link to a machine is slow, drops, or the machine is asleep or gone. These pages state behaviour, guarantees, failure cases, trust boundaries and compatibility, without saying how the code does it. [plan.md](plan.md) turns them into ordered changes and holds the implementation detail.

Terms are the [glossary's](../00_glossary.md). In addition: a **stock** machine or client is an unmodified release of upstream T3 Code; a **pin** is a machine's public identity key that a person approved; a **path** is the ordered list of machines a relayed connection passes through; the **owner** of a thread is the one machine that may run it; a **holder** is a machine the owner allowed to keep a copy.

## Goals

1. Anything a person does on their device is kept by that device until the machine has it, and takes effect at most once.
2. Reading never waits for a link when the device already has something to show, and what is shown says how old it is.
3. A person can tell what is wrong, where, and what to do about it.
4. A machine is reachable whenever any chain of approved links leads to it, with no account, hosted service or special machine required.
5. Losing a machine does not lose its threads, if the person chose somewhere to keep copies.
6. A machine or client running stock upstream T3 Code keeps working against MearCode exactly as it does without any of this.

Not goals: syncing unsent work between a person's devices, hiding from a relay that two machines are talking, consensus between machines, and automatic failover.

## Guarantees

| Id  | Guarantee                                                                                                                                     | Its limit                                                                                                                                                                                 |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G1  | An accepted action is stored on the device before the interface says it is sending.                                                           | If the device cannot store it, the text stays in the composer and the interface says so.                                                                                                  |
| G2  | A stored command takes effect at most once on a given thread history.                                                                         | A server restored from a backup has forgotten what it did. A MearCode client notices when it had seen something newer than the backup, and asks. With a stock server it cannot.           |
| G3  | An approval or answer applies only to the request that was shown. When this cannot be established it is not delivered and the person is told. | A stock server does not promise that a waiting request keeps its content, so there it is checked immediately before delivery.                                                             |
| G4  | A stored Stop never ends a run that began after it was pressed.                                                                               | With the run it names it also ends the thread's delegated tasks and background work, as a Stop does online.                                                                               |
| G5  | No text a person wrote is discarded without them seeing it.                                                                                   | Clearing the browser's or app's storage destroys what waits there.                                                                                                                        |
| G6  | A machine in the middle of a path can read nothing and change nothing.                                                                        | It sees who talks, when and how much, and can drop traffic.                                                                                                                               |
| G7  | Being discovered, announced or vouched for by an unapproved machine grants nothing.                                                           | A machine the person marked as an introducer can add machines up to the limit they set.                                                                                                   |
| G8  | Automatic work on a thread runs on one machine only, unless a person turned it on at a second while the first could not be reached.           | A turn already running, or one started by hand, can continue on both sides. A machine restored from a backup, or copied together with its keys, may not know that it is not the only one. |
| G9  | When a thread was continued elsewhere and also carried on where it was, both sides are kept.                                                  | Effects outside the thread, such as a push, cannot be undone, only listed.                                                                                                                |
| G10 | With an optional feature off, behaviour and traffic are the same as without it.                                                               | None.                                                                                                                                                                                     |

## Trust boundaries

- **The device** holds unsent text, answers and saved copies with the same protection as drafts. Anyone who can read the app's storage can read them. Secrets typed into a secret card are never stored for later.
- **The network** is hostile. A pairing code, session credential or thread content never crosses it in clear because of anything designed here.
- **A machine in the middle** is trusted to forward and for nothing else ([identity and channel](identity-and-channel.md)).
- **A linked machine** has the access level its link gives. Linking does not make it an introducer, a holder or a relay for others.
- **An introducer** is trusted, by a person's explicit choice on each receiving machine, to add machines up to a cap ([discovery and introductions](discovery-and-introductions.md)).
- **A holder** can read everything it was given. Access can be stopped; a copy cannot be recalled ([ownership and replication](ownership-and-replication.md)).
- **A full-access link** lets the other machine's agents run as this machine's user. No cap, fence or removal record binds software running as that user, and the interface says so wherever full access is offered.
- **T3 Connect** is an address book and a transport between machines: it never links two of them and never vouches for a machine's key. The account and its operator can admit an app to a machine that is signed in, as they can without any of this. The machine's setting that asks for approval of each new device is the control.

## Compatibility rules

Every change in these pages follows these. [Compatibility and measurement](compatibility-and-measurement.md) says how they are checked.

1. Wire changes are additive: optional fields and separate methods. A closed set of values, or the set of errors a stock peer can receive from an existing method, is never extended.
2. A server says what it supports. A client that sees no statement uses the behaviour stock upstream T3 Code has.
3. **A field that carries a safety condition is sent only to a server that says it honours it.** An older server ignores fields it does not know, so an unrecognised "only if run X" would become an unconditional command.
4. Copied or relayed data never appears in a method a stock client already uses, because that client would attribute it to the wrong machine.
5. A database a MearCode build has opened keeps upstream's schema history intact. The fork's own tables have their own history.
6. A managed policy that turns linked environments off turns off discovery, relaying, reports, introductions and copies too. There is no second policy switch that could be left half set.

## Mechanisms

Each mechanism is built once and used by every issue it serves.

| Mechanism                                                                                                                                | Serves                                             |
| ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| [Device outbox](outbox.md): what is stored, delivered, refused, cancelled                                                                | #44, #120, #55, #70, #132, #85, #89, #119          |
| [Identity and encrypted channel](identity-and-channel.md): who is answering, and privacy from the middle                                 | #131, #83, #85, #111, #115, #118, #110             |
| [Routes, health and relaying](routes-and-health.md): which way to go, what is wrong, answering under load, going through another machine | #50, #138, #94, #139, #71, #83, #85, #110          |
| [Load priority and low-data mode](load-priority.md): what is fetched first and what waits                                                | #121, #132, #55, #119, #50                         |
| [Thread ownership and replication](ownership-and-replication.md): one owner, copies, moving, continuing elsewhere                        | #84, #86, #87, #88, #89, #90, #91, #71             |
| [Run and queue liveness](run-liveness.md): stalls, holds, restarts                                                                       | #57, #51, #48                                      |
| [Agent tools](agent-tools.md): what agents and scripts see and may safely retry                                                          | #70, #48                                           |
| [Discovery and introductions](discovery-and-introductions.md): finding machines and approving once                                       | #111, #140, #110, #115, #118, #109                 |
| [Compatibility and measurement](compatibility-and-measurement.md): proof against stock upstream T3 Code, and work done per action        | #103, #82, and the acceptance of every other issue |

## What is on by default

A repair of something that already exists is on by default. A new way to reach, announce, copy or withhold is off.

| On                                                                                                                        | Off until a person turns it on                                         |
| ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Device outbox, run-bound Stop, saved copies with their age, load order, bounded saving of recent threads ahead of opening | Low-data mode                                                          |
| Route choice, usable addresses only, causes per route, authenticated link checks, bounded file reads                      | LAN discovery, Tailscale discovery, sharing link reports               |
| Queue reasons, stall detection, restart continuation                                                                      | Relaying, and separately writes through a relay                        |
| Publishing the identity key and carrying it in pairing links                                                              | Marking an introducer                                                  |
| Per-thread order and owner number, with no visible effect                                                                 | Copies of the list and copies of whole threads, chosen for each holder |

Publishing the key is on because pins must exist before the features that need them, and the public description of a machine already carries a stable identifier, so it discloses nothing new. Saving recent threads ahead of opening is on because it extends an existing background save rather than adding a feature. It is bounded by a budget, stops in low-data mode, and has its own switch.

## Decisions and reasons

The mechanism pages give the full reasoning. These are the ones a later change is most likely to reopen.

| Decision                                                                                                                   | Reason                                                                                                                                                          |
| -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The outbox never expires an entry, and servers never prune command receipts that a waiting entry could need.               | Expiry silently loses text, and pruning silently allows a second run. Receipts are small.                                                                       |
| Cancelling a message whose fate is unknown withdraws it on the server; it is never resent to find out.                     | Resending to learn the outcome could deliver the message being cancelled.                                                                                       |
| Lasting approvals ("always", "for this session") need a live link.                                                         | Their effect reaches past the request that was shown, so a delayed one could apply to work the person never saw.                                                |
| Stop without a run is never stored.                                                                                        | Delivered late, it would end work that began afterwards.                                                                                                        |
| No lease and no timeout transfers a thread.                                                                                | A sleeping laptop is not a lost one, and an expiry would decide that for the person.                                                                            |
| Continuing a thread whose machine is gone makes a new thread. Only a move that the owner takes part in keeps the identity. | No choice a person makes here can then leave two machines disputing one thread, and nothing has to be renumbered, converted or forked when the old one returns. |
| Automatic work arrives paused in a thread continued without the old owner.                                                 | The old owner cannot be stopped from here. Pausing the side that can be controlled is what makes G8 true.                                                       |
| A continued thread starts in the most restricted mode.                                                                     | What is in a copy was written by another machine, which may be compromised.                                                                                     |
| When no route works, the failure of each is shown.                                                                         | The first dead route's timeout otherwise hides why the reachable one refused.                                                                                   |
| A removed machine can be added back only by a person, at each machine that should accept it.                               | Otherwise a compromised introducer could undo removals.                                                                                                         |
| Where an introducer is marked, access runs out unless one confirms that nothing was removed.                               | A removal cannot be delivered to a machine that only the removed one talks to.                                                                                  |
| Being removed, introduced or relayed to needs an identity key. Stock machines are linked and removed by hand.              | Matching on a name or an environment identifier would let anyone claim to be, or be removed as, another machine.                                                |
| Holders receive copies only from the owner, and show them only to their own signed-in clients and threads.                 | Passing copies on would let a holder widen who can read them, and creates loops.                                                                                |
| Relaying is built first for machines the client has already paired.                                                        | Holding a target's key gives privacy, not permission. Permission for a machine never met comes from an introduction.                                            |
| The channel uses a published handshake on audited primitives, and its own code is described as unaudited.                  | No maintained, audited TypeScript implementation of the pattern was found. No released build can switch the channel on before an independent review.            |
| LAN discovery uses DNS-SD (Bonjour).                                                                                       | It needs no entitlement on iPhone, phones support it natively, and trust does not rest on the announcement.                                                     |
| Discovery opens a listener that offers only the public description and the encrypted channel.                              | Without a listener nothing found can be reached; a full one would accept sign-in in clear.                                                                      |
