# Requests and items: what was asked, decided and delivered

How people, threads and delegated tasks ask each other for things in a structured way, and how the separate things said in prose are recorded, related and followed. This page is the target: it states behaviour, guarantees, limits and trust boundaries. What is built, and in which order, is recorded in [Mearman/MearCode#608](https://github.com/Mearman/MearCode/issues/608) and its sub-issues.

Design check: **premises**: nothing is assumed of the reader's setup, agents need no instruction file, and a provider without a question tool still takes part. **Durable form**: records the server validates and stamps, not a prose convention, built on the requests, output schemas, declared outputs and citations that exist. **Trust boundary**: the server stamps who wrote and who answered from the authenticated caller, text from an agent, a link or a model never counts as the person's, and [the limit](#who-answered) is stated. **Placement**: in MearCode, because it alone sees every provider, thread and linked machine; [the alternatives](#why-not) are below. **Evidence**: the claims about existing behaviour were read in the source linked here, and the protocol claims in the specifications linked under [prior art](#prior-art).

## The problem

An agent can put a typed question to the person and read a typed answer. The other directions are weaker:

| Direction                      | What exists                                                                                                                                                                          | What is missing                                                                                                                  |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Agent to person                | Every provider's question tool becomes one [runtime request](../../packages/contracts/src/orchestrationV2.ts), shown on every client. Another thread can show the original question. | A question that does not hold the turn exists only where the provider has one.                                                   |
| Person to agent                | Free text, and citations of a passage.                                                                                                                                               | Several questions in one message have no identity, so nobody can see which were answered.                                        |
| Thread to thread               | `t3_thread_send` with `outputSchema`, answered with `t3_submit_output` and validated.                                                                                                | One result for each run. No separate questions, no way to decline, and the asker has to wait or look.                            |
| Delegated task to its parent   | The parent is woken with a message that tells it to read and answer the request.                                                                                                     | It is the same request, but only in this direction.                                                                              |
| Anything to anything, in prose | Messages, and [declared outputs](../../packages/contracts/src/agentOutput.ts) with a read state.                                                                                     | A message that carries several separate things is one blob, and what answers, replaces or depends on what is found by rereading. |

So two things are missing: a **request** that works the same in every direction, and an **item** that gives each separate thing in prose an identity and relations. A request is an item that expects something back.

## Items

An item is one separate thing that one party said and another may have to answer, do, obey or build on. A message can hold none or many. It is not a [turn item](01_architecture.md), which is a step of a turn.

**What kind of thing it is and what it expects back are separate.** "Use the staging database" expects nothing but to be followed. "Tell me when it is done" expects a result without being a question.

| Kind        | What it is                                                    |
| ----------- | ------------------------------------------------------------- |
| Question    | Asks for an answer                                            |
| Instruction | Asks for something to be done                                 |
| Constraint  | Limits how later work may be done, until it is superseded     |
| Information | States something to be taken into account                     |
| Proposal    | Puts forward a choice that is not made yet                    |
| Decision    | Settles a choice, with the options it was made from           |
| Answer      | Responds to another item                                      |
| Commitment  | Promises something later                                      |
| Result      | Reports what came of work                                     |
| Artefact    | Names a thing that was made: a file, commit, page or document |

The list is open. A client or server that meets a kind it does not know keeps the item, shows its text and passes it on unchanged. Kinds carry the name of the system that defines them, as in `mearcode:question`, so that another system's kind is never taken for ours.

An item **expects** nothing, an acknowledgement, an answer or a result. Only one that expects something has a state: open, settled, declined, withdrawn or expired.

- **Settled** needs the item that settled it. Nothing is closed by a bare status change.
- **Declined** comes from the recipient and may carry a reason. **Withdrawn** comes from the sender.
- **Expired** happens only when the sender set a limit or the recipient is gone for good. A question to the person never expires by age.
- **Acknowledged** is recorded beside the state and does not close anything.

### Where an item comes from

| Origin   | Made by                                                                                                                   | What it may do                                                                                                  |
| -------- | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Derived  | The server, from something already typed: a runtime request, a declared output, a submitted output, a workflow's question | Everything its source may do. The source stays the record and the item points at it, so there is no second copy |
| Declared | The author: an agent through its tool, a person by marking a passage                                                      | Open, settle, decline, withdraw and supersede                                                                   |
| Inferred | Somebody other than the author, reading the prose: the agent that received it, or a model pass                            | Be open, be answered and be followed, always marked as inferred and by whom. It acts on nothing                 |

**An inferred item is a reading and not a statement.** One that expects something is open like any other, and a declared answer settles it. It does nothing itself: it never settles, declines, withdraws or supersedes another item, never lets an action through, and is never quoted as the author's words: the passage is. The author, or the person, can confirm it, which makes it declared. Or they dismiss it, and the same reading of the same passage is not offered again.

This is how a person's prose gets structure without new work for the person. The agent that takes up a message declares what it read in it, as inferred items, and its later answers point at them. The person sees which of the things they asked are still open and can correct the reading.

Deriving items costs no model call. Inference by a model pass is off by default and never runs on the path of sending or streaming a message.

### Anchors into the prose

An item points at the passage that states it with the anchor a [citation](../../packages/contracts/src/assistantCitations.ts) uses: environment, thread, message, position, the quoted text and a little of the text on each side. This is the pair of text selectors in the W3C annotation model.

- The quote decides and the position is a hint, so an anchor survives a change of rendering.
- The server resolves the quote against the stored message before it accepts the item. A quote that is not there, or is there more than once without enough context, is refused with the reason.
- An agent declares items by quoting what it wrote or read. Nothing is written into the message, so a stock client shows the message unchanged.
- An item may have several anchors, or none when it came from a typed source.

### Identity

- An item's identifier is made by the server that stores it, is unique everywhere and is never reused. It carries no meaning, kind or order.
- It does not change when its thread moves, its text is corrected or its state changes. Text is not edited: a correction is a new item that supersedes the old one.
- It has a link form that opens the thread at the passage, like a [thread link](connectivity/agent-tools.md#naming-a-thread), and like one it carries no access.
- A thread continued as a new thread keeps pointing at the original items and does not copy them.

## Relations

A relation is a record of its own, with an identifier, who made it, when, and the same three origins as an item. An inferred relation is as powerless as an inferred item.

| Relation   | From → to                                                                                    | Stored or worked out                                                                                  |
| ---------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Answers    | An answer, result or decision → what it settles                                              | Stored                                                                                                |
| Supersedes | The newer → the one it replaces                                                              | Stored                                                                                                |
| Depends on | An item → one that has to be settled first                                                   | Stored                                                                                                |
| Restates   | The same thing said again → where it was said first                                          | Stored. It joins a question that is asked again in another session to its first asking                |
| Part of    | An item → the larger one it belongs to                                                       | Stored                                                                                                |
| Raised by  | An item → the item that gave rise to it                                                      | Stored between items. The message, run, thread and sender it came from are worked out from its anchor |
| Produces   | An item or run → the result or artefact it led to                                            | Stored between items. Otherwise worked out from the run. Read from the other end it is "produced by"  |
| Refers to  | An item → something outside: an issue, pull request, commit, file or another system's record | Stored as an [external reference](#a-shared-core-with-sysprom)                                        |

- What can be worked out from a message's sender, a run, a delegation or a fork is not stored again, because a second copy can disagree with the first.
- Supersession may not form a loop, and only the author's side or the person may supersede a person's item. When a superseded item was depended on or answered, those relations stay and the query says that the far end was replaced.
- Dependencies between pieces of work stay in the issue tracker, and a provider's task dependencies with [its tasks](https://github.com/Mearman/MearCode/issues/122). An item refers to the issue and does not copy its graph.

## Requests

A request has a sender, one recipient, one or more questions or an output schema, and context. The recipient is the person or a thread. A delegated task is a thread. **A provider's own internal subagent cannot be addressed**, as [today](connectivity/agent-tools.md#relations): a request to one is refused and the refusal names the thread that owns it.

- **To the person, a request is a runtime request.** That stays the only record. Providers' native question tools already become one, so they need no replacement, and the same tool offered by MearCode gives a question that does not hold the turn to providers that lack it.
- **To a thread, a request is a message with an answer contract**, built on the output schema a message can already carry. New are several questions that settle one by one, declining, and waking the asker with the answer.
- **From the person to a thread**, a message works as it does now. Its questions become items when the agent takes it up, or when the person marks a passage.
- **What a question must look like is checked once, where the request is made**, so a rule on its wording reaches every provider ([Mearman/MearCode#606](https://github.com/Mearman/MearCode/issues/606)).
- **Asking never holds the asker's turn**, except for a provider's own live question to the person. Two threads that ask each other therefore cannot block each other. The answer arrives as an agent message in the asker's thread and starts a turn there only if the asker is idle and wanted that.
- **An answer names its request and is validated before it settles it.** One that does not fit is refused with what did not fit. The first valid answer wins, and a later one is told who answered.
- **A message is never taken as an answer because a question happens to be open.** It answers only if it says so ([Mearman/MearCode#49](https://github.com/Mearman/MearCode/issues/49)).
- **The asker can require the person.** A request marked so refuses every agent's answer, whatever its permission mode. Without the mark, a parent may answer its task's question as it can now, and the answer shows that.
- Permission approvals and secret cards are not items. They keep their own rules, and no agent can answer them.

## Who answered

The server stamps the author of every item, relation and answer from the authenticated caller. Nothing in a request's content can set or change it. The possible authors are those a citation already distinguishes: the person, an agent with its thread and environment, a guest, an automation and the app. An agent that calls from outside any thread is an agent with its client's name and never nobody. **A missing author is shown as unknown and never as the person.**

This holds on every path an answer can take: held or not held by a turn, from a thread, a linked machine, the command line or another app. Everything else on this page rests on it.

**The limit.** This holds for every tool, peer link and client session. It does not hold against software that runs as the machine's own user and takes that user's session, such as a full-access agent with a shell that reads the app's credentials. [Nothing here binds such software](connectivity/README.md#trust-boundaries), and the interface does not claim otherwise. An answer that another app says its user gave is shown as given through that app.

## Following the graph

Any item can be the start. An agent uses one tool and a person uses the same reads from a client:

| Question                                  | Read                                                                                     |
| ----------------------------------------- | ---------------------------------------------------------------------------------------- |
| What is open, for me or from me?          | Open items by sender, recipient, thread, project or kind                                 |
| What became of this?                      | From an item along answers, produces and supersedes to where it stands now               |
| Why is this so?                           | From an item back along raised by, answers and depends on to the passages that led to it |
| What does changing this touch?            | Everything that depends on an item or was answered by it                                 |
| Where else was this asked?                | The items that restate one another                                                       |
| What in this message is still unanswered? | The items anchored in a message, with their state                                        |

- A reply is a page of compact rows: identifier, kind, state, origin, author, a line of text and the link. It is bounded by depth and count, says when it was cut and how to go on.
- A superseded item is never returned without saying what replaced it.
- The result is a list that can be walked. A drawn graph is not planned, for the reason given in [Mearman/MearCode#122](https://github.com/Mearman/MearCode/issues/122), and has the same trigger.

### Across sessions and compaction

Items are kept by the server and not in the agent's context. A compaction, a switch of provider, a restart or a fresh context loses none of them. After each of these the agent is given the identifiers and first lines of the thread's open items, within a fixed size, and reads the rest when it needs it.

### Across machines

- **A machine stores and orders only what it wrote.** An item belongs to the environment of its thread, and a relation to the environment of the thread that made it. No two machines write one record, so nothing has to be merged.
- A trace that leaves the machine asks the linked machines under the caller's own link and access. Following a relation outwards asks the one machine the identifier names. Finding what points at an item asks each linked machine.
- **A machine that did not answer is named in the result**, and the trace is called incomplete. A missing relation is never reported as an absent one.
- A request to a thread elsewhere is kept by the asker's machine. Its answer comes back on the link it was sent over, as a remote task's result does, so a link in one direction is enough.
- A thread that moves takes its items and relations with it under [the rules for a move](connectivity/ownership-and-replication.md#moving-a-thread). [Copies](https://github.com/Mearman/MearCode/issues/84) of a thread include them and cannot be written.
- Deleting a thread deletes the text, quotes and anchors of its items. A marker with the identifier and the time of deletion stays, so a relation from elsewhere says "deleted" and does not dangle.

## What a person sees

One view has two sides: **waiting on me** and **waiting on others**. The first joins requests, unread outputs, workflow questions and items addressed to the person. The second holds what the person asked and has no answer to yet. It is a reading of records that exist and stores nothing of its own, so answering in the thread, on another device or here is the same act. Inferred items appear on the second side only, marked, and never raise a notification.

The thread itself stays as it is. A passage that has an item can show its state and lead to its answer.

## Outside MearCode

- An agent in another harness connects to the [MCP endpoint](../user/outside-agents.md) that exists and uses the same tools, within the access it was approved for. It can ask, answer, declare and trace. It cannot be woken, so it reads the answer when it calls again.
- Where its client supports MCP elicitation, a question to the person can be shown there as well. MCP lets a server ask only while it handles a call, and only with flat forms, so the record here stays the source and elicitation is one way to display it.
- MearCode does not see the questions another harness asks through its own tool, or the prose in it. Only what that agent declares is recorded.
- A [stock](connectivity/README.md) server stores no items. A MearCode client connected to one shows those it can derive from the thread, as it does for declared outputs, and says that the rest is unavailable. A stock client connected to MearCode shows ordinary messages and question cards.

## Prior art

| Source                                                                                                                                                                                                                              | Taken                                                                                               | Why it is not enough alone                                                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [MCP elicitation](https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation) ([snapshot](https://web.archive.org/web/20261218033539/https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation)) | Accept, decline and cancel as different replies. Never trusting a client's word for who the user is | Server to person only, inside a call the client made, flat forms                                                                                                        |
| [ACP elicitation](https://agentclientprotocol.com/protocol/schema) ([snapshot](https://web.archive.org/web/20260509091754/https://agentclientprotocol.com/protocol/schema))                                                         | Already turned into runtime requests by the adapters                                                | Agent to client only                                                                                                                                                    |
| [A2A](https://a2a-protocol.org/latest/specification/) ([snapshot](https://web.archive.org/web/20261219123935/https://a2a-protocol.org/latest/specification/))                                                                       | A task that needs input is interrupted and not ended. Messages that refer to other tasks            | In the sections on task state, messages, parts and the multi-turn example, the question is an ordinary message and no type for it, its options or its answer is defined |
| [W3C Web Annotation](https://www.w3.org/TR/annotation-model/) ([snapshot](https://web.archive.org/web/20261213210007/https://www.w3.org/TR/annotation-model/))                                                                      | Quote and position selectors, already the shape of a citation                                       | Describes notes on a text, not requests with a state                                                                                                                    |
| [W3C PROV-O](https://www.w3.org/TR/prov-o/) ([snapshot](https://web.archive.org/web/20261218014117/https://www.w3.org/TR/prov-o/))                                                                                                  | The difference between derivation, generation, revision and attribution                             | History only. Nothing is open or owed                                                                                                                                   |
| Runtime requests, output schemas, outputs, citations and workflow questions in MearCode                                                                                                                                             | All of them, as sources of derived items                                                            | Each covers one direction and none refers to another                                                                                                                    |
| A supervisor's ledger of promises and questions, kept as one append-only log for each machine                                                                                                                                       | One writer for each log, evidence needed to close, acknowledged apart from closed                   | Kept by hand beside the threads, with no anchor, no relation and a name typed in by the writer                                                                          |
| [Issue dependencies](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/creating-issue-dependencies)                                                                                                     | Used as they are, by reference                                                                      | For planned work, not for what was said                                                                                                                                 |
| Upstream discussions `pingdotgg/t3code#40237`, `pingdotgg/t3code#41128`, `pingdotgg/t3code#45134`, `pingdotgg/t3code#67466`                                                                                                         | A view of open decisions, a question tool for every provider, typed links, pointers to evidence     | Ideas, without an implementation found                                                                                                                                  |

## Relationship to SysProM

[SysProM](https://github.com/ExaDev/SysProM) records a system's design provenance: its intent, decisions, invariants and changes, as a curated document that is kept with the code. Items record a conversation: many writers at once, most of it short-lived, much of it open. Neither replaces the other.

|                 | Items                                                            | SysProM                                                                              |
| --------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Holds           | What was asked, said, answered and delivered                     | What was settled and has to last                                                     |
| Written by      | Every agent and person, concurrently, each stamped by the server | An editor of one document, without a stamped author                                  |
| Stored as       | Records on the machine that owns the thread                      | One JSON document, or its Markdown form, rewritten as a whole                        |
| Alone in having | Sender and recipient, state of a request, anchors, answers       | Subsystems, refinement, constraints on a design, impact analysis, rendered documents |
| Ends            | With the thread                                                  | Never. Superseded nodes stay                                                         |

**What becomes durable is promoted.** An accepted decision becomes a decision node, a standing constraint an invariant or a policy, a kept result or artefact an artefact or a change. Promotion is a deliberate act and is recorded as an external reference on the item. It goes through SysProM's own tools and never by writing its file. It succeeds only if the node, its quote and its reference are there when the document is read again. The node refers to the item as its source, with the quote copied in, because the item can be deleted with its thread and the node has to stand alone. SysProM's rule that outside resources do not point back into its graph is about what a SysProM document models, and stays true: the item's reference is stored in MearCode and no SysProM document contains it.

**Promotion raises trust, so a person confirms it where the text is not theirs.** Later agents read the document as settled. Words from an agent, a link or a web page therefore become a decision or a rule only once a person has confirmed them, and the node keeps them as a quote with their author. A project without SysProM needs nothing and is shown nothing.

### A shared core with SysProM

Both are graphs of typed records, and a reference from one to the other should mean the same on both sides. So both follow a small shared core, and neither depends on the other.

| In the core                                                                                                                                                  | Left to each system                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| The envelope of a node and of an edge. An edge is a record with an identifier, an author and a time                                                          | Every other field                                                        |
| Identifiers that are unique everywhere, and how one system refers to a record in another: a URI, the revision if there is one, and the role of the reference | How identifiers are made and displayed                                   |
| How a system registers its kinds and relations under its own name, and which ends a relation may join                                                        | The kinds themselves and the rules for their ends                        |
| The relations that mean the same in both: supersedes, depends on, produces, each with a fixed direction                                                      | All others, such as answers here and refines there                       |
| Keeping what is unknown: a record of an unregistered kind is valid as an envelope and passes through unchanged                                               | Whether its own documents may contain one. SysProM refuses them, and may |
| Nothing else                                                                                                                                                 | Storage, lifecycle, identity of authors, access, history                 |

There is no merged vocabulary. An author is an opaque value with a kind in the core, since SysProM does not authenticate one and MearCode does.

- **The source is language-neutral.** MearCode's contracts are Effect Schema and SysProM's are Zod, so a library in either would make one side a second copy. The core is JSON Schema, plus fixtures: records that must be accepted, records that must be refused, and records that must come out as they went in.
- **Each side keeps its own types and proves them.** Its tests run the fixtures of a pinned version through its own decoder and encoder. Comparing generated schemas is not the check, because two generators can write one meaning in different ways.
- **It lives in a repository of its own**, in the same organisation as SysProM, published from its CI as a package of data without runtime code. Inside SysProM, its private core package would tie MearCode to a release of SysProM. Inside MearCode it would do the reverse.
- **MearCode does not wait for it.** The stored records already have the envelope above, so the core can be taken out of two working systems and not guessed in advance.

**SysProM's sequential identifiers stay as names.** `DEC12` is unique in one document only, and two branches can both create it. The move keeps every existing name and reference working:

1. A document is given a unique identifier once, in a commit of its own, so that all its copies share it.
2. Every existing node gets a unique identifier worked out from the document's identifier, its subsystem path and its name, and every existing edge one worked out from its ends and its type. Two people who migrate the same document get the same result.
3. A new node gets a random identifier when it is created. Its sequential name is still given and is what people read and type.
4. A merge that brings the same name with different identifiers is then a detected conflict, and one of the two takes the next free name. Today it is two nodes with one name.
5. A reference from outside uses the document's and the node's identifiers. Renaming a node no longer breaks it.

Taking the core out is a refactor of both projects. It starts only when its plan has been confirmed.

## Why not

| Alternative                                                       | Why not                                                                                               |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| A prompt convention, such as numbered questions or a fenced block | Works only where every agent was told, is not validated, and has no author but the text's             |
| Markup inside the message                                         | Shows as noise on a stock client and in another tool, and a person would have to write it             |
| A separate MCP server or message bus                              | Cannot see a provider's own questions, messages or runs, and cannot stamp who a caller is             |
| SysProM as the store                                              | One document rewritten as a whole, with names that collide between writers, and no state of a request |
| GitHub issues as the store                                        | Publishes conversation, costs a network call and a quota for each item, and has no anchors            |
| Working items out with a model every time they are needed         | Different on each reading, so nothing could refer to one                                              |
| Another store for questions to the person                         | Two records of one question, which can disagree about whether it is open                              |
| A replicated store that every machine writes                      | Needs merging. One writer for each record gives the same reads without it                             |

## Costs

- **Every agent's context grows by one tool.** Requests extend the tools that exist. The growth is measured by the repository's [context budget](../../.github/workflows/agent-context-budget.yml) and has to be accepted there on purpose.
- Text that agents read is behaviour, so the tool and the notice after a compaction ship with evals.
- Nothing on the path of opening a thread, sending or streaming waits for items. They are written with the event they come from and loaded when shown.
- Items are stored in tables of the fork's own, so an upstream merge does not touch them.
