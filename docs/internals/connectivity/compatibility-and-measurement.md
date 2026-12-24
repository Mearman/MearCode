# Compatibility and measurement

These pages promise that nothing changes for a stock release beyond a [short list](#what-is-always-on), and that slow links need less work. Both are claims to check by machine.

## Against stock upstream releases

The check uses a published upstream release, pinned by version and checksum, because that is what people run. The pin moves in a change of its own. A second run against upstream's newest build gives early warning and does not block.

| Direction                       | Exercised                                                                               |
| ------------------------------- | --------------------------------------------------------------------------------------- |
| Stock client to MearCode server | Pair, list, open a thread, send, answer, approve, stop                                  |
| MearCode client to stock server | The same, including after a dropped connection                                          |
| Links, each way                 | Link, read, launch, move a thread with full and with limited access, revoke, link again |

New links are made at addresses with TLS, because a MearCode machine makes none at one [that nothing verifies](routes-and-health.md#reachable-means-the-link-works). A link that already exists at a plain address on the same computer is exercised as well, and must work as it does between stock machines. Each direction runs once with every optional feature off and once with every one on. What a single feature adds to the wire is checked for that feature alone, on and off, by decoding with the pinned release, which costs little enough to do for each. The list of features comes from the product's own definitions, so a new one cannot be left out by forgetting it.

- **Off means unchanged:** compared with the same build without that feature, the same messages in the same order, no new listener, no new announcement, no new background work. What is not optional is [listed below](#what-is-always-on).
- **On means additive:** a stock peer sees nothing it cannot read, and no copied or relayed entry in its lists.
- What MearCode encodes is also decoded with the pinned release's own definitions, which finds a value a stock peer would reject without running a browser.
- Safety conditions are tested by what the stock server does with them. A test shows that the client never sends one there.

**A database is a separate question.** An upstream build opens one only if it knows every upstream migration in it, so an older release refuses a database that a newer build has opened, whichever product that was. What is checked is that the fork adds nothing to that history, with an upstream build that has the same newest migration.

A stock peer is one that says nothing about a feature. There is no separate mode for it.

## What is always on

Repairs have no switch. This is the one list of those that a stock machine or client, a linked machine, a guest or the owner of an existing setup can notice. A change that adds to it is added here first, and everything not named here works as it did.

| Always on                                                                             | What differs                                                                                                                                                                                                                                                                                                                             | What does not                                                                                 |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| [Link check](routes-and-health.md#reachable-means-the-link-works)                     | Opening the list sends one authenticated request to a linked machine at a verified address                                                                                                                                                                                                                                               | Links that exist, and every call they make, at any address they have                          |
| New links                                                                             | None is made at an address that nothing verifies                                                                                                                                                                                                                                                                                         | Linking again at an address that the link stores                                              |
| [Webhook addresses](discovery-and-introductions.md#secrets-the-party-could-have-read) | Withheld from what a link or a guest reads of a thread                                                                                                                                                                                                                                                                                   | The addresses themselves, and the task tools for callers that may run tasks                   |
| [What arrives and can run](ownership-and-replication.md#what-arrives-and-can-run)     | A thread that a machine moves here over a link below full access arrives whole, with its files. It starts nothing until a person here trusts them, from a MearCode client or the command line. Its message waits, and a note in the thread says why, which a stock client shows too. Until then the thread can be moved nowhere but back | A move over a link with full access, and starting a thread or sending a message over any link |
| A database copied without its keys                                                    | Automatic work waits until a person says which machine this is                                                                                                                                                                                                                                                                           | A database with its keys                                                                      |
| A changed key                                                                         | Once a pairing link or a person has pinned a machine's key, nothing is sent to one that shows another key until a person [accepts it](identity-and-channel.md#identity)                                                                                                                                                                  | Machines without a pinned key                                                                 |
| Moves between two MearCode machines                                                   | The thread [keeps its identity](ownership-and-replication.md#moving-a-thread), where both can prove who they are                                                                                                                                                                                                                         | Moves to and from a stock machine, except for the wait above                                  |
| Addresses                                                                             | A machine no longer reports those that no other device could use                                                                                                                                                                                                                                                                         | Addresses that a person typed                                                                 |
| Repeated sends                                                                        | A send over a link whose reply was lost is repeated once under the same key                                                                                                                                                                                                                                                              | What the other machine does with a key                                                        |
| Agent tools                                                                           | Default replies are smaller and come in pages                                                                                                                                                                                                                                                                                            | What a stock machine needs in order to read a reply                                           |
| Holds and restarts                                                                    | Queued messages, schedules and turns that used to stay stopped [go on](run-liveness.md)                                                                                                                                                                                                                                                  | A Stop, and what a person's new message releases                                              |
| What a MearCode client asks for                                                       | In another [order](load-priority.md), over several routes at once, and more saved ahead                                                                                                                                                                                                                                                  | Only requests that a stock server already answers                                             |
| Public description and results                                                        | Optional fields are added: the identity key, and what the machine supports                                                                                                                                                                                                                                                               | Every field and value that was there                                                          |

## Fixture

Measurements and failure tests use several real servers on one computer, each with its own temporary data, linked by a controllable network that adds delay, loss and limits, cuts links, and counts everything. The fixture refuses to start on a folder that is not temporary. It never uses a person's machines, accounts or data.

It can express: several environments, a machine sleeping or losing power, a network lost during a turn, a machine that answers slowly, many saved routes of which one works, a database restored from an earlier state, read-only use, a relay leaving, several relays at once, chains, attempted loops, and two machines that both continued a thread.

## Measures

Costs are counted as round trips, connections and bytes, not seconds, because seconds describe the test computer. Budgets are enforced where a number is stable enough to defend.

| Question                                                                             | Counted                                              |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| What does a phone need before several machines' lists show?                          | Connections, round trips, bytes                      |
| What does a desktop fetch on connecting to several machines over a slow, lossy link? | Each request in order, with bytes                    |
| When does the open thread show, and anything waiting for the person?                 | Round trips and bytes before each                    |
| What does an idle connection cost?                                                   | Bytes in a fixed period of simulated time            |
| What does the encrypted channel cost through each number of hops?                    | Handshake round trips and bytes, overhead per record |
| What does changing path cost?                                                        | Round trips, bytes sent again                        |
| What do copies cost?                                                                 | Bytes per replicated turn, size of a snapshot        |

The direct-connection measures come first, because the load order and the saving budget are chosen from them. Relay, channel and replication measures arrive with the code they measure. One client connection per relay is kept unless they show that separate connections already do as well.

Simulated devices show relative cost. Whether the cipher is fast enough on a low-end phone, and whether system permission prompts appear, needs a physical device. Where one is missing the result is recorded as not measured.
