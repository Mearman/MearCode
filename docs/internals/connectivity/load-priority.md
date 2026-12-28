# Load priority and low-data mode

A slow link is a small amount of work that can be done now. This page says what it is spent on.

## Order

When a client connects, and whenever work is waiting for the link:

1. The open thread, and any action the person has just taken.
2. The thread list of each machine, which names the requests that wait there.
3. Requests waiting for the person, on any machine: the question or approval itself, before its thread. They leave together with what the screen subscribes to.
4. Unread threads, then recently active ones, newest first.
5. Everything else, with settled and snoozed threads last.

- The open thread does not wait for lists, settings or anything else it does not need.
- Machines are independent. A list with several machines shows each as it arrives and marks one that has not answered. It never waits for the slowest. A view that needs every list goes on without a connected machine that stays silent, but does not take its silence as proof that something is nowhere: setup is not marked complete, for example.
- Work already sent is not cancelled for something more important, but nothing less important starts ahead of it.
- The order holds for each connection by itself. The open thread is asked for while the server's config is still on its way, and what that connection answers is shown only once the config proves which machine it is. A server that does not say on its public description that it pages threads is asked for a thread with no saved copy after its config, and its list does not wait for that.
- The first page of a thread is the server's usual one. A smaller one would save bytes but no round trip, and a second page would cost one.
- A person's action moves work up at once. Opening a thread puts it first.

## Opening a thread

A thread opens immediately with whatever the device has, and typing and sending work at once.

| The device has                         | Shown at once                                                  | Then                                                          |
| -------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------- |
| A saved copy                           | The copy, marked with the time it was last known to be current | Changes since then, without moving what is being read         |
| No copy, but the thread is in the list | Title, state and the newest message from the list              | The newest messages as they arrive, then older ones on demand |
| Neither                                | The title if known, and that nothing is saved on this device   | As above                                                      |

If the machine cannot be reached, the copy stays readable and says so.

The list carries one message for each thread: the newest one the person wrote or the agent finished, cut to its last few lines, because a thread opens at its end and the rest then loads above them. A reply still being written is left out, because it would change the list on every device with each piece of text. So is anything the loaded thread would not show as the person's or the agent's own words, such as a guest's message or an answer that sits in its question's card, since it would change hands or vanish as the thread loads. A client waits until it has looked for a saved copy, then shows this message under its own identity, so the loaded message takes its place, and offers no copying, quoting or reading aloud until then. A link or a quote that points at it waits for the loaded message. A reply's attachments are listed with it, so the row is as tall as the loaded one.

Once the message has been on screen long enough to be read, it keeps its place when the thread loads. If more follows it, such as tool calls, a reply being written or a card, that is below the edge of the screen and one press away. A short thread gets the blank space above it that this takes, and no more, until the reader goes to its end. A thread that loads before then opens at its end as usual.

A stock server lists no message, so against one only the title and state show.

## Saving threads ahead of opening

When the person turns it on, unread and recent threads on every machine are saved ahead, not only those seen to stop working. This includes threads already idle when the app starts, threads that finished while it was closed, running threads on machines the person has not opened, and those left over when many stop at once. Settled and snoozed ones come last.

- Fetching is a single bounded read. It is never a subscription, because a server treats a subscriber as someone watching and keeps the provider session loaded for them.
- A copy of a running thread is a point in time with its position. It is marked as such, and opening it continues from there.
- Fetching ahead has a byte budget for each link and gives way to everything above it. A spent budget holds up neither a thread that waits for the person nor one that just finished, which is saved without this as well. Both count, and once a page was fetched in vain, broken off or whole, it is asked for again only within the budget. Failed answers for the same state of a thread that take less than 16 KiB together, such as errors, still pass a spent budget.
- Copies have a size limit on the device. The least useful go first: old, read, settled. The open thread, threads waiting for the person and threads with unsent messages are not removed.
- It is off until a person turns it on, on each device. Off, the app saves only what it saved before and removes nothing.

## Answering before history

The question or approval, with its options, is fetched as soon as the signal arrives that a thread needs the person, without the thread being opened, and can be answered before any history arrives.

- A thread can have several requests waiting, so each is fetched by its own identity. The list itself does not carry them, because what a decision needs can be large and is as private as the thread.
- What is fetched is exactly what a person needs to decide, including the command text for an approval. If it is too large to send whole, the card says it is cut and loads the rest before an approval is allowed. Nobody approves a command they could not see.
- A secret card carries its prompt and nothing more.
- Request text is as private as the thread. It goes only to clients that may read the thread and is saved with the thread's copy, not in the list.

Against a stock server, which has no such read, the client fetches the newest page of the thread first. That page always includes pending approvals and questions. It holds a secret or link card only while the card is among the newest turns, so the client offers a retry when the page lacks the card the shell names.

## Low-data mode

A setting on each device: off, on, or automatic. It is off until chosen. "On" lasts until the person changes it, because they may know something about the link that cannot be measured. "Automatic" ends when the link improves.

| While it is active                                                                                                            | Until                                       |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Background sync and saving threads ahead stop. Only waiting questions and approvals are fetched ahead, without their threads. | The person opens the thread or asks to sync |
| Large tool output is not fetched                                                                                              | The person opens it, as always              |
| Images and other attachments show their name, kind and size                                                                   | The person opens one                        |
| Previews and streamed views do not start by themselves                                                                        | The person starts them                      |
| Update downloads wait, on desktop and mobile. An update required to connect at all is offered with its size                   | The person asks, or the mode ends           |

Actions a person takes are never delayed by it: messages, answers, approvals and stops go at once.

**Automatic** turns the mode on when the system reports a metered or restricted connection, or when the link has been measured as slow for a while, and off again only after a sustained improvement. Where the system does not report metering, the measurement decides alone, and the setting says so. When the mode ends, work that waited resumes in the order above and within the budget, not all at once.

Low-data mode changes what a client asks for. No server has to know about it, so it works against a stock release.
