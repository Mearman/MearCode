# Run and queue liveness

A run that is not progressing, a message that is not starting and a restart that lost work all look the same from outside: nothing happens. This page says how each is recognised, what is offered, and what continues without help.

## State of a run

The server records when each active run last showed progress and derives one state from it, which every surface and tool shows in the same words.

| State                   | Meaning                                                                                                                                                            | Offered                                               |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| Not started             | Accepted, but the provider has not begun within a bound that covers preparing and starting together, or an earlier step of its thread has not finished within it   | Retry, switch provider, stop                          |
| Waiting to start        | A delegated run held back until a usage limit ends or a launch slot is free, or any run while the server starts as many turns as it can. The bound starts after it | Keep waiting, switch provider, move, stop             |
| Working                 | Progress has been seen                                                                                                                                             | Stop                                                  |
| Quiet                   | No progress for a while. Says what was last seen, such as a command still running                                                                                  | Keep waiting, stop, continue in a fresh session, move |
| Waiting for a person    | A question or approval                                                                                                                                             | The request                                           |
| Limited by the provider | Usage limit, with the reset time if known                                                                                                                          | Resume then, switch provider                          |
| Failed                  | With a class: provider, connection, permission, limit, context too large, compaction failed                                                                        | Whatever fits the class                               |

- **Quiet is an observation and not a verdict.** A long build is quiet. Nothing is stopped, retried or moved automatically because of it, since a wrong guess destroys work. This is different from a provider adapter that knows its own request went unanswered: it may end the turn as a connection failure after its limit, as some already do.
- **Waiting is only what ends by itself.** A start behind an unfinished step of its own thread, such as a background task whose stop the provider has not confirmed, is not started and names that step, since nothing says that the step will end. The same goes for a start that the server took up and that failed: it is tried again, but it can fail every time. A call that only passes a setting on, such as a new title or model, has a time limit, as the setting is stored and the next turn must not wait for it.
- A context that is too large and a compaction that failed are their own classes, offering to compact, to continue in a fresh session, or to start a new thread.
- Moving is offered only where a move is possible, and switching provider only where another is set up.
- Retrying is offered only when the server knows the first attempt did not start, or after saying that it may have.

**A child's failure is not an answer.** A delegated task that ends because its provider failed reports a failure, with its class, reset time and whether a retry makes sense, separately from any text the child had written. The parent sees which is which.

## Why a queued message is waiting

Every queued message has a position, a sender and one reason, computed in one place and used by the part of the server that starts work. What is shown is therefore why it has not started, not a second opinion. Position counts everything ahead of it, including automatic notices, and says what those are. Examples of reasons: an active run, held after Stop, held after a failure, a provider limit, a workspace being prepared, a disabled provider, a turn that is about to continue after a restart, a thread that is moving, files that wait for trust.

A message still on the device is a different thing, and is shown as waiting on the device ([outbox](outbox.md)).

## Holds

The server holds a thread's queue after such things as a Stop, a provider failure, a worktree that could not be made, or a restart. **What is held, in which order, and what releases it stay as they are today.** What changes is that a hold can be seen and ended:

- **What a person queued waits for a person.** It was usually written assuming the work before it, and that work did not finish. It goes on, in order, when a person releases it with one press, sends a new message, or retries the worktree that was missing. A continued turn that completes, a turn that is not continued and a later run do not release it.
- **What agents and schedules sent** goes on once the thread's newest run completes, as nobody reviews it.
- **A restart** also puts back, first in the queue, a message that the provider had not accepted, and holds it with the rest. This is so whether the cut turn continues or not. Where continuing is on, a new thread's first message, after an orderly shutdown, and what agents, schedules and workflows had sent may be sent again by themselves, as today.
- **A compaction that the app sent by itself** holds nothing when it fails, loses its provider or is cut by a restart, as the conversation is as it was and nobody waits for the compaction. What was queued behind it goes on. A Stop still holds the queue, and at a provider limit it waits.
- **A provider limit** is a wait and not a hold. The queue goes on once the thread has been continued after the limit, by a person or by automatic resuming.

