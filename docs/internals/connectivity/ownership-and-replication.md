# Thread ownership and replication

A thread has one owner: the machine that may run it, and the only one that writes its history. Other machines may hold copies if the owner's person chose that. This page covers copies of the list, copies of whole threads, moving a thread, continuing one whose machine is gone, and what happens when that machine returns. It uses links between machines and does not need relaying.

**A thread's identity changes owner only while the old owner takes part.** When it cannot, the person continues in a new thread that starts from the copy. Two machines therefore never both run one thread because of a decision made here, and nothing has to be converted or renumbered when they meet.

## Order and ownership

- Every thread has its own event order, separate from the machine's overall order, so its history can be compared between machines.
- Every thread has an owner and an **ownership number**, raised by each move. A thread that has never moved is owned where it is.
- **A position** in a thread's history names the owner, the ownership number, the run of the server's log it was read from, the place in the thread and the place in the machine's overall order. The last is needed because a restored machine can be recognised only on that scale.
- A position answers one of three ways: it is known, the history has **gone back** before it, or it is **too old to say**. The last two are different. Only the first of them means that the machine was restored.

Adding order and ownership has no visible effect.

## Copies

There is one replication mechanism with two depths, chosen by the owner for each holder and off by default.

|            | List                                                                     | Full                                                                                                                                                                                                                              |
| ---------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Contains   | Projects, titles, states, newest message, last error, paths and branches | Everything in the thread: messages, tool calls, checkpoints, attachments, side chats, subagents, the history a fork builds on, scheduled task definitions, command receipts, and the provider's own session where it can be moved |
| For        | Showing lists without asking every machine                               | Reading and continuing when the owner is gone                                                                                                                                                                                     |
| Chosen per | Machine                                                                  | Machine, with projects or threads                                                                                                                                                                                                 |

- **The holder asks.** It uses its own link to the owner, so a link in that one direction is enough. A holder is chosen among the machines that have a link to the owner, and the choice belongs to that link: when the link ends, copying ends with it. Whatever one side has to tell the other (please delete this, this was continued here) travels on the holder's next call.
- **What travels** is a snapshot of the thread's records followed by changes in the owner's order, in the form of the wire contracts and never as database rows. Changes may be merged into the newest state of a record. The log is not a complete history, so a copy that falls too far behind starts from a new snapshot, as it does when the owner's data format has changed.
- **A copy is replaced only by a history that contains it.** The holder compares the messages and runs both should have. If the owner was restored from a backup and lost some, the holder keeps what it has as a separate copy, says so, and starts another for the owner's new history. The two are kept apart by history and not only by thread, because a restored owner gives its new runs the identities that the lost ones had. Otherwise the restore would destroy the only copy of the lost turns.
- **A holder may keep more than the owner.** Owners delete old tool output from idle threads. That is not a loss of history and does not remove it from a copy.
- **An unknown kind of record stops a copy.** The holder says it needs an update and does not skip it, because a copy with silent gaps is worse than an older one.
- **What a copy lacks is stated.** Content the owner itself no longer keeps is marked as absent. A thread copied in part is never presented as whole.
- **A person can open a full copy on every client** and read the conversation, its side chats and subagents, its changes and its attachments with the owner off. It looks like the thread and says that it is a copy and how old it is.
- **When it was last in step** is shown by the holder's own clock, and "cannot be checked" when the owner is unreachable. States such as "running" or "needs you" in a copy always carry that time.
- **Storage** has a limit and a reserve of free space, from the first copy on. When it is reached, no new threads are taken, and those skipped are listed. Copies are never removed silently to make room, because the person is counting on them.
- **A copy cannot act.** It is kept apart from the machine's own threads, so that no sweep, schedule, queue or recovery on the holder can find it. Scheduled tasks are stored as definitions, without webhook secrets, and gate scripts are never run from a copy.

### What a holder can read, and taking it back

