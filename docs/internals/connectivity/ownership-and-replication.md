# Thread ownership and replication

A thread has one owner: the machine that may run it, and the only one that writes its history. Other machines may hold copies if the owner's person chose that. This page covers copies of the list, copies of whole threads, taking a thread over, and what happens when two machines both carried on. It uses links between machines and does not need relaying.

## Order and ownership

- Every thread has its own event order, separate from the machine's overall order, so its history can be compared between machines.
- Every thread has an **ownership number**, raised each time ownership changes, together with the owner's identity. **Two claims with the same number and different owners are a split.** They are never resolved by comparing names or clocks.
- A position in a thread's history names the owner, the ownership number, the history it belongs to and the place in it. A machine restored from a backup can reuse a place number, and must not be mistaken for having caught up.
- New work after a change of owner gets identities that include the ownership number. Without this, both sides of a split would give the same identity to different runs and checkpoints, and they could no longer be told apart.

Adding order and ownership has no visible effect, and threads that never change owner keep the identities they would have had.

## Copies

There is one replication mechanism with two depths, chosen by the owner for each holder and off by default.

|            | List                                                                     | Full                                                                                                                                                                                                                              |
| ---------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Contains   | Projects, titles, states, newest message, last error, paths and branches | Everything in the thread: messages, tool calls, checkpoints, attachments, side chats, subagents, the history a fork builds on, scheduled task definitions, command receipts, and the provider's own session where it can be moved |
| For        | Showing lists without asking every machine                               | Reading and continuing when the owner is gone                                                                                                                                                                                     |
| Chosen per | Machine                                                                  | Machine, with projects or threads                                                                                                                                                                                                 |

- **What travels** is a snapshot of the thread's records followed by changes in the owner's order, in the form of the wire contracts and never as database rows. Changes may be merged into the newest state of a record. The log is not a complete history, so a copy that falls too far behind starts from a new snapshot.
- **An unknown kind of record stops a copy.** The holder says it needs an update and does not skip it, because a copy with silent gaps is worse than an older one.
- **What a copy lacks is stated.** Content the owner itself no longer keeps is marked as absent. A thread copied in part is never presented as whole.
- **When it was last in step** is shown by the holder's own clock, and "cannot be checked" when the owner is unreachable. States such as "running" or "needs you" in a copy always carry that time.
- **Storage** has a limit and a reserve of free space. When it is reached, no new threads are taken, and those skipped are listed. Copies are never removed silently to make room, because the person is counting on them.
- **A copy cannot act.** It is kept apart from the machine's own threads, so that no sweep, schedule, queue or recovery on the holder can find it. Scheduled tasks are stored as definitions, without webhook secrets, and gate scripts are never run from a copy.

### What a holder can read, and taking it back

**A holder can read everything it holds.** So can anyone, and any agent, running as that machine's user. A list copy shows titles, the newest message, errors and paths. A full copy includes file contents and anything a person or tool wrote into the thread. Encryption between machines does not change this. Forwarding for others does not require holding anything.

- **Holding is separate from access levels.** A machine can hold copies without permission to run anything on the owner. Requiring full access would push people to hand out a shell in order to have a backup.
- **Holding is separate from continuing.** Permission to take over is given on its own, because it lets a holder claim the thread. Claims are signed with the machine's identity, and one from a holder without permission is shown and ignored.
- **Holders do not pass copies on.** A copy comes from the thread's owner only. A holder shows it to its own signed-in clients, and never to its links or guests. This keeps the owner's choice meaningful and avoids loops.
- **Stopping** takes effect at once: nothing further is sent, and the holder is asked to delete what it has. The owner's list shows "asked to delete" until the holder confirms. **This is a request, not a recall.** A holder that is offline keeps its copy until it returns, and one that is compromised can keep it for ever. The interface says this when the copy is set up.
- **Clearing** on a holder removes a thread, everything from one owner, or all copies: records, attachments, checkpoints and provider sessions.
- **Deleting a thread** at its owner deletes its copies when the machines next meet, except where a holder has continued it.
- Removing a machine ends its right to hold copies. Copies this machine holds of the removed machine's threads stay until a person clears them, since a lost machine is when they are needed.

