# Thread ownership and replication

A thread has one owner: the machine that may run it, and the only one that writes its history. Other machines may hold copies if the owner's person chose that. This page covers copies of the list, copies of whole threads, moving a thread, continuing one whose machine is gone, and what happens when that machine returns. It uses links between machines and does not need relaying.

**A thread's identity changes owner only while the old owner takes part.** In every other case, including any that cannot be decided safely, the person continues in a new thread with identities of its own. Two machines therefore never both run one thread because of a decision made here, and nothing has to be converted when they meet. The one exception is a machine that was restored from a backup and gives away again what it no longer knows it gave away. That [ends when the machines meet](#restored-and-copied-machines).

## Order and ownership

- Every thread has its own event order, separate from the machine's overall order, so its history can be compared between machines.
- Every thread has an owner and an **ownership number**. A thread that has never moved is owned where it is.
- **A machine gives up a thread, or only its automatic work, with a signed statement.** It names the thread, the next ownership number, and the machine and thread that go on. Both keep the statement, and the thread takes all earlier ones with it. A number is used once, also when the target refused.
- **A run's identity is never issued twice,** also by a server restored from a backup. A run named in a copy, a move or a stored action is that run or none.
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
- **A copy belongs to the link it was taken over,** and not to an environment identifier, which is public and can be copied. Only a machine [verified](routes-and-health.md#reachable-means-the-link-works) over that same link can delete it, replace it or say that a thread was deleted. If the machine is linked again, the earlier copies are its own again once it has proved, inside a channel, the key that a person had confirmed for the earlier link. Until then, and for ever if it is another machine, they stay as a set of their own that only a person clears.
- **With nobody present, a holder asks only at a verified address.** If there is none, the copy ages and says why.
- **What travels** is a snapshot of the thread's records followed by changes in the owner's order, in the form of the wire contracts and never as database rows. Changes may be merged into the newest state of a record. The log is not a complete history, so a copy that falls too far behind starts from a new snapshot, as it does when the owner's data format has changed.
- **A copy is replaced only by a history that contains it.** The holder compares the messages and runs both should have, by identity and content. If the owner was restored from a backup and lost some, the holder keeps what it has as a separate copy, says so, and starts another for the owner's new history. Otherwise the restore would destroy the only copy of the lost turns.
- **A holder may keep more than the owner.** Owners delete old tool output from idle threads. That is not a loss of history and does not remove it from a copy.
- **An unknown kind of record stops a copy.** The holder says it needs an update and does not skip it, because a copy with silent gaps is worse than an older one.
- **What a copy lacks is stated.** Content the owner itself no longer keeps is marked as absent. A thread copied in part is never presented as whole.
- **A person can open a full copy on every client** and read the conversation, its side chats and subagents, its changes and its attachments with the owner off. It looks like the thread and says that it is a copy and how old it is.
- **When it was last in step** is shown by the holder's own clock, and "cannot be checked" when the owner is unreachable. States such as "running" or "needs you" in a copy always carry that time.
- **Storage** has a limit and a reserve of free space, from the first copy on. When it is reached, no new threads are taken, and those skipped are listed. Copies are never removed silently to make room, because the person is counting on them.
- **A copy cannot act.** It is kept apart from the machine's own threads, so that no sweep, schedule, queue or recovery on the holder can find it. Scheduled tasks are stored as definitions, without webhook secrets, gate scripts are never run from a copy, and a webhook address that stands in a thread's text is [withheld](discovery-and-introductions.md#secrets-the-party-could-have-read).

### What a holder can read, and taking it back

**A holder can read everything it holds.** So can anyone, and any agent, running as that machine's user. A list copy shows titles, the newest message, errors and paths. A full copy includes file contents and anything a person or tool wrote into the thread. Encryption between machines does not change this. Forwarding for others does not require holding anything.

- **Holding is separate from access levels.** A machine can hold copies with a read-only link. Requiring full access would push people to hand out a shell in order to have a backup.
- **Holders do not pass copies on.** A copy comes from the thread's owner only. A holder shows it to its own signed-in clients and to agents in threads its own person started. A link of any access level, a thread that a link started, and a guest see no copy by listing, searching, reading or following a link. A full-access link's agents run as that machine's user and can read the files directly, as they can any other file there.
- **Stopping** takes effect at once: the owner answers no further request for a copy, and tells the holder to delete what it has when it next asks. The owner's list shows "asked to delete" until the holder confirms. **This is a request, not a recall.** A holder that is offline keeps its copy until it returns, and one that is compromised can keep it for ever. The interface says this when the copy is set up.
- **Clearing** on a holder removes a thread, everything from one owner, or all copies: records, attachments, checkpoints and provider sessions.
- **Deleting a thread** at its owner deletes its copies when the machines next meet over the link they were taken over. A thread that was continued from a copy is a thread of its own and stays.
- Removing or unlinking a machine ends its link and so its copying. A holder that a removed app or machine had chosen [stops being one](discovery-and-introductions.md#what-the-party-caused). Copies this machine holds of that machine's threads stay until a person clears them, since a lost machine is when they are needed. A machine linked later under the same identifier cannot have them deleted.

A stock client never sees copies in its ordinary lists, where they would appear as a second thread on the wrong machine.

## Moving a thread

A move keeps the thread's identity. It starts at the owner, over the owner's own link to the target, and needs no link back. The owner stops accepting work, waits for what is running, including tasks the thread delegated to a third machine, and sends the thread. Until its last step the move can be cancelled. In the last step the owner sends its signed statement, and from then on starts nothing until it knows the answer. The target takes the thread over completely or not at all, and the statement with it. A lost reply is repeated and does not create two owners. Moving back is the same operation in the other direction.

- **Everything that belongs to the thread moves:** its whole history, code that has not been pushed or committed, scheduled tasks, waiting messages and command receipts, so that a client's retry is recognised by the new owner. A receipt then points to the new owner's order, because clients compare it with the machine they are connected to.
- **The history a fork builds on does not change owner.** The thread it was forked from stays where it is. Its turns up to the fork travel as history that belongs to the fork, stored apart from the machine's own threads, and only the fork reads them. They are never written to, or read from, a thread of the target that has the same identity: the first would lose later turns, the second would show a sender a thread it may not see.
- **The target checks what it is sent, and refuses the whole move otherwise:**
  - It does not own the thread itself.
  - Every record belongs to the thread or its children, or to the history it was forked from, up to the fork. No record of the thread or its children has an identity that the target already uses for something else.
  - If the target gave this thread up earlier, its own statement leads through the later ones to the sender, and what arrives contains the history the target has. A sender can therefore neither replace a thread it was not given nor remove turns.
- **Access is the receiving machine's decision.** The thread keeps no more than the access the sending machine has there, as moves already work, and lasting approvals do not travel. The receiving machine checks this itself and does not rely on the sender having lowered anything. It holds each scheduled task, and every thread that a task starts, to the same limit. [What arrives and can run](#what-arrives-and-can-run) needs a person's approval there, unless the sending machine has full access there and so already runs software as that user.
- **The old owner keeps a marker** in the form upstream already understands, and its scheduled tasks for the thread are taken out. An upstream build that can open that database, which needs the same schema history, shows the thread as moved and starts nothing.
- **An accepted command is answered before ownership is checked.** A client that lost the reply hears "accepted" from the old owner, not "moved", so it does not send the message again.
- If either side does not support this, or the target refuses or [cannot be verified](routes-and-health.md#reachable-means-the-link-works), the existing move into a new thread is offered. The refusal to pass on what [waits for approval](#what-arrives-and-can-run) covers that move too.

## Continuing when the owner is gone

"Continue here" appears on a full copy, on the machine that holds it, when the owner has not answered. It is also offered on a thread this machine gave up, when the new owner does not answer, no longer has it, or holds it only at a lower ownership number than the one it was given up with. It is always a person's decision and never follows from time passing. Before confirming, it says:

- when the copy was last in step, and what is known to be missing
- which files it will start from: the newest checkpoint held, else the pushed branch, else the person chooses. Changes made after that are only on the old machine.
- what in those files and in the scheduled tasks would run, and that none of it runs until the person approves it
- that the old machine may still be working, and what that means
- the permission mode the new thread starts in.

It makes **a new thread that holds the whole history under identities of its own** and names the thread it continues. The copy stays as it was, separate from the machine's own threads, and says where it was continued. The same thread can therefore be continued twice, from two copies or on a machine that once owned it, and what a new thread started from never changes underneath it. History that the thread was forked from becomes history of the new thread, [as in a move](#moving-a-thread), and not a thread beside it. The change happens completely or not at all. A turn that was open in the copy is closed as interrupted. The provider's own session is used if the copy includes one this machine can use, otherwise the thread continues from its transcript.

- **What arrives in a copy was written by another machine and gets no trust from being there.** The new thread starts in the most restricted permission mode, whatever the copy records, until the person picks another in the same dialog. No lasting approval carries over, and neither does any other [setting that widens what may run](#what-arrives-and-can-run).
- **Nothing automatic runs until a person switches it on.** Scheduled tasks arrive switched off. Messages that were waiting are listed for the person to send, and are not queued. Continuations, limit resumes and pull request watches do not arrive. Switching something on says that the old machine may be doing the same work, or that it has confirmed that it stopped. A task then starts at its next time and does not catch up. If it has a gate script, the person is shown its text and approves that as well.
- **Some things do not follow,** and are listed: a workflow step belongs to a run on the old machine, a webhook's address names it, and a task delegated to a third machine reports to the old one. The last is shown with a link to where it runs.
- **Links and waiting messages on a device do not follow on their own.** They say where the thread was continued and offer to go there, since any holder can say it continued a thread. A message that may already have reached the old machine says so first.
- Two holders can both continue a thread. That gives two threads, each naming the original, and no dispute.

### What arrives and can run

Files from another machine can hold more than code. A provider reads its own configuration from the folder it works in, and that can start commands and tool servers before anything is approved. Records can hold commands too. A scheduled task's gate script is text in the task and not a file, and the server runs it with the shell, outside every permission mode, in whichever folder the thread uses.

**What another machine wrote runs outside a permission mode, or widens one, only after a person at this machine approved it.** This holds for a thread continued from a copy, for every kind of move, the existing one into a new thread included, since the sender chooses which kind it asks for, and for work that is brought together when two sides meet. The one exception is a move over a link with full access here, because that machine already runs software as this user: its files and gate scripts need no approval, and modes are kept. Prompts, such as a waiting message or a task's text, are not in the table. They run within the mode, and the mode is limited.

| What arrives                           | For example                                                                                                                                                                                                              | What happens here                                                                                                                     |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| Files                                  | A provider's hooks, tool servers, environment and plugins, the project file with its scripts and layout commands, Git hooks kept in the working tree, and whatever this machine's own scripts would run from that folder | Nothing runs in the folder until a person trusts it: no provider, no gate, setup, settling, layout or project script, and no Git hook |
| A command in a record                  | A scheduled task's gate script                                                                                                                                                                                           | It does not run, in any folder, until a person approves that text                                                                     |
| A setting that widens what may run     | A permission or interaction mode, a model option that sets the agent's own mode, a tool server or skill switched on for the thread that is off here, a lasting approval                                                  | A mode is lowered to the limit. The others are left out, and a person can set them here                                               |
| A place or a name                      | The folder of a thread, task or checkpoint, the provider it uses, the path of a session, transcript or workflow script                                                                                                   | It has to be something this machine has or prepared for the thread, and is otherwise left out. A path from the sender is never opened |
| Settings of the project or the machine | Scripts that run by hand, on setup or on settling, how a provider is started, with its arguments and environment, tool server definitions, sign-in details, webhook secrets                                              | They do not travel, not even with full access. This machine's own are used                                                            |

**Something that is in none of these rows is refused,** so that a new kind of record cannot bring a command in before somebody has decided about it.

- **Trusting a folder** covers every file from the other machine that is in it at that moment, and none that comes later. The person sees what is known to run from it, which every provider adapter declares, but such a list can be incomplete. A person who does not want to trust it continues in a checkout of their own.
- **Files can come from what arrived long after the thread did, and the folder then waits again.** A checkpoint from early in the thread can hold a hook that its present files do not. This applies whenever the server writes such files: going back to a checkpoint that arrived or that was made while the folder waited, making a missing folder again, a branch or a new folder that starts from what arrived, a second move, or a merge of the other side's work. It applies to any folder they go into, a checkout of the person's own and the project's folder included, and to everything except files that a person here has already trusted. The folder waits from before the first file is written, whatever runs in it for the thread is ended first, and a message sent with the step waits with it. The folder goes on waiting when it is deleted and made again. What a person does with Git by hand is not covered, and neither is a command an agent runs within its mode.
- **Approving a script** covers exactly the text that was shown, and a changed text from another machine asks again. Trusting the folder does not approve it, and neither does choosing a checkout of one's own, switching the task on or saving the task with the text unchanged. A script that a person at this machine wrote needs no approval. Until it is approved the task shows that it waits, and neither the script nor the run it guards starts. A person can also remove the script and let the task run without it.
- **What waits goes nowhere else,** except back to the machine it came from. No kind of move takes on a thread with a folder or a script that waits, because the third machine would judge it by the access of the machine that passed it on and not by where it came from. A fork, a task copied from the waiting one, or another folder prepared here from the files, waits as well. A checkpoint or branch that arrived and was never trusted here stays marked with the machine it came from, and whatever is made here from it or from a waiting folder has the same mark. A move takes it along with that mark, so that it waits at the next machine whatever access the sender has there, and leaves it out where the other side does not know the mark. A copy may be held elsewhere, since what is continued from a copy always waits.

## When the old machine returns

**Nothing said elsewhere can stop a machine that cannot be told about it.** While it is cut off, the old machine goes on: a running turn continues, its schedules run, and a person can work there. Both can edit, push and open pull requests. Requiring an answer before it works would stop a server's schedule whenever a laptop slept.

The holder tells it when they next meet. The report waits for a person at the old machine, is accepted only from a holder of that thread, and changes nothing until it is confirmed. A turn that is running there ends first. Then the two sides are compared from the point where the new thread started, which it recorded. The copy may have been refreshed since.

| Since that point                              | Result                                                                                                                          |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Only the new thread has turns, or neither has | The old thread is marked as continued in the new one                                                                            |
| Only the old thread has turns                 | The new thread is marked as continued in the old one, which goes on as before                                                   |
| Both have turns                               | They overlap. Both stay, the old thread beside the new one as a fork from the last turn they share, with its automatic work off |

- In the first and last case the old machine gives up the automatic work with a signed statement that the holder keeps. It says which waiting messages it had already run, and the new thread shows that.
- **Nothing is switched on by this.** Automatic work in the new thread stays as a person left it there.
- **No setting is carried over.** Differences in permission mode, model, scripts and tasks are shown as text, and a person on the machine where a thread runs changes them there.
- **There is no undo, because nothing is lost.** Whoever wants to go on from a thread that is marked as continued elsewhere continues it as a new one. Where both stay, both can be worked in, and switching a schedule on in either says that the other may be running it too.
- A new thread that gained turns between its report and the confirmation is compared again before it is marked.
- If a second holder also continued the thread, its report changes nothing more. The answer names the first continuation, and the two threads stand beside each other.

Two sides that both ran turns always overlap, whatever files they touched, because a conversation is one line and turns are not interleaved by time.

For work that overlaps, an agent can propose a merge. It works in a separate working tree with no permission to push or to change either thread, and lists the pushes and pull requests each side already made, saying what the list was built from. That tree holds files from another machine, so [it waits for trust](#what-arrives-and-can-run) before the agent starts. Nothing is applied until a person approves, seeing what in the changes would run from the folder they go into, and approval is bound to the exact state of both sides: if either has moved on, it is refused and proposed again. That approval is also the trust for exactly those files in that folder.

## Restored and copied machines

A machine restored from a backup does not know what it forgot. If that includes giving a thread up, it believes the thread is still its own.

**The first rule: a machine that is shown its own statement, with a higher ownership number than it holds, stops that thread, and a person decides.** A turn that is running then finishes and is kept, and nothing starts after it. The machine shows where the thread went. The person opens it there, or continues in a new thread from what is here, which includes turns run since the restore. Nothing is taken back, merged or renumbered.

**The second rule covers a machine that, before anyone told it, gave the thread to another machine again.** Two statements by one machine about the same thread, with the same number and different places to go on, conflict. Whoever owns the thread through either of them stops it in the same way, and a person decides. The machine that signed both sees the conflict when a holder presents the one it forgot. It keeps both and gives each of the two machines the other's statement, and a machine that has moved the thread on since passes it to the next. A thread that was stopped cannot be moved, only continued as a new one, and a new thread has its own identity and is not stopped by either rule.

- **Before automatic work after a start, a wake or a lost link,** a server asks every machine it can call for its own statements. A machine that holds some, earlier ones that came with a thread included, also presents them on its own next call, because the link may go only that way. The question has a time limit, and with no answer work goes on.
- Only a signature by this machine, or by one that owned the thread before it, counts, so no other linked machine can stop work by inventing a move. A former owner can stop a thread it once had by signing twice. It gains nothing by that and nothing is lost: the person goes on in a new thread.
- The rule does not ask who owns the thread now. A thread that moved away and came back before the restore stops as well, and the machine that had it in between may hold the longer history. Continuing there or here is the person's choice, and the thread's old identity ends.
- **If the new owner is the one that was restored** and no longer has the thread, nothing starts at the former owner. It shows that the thread is not there and offers "Continue here".
- **A database copied without its keys** has a different identity from the one recorded in it. Automatic work waits until a person says whether this machine replaces the original or is a second one.
- **A machine copied with its keys cannot be told apart from the original,** and both run its work. Where link reports are on, two different reports with one number show it. This is a limit, as is a restored machine that no machine which knows better has reached yet. If that machine gave a thread away twice, both new owners run it until it has been in touch with both.

## The provider's own session

A provider's native session holds more than the transcript. Each provider states whether its session can be moved to another machine and in which format. The orchestrator has no list of providers.

- What moves is only that session's files, checked on arrival. Copies of the project's files that a provider keeps with its session, for going back, are left out. Sign-in details and settings never move. A mode, folder or tool server that the files name is not used, and a call or command that was unfinished in them does not run: the session goes on under this machine's settings and the thread's mode here.
- The session is taken when nothing is writing to it. A move takes it along. A thread continued from a copy starts from a copy of it, so the old thread's own is untouched, and what the copied session reports goes to the new thread.
- If the provider does not support it, versions differ, or import is refused, the thread continues from its transcript and says so.
- Full copies include it where supported. Otherwise it would help only moves and not a lost machine.