**A holder can read everything it holds.** So can anyone, and any agent, running as that machine's user. A list copy shows titles, the newest message, errors and paths. A full copy includes file contents and anything a person or tool wrote into the thread. Encryption between machines does not change this. Forwarding for others does not require holding anything.

- **Holding is separate from access levels.** A machine can hold copies with a read-only link. Requiring full access would push people to hand out a shell in order to have a backup.
- **Holders do not pass copies on.** A copy comes from the thread's owner only. A holder shows it to its own signed-in clients and to agents in threads its own person started. A link of any access level, a thread that a link started, and a guest see no copy by listing, searching, reading or following a link. A full-access link's agents run as that machine's user and can read the files directly, as they can any other file there.
- **Stopping** takes effect at once: the owner answers no further request for a copy, and tells the holder to delete what it has when it next asks. The owner's list shows "asked to delete" until the holder confirms. **This is a request, not a recall.** A holder that is offline keeps its copy until it returns, and one that is compromised can keep it for ever. The interface says this when the copy is set up.
- **Clearing** on a holder removes a thread, everything from one owner, or all copies: records, attachments, checkpoints and provider sessions.
- **Deleting a thread** at its owner deletes its copies when the machines next meet. A thread that was continued from a copy is a thread of its own and stays.
- Removing a machine ends its link and so its copying. Copies this machine holds of the removed machine's threads stay until a person clears them, since a lost machine is when they are needed.

A stock client never sees copies in its ordinary lists, where they would appear as a second thread on the wrong machine.

## Moving a thread

A move keeps the thread's identity. The owner stops accepting work, waits for what is running, including tasks the thread delegated to a third machine, and the target catches up fully and acknowledges. The owner then records the new ownership. Until the acknowledgement the old owner still owns it. A lost reply is repeated and does not create two owners. Moving back is the same operation.

- **Everything that belongs to the thread moves:** its whole history, code that has not been pushed or committed, scheduled tasks, waiting messages and command receipts, so that a client's retry is recognised by the new owner.
- **Access is the receiving machine's decision.** The thread keeps no more than the access the sending machine has there, as moves already work, and lasting approvals do not travel. Gate scripts and setup steps that arrive with it are shown and need approval before the first run.
- **The old owner keeps a marker** in the form stock releases already understand, and its scheduled tasks for the thread are taken out. If a stock or older build opens that database later, it shows the thread as moved and starts nothing.
- **An accepted command is answered before ownership is checked.** A client that lost the reply hears "accepted" from the old owner, not "moved", so it does not send the message again.
- If either side does not support this, the existing move into a new thread is used.