A stock client never sees copies in its ordinary lists, where they would appear as a second thread on the wrong machine.

## Taking over

### With the owner present

A move keeps the thread's identity. The owner stops accepting work, the target catches up fully and acknowledges, and the owner records the new ownership. Until the acknowledgement the old owner still owns it. A lost reply is repeated and does not create two owners. Moving back is the same operation. Command receipts move too, so a client's retry is recognised by the new owner. If either side does not support this, the existing move into a new thread is used.

### With the owner gone

"Continue here" appears on a full copy, on a holder with permission to continue, when the owner has not answered. It is always a person's decision and never follows from time passing. Before confirming, it says:

- when the copy was last in step, and what is known to be missing
- which files it will start from: the newest checkpoint held, else the pushed branch, else the person chooses. Changes made after that are only on the old machine.
- that the old machine may still be working, and what that means.

The change either happens completely or not at all. A holder that knows of a later ownership refuses and points to it. An active turn from the old owner is closed in the copy, not continued as if it were live. The provider's own session is used if the copy includes one this machine can use, otherwise the thread continues from its transcript.

Some things do not follow: a workflow step belongs to a run on the old machine, and a webhook's address names it. Both are listed.

## An old owner that cannot be reached

**No ownership number can stop a machine that cannot be told about it.** What each side does instead:

**The new owner** starts what the person asks for. Everything automatic arrives paused: scheduled tasks, queued follow-ups, continuations, limit resumes, pull request watches, webhook deliveries. It stays paused until the old owner acknowledges the change or the person turns it on, after being told that the old machine may be doing the same work.

**The old owner**, for any thread that has holders permitted to continue it, asks every holder it can reach whether ownership has changed. It asks before automatic work after a start, a wake or a lost link. If one says yes, it stops and becomes a holder. If none answers, it goes on. Insisting on an answer would stop a server's schedule whenever a laptop slept.

So automatic work never runs on both unless a person chose that. **What remains possible:** a turn already running on the old machine continues, and a person can start work there by hand. Both can edit, push and open pull requests. This is the honest limit. It ends when the machines meet, and the result is reconciled.

Once the old owner learns of the change it starts nothing further. Output from a turn still running is kept to one side for reconciling. It is not added to a thread the machine no longer owns, and it is not thrown away.

## Carried on in two places

Nothing is lost by taking over: detecting a split and keeping both sides is part of the same step as "Continue here", not a later improvement.

| What the old owner has after the split   | Result                                                                                      |
| ---------------------------------------- | ------------------------------------------------------------------------------------------- |
| Nothing                                  | It becomes a holder                                                                         |
| Only settings the new side did not touch | They are applied                                                                            |
| Anything that overlaps                   | The old side becomes a fork from the last shared turn, with its checkpoints and attachments |

**Overlap** is judged narrowly. Two sides that both ran turns always overlap, whatever files they touched, because a conversation is one line and turns are not interleaved by time. The side a person explicitly chose keeps the thread's identity. If two machines both took over, a person chooses.

For work that overlaps, an agent can propose a merge. It works in a separate working tree with no permission to push or to change either thread, and lists the pushes and pull requests each side already made, saying what the list was built from. Nothing is applied until a person approves, and approval is bound to the exact state of both sides: if either has moved on, it is refused and proposed again.

## The provider's own session

A provider's native session holds more than the transcript. Each provider states whether its session can be moved to another machine and in which format. The orchestrator has no list of providers.

- What moves is only that session's files, checked on arrival. Sign-in details and settings never move.
- The session is taken when nothing is writing to it, and only one side continues it. After a split, the old side continues in a fork.
- If the provider does not support it, versions differ, or import is refused, the thread continues from its transcript and says so.
- Full copies include it where supported. Otherwise it would help only planned moves and not a lost machine.
