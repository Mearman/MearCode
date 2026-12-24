# Device outbox

Everything a person sends, answers, approves, dismisses, stops, settles or snoozes goes through one durable outbox on their device. There is one because every client needs the same rules for order, retry, refusal and cancelling, and separate queues have drifted.

## What is stored

An entry is stored before the interface says it is sending. It holds the machine, the thread, a command identity, the action exactly as the person made it, what they were looking at, and whether delivery has been attempted. For a message it also holds the settings chosen at that moment (model, permission mode, interaction mode) and the bytes of its attachments, because both can change or disappear before delivery.

- **An entry that has been attempted never changes.** Servers recognise a repeat by its identity and not by its content, so different content under the same identity would be reported as success and lost.
- If the device cannot store the entry, including its attachments, the text stays in the composer and the interface says it was not saved. A browser session that keeps nothing after it closes is not presented as durable.
- Answers to secret cards are never stored. They need a live link, and the card says so.
- Guest sessions do not use the outbox. A shared browser should not keep a guest's text.
- Entries belong to one device. Another device of the same person does not see them.
- Removing a machine, or signing out, while entries wait for it asks first and offers the text back.
- **Every entry can be taken back while it waits,** whatever kind it is. The [rules for cancelling](#cancelling-and-editing) are the same for a message, an answer, an approval and a stop.

A thread's rows, including waiting ones, are drawn from the outbox and not from the open view, so they survive switching thread, reload and restart, and appear the same in every window.

## Delivery

- Messages for one thread go in the order written. A refused message pauses the ones after it, because they were usually written assuming it; the person can send the rest anyway.
- Control actions (stop, answer, approve, deny, dismiss) do not wait behind messages.
- A stored settle or snooze applies only if nothing changed the thread since, and is otherwise dropped with the reason. A thread that has asked a question in the meantime is not settled.
- A thread with a message waiting on the device cannot be settled or snoozed, just as neither is possible while a message is queued on the server. Writing a message takes back a settle or snooze that is still waiting.
- Threads and machines are independent. One unreachable machine delays nothing else.
- Delivery needs a live session with the right machine, whichever route it came by. An address that answers as a different machine receives nothing.
- History does not have to be loaded. Neither sending nor answering waits for a thread to sync.
- Two windows sharing storage coordinate, and an overlap is harmless because the identity is the same.
- On a route whose session may only read, such as a relayed one, entries wait and say what they are waiting for.

**Steering.** "Steer" and "restart" name the run that was on screen, and never whichever run is active on arrival. If the named run has finished, the message waits its turn as an ordinary one. If the server refuses because that run failed, the refusal itself proves that the message had no effect, so it is sent once more, as an ordinary message with a new identity. If a person stopped that run, or the server does not know it, the message waits and the person is asked.

**A named run is that run or none.** A MearCode server never issues a run's identity twice, also after it was restored from a backup, so a late steer, restart or stop cannot reach a run the person never saw, and one whose run was lost is refused. A stock server can issue an identity again. There the client compares the run's first message and the time it was requested with what was shown, on the same session and immediately before delivery, and does not send if they differ.

**Permission and interaction mode.** These belong to the thread, so a stored message could change them long after they were chosen. The entry holds the mode that was shown and the mode that was chosen. If the thread's mode has since become a third one, or was changed back, the message waits and the person is asked: send it under the thread's present mode, or cancel it. **A stored entry never raises a mode that was lowered after it was written.** A MearCode server takes the mode and the message in one step, or neither. A stock server takes the mode first, so the client checks immediately before, and if the message is then refused or withdrawn it says that the thread's mode changed and offers to set it back.

**A Stop or hold made elsewhere.** A message a person sends releases the queue that a Stop held, and a server cannot tell that the text was written before the Stop. The entry therefore also holds what the thread looked like when it was written: its latest run and whether it was held. A Stop pressed on this device counts as seen by a message written or released after it. If the thread was stopped or held since, the message waits and the person is asked. The check is made in the same step as the modes, and on a stock server by the client immediately before.

## Delivered once

The server records the outcome of every command identity with the command's effects, and a repeat returns the first outcome.

**Receipts must outlive the outbox, and the outbox has no expiry, so receipts are kept as long as the thread's history.** Both products already do this for ordinary commands. It becomes a rule rather than an accident: a change that prunes receipts must first give clients a way to know which identities were forgotten, and clients must then ask instead of resending. A message can wait for weeks; its age is shown, and it is never dropped for being old.

Three cases sit outside that rule.

1. **A server restored from a backup** has forgotten commands made after it. The client remembers the newest point in the server's history that it ever saw, and takes one before it first attempts anything. If the server no longer holds that point, or the client has none, an attempted message is not resent: the person sees that the machine's history changed and chooses. The question is needed only for messages, the first one of a new thread included. A stop, an answer or an approval names a run or request whose identity is not used again, so repeating it reaches what was shown or nothing. **This finds a restore only when the device had seen something newer than the backup.** If the command was the first thing after the backup and its reply was lost, nothing shows the difference and it runs again. A stock server cannot answer this reliably, so there an attempted message is sent again if the thread does not contain it. In the restored history it has indeed not run, but effects outside the thread may repeat.
2. **A refused identity stays refused.** Trying again after a refusal is a new action with a new identity, started by the person. The one exception is a message whose named run failed before it could be steered ([above](#delivery)): it is sent once more by itself, as an ordinary message. A failure of the server's own, rather than a decision about the command, must leave no refusal behind, so that the retry works.
3. **A different owner.** When a thread changes machine with its identity kept, its receipts travel with it. An entry attempted at the old owner with no known outcome is not sent to a new owner that lacks its receipt; the person is asked, because it may have run there. An entry never attempted follows the thread to its owner.

## Cancelling and editing

- **Never attempted:** both are immediate and local.
- **Attempted, outcome known:** the interface shows the message as sent. If the server still has it queued, it can be edited or cancelled there.
- **Attempted, outcome unknown:** the entry stops being sent and is marked as being withdrawn. On the next live session the server is asked to withdraw that identity. In one step the server either reports what already happened or records that the identity must never run, so a copy still in flight cannot arrive afterwards. An edit is a withdrawal followed by a new message, and only once withdrawal succeeded.

Resending the original to learn its fate is not allowed, because it might be the delivery that was being cancelled. Against a stock server, which cannot withdraw, the client looks for the message in the thread. If it is there the message was sent. If not, the interface says it may have been sent and lets the person decide; it does not claim the cancel worked.

Asking for an outcome or withdrawing needs the same permission on the same thread as the command itself, and an identity alone reveals nothing.

## Approvals and answers

An entry names one request and holds what was displayed. Two checks protect G3, and both must pass.

- **At the server:** the request must still be pending. One that was answered, expired or cancelled refuses. Request identities are never reused.
- **At the client, before delivery:** the pending request is read again and compared with what was shown. If its content differs, the action is dropped.

A request's content is fixed once it is raised. A provider that changes its question raises a new request. The second check exists because a stock server does not promise that.

An action is never moved to another request, even one with the same text. If a run was restarted and asks again, the person is asked again.

"Allow always" and "allow for this session" are offered only while the link is live. If the link drops in the moment of sending, the same decision is retried for the same request, since the person made it against the current state.

## Stop

Stop is bound to the run on screen, whether pressed online or offline.

| Situation on arrival                                          | Result                                                                                                           |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| That run is active                                            | It stops, with the thread's delegated tasks and background work, earlier ones included, as an ordinary Stop does |
| It has ended, is the latest, and left work running            | That work is stopped                                                                                             |
| It has ended and nothing it left is running                   | Nothing is stopped, and the person is told it had already finished                                               |
| A newer run is active                                         | The newer run continues. The person is told and can stop that one                                                |
| The server does not know that run, as after a restored backup | Nothing is stopped, and the person is told that the machine's history changed                                    |

Stock servers already have a command that does this for a named run, so the same one is used everywhere. A Stop that names no run, for leftover background work, is offered only on a live link.

**A Stop also holds what was written before it.** Messages of that thread still on the device when Stop is pressed, in any window, stay there until the person releases them with one press or writes a new message, which is how a queue held on the server is released too. Messages waiting on another device ask first ([above](#delivery)). Otherwise the Stop would arrive first and the older messages would start work again behind it.

## When an action does not apply

A refused, dropped or withdrawn entry stays visible with its reason until the person dismisses it. Text goes back to the composer or stays copyable. A MearCode server gives the reason as a value: already answered, expired, run ended, run stopped by a person, run not known, mode changed, thread stopped or held since, thread moved, not allowed. A stock server gives only text, and the client shows that text rather than guessing a reason.

If the thread moved under a new identity, or was [continued from a copy](ownership-and-replication.md#continuing-when-the-owner-is-gone), the entry says where and offers to send it there. It does not follow on its own, because the new thread's access is a separate grant. An entry whose outcome at the old machine is unknown says first that it may have run there.

## Existing outboxes

The mobile message outbox, the new-thread outbox on the other mobile client and the settle and snooze outbox become users of this one. Entries they hold when an app is updated are carried over, not dropped. New threads started while disconnected use the same path on every client.