The old owner gives the new one a statement it signed, saying which thread went where and under which number. It is what proves the move to the old owner itself if it later forgets ([restored machines](#restored-and-copied-machines)).

## Continuing when the owner is gone

"Continue here" appears on a full copy, on the machine that holds it, when the owner has not answered. It is always a person's decision and never follows from time passing. Before confirming, it says:

- when the copy was last in step, and what is known to be missing
- which files it will start from: the newest checkpoint held, else the pushed branch, else the person chooses. Changes made after that are only on the old machine.
- that the old machine may still be working, and what that means
- the permission mode the new thread starts in.

It makes **a new thread that continues from the copy**, with the whole history in view. Both say so: the new one names the thread it continues, and the copy names where it was continued. The change happens completely or not at all. A turn that was open in the copy is closed as interrupted. The provider's own session is used if the copy includes one this machine can use, otherwise the thread continues from its transcript.

- **What arrives in a copy was written by another machine and gets no trust from being there.** The new thread starts in the most restricted permission mode, whatever the copy records, until the person picks another in the same dialog. No lasting approval, gate script or setup step carries over without being shown and approved. Otherwise a compromised owner could prepare a thread that runs as this machine's user at the first message.
- **Everything automatic arrives paused:** scheduled tasks, queued follow-ups, continuations, limit resumes, pull request watches. It stays paused until the old machine has reported what it already did, or the person turns it on after being told that the old machine may be doing the same work.
- **Some things do not follow,** and are listed: a workflow step belongs to a run on the old machine, a webhook's address names it, and a task delegated to a third machine reports to the old one. The last is shown with a link to where it runs.
- **Links and waiting messages do not follow on their own.** They say where the thread was continued and offer to go there, since any holder can say it continued a thread. A message that may already have reached the old machine says so first.
- Two holders can both continue a thread. That gives two threads, each naming the original, and no dispute.

## When the old machine returns

**Nothing said elsewhere can stop a machine that cannot be told about it.** While it is cut off, the old machine goes on: a running turn continues, its schedules run, and a person can work there. Both can edit, push and open pull requests. Requiring an answer before it works would stop a server's schedule whenever a laptop slept.

The holder tells it when they next meet. The report waits for a person at the old machine, unless they chose beforehand to have reports from that holder applied at once. It is applied only for that owner's own threads, is shown, and can be undone in one step.

1. **The old machine stops starting automatic work** for the thread, and answers with what it has already done: messages it accepted, occurrences it handled, resumes it made.
2. **The two sides are compared** from the point where the copy ended, by the table below.
3. **Automatic work goes on in one thread only,** the one that the comparison says goes on, and without what was already done.

| Since that point                                        | Result                                                                                                             |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Only the new thread has turns, or neither has           | The old thread is marked as continued in the new one                                                               |
| Only the old thread has turns                           | The new thread is marked as continued in the old one, and automatic work goes back there                           |
| Both have turns                                         | They overlap. The new thread goes on, and the old one stays beside it as a fork from the last turn they share      |
| Settings that only one side changed, whichever row fits | Carried to the thread that goes on. Where both changed one, that thread's value stays, and the difference is shown |

Two sides that both ran turns always overlap, whatever files they touched, because a conversation is one line and turns are not interleaved by time. The old thread needs no conversion to be a fork: it already is a separate thread with its own checkpoints and attachments. If two holders continued it, each is compared with the old thread and a person chooses which one takes over the automatic work.

For work that overlaps, an agent can propose a merge. It works in a separate working tree with no permission to push or to change either thread, and lists the pushes and pull requests each side already made, saying what the list was built from. Nothing is applied until a person approves, and approval is bound to the exact state of both sides: if either has moved on, it is refused and proposed again.

## Restored and copied machines

A machine restored from a backup does not know what it forgot. If that includes a move, it believes it still owns the thread.

- **Before automatic work after a start, a wake or a lost link,** a server asks every machine it is linked with whether they hold a move it signed that it does not know about. The question has a time limit, and with no answer it goes on. Only its own signature counts, so a linked machine cannot stop work by inventing a move.
- If one does, it becomes a former owner. Turns it ran since the restore are kept as a separate thread with new identities, since the present owner may have used the same ones.
- **If the current owner is the one that was restored** and no longer has the thread, the former owner offers to take it back. That is a move made after the current owner has answered that it does not have it. If it cannot be asked, "Continue here" is the way.
- **A database copied without its keys** has a different identity from the one recorded in it. Automatic work waits until a person says whether this machine replaces the original or is a second one.
- **A machine copied with its keys cannot be told apart from the original,** and both run its work. Where link reports are on, two different reports with one number show it. This is a limit, as is a restored machine that reaches nobody who knows better.

## The provider's own session

A provider's native session holds more than the transcript. Each provider states whether its session can be moved to another machine and in which format. The orchestrator has no list of providers.

- What moves is only that session's files, checked on arrival. Sign-in details and settings never move.
- The session is taken when nothing is writing to it. A move takes it along. A thread continued from a copy starts from a copy of it, so the old thread's own is untouched.
- If the provider does not support it, versions differ, or import is refused, the thread continues from its transcript and says so.
- Full copies include it where supported. Otherwise it would help only moves and not a lost machine.
