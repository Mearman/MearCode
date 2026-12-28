# Agent tools

Agents and scripts meet the same slow links and moved threads as people, but cannot look at a screen to work out what happened. Results therefore state outcomes, and defaults are small because every byte is also paid for in the agent's context.

## Size

- To an agent in a thread on this machine, listing tools return a compact row and a page by default. Fields that are unset or have their usual value are left out. Every list can be paged, scheduled tasks included.
- **A list is never cut for a caller that might not see the cut.** A linked machine, the command line and an outside client may run a release that does not know the new page fields and would take one page for the whole list. Unless they name a page size they get what they get today: every field that is set, and the whole list wherever a stock result cannot say that more follows. Where it can, the page says so in the field that a stock release knows.
- An agent here that lists over a link gets a page if the other machine can page that list, and otherwise the whole list.
- A caller can name the fields it wants. Without that, the default is chosen for the most common next step.
- A reply that was cut says so and says how to get the rest.
- Reading a thread costs what the page costs, not what the thread's length costs. This includes reading one's own child.

## Naming a thread

- A `t3-thread://` link is accepted wherever a thread identifier is. It is turned into an identifier before any permission check, so checks see the real thread. A link never carries access: one that names another machine is handled as a request to that machine, under the caller's own link.
- **A moved thread is followed for reading**, and the reply says it was. A send to a moved thread returns where it went, and is not redirected silently, because the destination may have different access and a different working tree. A thread whose identity was kept when it changed owner needs neither: the request goes to the owner.

## Sending

- **Every send over a link can be repeated safely.** A caller may supply its own key. If it does not, one is made before the first attempt. A lost reply is retried once automatically under the same key. If the outcome is still unknown the result gives the key and says to repeat with it. Repeating a key with different text is refused. These checks are for calls that create something: a call that stops something is always sent, with what it names at the time. A key belongs to the sending thread, so it still works after the agent's session or the server was restarted, which is when an unknown outcome is most likely to be followed up. **The other machine knows a key only over the link it was sent over.** The key is therefore kept with its link before the first attempt. After the machines were linked again, or from a machine where the sending thread was moved or continued, a repeat is not sent, unless the first attempt was refused: the result says that the message may already be there, and to look before sending under a new key. A thread that a stock machine sent here is a new one and knows no earlier keys, so the text for an unknown outcome says to repeat in the same thread only. This holds for every tool that takes a key, starting threads and delegating included. A caller without a thread, such as an outside client, has its keys for as long as its sign-in, and its result says that.
- **The result says what happened and why:** started, steered into the running turn, or queued with its position and reason, including why an automatic choice queued instead of steering. That last reason is recorded when the choice is made, since it cannot be worked out afterwards.
- The description of `queue` says it waits for the whole turn to end.
- The sender is told if its message is cancelled or has waited unusually long, once each.
- Scripts have the same queue actions and the same choice of send mode as agents.

## Relations

- Tasks delegated by the same parent may message each other, within their own permission limits, and are told who their siblings are. A task on a linked machine is told only of those on that machine, without the text of their briefs, because whether it can reach any other depends on links this side cannot see. The list says that these need no `environmentId` and that its message should say so too: the only environment a task there is shown is its parent's, and an agent passes that one for a sibling, or with its answer to one, if nothing says otherwise. A provider's internal subagent is not a thread and cannot be addressed. The refusal says that and names the thread that can be.
- A sibling's message is marked with its sender and is never presented as the person's.

## Waiting and watching

- Waiting for background work that has finished returns that it finished. Work that was never known is a different result. A mixed request reports each item separately.
- A pull request watch can ignore remarks from bots, from named authors, or all remarks. Checks, reviews that request changes and merges still wake it. The setting is stored with the watch and shown with it. The default does not change, so an existing watch does not go silent.

Text that agents read is behaviour. Changes to it are checked with the repository's evals before they ship.
