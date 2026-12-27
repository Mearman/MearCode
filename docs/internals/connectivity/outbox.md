# Device outbox

Everything a person sends, answers, approves, dismisses, stops, settles or snoozes goes through one durable outbox on their device. There is one because every client needs the same rules for order, retry, refusal and cancelling, and separate queues have drifted.

## What is stored

An entry is stored before the interface says it is sending. It holds the machine, the thread, a command identity, the action exactly as the person made it, what they were looking at, and whether delivery has been attempted. For a message it also holds the settings chosen at that moment (model, permission mode, interaction mode) and the bytes of its attachments, because both can change or disappear before delivery.

- **The content of an entry that has been attempted never changes.** Servers recognise a repeat by its identity and not by its content, so different content under the same identity would be reported as success and lost. Only how a message joins the thread is made definite [when it is repeated](#what-delivery-can-start).
- If the device cannot store the entry, including its attachments, the text stays in the composer and the interface says it was not saved. A browser session that keeps nothing after it closes is not presented as durable.
- Answers to secret cards are never stored. They need a live link, and the card says so.
- Guest sessions do not use the outbox. A shared browser should not keep a guest's text.
- Entries belong to one device. Another device of the same person does not see them.
- Text written for a machine outlives the machine's place in the list ([below](#when-a-machine-leaves-the-list)).
- An entry that an update cannot read is kept and reported, never dropped.
- **Every entry can be taken back while it waits,** whatever kind it is. The [rules for cancelling](#cancelling-and-editing) are the same for a message, an answer, an approval and a stop.

A thread's rows, including waiting ones, are drawn from the outbox and not from the open view, so they survive switching thread, reload and restart, and appear the same in every window.

### When a machine leaves the list

A machine can leave an app's list because a person takes it or its last route off, because an introducer removed it, or because an introduction was withdrawn. What was written for it is waiting entries, drafts in the composer and in cards, and unsent comments on issues, each with its attachments.

- **When a person does it,** the app asks first, names what is unsent and offers to copy or keep it.
- **When nobody is asked,** everything unsent is kept.
- What is kept moves into a list of unsent text that belongs to the app and to no machine. It says which machine and thread each was for, and stays until the person copies, sends or deletes it.
- **Nothing in that list is delivered by itself,** also when a machine with the same identifier is added again. The person sends it where they choose.

**Signing out of T3 Connect is not such a removal.** What is unsent for the machines that leave with the account is kept under that account, out of sight of any other. When the same account signs in again, drafts are back in their threads and entries are delivered once, as the mobile app does today for drafts and queued messages.

A session that ran out or was revoked does not take a machine off the list. Its entries and drafts wait for the person to pair again. Neither does a local backend that the desktop app stops finding, such as WSL while it restarts: it is a disconnected machine, its saved copy, drafts and entries stay, and the entries are delivered when it returns. It leaves the list only when a person turns it off or removes it.

## What delivery can start

A stored action arrives later than it was made, so what matters is whether its arrival can start or steer work. The kind says so, and a kind that does not say cannot be stored.

| Kind                                                      | What its delivery can do                                                                                                                       | Rules                                                                                                               |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Message, queued or not, and the first one of a new thread | Starts a run, or waits behind the one that is active. It never steers, restarts or stops one                                                   | Every rule for messages on this page                                                                                |
| Steer, restart                                            | Changes the run it names, and otherwise becomes a message                                                                                      | Every rule for messages on this page                                                                                |
| Answer to a question that no provider is waiting on       | Becomes a message: steers a run that is active, otherwise starts one                                                                           | Every rule for messages, except that it does not wait behind them                                                   |
| Answer, approval or denial that a provider is waiting on  | Lets the run that asked go on. The request ends with that run and with the provider's process, so a Stop or a restore leaves nothing to answer | [The request must be the one shown](#approvals-and-answers)                                                         |
| Dismiss                                                   | Closes a question. Messages that the server holds stay held                                                                                    | The same                                                                                                            |
| Stop                                                      | Ends work                                                                                                                                      | [Stop](#stop)                                                                                                       |
| Settle                                                    | Can run the script that the project has for settling                                                                                           | Only if nothing changed the thread since. A server's history that no longer holds what was shown counts as a change |
| Snooze                                                    | Nothing runs                                                                                                                                   | The same as settle                                                                                                  |

**Some questions are answered with a message.** The provider asked and went on, or a server restart ended the process that was waiting. Such a question outlives its run and a Stop. A restart can turn a question into this kind after the answer was written, so which kind it is counts at delivery and not when the person answered. A turn that waited for nothing but such a question [is not continued](run-liveness.md#after-a-restart): the answer goes on with the work. In the rest of this page such an answer is called an **answer sent as a message**.

**A message sent at once on a live link goes exactly as it does today,** with whatever says how it joins the thread, `/goal` and other commands included. The rest of this page about how a message joins, and what is compared before it, applies to an entry that **waited**: one that could not be sent at once on the session on which it was written, or whose reply was lost.

**For an entry that waited, the device says how it joins the thread, and the server never chooses.** On a live link a message can be sent so that the server decides on arrival whether to steer the active run, restart it or queue. Later, that would be decided against a run the person may never have seen. One written while the thread looked idle waits its turn if a run has started elsewhere in the meantime. The first message of a new thread is refused, with its text, if somebody else has used the thread by then. Compacting before a message is left out if a run has come since. A snooze holds the moment it ends, and is dropped with the reason if that has passed.

Anything else that starts or steers work, such as resuming a stopped run or a queue held on the server, making a queued message a steer, or going back to a checkpoint, is not stored and needs a live link.

## Delivery

- Messages for one thread go in the order written. A refused message pauses the ones after it, because they were usually written assuming it; the person can send the rest anyway.
- Control actions (stop, answer, approve, deny, dismiss) do not wait behind messages. An answer sent as a message does not either, but a Stop or a hold keeps it back as it does a message.
- A stored settle or snooze applies only if nothing changed the thread since, and is otherwise dropped with the reason. After a restore an attempted one is dropped too, since what was shown is no longer in the history. A thread that has asked a question in the meantime is not settled.
- A thread with a message or an answer waiting on the device cannot be settled or snoozed, just as neither is possible while a message is queued on the server. Writing either takes back a settle or snooze that is still waiting.
- Threads and machines are independent. One unreachable machine delays nothing else.
- An entry belongs to the machine as the device had it when it was written, and not to whatever uses its identifier. It stays the same machine when a person accepts a new key for it. Delivery needs a live session with that machine, whichever route it came by. An address that answers as a different machine receives nothing.
- History does not have to be loaded. Neither sending nor answering waits for a thread to sync.
- Two windows sharing storage coordinate, and an overlap is harmless because the identity is the same.
- On a route whose session may only read, such as a relayed one, entries wait and say what they are waiting for.

**Steering.** "Steer" and "restart" name the run that was on screen, and never whichever run is active on arrival. If the named run has finished, the message waits its turn as an ordinary one. If the server refuses because that run failed or was [cut by a restart](#a-turn-that-a-restart-cut), the refusal itself proves that the message had no effect, so it is sent once more, as an ordinary message with a new identity. If a person stopped that run, or the server does not know it, the message waits and the person is asked. An answer sent as a message steers only the run that was on screen when it was written. If another one is active by then, it waits its turn as an ordinary message. A stock server steers whichever run is active, so there the client holds the answer back until no other run is.

**A named run is that run or none.** A MearCode server never issues a run's identity twice, also after it was restored from a backup, so a late steer, restart or stop cannot reach a run the person never saw, and one whose run was lost is refused. A stock server can issue an identity again. There the client compares the run's first message and the time it was requested with what was shown, on the same session and immediately before delivery, and does not send if they differ.

**Permission and interaction mode.** These belong to the thread, so a stored message could change them long after they were chosen. An answer chooses none, but one sent as a message runs in the thread's mode. Every entry for a message or an answer therefore holds the mode that was shown and which change had set it, and a message also the mode that was chosen. If anyone has changed the mode since, also when it was changed back, the entry waits and the person is asked: send it under the thread's present mode, or cancel it. What this device's own earlier entries change does not count, so two messages that both choose the same new mode go one after the other without a question. A change made by hand on this device after the entry was written does count. **A stored entry never raises a mode that was lowered after it was written.** A MearCode server takes the mode and the message in one step, or neither. A stock server does not say which change set a mode, so a mode that was changed and changed back cannot be seen there. A message that waited for the link and would change the mode of a thread there therefore always asks first. A stock server also takes the mode first, so the client compares it immediately before with the one that was shown, or that this device's own earlier entry set, and if the message is then refused or withdrawn it says that the thread's mode changed and offers to set it back.

**A Stop or hold made elsewhere.** A message a person sends releases the queue that a Stop held, and an answer sent as a message starts a run beside it. A server cannot tell that either was written before the Stop. Every such entry therefore also holds what the thread looked like when it was written: its latest run and the state of that run, why the thread was held if it was, and which Stop was the last that anyone made. A Stop pressed on this device counts as seen by what is written or released after it. If the thread was stopped or held since, the message or the answer sent as one waits and the person is asked, also when the thread has gone on in the meantime. A MearCode server decides in one step which kind of answer it has and makes this check with the one for modes. On a stock server the client does both immediately before, from the latest run, whether it was stopped, and the hold as they are then. The run counts as well as the hold, because a Stop with nothing queued leaves no hold. A Stop after which the thread went on, or a Stop or restart in the moment between, can still be missed there.

### A turn that a restart cut

A server restart, or the end of a provider's process, cancels the run that was working, and [its continuation](run-liveness.md#after-a-restart) starts as a new run afterwards, later still if its start fails and is tried again. A stored action can arrive in between. Until the continuation has started, or the server has decided that there is none, the thread counts as working for every stored action:

- **A Stop** that names the cut run [is recorded](#stop), and the continuation does not start. One that has already started is a newer run.
- **A message, a steer, a restart and an answer sent as a message** wait behind the continuation and start if there is none. None of them takes its place, and none steers it, because it was not the run on screen. A cut is not a Stop, so nobody is asked because of it. If the restart also [held a queue](run-liveness.md#holds) that was not shown when the entry was written, the person is asked, as for any hold.
- **An answer or approval that a provider was waiting on** finds its request expired. The card says that the turn goes on and may ask again, and points to the new request once there is one.
- **A settle or snooze** is dropped with the reason, since the restart changed the thread.
- **A dismissal, and withdrawing an entry,** work as always.

A stock server does not say that a continuation is due. A run there that was cancelled without a recorded Stop was cut, and may go on. A stored message starts in place of the continuation there, as one sent by hand does.

## Delivered once

The server records the outcome of every command identity with the command's effects, and a repeat returns the first outcome.

**Receipts must outlive the outbox, and the outbox has no expiry, so receipts are kept as long as the thread's history.** Both products already do this for ordinary commands. It becomes a rule rather than an accident: a change that prunes receipts must first give clients a way to know which identities were forgotten, and clients must then ask instead of resending. A message can wait for weeks; its age is shown, and it is never dropped for being old.

Three cases sit outside that rule.

1. **A server restored from a backup** has forgotten commands made after it. The client takes a point in the server's history before it first attempts anything. From then on each attempted entry keeps the newest point that the device reached in every run of the server since. Syncing adds to these and never replaces one, because after the first sync with a restored server its newest point is one that server does hold. If the server no longer holds all of them, or the entry has none, nothing attempted that [can start or steer work](#what-delivery-can-start) is sent again by itself. For a message, the first one of a new thread included, and for an answer sent as a message, the person sees that the machine's history changed and chooses. A settle is dropped with the reason. The question of a restored history can be waiting again although its answer already ran, so being pending proves nothing here. A stop names a run whose identity is not used again, and an answer or approval that a provider waits on names a request that no restored server still has a provider for, so repeating either reaches what was shown or nothing. **This finds a restore only when the device had seen something newer than the backup.** If the command was the first thing after the backup and its reply was lost, nothing shows the difference and it runs again. A stock server cannot answer this reliably, so there an attempted message is sent again if the thread does not contain it, and an attempted answer if its question is still waiting. In the restored history it has indeed not run, but effects outside the thread may repeat.
2. **A refused identity stays refused.** Trying again after a refusal is a new action with a new identity, started by the person. There is one exception. A message whose named run failed or was cut before it could be steered ([above](#delivery)) is sent once more by itself, as an ordinary message. A failure of the server's own, rather than a decision about the command, must leave no refusal behind, so that the retry works.
3. **A different owner.** When a thread changes machine with its identity kept, its receipts travel with it. An entry attempted at the old owner with no known outcome is not sent to a new owner that lacks its receipt; the person is asked, because it may have run there. An entry never attempted follows the thread to its owner, if the device has [the machine that is meant](identity-and-channel.md#which-machine-is-meant). If another one uses that identifier, or the old owner names no key and the machine was introduced, the person is asked.

## Cancelling and editing

- **Never attempted:** both are immediate and local.
- **Attempted, outcome known:** the interface shows the message as sent. If the server still has it queued, it can be edited or cancelled there.
- **Attempted, outcome unknown:** the entry stops being sent and is marked as being withdrawn. On the next live session the server is asked to withdraw that identity. In one step the server either reports what already happened or records that the identity must never run, so a copy still in flight cannot arrive afterwards. An edit is a withdrawal followed by a new message, and only once withdrawal succeeded. The new text is stored before the withdrawal is asked for. If the original turns out to have run, the new text goes back to the composer with that reason.

Resending the original to learn its fate is not allowed, because it might be the delivery that was being cancelled. Against a stock server, which cannot withdraw, the client looks for the message in the thread. If it is there the message was sent. If not, the interface says it may have been sent and lets the person decide; it does not claim the cancel worked.

Asking for an outcome or withdrawing needs the same permission on the same thread as the command itself, and an identity alone reveals nothing. The server cannot tell what a command it has not seen will need. The client therefore names the permission if the command needs more than operating threads, as signing a provider out does, and without that permission it is refused before the identity is read. The answer is always about the command as the client described it. Without the permission, an identity that turns out to belong to a sign-out gets the answer of one that nobody has used, and a withdrawal does not stop the sign-out. The answer to that withdrawal is therefore one of its own, whatever the identity is: withdrawn, unless the command needs one of the permissions that it names. A client shows an entry as taken back only if the entry needs none of those.

## Approvals and answers

An entry names one request and holds what was displayed. Two checks protect G3, and both must pass. They say that the request is the right one, not that work may start: an answer sent as a message also passes [the checks of a message](#what-delivery-can-start).

- **At the server:** the request must still be pending. One that was answered, expired or cancelled refuses. Request identities are never reused.
- **At the client, before delivery:** the pending request is read again and compared with what was shown. If its content differs, the action is dropped.

A request's content is fixed once it is raised. A provider that changes its question raises a new request. The second check exists because a stock server does not promise that.

An action is never moved to another request, even one with the same text. If a run was restarted and asks again, the person is asked again.

"Allow always" and "allow for this session" are offered only while the link is live. If the link drops in the moment of sending, the same decision is retried for the same request, since the person made it against the current state.

## Stop

Stop is bound to the run on screen, whether pressed online or offline. One rule decides what it does when it arrives:

- **If the named run is still the thread's latest, the Stop is always recorded and the queue is held,** whatever state the run is in: working, ended, cut by a restart, back in the queue, or waiting for an answer. Whatever still runs for the thread ends, with its delegated tasks and background work, as with an ordinary Stop, and nothing continues the run.
- **If a newer run exists, or the server does not know the named one, the Stop is dropped.** Nothing is stopped or held. The person is told, and can stop the newer run.

The latest run is the last one that started. Messages waiting in the queue are not newer runs, and the continuation of a cut turn is one as soon as it has started.

**A stock server needs two commands for this.** Its command that stops a named run refuses one that is no longer working, and its command that records a Stop in any state names no run. The client therefore reads the latest run on the same session immediately before. It sends the first command if the named run is working, and the second if that run is the latest but not working. **The limit:** a run that starts between that read and the arrival of the second command is stopped too.

**A Stop never removes a message that a person wrote.** Only cancelling it does. A Stop that names no run, for leftover background work, is offered only on a live link.

**A Stop also holds what was written before it.** Messages of that thread still on the device when Stop is pressed, in any window, and answers sent as messages, stay there until the person releases them with one press or writes a new message, which is how a queue held on the server is released too. Those waiting on another device ask first ([above](#delivery)). Otherwise the Stop would arrive first and what is older would start work again behind it.

## When an action does not apply

A refused, dropped or withdrawn entry stays visible with its reason until the person dismisses it. Text goes back to the composer or stays copyable. The same goes for what a person has typed into a card whose request ends before they send it, and for a message that somebody else cancels in the queue. A MearCode server gives the reason as a value: already answered, expired, run ended, run cut by a restart, run stopped by a person, run not known, mode changed, thread stopped or held since, thread moved, not allowed. A stock server gives only text, and the client shows that text rather than guessing a reason.

If the thread moved under a new identity, or was [continued from a copy](ownership-and-replication.md#continuing-when-the-owner-is-gone), the entry says where and offers to send it there. It does not follow on its own, because the new thread's access is a separate grant. An entry whose outcome at the old machine is unknown says first that it may have run there.

## Existing outboxes

The mobile message outbox, the new-thread outbox on the other mobile client and the settle and snooze outbox become users of this one. Entries they hold when an app is updated are carried over, not dropped. An old entry that asks to steer or restart and names no run becomes an ordinary message. New threads started while disconnected use the same path on every client.
