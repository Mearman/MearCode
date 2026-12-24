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

A thread's rows, including waiting ones, are drawn from the outbox and not from the open view, so they survive switching thread, reload and restart, and appear the same in every window.

## Delivery

- Messages for one thread go in the order written. A refused message pauses the ones after it, because they were usually written assuming it; the person can send the rest anyway.
- Control actions (stop, answer, approve, deny, dismiss) do not wait behind messages.
- Threads and machines are independent. One unreachable machine delays nothing else.
- Delivery needs a live session with the right machine, whichever route it came by. An address that answers as a different machine receives nothing.
- History does not have to be loaded. Neither sending nor answering waits for a thread to sync.
- Two windows sharing storage coordinate, and an overlap is harmless because the identity is the same.
- On a route whose session may only read, such as a relayed one, entries wait and say what they are waiting for.

**Steering.** "Steer" and "restart" are aimed at the run that was on screen. If that run is no longer active on arrival the message is delivered as an ordinary one, so a late restart cannot interrupt a run the person never saw.

## Delivered once

The server records the outcome of every command identity with the command's effects, and a repeat returns the first outcome.

**Receipts must outlive the outbox, and the outbox has no expiry, so receipts are kept as long as the thread's history.** Both products already do this for ordinary commands. It becomes a rule rather than an accident: a change that prunes receipts must first give clients a way to know which identities were forgotten, and clients must then ask instead of resending. A message can wait for weeks; its age is shown, and it is never dropped for being old.

Three cases sit outside that rule.

1. **A server restored from a backup** has forgotten commands made after it. Each attempted entry remembers the point in the server's history it was made against. If the server no longer holds that point the entry is not resent: the person sees that the machine's history changed and chooses. A stock server cannot answer this reliably, so there an attempted message is sent again if the thread does not contain it. In the restored history it has indeed not run, but effects outside the thread may repeat.
2. **A refused identity stays refused.** Trying again after a refusal is a new action with a new identity, started by the person. A failure of the server's own, rather than a decision about the command, must leave no refusal behind, so that the retry works.
3. **A different owner.** When a thread changes machine with its identity kept, its receipts travel with it. An entry attempted at the old owner with no known outcome is not sent to a new owner that lacks its receipt; the person is asked, because it may have run there. An entry never attempted follows the thread to its owner.

## Cancelling and editing

- **Never attempted:** both are immediate and local.
- **Attempted, outcome known:** the interface shows the message as sent. If the server still has it queued, it can be edited or cancelled there.
- **Attempted, outcome unknown:** the entry stops being sent and is marked as being withdrawn. On the next live session the server is asked to withdraw that identity. In one step the server either reports what already happened or records that the identity must never run, so a copy still in flight cannot arrive afterwards. An edit is a withdrawal followed by a new message, and only once withdrawal succeeded.

Resending the original to learn its fate is not allowed, because it might be the delivery that was being cancelled. Against a stock server, which cannot withdraw, the client looks for the message in the thread. If it is there the message was sent. If not, the interface says it may have been sent and lets the person decide; it does not claim the cancel worked.

## Approvals and answers

An entry names one request and holds what was displayed. Two checks protect G3, and both must pass.

- **At the server:** the request must still be pending. One that was answered, expired or cancelled refuses. Request identities are never reused.
- **At the client, before delivery:** the pending request is read again and compared with what was shown. If its content differs, the action is dropped.

A request's content is fixed once it is raised. A provider that changes its question raises a new request. The second check exists because a stock server does not promise that.

An action is never moved to another request, even one with the same text. If a run was restarted and asks again, the person is asked again.

"Allow always" and "allow for this session" are offered only while the link is live. If the link drops in the moment of sending, the same decision is retried for the same request, since the person made it against the current state.

## Stop

Stop is bound to the run on screen, whether pressed online or offline.

| Situation on arrival  | Result                                                              |
| --------------------- | ------------------------------------------------------------------- |
| That run is active    | It stops, with the work it started.                                 |
| It has ended          | Nothing is stopped, and the person is told it had already finished. |
| A newer run is active | The newer run continues. The person is told and can stop that one.  |

A stored Stop is sent to a MearCode server as a thread stop that names the run it expects. A stock server would ignore that condition and stop whatever is running, so there the client uses the stock command that interrupts one named run. The difference, stated on the entry, is that tasks delegated by that run and background work from earlier runs may continue. A Stop that names no run, for leftover background work, is offered only on a live link.

Stopping a message that has not left the device cancels it.

## When an action does not apply

A refused, dropped or withdrawn entry stays visible with its reason until the person dismisses it. Text goes back to the composer or stays copyable. A MearCode server gives the reason as a value: already answered, expired, run ended, thread moved, not allowed. A stock server gives only text, and the client shows that text rather than guessing a reason.

If the thread moved under a new identity, the entry says where it went and offers to send it there. It does not follow on its own, because the new thread's access is a separate grant.

## Existing outboxes

The mobile message outbox, the new-thread outbox on the other mobile client and the settle and snooze outbox become users of this one. Entries they hold when an app is updated are carried over, not dropped. New threads started while disconnected use the same path on every client.