**A new message from a person releases the held queue,** as it does in stock releases, so a stock client sees no difference. A stored message that was [written before the hold](outbox.md#delivery) is not a new one, and an answer releases nothing. Before sending, the composer says how many held messages will run with it, and they can be cancelled together. A held thread with nothing running always shows that it is held, why, and the way out. Where something has to come first, such as retrying the worktree or continuing after a limit, that is the action offered. A hold from before causes were recorded says only that it is held.

Against a stock server the client shows the hold that server reports and offers its resume action, without claiming a reason it was not given.

**Scheduled tasks.** At most one timed occurrence of a task waits. A newer timed one replaces a waiting or held one, so an old occurrence cannot silently stop the schedule. It takes the place in the queue of the one it replaces, so a task whose wait is longer than its interval still gets its turn. One whose text a person edited while it waited is from then on a request of its own. A replaced occurrence is recorded as skipped, with the reason. A webhook delivery and "Run now" are requests of their own: each waits, replaces nothing and is not replaced. Only the key that a person set on the task for collecting webhook posts merges those, as today. Each then runs once, unless [its address stopped starting work](#webhook-posts-that-have-to-wait) in the meantime.

A sender, whether a person, an agent or a script, is told when its message is cancelled, and once when it has waited unusually long. When somebody else cancelled a person's message, the thread shows that with its text.

## Webhook posts that have to wait

These pages give several reasons why a webhook starts nothing for a time: its thread [is moving](ownership-and-replication.md#moving-a-thread), access here [lapsed for lack of news](discovery-and-introductions.md#on-other-machines), a removal [holds the task](discovery-and-introductions.md#what-the-party-caused), arrived files [wait for trust](ownership-and-replication.md#what-arrives-and-can-run), or a person [has to choose](ownership-and-replication.md#restored-and-copied-machines) whether the work is still this machine's. Any of these can last for days.

**The address goes on taking posts while they wait.** The machine checks each post as always, except for its age, stores it whole, answers that it was accepted, and shows it as held, with the reason and since when. A restart does not lose it. For none of these reasons does the machine answer that it is temporarily unavailable. T3 Connect takes that answer for a machine that is offline. If it holds webhooks for offline machines, it tells the sender that the post was accepted, and drops it after a day without telling anyone.

- **When the reason ends, each held post runs once,** in the order they came. One that was older than the age limit a person set on the task when it came, or is by then, does not run and stays in the list.
- **If the address stops starting work instead,** because it was replaced, or the thread now belongs to another machine, held posts do not run. They stay listed with their content until a person has dealt with them.
- **An address that starts nothing refuses as it does today, and first lists what came through T3 Connect.** That is any address that was replaced, switched off or deleted, by a person or by anything on these pages, one whose task no longer starts by webhook, and one whose thread moved away. T3 Connect may have told the sender already that the post was accepted, and then nobody would hear of the refusal. Neither the post's age nor this machine's clock shows whether it did: a post can come seconds after T3 Connect stored it. Within the limit below, the machine therefore keeps every such post whole, whatever its age, starts none of them, and says in the list that the sender may have been told that it arrived. A post past its task's age limit is treated in the same way at any address. A post that reached the machine directly is only refused, because its sender hears the answer. Where a managed policy blocks webhooks, nothing is looked up or kept, as today.
- **The number is limited, and the sender is refused beyond it.** Posts that wait and posts listed at addresses that start nothing have a limit each, so that someone who still knows an old address cannot take the room of those that wait. When a limit is reached, every further post is refused as one too many. T3 Connect passes that on to a sender that is still there, and keeps a post that it had stored and brings it again. A post that comes a second time under the same identity is therefore one it had stored, and is kept above the limit. The one case left is a post that is first refused in this way so late that T3 Connect's own limit of a day ends before it is brought again.

A machine that is really offline stores nothing, and T3 Connect's limits of a day and of size apply to what it stores as they do today.

## After a restart

A server restart, an app update or a machine reboot should cost at most the step in progress.

- **Turns** cut by the restart continue by themselves, within a limit on repeated losses. This includes a turn whose provider died a moment before the server did: a stream that closed without an ending is a loss, not a failure of the task, and is continued in the same way.
- **An ended session** is treated the same. If the provider process exits while the server lives, the cut turn continues.
- **The cut turn comes first.** From the cut until its continuation has started, or has been decided against, nothing stored on a device or waiting in the queue starts in the thread, the thread cannot be settled, and a Stop ends the turn ([what a stored action does then](outbox.md#a-turn-that-a-restart-cut)). A message sent on a live link takes the turn's place, as today.
- **A message that the provider had not accepted yet** goes back into the queue, held, with its text. A Stop that names it leaves it there.
- **Delegated children** keep their task open for their parent and continue on their own. The parent does not brief them again.
- **A turn waiting for a person** is not lost, in a child or in any other thread. Where the request can be kept, as a question usually can, it stays open and the turn does not continue without the answer, since it could only ask again. A late answer still arrives, as a message and [under the rules for one](outbox.md#what-delivery-can-start), and the run that it starts goes on with the work. Where the request cannot be kept, as with an approval that lived in the provider's process, the request has expired and cannot be used. The continued turn asks again if it still needs to, and the person decides on the new request. A decision stored on a device for the expired one is dropped, with a pointer to the new one as soon as there is one. A request for a secret is treated in the same way. A turn that waited on both kinds continues, and an answer to the question that was kept waits behind it.
- **Work inside a provider's own process**, such as its internal subagents and background shells, does not survive its process. It is recorded as lost and listed for the continued turn, with whatever the provider offers to pick it up. Calling it resumed would be false.
- **Not continued:** a turn that waited only for the answer to a question that was kept, anything stopped by a person, also when the Stop arrives after the cut, in an archived, settled or snoozed thread, whose provider is gone, or that has been lost repeatedly, and anything at all where the person has turned continuation off. Each says why.

A prompt whose delivery to the provider is in doubt is not sent twice. It is held and shown.
