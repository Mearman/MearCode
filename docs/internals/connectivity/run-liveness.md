# Run and queue liveness

A run that is not progressing, a message that is not starting and a restart that lost work all look the same from outside: nothing happens. This page says how each is recognised, what is offered, and what continues without help.

## State of a run

The server records when each active run last showed progress and derives one state from it, which every surface and tool shows in the same words.

| State                   | Meaning                                                                                             | Offered                                               |
| ----------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Not started             | Accepted, but the provider has not begun within a bound that covers preparing and starting together | Retry, switch provider, stop                          |
| Working                 | Progress has been seen                                                                              | Stop                                                  |
| Quiet                   | No progress for a while. Says what was last seen, such as a command still running                   | Keep waiting, stop, continue in a fresh session, move |
| Waiting for a person    | A question or approval                                                                              | The request                                           |
| Limited by the provider | Usage limit, with the reset time if known                                                           | Resume then, switch provider                          |
| Failed                  | With a class: provider, connection, permission, limit, context too large, compaction failed         | Whatever fits the class                               |

- **Quiet is an observation and not a verdict.** A long build is quiet. Nothing is stopped, retried or moved automatically because of it, since a wrong guess destroys work.
- A context that is too large and a compaction that failed are their own classes, offering to compact, to continue in a fresh session, or to start a new thread.
- Moving is offered only where a move is possible, and switching provider only where another is set up.
- Retrying is offered only when the server knows the first attempt did not start, or after saying that it may have.

**A child's failure is not an answer.** A delegated task that ends because its provider failed reports a failure, with its class, reset time and whether a retry makes sense, separately from any text the child had written. The parent sees which is which.

## Why a queued message is waiting

Every queued message has a position, a sender and one reason, computed in one place and used by the part of the server that starts work. What is shown is therefore why it has not started, not a second opinion. Position counts everything ahead of it, including automatic notices, and says what those are. Examples of reasons: an active run, held after Stop, held after a failure, a provider limit, a workspace being prepared, a disabled provider, a thread that is moving.

A message still on the device is a different thing, and is shown as waiting on the device ([outbox](outbox.md)).

## Holds

| Hold after                  | Released by                                                                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Stop                        | The person, with one press. Stop means stop, so nothing queued before it runs on its own.                                             |
| A provider failure or limit | The next run in the thread that completes, or the limit resetting when automatic resuming is on. That is evidence the cause has gone. |
| A server restart            | The continuation completing. If there is nothing to continue, the thread's messages are held only when their delivery is in doubt.    |

**A new message from a person after a hold starts at once.** It is an explicit instruction and does not inherit the hold. Messages held earlier stay held, stay visible above it, and can be released or cancelled together. A held thread with nothing running always shows that it is held, why, and the way out.

Against a stock server the client shows the hold that server reports and offers its resume action, without claiming a reason it was not given.

**Scheduled tasks.** At most one occurrence of a task waits. A newer one replaces a waiting or held one, so an old occurrence cannot silently stop the schedule. A replaced occurrence is recorded as skipped, with the reason.

A sender, whether a person, an agent or a script, is told when its message is cancelled, and once when it has waited unusually long.

## After a restart

A server restart, an app update or a machine reboot should cost at most the step in progress.

- **Turns** cut by the restart continue by themselves, within a limit on repeated losses. This includes a turn whose provider died a moment before the server did: a stream that closed without an ending is a loss, not a failure of the task, and is continued in the same way.
- **An ended session** is treated the same. If the provider process exits while the server lives, the cut turn continues.
- **Delegated children** keep their task open for their parent and continue on their own. The parent does not brief them again.
- **A child waiting for an answer** keeps its question, and an answer given later still arrives.
- **A child waiting for an approval** stays waiting. The old approval request has expired and cannot be used. The continued child asks again if it still needs to, and the person decides on the new request.
- **Work inside a provider's own process**, such as its internal subagents and background shells, does not survive its process. It is recorded as lost and listed for the continued turn, with whatever the provider offers to pick it up. Calling it resumed would be false.
- **Not continued:** anything stopped by a person, in an archived, settled or snoozed thread, whose provider is gone, or that has been lost repeatedly. Each says why.

A prompt whose delivery to the provider is in doubt is not sent twice. It is held and shown.
