# Connectivity plan

The [design](README.md) as a graph of changes. Each node is one standalone pull request that builds, passes and can be released without the nodes after it. Some are groundwork and show nothing by themselves. Once a node has an issue, the issue is the record of its progress and this page is only the map. The repository keeps plans out of its history as a rule; this one is here so that the design and its order are reviewed together, and it is deleted when the last node has merged.

## Reading a node

- **Closes** names clauses, numbered in the [table at the end](#every-clause-and-where-it-is-closed). The acceptance criterion that meets a clause names it.
- **Needs an issue** marks a problem found after the issues were written. Its clauses begin with `new-`, and the node starts with filing it.
- **Fails without it** is the check that is red before the change. Whether it stays in the suite is decided by the [keep bar](../15_testing.md).
- **Surfaces** follows [client parity](../18_client-parity.md). "Every client" is one pull request, not one per client.
- **Upstream has the gap** says whether T3 Code, the upstream project, shares the defect or lacks the capability. Where it says yes, confirm against upstream's `main` when the node starts, build so that it can be offered there, and leave a draft. Posting it is the user's step and never holds up the merge here.
- **Only the user** names the one thing nobody else can do. Everything else in the node is finished first, and the node merges without it unless its acceptance needs the evidence. In that case the issue stays open and names that step. Where two nodes need the same prompt or sign-in, it is asked for once.

## Rules for every node

- Read the code again before starting. Symbols named here are starting points, and upstream moves them.
- New optional behaviour is off by default and joins the on and off runs of C1 to C3 in the same change, or in theirs if they merge later.
- A criterion may need only what the blockers of its node bring and what is released today. A stock release is released: a node that is not blocked by C1, C2 or C3 shows a criterion about a stock peer with the contracts of that release, or with the release itself started by hand on temporary data, and records it in the pull request. C1 to C3 repeat it from then on.
- A change without a switch that a stock machine or client, a linked machine, a guest or an existing setup can notice is added to the list of [what is always on](compatibility-and-measurement.md#what-is-always-on) in the same change. The runs of C2 and C3 expect what that list says and nothing else.
- A safety condition is sent only to a server that advertises it.
- A new kind of call to another machine that carries a credential or a thread, or whose answer deletes or gives something up, goes through H6's verified client, or the channel from I9 on. The calls that links make today keep their stored addresses until I9 can prove the machine. What a call settles is filed under the link's identity and never under an environment id alone.
- **An environment id alone never decides [which machine is meant](identity-and-channel.md#which-machine-is-meant).** From I3 on, code that saves, shows, joins, hides, opens or sends something by one asks I3's function, for an id that came from a copy, a list, a report, a link or a relay too. A node that adds such a place has a criterion in which a second machine uses the same id with another key, heard of first and heard of last.
- Whether a link has full access here is asked of U4's function and never read from the link's level, for whatever it sends, starts or passes on.
- From the moment a restart or a lost provider cuts a turn until its continuation has started or been declined, the thread counts as working. A node that starts work in a thread, waits for it to be idle, stops it, settles it or gives it away says what it does then and has a criterion for it.
- Code that writes files from a commit or a checkpoint goes through W11's gate once that has merged.
- A check of what a person saw, or of how far a device had got, compares a value stored with the action itself. State that a sync replaces is never the thing compared.
- Fork-only state goes in tables of U2's ledger and in new files. Edits to upstream's lines are kept to one call where possible.
- An action whose effect outlasts its request, and a secret that works without a session, follow [the rule for removal](discovery-and-introductions.md#what-the-party-caused). A node before N2 stores who caused it and what it replaced; one after N2 also adds its entry to N2's table, with a criterion that a removal takes it back, that what the party had closed or lowered stays so, and that an ordinary revoke leaves everything.
- An action that can grant something, here or on another machine, needs what [the table on handing out access](discovery-and-introductions.md#handing-out-access) says. The server checks it before the handler runs: a method has a case of its own in `clientRpcRequiredScopes`, and a settings field one in `requiredScopesForServerSettingsPatch`, where a field without a case needs only `settings:write`. The node has a criterion in which a session that lacks one of the permissions is refused and nothing was signed, stored or sent.
- Tests use M1 or existing testkits with temporary data, never a real installation.
- Agent-facing text runs the repository's evals before and after.
- User-facing copy is translated, and the user documentation is updated in the same change.
- Anything touching pairing, discovery, relaying, the channel or copies has a security review by a reviewer that did not write it.
- **Agents can see trust decisions and not make them.** Client parity asks that whatever a person can change is reachable by a tool. The exception is a choice of whom to trust: confirming or accepting a key, linking a found machine, marking an introducer, approving or removing a machine or app, choosing holders, relay settings, continuing from a copy, confirming that a thread was continued elsewhere, trusting files or approving a script that arrived with a thread, and switching on automatic work that arrived with it. An agent acts on text from outside, which could ask for exactly these. The tool that unlinks a machine today stays, as an ordinary unlink. I3 adds the exception to the parity page.

## How each stored action is sent

One typed table in O4 makes the command from an entry that waited, for MearCode and for stock. A message sent at once on a live link keeps the command it has today, `deliveryIntent` included. What was shown goes along as O3 says, to a server that supports it.

| Kind                                                   | Command                                                                                                                                               | Never                                                                                            |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Message, also `/goal` and other commands typed as text | `message.dispatch` with `start_immediately`. It queues behind an active run                                                                           | `deliveryIntent`, which lets the server pick the run                                             |
| Message that the person queued                         | `message.dispatch` with `queue_after_active`                                                                                                          | The same                                                                                         |
| Compacting before a message                            | `message.dispatch` of `/compact` with `queue_after_active` and an id of its own, only while the latest run is the one shown                           | Sent after another run                                                                           |
| First message of a new thread                          | `launchThread`. In an existing empty one with `reuseExistingThread`, which the server refuses if the thread is no longer empty                        | Sent on as an ordinary message without asking                                                    |
| Steer                                                  | `message.dispatch` with `steer_active` and `targetRunId`                                                                                              | Without a run                                                                                    |
| Restart                                                | `message.dispatch` with `restart_active` and `targetRunId`                                                                                            | Without a run. A server starts a new run if the named one was stopped, so that is checked before |
| Steer or restart that came too late                    | A new `message.dispatch` with `queue_after_active`                                                                                                    | The same id again                                                                                |
| Answer, approval, denial                               | `runtime-request.respond` with the request id                                                                                                         | A lasting decision, except to repeat one that was made on a live link                            |
| Dismiss                                                | `thread.user-input.dismiss` with the request id                                                                                                       | `runtime-request.respond` with `cancel`, which an older server would pass to a waiting provider  |
| Stop                                                   | `run.interrupt` with the run and `holdQueue`. On stock, `thread.stop` where that run is the latest and no longer working, directly after reading that | `thread.stop` on stock without that read, since it names no run                                  |
| Settle                                                 | `thread.settle` with `expectedLatestRunId` where the thread has a run                                                                                 | Without what was shown                                                                           |
| Snooze                                                 | `thread.snooze` with the moment it ends                                                                                                               | A length of time                                                                                 |
| Mode of a message, on stock only                       | `message.dispatch` cannot carry it there, so the separate mode commands go first, after O5's comparison                                               | Without the message they belong to                                                               |
| Withdrawing                                            | O3's method. Never sent to stock                                                                                                                      | The original again                                                                               |

## Where this differs from the issues

These change the tracker when the nodes become issues.

| Issue | Change                                                                                                                                                                                                                                                                                                                                  | Reason                                                                                                                                                                                                                                                                                                           |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #44   | A guest's messages are not stored on the device                                                                                                                                                                                                                                                                                         | A shared browser should not keep a guest's text                                                                                                                                                                                                                                                                  |
| #50   | A web page words an untrusted certificate as possible, never as certain                                                                                                                                                                                                                                                                 | Browsers do not tell a page why a connection failed                                                                                                                                                                                                                                                              |
| #51   | Work inside a provider's own process is reported as lost and not resumed                                                                                                                                                                                                                                                                | It ended with the process                                                                                                                                                                                                                                                                                        |
| #51   | A turn that waited only for the answer to a question does not continue by itself. The question stays open, and the answer goes on with the work                                                                                                                                                                                         | Without the answer the turn could only ask again. A turn that waited for an approval or a secret does continue, since that request ended with the process                                                                                                                                                        |
| #55   | The question is fetched as soon as the signal arrives, not carried in it                                                                                                                                                                                                                                                                | It can be large, and is as private as the thread                                                                                                                                                                                                                                                                 |
| #57   | A message that a person queued and that a Stop, a failure or a restart held never starts by itself, as today. The thread shows that it is held, why, and how to release it                                                                                                                                                              | It was usually written assuming the work before it, which did not finish                                                                                                                                                                                                                                         |
| #70   | A read follows a moved thread. A send returns where it went                                                                                                                                                                                                                                                                             | The new thread's access is a separate grant                                                                                                                                                                                                                                                                      |
| #82   | Split. The direct-connection part (M1, M2) comes first; relay and copy measures (M4, W8) follow the code they measure                                                                                                                                                                                                                   | One cannot measure a relay that does not exist, and #121 needs only the first part                                                                                                                                                                                                                               |
| #83   | Relaying to machines already paired (P2, P6) does not wait for #115. Relaying to introduced machines (P3) does                                                                                                                                                                                                                          | A target's key is not permission to read it                                                                                                                                                                                                                                                                      |
| #84   | Not blocked by #83. Who holds copies is chosen by the owner for each holder and is not tied to having relaying on                                                                                                                                                                                                                       | Copies use links directly, as #86 says. Forwarding needs no copy, and a copy can be read by whoever holds it                                                                                                                                                                                                     |
| #85   | Not blocked by #84. Blocked by the outbox and the channel review instead                                                                                                                                                                                                                                                                | Writing needs safe repetition and a reviewed channel, not a copied list                                                                                                                                                                                                                                          |
| #87   | Not blocked by #82                                                                                                                                                                                                                                                                                                                      | Order and ownership numbers change no traffic, so there is nothing to measure first                                                                                                                                                                                                                              |
| #89   | "Continue here" makes a new thread that names the one it continues. Only a planned move keeps the identity                                                                                                                                                                                                                              | The issue asks for the identity on planned moves. Keeping it without the old owner gives one thread two histories under the same run and checkpoint identities, and a conversion when they meet                                                                                                                  |
| #89   | After "Continue here", nothing automatic runs in the new thread until a person switches it on                                                                                                                                                                                                                                           | A machine that cannot be reached cannot be stopped, so the new side is the only one that can wait. What arrived was written by another machine, so a person sees it before it runs                                                                                                                               |
| #89   | After a restore from a backup or a copy of the database, "only on the current owner" holds once the machine has noticed and a person has chosen                                                                                                                                                                                         | A machine cannot know what it forgot, and choosing the right history would need the machines to agree. [The limit](README.md#what-this-design-does-not-guarantee) is stated                                                                                                                                      |
| #89   | A moved webhook task has a new address, and needs its signing secret set again                                                                                                                                                                                                                                                          | The address names the machine, and a signing secret is not given to another. The move says which senders to update, and what was accepted before the last step still runs once. A post during that step is held at the old owner, and one that comes to the old address through T3 Connect later is listed there |
| #90   | Built after "Continue here" (W11, then W10), not before                                                                                                                                                                                                                                                                                 | With two threads nothing can be lost between the two releases: until W10 they stand side by side                                                                                                                                                                                                                 |
| #90   | "Where nothing overlaps" means that only one side has turns. Settings are shown and never merged                                                                                                                                                                                                                                        | A conversation is one line. Turns that touched different files can still contradict each other. A mode or script taken from the other side would raise access without anyone choosing it                                                                                                                         |
| #91   | Not blocked by #88 for planned moves (S1, S2). Only carrying a session in a copy (S3) waits                                                                                                                                                                                                                                             | A move can use it without any copy                                                                                                                                                                                                                                                                               |
| #103  | The browser runs cover all optional features off and all on. Each feature alone is covered by decoding (C1)                                                                                                                                                                                                                             | One full run per feature costs far more and finds the same class of fault                                                                                                                                                                                                                                        |
| #109  | Web sign-in cannot be met by this repository                                                                                                                                                                                                                                                                                            | The account service refuses unknown web origins                                                                                                                                                                                                                                                                  |
| #89   | "The same change" is two: W11 for continuing without the owner, then W12 for planned moves. Each brings its own handling of automatic work                                                                                                                                                                                              | A move needs what W11 builds, and until W12 the existing move stays in use: it needs an idle thread with nothing queued, and nothing scheduled runs for a thread that has moved away (R1)                                                                                                                        |
| #109  | Desktop signs in by email code. Provider sign-in is not offered                                                                                                                                                                                                                                                                         | Providers return through upstream's link scheme, which a fork does not register                                                                                                                                                                                                                                  |
| #110  | Not blocked by #109. A link whose every address changed while the machines were apart needs a pinned key and a way of finding the machine                                                                                                                                                                                               | Releases already have T3 Connect on. An unproved address could belong to anyone                                                                                                                                                                                                                                  |
| #111  | Blocked by the key and channel parts of #131                                                                                                                                                                                                                                                                                            | A code may not cross the local network in clear                                                                                                                                                                                                                                                                  |
| #115  | Also blocked by #118 and the channel review                                                                                                                                                                                                                                                                                             | Introductions carry keys and are redeemed inside the channel                                                                                                                                                                                                                                                     |
| #115  | One approval works both ways once each machine has marked the introducer and the introducer has a working link into each. The new machine is asked in the same step                                                                                                                                                                     | A machine that accepted introductions it did not ask for could be reached by anyone with an introducer                                                                                                                                                                                                           |
| #115  | One approval lets an app write only on machines where the introducer has full access and no managed policy holds it lower. On others where the introducer has a working link it reads, without copies and webhook addresses, until it is paired there. Without such a link it gets nothing                                              | A machine cannot tell the app's key from one that the introducer made, and an app that may write is not held to a mode as a link is                                                                                                                                                                              |
| #115  | An approval hands out no more than the session that approves holds on the introducer                                                                                                                                                                                                                                                    | The receiving machine sees only the introducer's signature. A session that may manage access but run nothing could otherwise give a key of its own the right to run commands on every machine                                                                                                                    |
| #115  | A machine passes on its links, not machines it merely found                                                                                                                                                                                                                                                                             | Those may be other people's computers                                                                                                                                                                                                                                                                            |
| #115  | A removal is applied on machines that marked the remover as an introducer. Others receive a suggestion, and stock machines and links without a recorded identity are removed by hand                                                                                                                                                    | Otherwise any linked machine could cut off any other                                                                                                                                                                                                                                                             |
| #115  | A removal also takes back what the removed machine or app had approved, marked, raised or started, never puts back what it had unmarked, lowered, replaced or switched off, and always changes webhook addresses, open codes, unopened guest links and agents' credentials                                                              | What it handed out would otherwise outlive it, and what it read cannot be known. A removal that opened something could be used by whoever the removed party had shut out                                                                                                                                         |
| #115  | "Remove this machine or app" is a new action, and only it reaches other machines. Revoking and unlinking stay as they are on one machine, and offer to replace the secrets                                                                                                                                                              | People use them to tidy up, and that must not stop webhook senders or running agents. What the party read or approved goes on working, and the dialog says so                                                                                                                                                    |
| #115  | A removed key is refused whichever way it comes, through the T3 Connect account too when new devices need no approval. A new key from the same account is not                                                                                                                                                                           | The account may admit apps, but not one that a person removed. Nothing tells a new key of a lost phone from that of a new phone, so the removal says so and offers to turn approval on                                                                                                                           |
| #115  | A web page over an unencrypted address is not covered by approving once                                                                                                                                                                                                                                                                 | Browsers give it no key that its credential could be bound to                                                                                                                                                                                                                                                    |
| #118  | Blocked by the key part of #131                                                                                                                                                                                                                                                                                                         | Reports are signed                                                                                                                                                                                                                                                                                               |
| #120  | Lasting approvals, secret cards and a Stop that names no run need a live link                                                                                                                                                                                                                                                           | Their effect would reach past what was on screen, and secrets are not stored                                                                                                                                                                                                                                     |
| #121  | Low-data mode switched on by hand stays on when the link improves                                                                                                                                                                                                                                                                       | The person may know something that cannot be measured. Automatic mode ends by itself                                                                                                                                                                                                                             |
| #131  | "Maintained, audited library" becomes "audited primitives, a published pattern with published vectors, and an independent review"                                                                                                                                                                                                       | No audited implementation was found                                                                                                                                                                                                                                                                              |
| #140  | Offered automatically once Tailscale discovery is turned on, which it is not by default                                                                                                                                                                                                                                                 | A new way of finding or reaching machines is off until chosen                                                                                                                                                                                                                                                    |
| #138  | At an address that is neither verified nor reached through the channel the list says "answers, not checked", and "revoked" after the next real call was refused there                                                                                                                                                                   | Checking whenever a list is opened would send the credential to whatever answers there                                                                                                                                                                                                                           |
| #138  | Such a link goes on working for the calls it makes today, to a stock machine too (H6). Its row says that the address does not prove who answers, and how to end that. Linking at an address that a person gives stays as it is too. New kinds of call, and addresses that were learned or found, need a verified address or the channel | What works must not stop, and with every feature off there is no channel to link through. The exposure is the one it has today, and nothing new may add to it                                                                                                                                                    |

## Order

A node can start when everything it is blocked by has merged. Each step below lists nodes whose blockers are all in earlier steps. Within a step, repairs of existing behaviour come before new features. The letters and numbers are names and not an order.

| Step | Nodes                                                                                        |
| ---- | -------------------------------------------------------------------------------------------- |
| 1    | U3, U4, M1, O1, L1, L2, H1, H3, H11, R1, R2, A3, A4, A6, I1, S1, U1, U2, C1, D9              |
| 2    | M2, O2, L5, H9, H10, H13, H4, H7, R3, R4, R6, R9, A1, A2, A5, A7, A8, S2, M3, C2, C3, I2, W1 |
| 3    | L3, L6, H2, H12, H6, R5, R7, R8, R10, O3, I3, I4                                             |
| 4    | O4, H5, H8, W3, I6, D1, W5                                                                   |
| 5    | L4, O10, I8, W7                                                                              |
| 6    | O5, L7, I9, W8                                                                               |
| 7    | O6, O7, O9, L8, I7, W11                                                                      |
| 8    | O8, D5, P1, W10, W12, S3                                                                     |
| 9    | D6, D7, D8, N1, P2, W14, W13                                                                 |
| 10   | N2, P6                                                                                       |
| 11   | N3, P4, M4                                                                                   |
| 12   | P3, P5                                                                                       |
| 13   | E1                                                                                           |

## Nodes

### Foundations

Nothing here changes what a person sees. It makes later claims checkable.

#### U1: Merge upstream into the default branch

- **Closes:** Nothing by itself. A prerequisite.
- **Blocked by:** Nothing.
- **Do:** **Done.** The merge is on the default branch and released, and holds up no other node. New files import contract and Effect modules directly and not through barrels, which upstream removed.
- **Accepted when:**
  - The merge is released and its checks pass.
  - Nodes that name U1 are read against the merged source before they start.
- **Fails without it:** None of its own; the full suite.
- **Surfaces:** None directly.
- **Upstream has the gap:** Not applicable.
- **Only the user:** Nothing.

#### U2: A migration history for the fork's own tables

- **Closes:** #87.4
- **Blocked by:** Nothing.
- **Do:** Port the separate `fork_migrations` ledger from the backup history, keeping its already used numbers and names reserved. Every later node that stores something of its own adds its table here. Upstream's list stays exactly as it is.
- **Accepted when:**
  - A fork table is created once, after upstream's own migrations, on a new and on an existing database. (#87.4)
  - The fork adds nothing to upstream's list: an upstream build with the same newest migration accepts a database this build has opened, and starts on it. An older stock release refuses it whatever the fork does, because upstream's own later migrations are in it.
- **Fails without it:** Put a fork entry into upstream's list: that upstream build's check of the history fails.
- **Surfaces:** Server.
- **Upstream has the gap:** Not applicable.
- **Only the user:** Nothing.

#### U3: Run identities and checkpoint refs that are never issued twice

- **Closes:** #120.6, #87.4
- **Blocked by:** Nothing.
- **Do:** `derive.run` builds a run's id from the thread and an ordinal, so a server restored from a backup gives a new run the id of a lost one. Allocate the id with a random part at the two places in `Orchestrator.ts` that create a run; attempts, root nodes and signal items derive from it and follow. Existing ids stay as they are and are never issued again. The OpenCode v2 adapter rebuilds the id from `lastRunOrdinal`, which is also wrong for a queued run whose ordinal moved; give it the stored id. Name each checkpoint ref after its run as well as its ordinal, and go on reading the old names: refs live in the repository, a database restore does not take them back, and `captureScopeBaselineLocked` keeps one it finds. Say in the descriptor that run ids are not reused.
- **Accepted when:**
  - Restore the database to before a run and start another with the same ordinal: it has another id, and a command that names the lost run is refused. (#120.6, #87.4)
  - After that restore, the diff and the rollback of the new run use its own starting state and not the ref that the lost run left.
  - A background shell that OpenCode recovers belongs to the run that started it, also when that run's ordinal moved.
  - Runs stored before the change open, and a stock client reads the new ids.
- **Fails without it:** Restore story in `RestartAndRecovery.story.ts`: without the change both runs have one id and the old ref is reused.
- **Surfaces:** Server and the OpenCode provider package.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream.

#### U4: One test for whether a link has full access here

- **Closes:** new-5.1, new-5.2
- **Blocked by:** Nothing.
- **Do:** **Needs an issue.** A link keeps `access: "full-access"` when a managed policy's `maxRuntimeMode` holds modes lower. `PeerClientPairingIssuer.issue` and `projectCommandsForAgent` look at the policy, while `linkOriginIsFenced` looks at the link alone, and `fencingLinkOrigin`, `projectCommandsForLink`, `ProjectSetupScriptRunner`, `ThreadHandoff` and the `fenced` flag of an arriving bundle go by that. Write one server function that takes a link's level, or the origin of a thread, and returns the level that the link has here: its own, or the policy's where that is lower. Full access means that this result is full access. An origin with no recorded level stays limited, and a moved thread that a person here took over stays theirs, as today. Ask it when the check is made and store no answer, since a policy can change. Move every one of these callers to it, the two that are right included. Clients do not see the policy, so give them the answer in an optional field of the thread's state for `threadAwaitsAdoption` and the offer to move; without the field they go by the link's level as now. `RemoteDelegation` and `PeerClientPairing` ask from the sending side, which cannot see the other machine's policy: they may leave something out by it, and the receiving side decides with this function.
- **Accepted when:**
  - With a policy that holds modes at each level below full access, a thread that a full-access link started or moved here runs no setup script and no layout command, a missing folder made again and a rollback included. It changes only what that link started, and cannot be moved on. (new-5.1)
  - Without a policy, or with one that allows full access, every one of these goes on as before. A policy that is added or taken away applies to existing links and threads at the next check. (new-5.1)
  - Outside the function and the places that show or store it, reading the level of a link or an origin to decide something fails a lint rule. (new-5.2)
  - A stock client decodes the thread with the new field.
- **Fails without it:** Table test over every caller, with the level of the link and the policy as its two sides: on the present source a setup script runs under the policy.
- **Surfaces:** Server and `packages/client-runtime`; the offer to move and to take a thread over on every client.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream.

#### M1: Isolated multi-environment fixture with a controllable link

- **Closes:** #82.2, #82.7, #82.8
- **Blocked by:** Nothing.
- **Do:** Build on `PeerLinks.testkit.ts` and `scripts/scenarios/second-server.ts`: several real servers in one test, each with a temporary base directory, home and database, joined through a counting proxy that adds delay, loss, rate limits and cuts. It can stop, kill and start again one of the servers and put back an earlier copy of its database. It can also hold a server's answers back, add routes that never answer, and stand in the middle of a connection. Expose a topology API that later nodes extend.
- **Accepted when:**
  - Refuses to start when any base directory is outside a temporary root. (#82.2)
  - Can suspend and wake one server and run a client with read-only scope. (#82.7, #82.8)
  - Counts connections, round trips, frames and compressed bytes for each link.
- **Fails without it:** Pointing the fixture at a non-temporary folder must fail; removing the guard makes the test fail.
- **Surfaces:** None. Test support.
- **Upstream has the gap:** Yes: upstream has no multi-environment byte fixture.
- **Only the user:** Post the drafted fix or report upstream.

#### M2: Measure a direct connection and record the baseline

- **Closes:** #82.1, #82.15, #82.17, #121.12, #82.16
- **Blocked by:** M1
- **Do:** A benchmark in `packages/client-runtime/benchmarks` driving real server handlers through M1. Tag every request so that order is recorded. Cover a phone profile with several environments and a desktop profile over a slow, lossy link.
- **Accepted when:**
  - Reports connections, round trips and bytes, and their order, until the list, the open thread and the first waiting request show, for both profiles. (#82.1, #82.15, #82.17, #121.12)
  - Reports bytes in an idle window of simulated time. (#82.16)
  - Stable counts are budgets in CI; the rest are reported.
- **Fails without it:** Adding one request ahead of the open thread changes the recorded order and fails the budget.
- **Surfaces:** `client-runtime`, exercised with each client's set of first-screen subscriptions.
- **Upstream has the gap:** Yes: upstream measures single scenarios and not a whole connect.
- **Only the user:** Post the drafted fix or report upstream.

#### M3: Failure cases: power loss, mid-turn loss and divergence

- **Closes:** #82.9, #82.10, #82.11
- **Blocked by:** M1
- **Do:** Kill a server process mid-turn, cut the link mid-turn, and restore an earlier database, then reconnect. Use the replay provider.
- **Accepted when:**
  - After each case the client's projection equals a fresh snapshot, with no duplicate or missing item. (#82.9, #82.10, #82.11)
  - A cursor from a dropped history is refused and leads to a snapshot. One taken before the backup is accepted: the test records this limit, which the outbox works around.
- **Fails without it:** Accepting a bare sequence number without its `eventLogId` makes the restored-database case fail.
- **Surfaces:** None. Test support.
- **Upstream has the gap:** The behaviour exists upstream; this proof does not.
- **Only the user:** Nothing.

#### C1: Decode check against a pinned upstream release

- **Closes:** #103.4
- **Blocked by:** Nothing.
- **Do:** Encode MearCode's descriptor, config, shell, thread, peer link and error values, and decode them with contracts from a separate checkout at the pinned release tag. Generate the feature list from the capability and settings definitions so that a new optional feature must state its on and off cases.
- **Accepted when:**
  - Every optional feature is encoded on and off, each by itself, and stock contracts decode both. (#103.4)
  - A new feature with no entry fails the check.
  - With all features off, encoded values equal those from before the feature apart from absent fields.
- **Fails without it:** Adding a value to a closed literal, such as a peer link status, fails.
- **Surfaces:** Contracts and CI.
- **Upstream has the gap:** Not applicable.
- **Only the user:** Nothing.

#### C2: Stock client against MearCode, and MearCode client against stock

- **Closes:** #103.1, #103.2, #103.4
- **Blocked by:** C1
- **Do:** Download the pinned server archive by version and checksum in CI, start each server with its own `--base-dir`, `HOME` and loopback port, and drive each web client in Chromium. A packaged release may lack the replay provider, so use a small scripted ACP agent, added on both sides as a local ACP command, for runs, questions and approvals. Run the newest upstream build as a separate job that cannot block.
- **Accepted when:**
  - Both directions pair, list, open, send, answer, approve and stop, and recover from a dropped socket. (#103.1, #103.2)
  - Runs once with every optional feature off and once with all on. (#103.4)
- **Fails without it:** Renaming a field used by the shell fails the stock client run.
- **Surfaces:** Web client; the shared client runtime stands in for desktop and mobile.
- **Upstream has the gap:** Not applicable.
- **Only the user:** Nothing.

#### C3: Peer links between MearCode and stock, both ways

- **Closes:** #103.3, #103.4
- **Blocked by:** C1
- **Do:** Two servers, new links made with pairing codes from each, one read and one launch each way, then a move of a thread with files over a link with full access and over one below it, then revoke and link again. Run it at an address with TLS, with a certificate of the test's own, and at a plain loopback address, which stands for a forwarded port and for two environments on one computer.
- **Accepted when:**
  - Works in both directions with every optional feature off, and with every one on. (#103.3, #103.4)
  - A thread moved from stock arrives with its files over either link and goes on by itself. W12 changes what the limited one expects.
  - At a plain loopback address the two are linked for the first time, read, launch and are linked again as two stock servers are.
- **Fails without it:** Requiring a new field in the link exchange fails against stock.
- **Surfaces:** Server.
- **Upstream has the gap:** Not applicable.
- **Only the user:** Nothing.

### Device outbox

Serves #44 and #120. The server nodes come first because clients must know what a server promises.

#### O1: Bind Stop to the run on screen

- **Closes:** #120.6, #120.3
- **Blocked by:** Nothing.
- **Do:** Bug first. Web sends `thread.stop` without a run; make it send `run.interrupt` with the run it shows and `holdQueue: true`, as both mobile clients do and as stock servers already honour. No new field or capability. **One rule decides on arrival,** in one step under the thread's lock, for a `run.interrupt` with `holdQueue` from any client, a stock one included, and for `t3_thread_interrupt` with `stop: true` when it names a run, which that mode ignores today. If no other run has started since the named one, the command ends as `thread.stop` does today, in whatever state the run is: it marks the run as stopped and holds the queue through `holdStoppedThread`, stops what is running with its delegated tasks and background work, and is never refused as "not interruptible". `holdStoppedThread` already covers a continuation that is due and a question that a restart kept. A continuation that is only queued is cancelled. If another run has started, a continuation included, or the server does not know the named one, nothing is stopped or held, and the refusal says which. Go by which run started last and not by the ordinal: queued messages are runs too, and one that is resumed can have a lower ordinal. A person's run that a restart put back into the queue stays there with its text, held. `t3_thread_interrupt`, which cancels a queued run that it names, does so only for one that no person wrote; cancelling by name stays with `t3_queue`. Without `stop`, `t3_thread_interrupt` stays the plain interrupt that it is: it acts on the named run alone, answers for one that has ended with how it ended, and leaves the queue, the pull request watches and the delegated tasks as they are. The one addition is that, on a run that a restart cut, it also ends the continuation that is due. The step that a workflow stops by itself through `WorkflowAgentThreads.interrupt` keeps its own way. The live Stop without a run stays for a start deferred by a rewind and for pending workspace retries, which have no run to name. Where commands on an imported read-only copy are still refused, as `isAllowedOnImportedThread` does and newer upstream does not, allow `run.interrupt` beside `thread.stop`.
- **Accepted when:**
  - Stop for run A, arriving after run B has started, leaves B running and the queue as it was, and says so, also when B continues A after a restart. (#120.6)
  - Stop for run A is accepted, marks it as stopped and holds the messages queued behind it in every state a run can have, with no other run started since: working, completed, failed, cut by a restart with its continuation due, being tried again or queued, and cut while it waited only for a question that the restart kept. Nothing continues it, and a delegated child's task ends. The same for a Stop from a stock client and from `t3_thread_interrupt` with `stop: true`. (#120.3, #120.6)
  - Stop ends delegated tasks and background work on MearCode and on stock, as before.
  - A message is queued and the running turn is then interrupted by `t3_thread_interrupt` without `stop`: the message starts next, and the delegated tasks and pull request watches go on. On a run that a restart cut, the same call keeps its continuation from starting.
  - Stop on a run whose provider does not answer still ends it.
  - With no run to name, Stop still drops a start deferred by a rewind and pending workspace retries.
  - Stop on a run of an imported read-only copy is accepted, as before.
  - A restart comes while a person's run is `starting` and the provider has not accepted it. A Stop that names it arrives from MearCode, from a stock client and from `t3_thread_interrupt` with `stop: true`: the run does not start, and its text and attachments are still in the queue and can be edited and sent. The same for a live Stop from a client that has not caught up. (#120.6)
- **Fails without it:** Story in `SteeringAndStop.story.ts`: delay Stop until the next run is active. The web path without the change stops the wrong run. Restart the server with a turn running and stop that run while the effect for its continuation is held back: with today's `run.interrupt` the turn resumes.
- **Surfaces:** Web and desktop. Both mobile clients already do this; a test keeps them there. Agent interrupt tool.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream.

#### O2: Typed refusals, and no refusal recorded for a server fault

- **Closes:** #120.6
- **Blocked by:** O1
- **Do:** Return a reason with refusals of `runtime-request.respond`, dismiss, `run.interrupt`, a steer or restart of a named run, and dispatch to a moved thread, as an optional field on the existing dispatch error. In `dispatchCommandWithReceipt`, store a rejected receipt only for a decision about the command, and leave none when planning failed for an infrastructure reason. Refuse a known command id that arrives with a different command type. Compare with the type that was sent, since a Stop may be carried out as another command.
- **Accepted when:**
  - "Already answered", "expired", "run ended", "run cut by a restart", "run stopped by a person", "run not known here", "moved" and "not allowed" can be told apart without reading text. The single "not interruptible" error of `dispatchRunInterrupt` is split accordingly. (#120.6)
  - A command that failed because storage was briefly unavailable succeeds under the same id.
  - A stock client still decodes the error.
  - A Stop whose reply was lost after it cancelled a queued continuation is repeated under its id and is answered as accepted.
- **Fails without it:** Inject one planning fault and repeat the id: without the change the repeat answers "previously rejected".
- **Surfaces:** Server and contracts.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream.

#### O3: Outcome, withdrawal, and what was seen, sent with a message or answer

- **Closes:** #44.9, #44.8, #120.6
- **Blocked by:** O2, U2, R2
- **Do:** Two additions with one capability. A method takes a command id and the history cursors that the entry keeps, the newest for each server run. In one transaction it returns accepted, rejected, not seen or unknown history, or, for a withdrawal, writes a rejected receipt so that a later arrival is refused. Unknown history is the answer when there is no receipt and any of the cursors is not held, or there is none, unlike in `holdsCursor`. A launch into an existing empty thread claims its own id with `thread.metadata.update` and sends the message as `<id>:initial-message`, so there the outcome is read from the message's receipt, and a withdrawal refuses that id as well. `message.dispatch` gains optional permission and interaction modes, applied with the message in one transaction, and what the person saw of the thread: its modes, its latest run, whether it was held, and three ids: of the command that last changed the permission mode, of the one that last changed the interaction mode, and of the last Stop or hold that anyone made. They are kept for each thread in a fork table, in the transaction of the change, and given out with the thread's state. Comparing values alone misses a mode that was changed and changed back, and a position in the log would not outlive its pruning. The client also sends the ids of the commands it had itself stored or sent for that thread by the time the message was written. **All this is sent only for an entry that waited.** A message sent at once on a live link, and one from a stock client or an agent, comes without it and is handled as today. The message is refused with its reason if any of the three is neither the one shown nor one of those, or if the thread is on a hold of the server's own that was not shown. One id for each kind is enough, because an earlier message of the device that changes a mode was itself refused if somebody else had changed that mode first. One id for all three is not: a stored Stop is delivered whatever the mode is, and would hide a change of mode before it. A thread restored from a backup that has lost a change that was shown is refused in the same way. `runtime-request.respond` gains the same record of what the person saw, sent with every answer that waited. The server uses it only if `responseCapability` is `message` when it handles the command, in the same transaction, because `ProviderRuntimeRecoveryService` can turn a live question into one after the answer was written. It then refuses as for a message, leaves the request pending, and steers only the run that was shown, where `dispatchRuntimeRequestRespond` now takes whichever is active; otherwise the answer queues. An answer, approval or denial that a provider waits on, and a dismiss, are not checked against it. A move that lowers a mode is a change like any other. **After a restart.** `startNextQueuedRunOnce` and a dispatch that starts at once do not look for a pending `restart-continuation` effect, so a message that arrives before it starts a run, and `continueRestartedRun` then gives the cut turn up as `newer-run`. Let a message that comes with what was seen, and every start from the queue, wait while one is due, a held queue that such a message releases included, and start that message when the continuation is declined. A queue that the restart held stays held either way until a person releases it. A message without it takes the turn's place, as today. The reason in R2's function is a turn that is about to continue. A steer or restart that names the cut run, and an answer in message mode, wait in the same way. Refuse a settle during that time as for a thread that is working. Record next to the receipt store that receipts may not be pruned while clients can hold entries.
- **Accepted when:**
  - Withdraw before arrival: the late command is refused and has no effect. Withdraw after arrival: the original outcome is returned and nothing changes. (#44.9)
  - A launch into an existing thread that stopped between its claim and its message is reported as not seen and not as accepted, and after a withdrawal its message is refused. (#44.9)
  - A cursor from a dropped history, or none, reports unknown history. (#44.8)
  - Asking or withdrawing needs the permission the command itself needs on that thread; without it the answer is the same whether or not the id exists.
  - A refused or withdrawn message leaves the thread's modes unchanged, and one written before a change of mode, a Stop or a hold that it did not show is refused with a reason of its own beside those of O2.
  - A message that chooses full access was written in ask mode. Somebody else sets full access and then ask again: it is refused and the mode stays. The same with a Stop after which the thread was sent something and ran on.
  - Two messages written in ask mode both choose full access: both are accepted, in order. If somebody else lowers the mode between the two, the second is refused.
  - With a run active in full access, a device stores a Stop and then a message in full access. Somebody else sets ask before either arrives: the Stop is applied and the message is refused.
  - An answer to a message-mode question is refused in the same cases and its question stays open. It steers no run other than the one shown. The same answer to a live question goes through. (#120.6)
  - A restart cuts a turn, and before its continuation starts there arrive from a device where they had waited, one case each, a message, a steer and a restart that name the cut run, and an answer to a question that was a message-mode one before the restart: the message waits with that reason, the turn continues first, then the message runs, once. With a queue held since the restart, a message written while that was shown releases it, and all of it runs after the turn, in order. One written before the restart is refused, and the queue stays held. With nothing held and the continuation declined, the message starts. A settle at that moment is refused and the turn continues. (#120.6)
  - A turn waits for nothing but a live question, and the restart turns that into a message-mode one: no continuation is due, and an answer that arrives directly after the start runs at once, and once. (#120.6)
- **Fails without it:** Race withdrawal and dispatch in `Orchestrator.receipt-race.test.ts`: exactly one wins every time.
- **Surfaces:** Server and contracts.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### O4: One shared outbox core, with settle and snooze on it

- **Closes:** #120.4
- **Blocked by:** O3, C2, M1
- **Do:** A command outbox in `packages/client-runtime` with a platform store: IndexedDB with Web Locks for web and desktop, each mobile client's own store. An entry has a command id, message id, environment, thread, command, what was shown, state and failure. Each entry keeps the cursors that O3 is sent: the newest one at its first attempt, and after that the newest reached in every server run, stored before the sync that brought it is applied. `environmentShells.ts` and `environmentThreads.ts` replace their own `eventLogId` and sequence on every sync, so theirs cannot be used. The core also lists the entries of a thread, and cancels an entry that was never attempted, whatever its kind. Each kind has one row in a typed table that makes its command, as listed under "How each stored action is sent", and a message entry that waited is ordinary, queued, a steer of a named run or a restart of a named run. One sent at once on a live link goes as the client sends it today. If its reply is lost it has waited, and is repeated under the same id by the table: receipts go by the id, so the first to arrive counts. A snooze whose end has passed is dropped with the reason. Each kind declares, in the type, whether its delivery can start or steer work, for an answer depending on the request at delivery. The questions after a restore and the hold after a Stop go by that and not by a list of kinds. A settle can start the project's `runOnSettle` script, so an attempted settle or snooze is dropped when the server no longer holds one of the entry's cursors. A restart that cut the latest run since the entry was made counts as a change, so a settle or snooze is dropped then: either would keep the turn from being continued. Ask the browser for persistent storage, and report when it refuses. An entry that cannot be decoded stays in the store and is shown as unreadable, and importing removes an old entry only after the new one is stored. A browser session that keeps nothing after it closes is reported by the store, and the interface does not call such an entry saved. Generalise the triage outbox's lane, `attempted` flag and wake-up across tabs, move settle and snooze onto it, and import their stored entries once. `removePlatformEnvironment` keeps the entries of a backend that is only missing from a scan, by the rule in O5.
- **Accepted when:**
  - A stored action is there after a restart and shows as waiting. (#120.4)
  - Settle and snooze stored by the previous version of each app are delivered after the update.
  - A stored settle or snooze is applied if nothing changed the thread since, and is otherwise dropped with the reason.
  - A settle is accepted, its reply is lost and the server is restored to before it: the settle is dropped with the reason and the script for settling does not run again.
  - The same with the device syncing with the restored server and losing the link before it asks for the outcome, once with a restart of the client in between and once over a route that may only read: on the next connection the settle is still dropped.
  - A kind of entry that does not say whether it can start work does not compile.
  - The command made from every kind for an entry that waited, for MearCode and for stock, is the one in the table, and none has a `deliveryIntent`. A kind without a row, and a steer or restart without a run, do not compile.
  - A snooze that ends before it arrives is dropped with the reason, and a settle for a thread that got another run is refused on both servers.
  - Two tabs and a crash between store and send lead to one effect.
  - An entry that was never attempted can be cancelled, and a failure to persist is reported to the caller.
  - A settle and a snooze are stored, a restart cuts the thread's turn, and each arrives before the continuation starts: both are dropped with the reason and the turn continues, on MearCode and on stock.
  - In a browser session that keeps nothing, an entry waits and is delivered while the page is open, and the interface says that it will be lost with it.
  - An old entry that cannot be decoded, and an import that is killed half way, lose nothing, and nothing is delivered twice.
- **Fails without it:** Refuse a stored settle at the server: without the change it disappears silently.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### O10: Move both mobile message queues onto the shared outbox

- **Closes:** #44.5
- **Blocked by:** O4
- **Do:** Replace the queue in `apps/mobile` (`thread-outbox-*`, `threadOutboxDelivery`) and the new-thread queue in `apps/mobile-nitro/src/state/threadOutbox.ts` with O4, keeping settings sync, compaction before send, edit hold and new-thread behaviour. Stored `auto`, and a message with no mode, become ordinary messages. The old schema has no run id, so a stored `steer` or `restart` becomes a queued one. Import stored files once, and remove a file only after its entries are stored.
- **Accepted when:**
  - Every stored schema version of either app is delivered after the update. (#44.5)
  - Entries stored as `auto`, `steer` and `restart` by the old version arrive while a run that was started elsewhere is active: each waits its turn, and that run is neither steered nor restarted.
  - The existing tests of both queues pass against the shared outbox.
- **Fails without it:** Load a stored entry of each old version and restart: dropping the import fails it.
- **Surfaces:** mobile and mobile-nitro. No visible change, so web and desktop have nothing to match.
- **Upstream has the gap:** Not a defect. The same code is upstream.
- **Only the user:** Nothing.

#### O5: Send to any thread at any time, without losing or repeating it

- **Closes:** #44.1, #44.2, #44.3, #44.4, #44.5, #44.6, #132.3, #44.7, #44.8, #44.9
- **Blocked by:** U3, O3, O4, O10, C2, M1
- **Do:** Route message sends through O4 on every client and remove the gates on connection and loading (`environmentUnavailable`, `sendDisabledReason`, the nitro equivalent). Draw waiting rows from the outbox. **A message sent at once on a live link keeps today's command exactly,** `deliveryIntent` and the handling of `/goal` included. The rest of this node about how a message joins, and what is compared before, is for an entry that waited: `auto` lets the server steer or restart whichever run is active on arrival, so it is not sent for one. An ordinary message then goes as `start_immediately` and one the person queued as `queue_after_active`; both wait behind an active run, on MearCode and on stock. Steer and restart send `steer_active` or `restart_active` with their `targetRunId`. Agents' and scheduled sends keep theirs too. The refusal that says the target cannot be steered makes one new entry sent as `queue_after_active`, also when a restart cut that run, unless a person stopped it or the server does not know it: then the message waits and asks. If the named run is back in the queue after a restart, the entry goes behind it as an ordinary message. That run is held, so where the hold was not shown when the entry was written, O3 refuses it, and it waits and asks first. On stock, a run that is cancelled with no recorded Stop was cut by a restart and does not count as stopped. A server that does not say that run ids are never reused may reuse one, so there compare the run's message and request time with what was stored, on the same session, before sending. Modes, the latest run with its status, the hold and the last changes that were shown go with the message through O3, with the ids of this device's earlier commands for the thread. Stock has no id for a change, so it cannot tell that a mode was changed and changed back: there a message that was not sent on the connection it was written on, and would change a mode, asks first. Otherwise compare the values immediately before, the status of the run included, since a Stop with nothing queued marks nothing as held, a mode that this device's own earlier entry set counting as shown, and send the separate commands as now. A thread with an entry waiting that can start work cannot be settled or snoozed, as the server refuses it for a queued message, and writing one takes back a waiting settle or snooze. When a thread is missing, restore the text. **When a machine leaves the list.** `removeLocked` clears the composer drafts, issue comment drafts and outboxes of the machine on every client, and is reached by removing the machine, by removing its last route and by a T3 Connect sign-out, which has a rule of its own below; N3 adds an introducer's removal and a withdrawal. `removePlatformEnvironment` clears the same and the saved copy whenever a scan misses a local backend, such as WSL while it restarts. A backend missing from a scan is a disconnected machine: its registration, saved copy, drafts and entries stay, and its entries are delivered when it returns. Only a person who turns that backend off or removes it takes it off the list. Before it clears anything, move all unsent text with its attachments into a list that belongs to the app and to no environment id, and show it from Settings and the composer. A person who starts the removal is asked first. Nothing in the list is ever sent by itself, whatever later holds the environment id. **A T3 Connect sign-out does not use that list.** `apps/mobile` already keeps drafts and queued messages under the account (`archiveCloudComposerDrafts`, `restoreCloudComposerDrafts`) and takes out one whose delivery ended after the sign-out (`removeDeliveredCloudQueuedMessage`). Keep that behaviour, extend it to every kind of entry and to issue comment drafts, and give the other clients the same. Ask before resending on unknown history. New threads started while disconnected use the same path. Guest sessions go on without the outbox. Until O6, a message with attachments is refused offline with the reason, except where the client already stores them: every message on `apps/mobile`, and new threads on `apps/mobile-nitro`, whose queue O10 moved here with its files.
- **Accepted when:**
  - Send while disconnected or loading, switch thread, reload, quit and reopen: the message is still there, shows as waiting, and is delivered once. (#44.1, #44.2, #44.3, #44.4, #44.5, #44.6, #132.3)
  - Cutting the link after the frame is written and before the reply gives one message, against MearCode and against stock. (#44.7, #44.8)
  - A message that was never attempted can be cancelled. (#44.9)
  - A refused message returns its text and pauses later ones, which can still be sent.
  - A message is written without a link while the thread is idle on screen, and arrives while a run is active that another device, a schedule or an agent started, once in full flow and once while its provider turn has not begun: it waits its turn, and that run is neither steered, restarted nor stopped. The same for `/goal` and for one the person queued, on every client, on MearCode and on stock.
  - On a live link every kind of send, `/goal` with its forms and the goal banner included, makes the same command as before this change, on every client.
  - A first message for an empty thread arrives after somebody else has used that thread: it is refused and its text is back.
  - A late steer or restart changes no run other than its target, also on a provider that steers by restarting, and also after the server was restored and started another run with the same ordinal, on MearCode and on stock.
  - The device has seen the history past the backup. It sends a message, the run works, the reply is lost and the server is restored to before it. The device syncs, loses the link before asking for the outcome, and connects again, once after a restart and once after a route that may only read: the message asks and does not run a second time.
  - A message written on one device before Stop was pressed on another waits and asks. Neither it nor a late steer into the stopped run releases the held queue.
  - With a message waiting, settle says why it is unavailable, and a message written after a stored settle takes the settle back.
  - After the thread was lowered to a stricter mode elsewhere, a stored message in the broader mode waits and asks. The same when it was raised elsewhere and then lowered to the mode that was shown, on MearCode, and on stock because every such message asks. Two offline messages that choose the same new mode go through on MearCode without a question, and on stock the second one asks nothing more. Against stock, a refused message whose mode change went through says so and offers to set it back.
  - With an entry waiting, a composer draft with an attachment and an unsent issue comment for a machine, remove the machine, and remove its last route, on every client: each asks first and names them, and what is kept is in the list of unsent text after a restart. Pair a machine with the same environment id again: nothing of it is sent. A removal that asks nobody keeps all of it.
  - With the same three for a machine that is there only through T3 Connect, sign out, on every client. Signed in to another account, none of it is shown or sent. Signed in to the first account again, also after a restart, the drafts are back in place and the entry is delivered once, also when its delivery had ended just after the sign-out.
  - On the Windows desktop app with a WSL backend beside the primary one, with an entry, a draft and a saved copy for it, the backend goes down with a transient preflight failure and returns, once at another address: it shows as disconnected meanwhile, all three are still there, and the entry is delivered once.
  - With attachments and no link, the text and files stay in the composer with the reason, and both mobile clients go on storing what they stored before.
  - A steer whose run failed, or was cut by a restart, before it arrived is sent once more as an ordinary message without a question, and runs once.
  - A guest's message is not stored on the device, and goes on being sent as before.
  - The session ends or is revoked while entries and drafts wait: they are still there after pairing again, and are delivered once.
  - A steer that names a run which a restart put back into the queue asks first and releases nothing. Once the person sends it, it runs behind that run, once.
- **Fails without it:** Hold a message in the proxy, start a run from another client and release it: repeated as `auto` it enters that run. M1 cuts the link between commit and reply, then the client restarts. The web path without the change loses the text or sends twice.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. Command palette and keybindings use the same send.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream.

#### O6: Attachments in waiting messages

- **Closes:** #44.6
- **Blocked by:** O5
- **Do:** Store attachment bytes with the entry and upload them at delivery over their own request, which can outlive a socket. If the store is full or refuses, keep the draft and say which file.
- **Accepted when:**
  - A message with an image and a file sent offline arrives with both after a restart. (#44.6)
  - Exceeding storage leaves the draft intact with a named reason.
- **Fails without it:** Restart between enqueue and delivery on web: the attachments are present. A store that keeps only references fails.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream.

#### O7: Edit a waiting message, and withdraw one whose fate is unknown

- **Closes:** #44.9
- **Blocked by:** O3, O5
- **Do:** Follow the outbox page: withdraw when unknown, `queued-run.edit` or cancel when accepted and still queued. Hold delivery while an editor is open. Store the replacement on the device before withdrawing, and put it back into the composer when the original has run. Against stock, look for the message id and otherwise say the outcome is not known. Check the open issue about losing an edit to a queued message, so that both use one rule.
- **Accepted when:**
  - Cancelling during a lost reply never results in the message running on MearCode. (#44.9)
  - An edit never produces two messages. (#44.9)
  - Against stock an unknown outcome is shown as unknown.
  - Edit a message whose reply was lost and which has already run, and close the app in between: the edited text is in the composer with the reason, and is not sent by itself.
- **Fails without it:** Hold the frame in the proxy, cancel, release it: the run must not start.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream.

#### O8: Answer, approve, deny and dismiss without the link

- **Closes:** #120.1, #120.2, #120.4, #120.5, #120.6, #120.7, #120.8
- **Blocked by:** O3, O4, O6, O9, L2, R10
- **Do:** Queue `runtime-request.respond` and `thread.user-input.dismiss` with the request id and displayed content. Before delivery, read the pending request, with its `responseCapability` as it is then, and compare. An answer to one of the kind `message` starts or steers a run, so it is treated as a message: O5's question before resending on unknown history, O3's check of what was seen, and O9's hold after a Stop. It does not wait behind messages. Send what was seen with every answer that waited, so that O3 decides if the kind changes in between. Against stock, compare the latest run with its status, the hold and the mode immediately before, and send only while the run shown is the active one or none is. Offer lasting approvals only on a live link; if the link drops while one is being sent, retry that decision for that request. An approval whose request a restart expired is refused as expired, and where a continuation is due the card says that the turn goes on and may ask again, and it points to the new request as soon as there is one. Never store secret cards. Cover side-thread approvals (`ChildThreadApprovals`), answer attachments and `t3_pending_request`, which gains a retry key. Make the adapter contract state that a request's content does not change under its id.
- **Accepted when:**
  - An answer, approval or denial given offline shows as waiting and reaches the provider once, after reconnection and restart. (#120.1, #120.2, #120.4, #120.5)
  - If the request was answered elsewhere, expired, or shows different content, nothing is sent and the card says why. (#120.6, #120.7)
  - A new request with identical text is not answered by the stored entry, and "always" is unavailable offline, with the reason. (#120.8)
  - A message-mode question of the stopped run, or of an earlier one, is answered offline, then Stop is pressed on this device or on another: the answer waits and asks, and no run starts, on MearCode and on stock. One written or released after the Stop is delivered. (#120.6, #120.7)
  - The answer to a message-mode question is accepted, its run works, the reply is lost, and the server is restored to between the two: the question waits again and the answer is not sent before the person is asked, also when the device synced with the restored server and lost the link in between. The same for a live question of any provider that the restart turned into a message-mode one. (#120.5, #120.6)
  - Answers and approvals that a provider waits on, denials and dismissals reach their request without these questions, also after a lost reply.
  - A question with messages held behind it is dismissed offline: the question closes and the messages stay held.
  - A stored approval can be taken back until it is attempted, and withdrawn afterwards.
  - With a message in the same thread waiting for the person's decision, an answer and an approval are still delivered.
  - "Allow always" was sent on a live link and its reply is lost: it is retried for the same request and applied once. An answer to a secret card is never in the store.
  - A restart cuts the turn, and the stored approval arrives before the continuation starts: it is refused as expired and starts nothing, and the card does not say that the turn has ended. Once the turn asks again, the card leads to the new request.
  - A turn waited on an approval and on a live question when the restart came. The approval has expired and the turn continues. The stored answer to the question, which is a message-mode one by now, arrives before that: it waits behind the turn and runs once.
  - The text of an answer that is refused or dropped, and of one that is only typed when its request expires, changes or is answered elsewhere, can still be copied after a restart of the app.
- **Fails without it:** Change the pending request's content under the same id before reconnecting: the entry must be dropped. Removing the comparison fails it. Answer a message-mode question, then Stop, while offline, and reconnect: checking only that the request is pending starts a run.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. Agent request tool.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream.

#### O9: Stop without the link

- **Closes:** #120.3, #120.4, #120.5, #120.6, #120.7
- **Blocked by:** O1, O5
- **Do:** Queue Stop with its run through O4, ahead of messages, with O5's comparison for a server that may reuse run ids. Pressing Stop holds every entry of that thread still on the device that O4 marks as able to start work, from every window, until released with one press or by a new message. What is written or released after a Stop on this device records that run as stopped and the thread as held, and names that Stop among this device's own commands, so O3 does not refuse it for that Stop. A MearCode server decides by O1's rule. **On stock** read the latest run on the same session immediately before. If the named run is working, send `run.interrupt` with `holdQueue`. If it is the latest that started and is not working, send `thread.stop`, which records a Stop in any state, holds the queue and ends a continuation that is due. Otherwise send nothing and tell the person. A run that starts between the read and the arrival of `thread.stop` is stopped too, which is a stated limit. Do not store a Stop with no run.
- **Accepted when:**
  - Stop pressed offline shows as waiting and ends that run on reconnection. (#120.3, #120.4, #120.5)
  - If a newer run has started, its continuation after a restart included, no run is stopped, the queue is not held and I am told. If that run has ended and is still the latest, the Stop is recorded and the queue is held. (#120.6, #120.7)
  - Stop is pressed offline and the server restarts before the link is back. The Stop arrives before the continuation starts: nothing resumes, on MearCode and on stock. (#120.3, #120.6)
  - Without the link, a Stop for a thread with no run to name is not offered, with the reason.
  - A message written before Stop does not run after it by itself, against MearCode and against stock.
  - A message written or released after an offline Stop is delivered after it without a question; one after a Stop from another device still asks.
  - Stop is pressed offline, the server is restored to before that run and starts another with the same ordinal: the new run continues, on MearCode and on stock, and I am told. (#120.6, #120.7)
  - A stored Stop can be taken back until it is attempted.
  - Stop is pressed offline for a run that a restart then puts back into the queue: on MearCode and on stock the prompt stays in the queue with its text and does not start by itself.
- **Fails without it:** Queue a message, then Stop, while offline, and reconnect: the message stays held. Without the hold it starts a run after the Stop.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream.

### Load priority

Serves #132, #121 and #55. M2 comes first because the order and budget are chosen from it.

#### L1: Show how old a copy is, and when it last synced

- **Closes:** #132.1, #132.2, #50.12, #50.13
- **Blocked by:** Nothing.
- **Do:** Store a last-confirmed time beside the saved shell and thread, advanced on synchronisation even when nothing changed. Expose it on the shell and thread state and label cached content while disconnected.
- **Accepted when:**
  - Reopening a thread with its machine off shows the copy at once, marked as a copy, with the time it was last in step. (#132.1, #132.2, #50.12, #50.13)
  - The time advances when the server confirms there are no changes. (#50.13)
- **Fails without it:** Sync, advance the clock, drop the host, reopen: the state holds the sync time and not the snapshot's own time.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### L2: Read a waiting request without its thread

- **Closes:** #55.1, #55.2, #55.3
- **Blocked by:** Nothing.
- **Do:** A method that returns the pending requests of a thread by request id, with question, options, command text and response capability, bounded and marked when cut. The client calls it as soon as the shell says that a thread waits for the person, for any thread on any machine. For stock, take the bounded newest page, which always includes pending requests.
- **Accepted when:**
  - The question and options are on the device after the signal without any thread being opened. (#55.1)
  - A question is answered before any thread frame arrives. (#55.2, #55.3)
  - A thread with two requests shows both.
  - A cut approval cannot be accepted until the rest has loaded.
  - A secret card carries only its prompt.
- **Fails without it:** Client test: block thread frames, answer from the request read, and see the answer dispatched.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. `t3_pending_request` uses the same read.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### L3: Load the open thread, then what waits on me

- **Closes:** #121.1, #121.2, #121.3, #55.3
- **Blocked by:** M2, L2
- **Do:** Let the thread subscription use the opening session when the descriptor names paging support, as the shell does. Add one planner in `client-runtime` that orders work across environments by the tiers on the load page. Let each machine fill in by itself where a view waits for every machine: on web these are the consumers of `allEnvironmentShellsBootstrappedAtom` (pull request list, first-run gate, start page). From M2's figures, decide here whether clients may ask for a smaller first page.
- **Accepted when:**
  - The open thread's request is sent first, then the list, then waiting requests together with mounted extras. (#121.1, #121.2)
  - With one connected machine that never sends its list, the others' lists show and those views are usable. (#121.3)
  - History is fetched newest first, after both. (#55.3)
  - Round trips to the open thread fall against M2's baseline.
- **Fails without it:** Record request order with `FakeHost`: the thread is first. A second case has a silent host, for which `allEnvironmentShellsBootstrappedAtom` never becomes true without the change.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### L4: Save recent and unread threads ahead of opening

- **Closes:** #132.4, #132.5, #55.4, #132.6, #132.7
- **Blocked by:** L1, L3, O4
- **Do:** Replace the "stopped working" trigger in `idleThreadPages.ts` with a queue that compares each listed row with the saved copy, for every environment. Allow a one-off page of a running thread to be saved with its cursor. Use `saveLatestPage`, never a subscription. Add a byte budget and eviction to all three stores, and a switch that is off by default.
- **Accepted when:**
  - Cold start with an empty cache saves already idle, already waiting and running threads, waiting ones first, with no thread subscription. (#132.4, #132.5, #55.4)
  - More threads than the former limit stopping together are all saved, and settled and snoozed ones are saved after the rest. (#132.6)
  - Recent and unread threads on every machine are saved, newest messages first, and bytes stay within the budget on a counted link. (#132.7)
  - Eviction spares the open thread, waiting threads and those with entries in the outbox.
  - With the switch off, which is the default, only the pages that were saved before this change are saved, and no copy is removed to make room.
  - A spent budget holds up neither a thread that waits for the person nor one that just finished.
- **Fails without it:** Cold-start story with idle rows: without the change nothing is saved.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### L5: Open a thread that has no copy

- **Closes:** #132.8
- **Blocked by:** L1
- **Do:** Have the server fill the shell's `latestVisibleMessage`, which a stock server always sends as null, with the newest finished message, cut short. Show title, state and that message as a provisional row, then replace it.
- **Accepted when:**
  - The title, state and newest message text are on screen before any thread frame. (#132.8)
  - The provisional row is replaced without a jump or a duplicate.
- **Fails without it:** Client test holding back all thread frames: the text is present.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### L6: Recognise a slow link

- **Closes:** #50.11
- **Blocked by:** M2
- **Do:** One link-quality service in `client-runtime`, fed by existing pings and request round trips, with hysteresis. Expose it on connection state and show it on connection rows and the open thread.
- **Accepted when:**
  - A link with high delay, or with loss heavy enough to hold replies up for a second, is shown as slow and stays connected. Milder loss is not shown, because the rules that catch it also label healthy links. (#50.11)
  - A brief spike does not change the state.
  - No extra traffic is sent to measure.
- **Fails without it:** Fake clock and delays around the threshold: no flapping. Removing the margin fails it.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### L7: Low-data mode: background work

- **Closes:** #121.4, #121.5, #121.11, #121.6, #121.10
- **Blocked by:** L4, L6, C2
- **Do:** A device setting with off, on and automatic, and one service that answers whether a class of work may run now. Gate prefetch, keep-alive subscriptions and mounted extras. Prefetch only waiting requests through L2. Automatic uses system hints where available, else L6.
- **Accepted when:**
  - With the mode on, an idle client sends only keep-alives and fetches only waiting requests. (#121.4, #121.5, #121.11)
  - Large tool output is not fetched until opened. (#121.6)
  - Asking to sync or opening a thread loads it at once. When the link improves, automatic mode ends and what waited resumes in order and within the budget; "on" stays until changed. (#121.10)
  - Sends and answers are never delayed.
  - With the mode off, traffic equals the baseline, and the stock runs of C2 pass with it off and on.
- **Fails without it:** Count requests in M1 with the mode on: background work appears if a consumer skips the service.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. Settings and command palette.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### L8: Low-data mode: attachments, previews and updates

- **Closes:** #121.7, #121.8, #121.9
- **Blocked by:** L7
- **Do:** Show name, kind and size of an attachment until opened, and do not start previews or streamed views by themselves. Add a request for a reduced image only if the server advertises it. Make the desktop updater's metered check and the mobile update check ask the service. An update needed to connect is offered with its size.
- **Accepted when:**
  - No attachment or preview request is made before the person opens it, and opening one loads only that one. (#121.7, #121.8)
  - No update download starts while the mode is active until the person asks. (#121.9)
  - The metered behaviour on desktop is as before when the mode is off.
  - With the mode on, an update that is needed to connect is offered with its size, and nothing of it is loaded before the person agrees.
- **Fails without it:** Browser and mobile component tests: no request before the tap. Extend the metered case in `DesktopUpdates.test.ts` with the mode.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. Only desktop and mobile download updates by themselves.
- **Upstream has the gap:** Partly: upstream skips updates only on some desktop systems.
- **Only the user:** Post the drafted fix or report upstream.

### Routes and health

Serves #50, #94, #138, #139, the address part of #110, and four problems that have no issue yet: a client with many dead routes failed for a long time to reach a busy machine that answered on one of them.

#### H1: Bound the secret store read

- **Closes:** #94.1, #94.3
- **Blocked by:** Nothing.
- **Do:** In `ServerSecretStore`, share one read per name, fail after a limit with a typed error, and do not read a name again while the first read is stuck. Bound how many distinct names can be stuck. A blocked read never reaches the branch of `getOrCreateRandom` that creates a secret.
- **Accepted when:**
  - A blocked secret gives a typed error, and no new key is written. (#94.1)
  - Repeated requests for it hold one thread between them, and unrelated requests complete. (#94.3)
  - It recovers when the read does.
- **Fails without it:** FIFO in place of a secret, requested more often than the thread pool has threads, then an RPC call: without the change it hangs.
- **Surfaces:** Server.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream.

#### H9: Bound path lookups, and keep capacity for other requests

- **Closes:** #94.2, #94.3
- **Blocked by:** U1, H1
- **Do:** Move `realpath`, `stat`, listing and reads of paths outside the data folder in the session scanner into a long-lived helper process that can be killed, following `PeerNameLookup.ts`. Put one process-wide admission limit over the scanner, spawner, folder and disk probes and blocked secrets, leaving threads free for compression. Waits for U1 because upstream reworked the scanner and added another unbounded lookup.
- **Accepted when:**
  - With every probe stalled, an ordinary read and an RPC reply still complete. (#94.2, #94.3)
  - A stalled scan reports partial results and sets the existing `truncated` of its result, which stock clients show. Any other listing that stalls, or finds no room, is an error and never a short or empty list.
  - A helper that stalls is replaced.
- **Fails without it:** A file system layer whose calls never settle, saturating every probe together, then an RPC call.
- **Surfaces:** Server.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream. Optionally confirm against a real stalled network mount.

#### H2: Report blocked paths and permissions on the connection

- **Closes:** #94.4, #50.1, #50.2, #50.6
- **Blocked by:** H1, H9, C1
- **Do:** A service that lists path, operation and since, published as an optional config field and limited to clients with manage access. Add folder checks when a project is added. Show it in the connection diagnosis.
- **Accepted when:**
  - A blocked or denied path shows on the row with its fix and clears on recovery. (#94.4, #50.1, #50.2, #50.6)
  - A client without manage access sees that something is blocked, without the path.
  - A stock client still decodes the config.
- **Fails without it:** Server test with a blocked path and two scopes; the decode check of C1 with the field present.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. Reachable by the environment read tool.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### H3: Show what each route did, and let a refusal win

- **Closes:** #50.10, #50.9, #50.7
- **Blocked by:** Nothing.
- **Do:** Return a map of route to failure and time from `connectOverRoutes` on success as well as failure, keep it in supervisor state, and store the last success with its time. Without it the first transient failure ends the loop over silent routes and becomes the whole explanation. When none works, list all and explain with the one that got furthest: refused, then an error from the machine, then silence. This decides only what is shown. Which failures the supervisor retries stays as it is, since a refusal on one route does not end the tries on a silent one. Record the source of a route when it is saved.
- **Accepted when:**
  - With two routes failing differently and a third connected, both failures are still shown with times. (#50.10)
  - With several silent routes and one that answered with a refusal, the refusal explains the failure and every route is listed. (#50.10)
  - When disconnected, the last working route is shown. (#50.9)
  - Every route says where it came from; older saved ones say it is not known. (#50.7)
- **Fails without it:** Driver test with a silent route first and a refusing one after it: without the change only the timeout is reported.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream.

#### H10: Find the route that works, however many do not

- **Closes:** new-1.1, new-1.2, new-1.3
- **Blocked by:** H3, M1
- **Do:** **Needs an issue.** Three limits combine in the driver: a route check gives up after a fixed short time, so a busy machine counts as silent on every route; each attempt then dials about one silent route; and attempts are spaced by a growing delay. The last working route leads only on the first attempt (`lastRouteId` is consumed). Lead with it on every attempt, dial candidates beside each other with a short stagger and a small limit, give every route its turn within one attempt, let the check only rank routes, accept late answers, and raise the patience of the descriptor and sign-in requests after silence. Follow the same rule where a paired app or a link reads a descriptor (`authorization/service.ts`, `authorization/remote.ts`, `PeerLinks`).
- **Accepted when:**
  - After a drop, each attempt starts with the route that worked last. (new-1.1)
  - With many silent routes and the live one last in the saved order, the first attempt connects. (new-1.2)
  - A machine whose every answer takes longer than the check's limit is connected to and not reported as unreachable. (new-1.3)
  - Pairing with a machine that takes longer to answer than the former fixed limits, reading its description and signing in to it all succeed. (new-1.3)
  - A preferred route that answers in time still wins over one that answers sooner.
  - At most the stated number of sockets is open at once, and losers are closed.
- **Fails without it:** `driver.test.ts` with fake routes and clock: silent routes before a slow live one. Without the change the first attempt fails, and later ones wait for the growing delay.
- **Surfaces:** All clients through `packages/client-runtime`; links on the server.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream.

#### H11: Offer only addresses another device can use

- **Closes:** new-2.1, new-2.2
- **Blocked by:** Nothing.
- **Do:** **Needs an issue.** `resolveBoundEndpoints` already leaves out the benchmarking range. Classify the rest by interface and not by address alone, in `startupAccess.ts`, and leave out virtual machine and container networks on every platform. **A tunnel or point-to-point interface that is not Tailscale's stays in the list.** `mergeLearnedRoutes` drops a learned route that is no longer reported, so leaving it out would take away the only route of somebody who reaches the machine over a VPN of their own, on a stock client too. Report it last, with an optional mark, and let a MearCode client order it after the others. Apply the parts that need only the address in the client's `mergeLearnedRoutes`, since older machines go on reporting them and learned routes are pruned only after a connection. An address a person typed is kept.
- **Accepted when:**
  - Given a fixture of real interface lists for each platform, no address is reported that only this machine can use, and those of a tunnel that is not Tailscale's come last and are marked. (new-2.1)
  - A learned route in the benchmarking range is not tried, and one typed by hand is. (new-2.2)
  - Tailscale, local network and explicitly configured addresses are reported as before.
  - An app that reached the machine over a VPN of the person's own by a learned route still has that route after the update and a connection over the local network, on MearCode and on a stock client.
  - A machine whose only address is on such a tunnel still names it in its pairing link.
- **Fails without it:** `DirectEndpoints` test with a tunnel, a virtual machine bridge and a local network interface on each platform: without the change the bridge is reported on some, and the tunnel is not marked. Leaving the tunnel out fails the case of the learned route.
- **Surfaces:** Server and `packages/client-runtime`; the route list on every client gets shorter or is ordered differently.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### H12: Say that a session has ended, not that the machine timed out

- **Closes:** new-4.1, new-4.2
- **Blocked by:** H3, H10, H7
- **Do:** **Needs an issue.** Reproduce first; the cause is not known. The report: the machine no longer had the client's sessions, the client went on showing a timeout, and pairing again connected it. Two candidates from source: the loop ended at a silent route before reaching the one that would refuse, which H3 and H10 remove, and `probeDirectBearerHandshakeFailure` gives up after the same short limit, so that a slow refusal is reported as a transport error. Build the case in M1: ended sessions, dead routes and a busy machine. Record which it was on the issue, fix what remains, and make the offer the one that H7 has for a saved machine.
- **Accepted when:**
  - The case is reproduced on the build before H3 and H10, or the issue records what was tried and what was ruled out. (new-4.1)
  - With its session ended on the server, the client says so and offers to pair again, on a slow machine and with dead routes saved. (new-4.2)
  - A machine that is only slow is never reported as having ended the session.
- **Fails without it:** Onboarding story with an ended session and a delayed refusal: without the change the failure is a timeout.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** Not known until reproduced.
- **Only the user:** Post the drafted fix or report upstream.

#### H13: Keep answering while the server is busy

- **Closes:** new-3.1, new-3.2, new-3.3
- **Blocked by:** U1, M1
- **Do:** **Needs an issue.** Measure first. `EventLoopMonitor` records that the server was held up and not by what; name the work in progress, process starts in particular. `ProcessLauncher` starts processes in a helper on Linux only. If starts account for the stalls elsewhere, use the helper there too. Make the public description, and the refusal of a token that is malformed or badly signed, answer without the database, the file system or a process. A correctly signed token is judged from its stored row as today: the CLI writes sessions straight to the database without telling the running server, so one the server has not seen is not unknown.
- **Accepted when:**
  - A recorded stall names the kind of work that caused it, and the figures are on the issue. (new-3.1)
  - While many processes start, requests are answered between starts on every platform. (new-3.2)
  - With the database and process starts held, the description is still answered, and so is the refusal of a badly signed token. (new-3.3)
  - A session the CLI issues while the server runs is accepted on its first request. (new-3.3)
- **Fails without it:** M1 with process starts held: ask for the description. Counted in event-loop turns and not in time.
- **Surfaces:** Server and desktop.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream.

#### H4: Name local network, certificate, version and pending causes

- **Closes:** #50.2, #50.3, #50.4, #50.5, #50.6
- **Blocked by:** H3
- **Do:** Add causes for a denied local network permission and an untrusted certificate, read natively on desktop and mobile, and worded as possible on web. Check the open upstream pull request on local network permission first and adopt it if suitable. Assert the existing version and pending causes.
- **Accepted when:**
  - Each cause has its own text and fix, and a likely cause is worded as likely. (#50.2, #50.3, #50.4, #50.5, #50.6)
  - Web never claims a certificate failure as certain.
- **Fails without it:** One case per cause in `diagnosis.test.ts`; each fails if mapped to the generic cause.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream. Confirm the real macOS permission prompt once on an installed build, together with the one in D5.

#### H5: First-run check

- **Closes:** #50.8
- **Blocked by:** H2, H4
- **Do:** Run the same checks as a list after installation and from Settings and the CLI.
- **Accepted when:**
  - A missing permission is listed with its fix and disappears when granted. (#50.8)
  - The check can be run again at any time.
- **Fails without it:** Test with one denied and one granted permission: only the denied one is listed.
- **Surfaces:** Desktop and web, both mobile clients for their own permissions and the connected machine's, and the CLI. Agents can read the result.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### H6: Check a link with its own credential, without exposing it or breaking a link that works

- **Closes:** #138.1, #138.2, #138.3
- **Blocked by:** C2, C3, U2
- **Do:** Make one cheap authenticated request with the link's token, only to an address that TLS or Tailscale verifies (and, from I9 on, through the channel). `isTailnetHost` looks at the text only and is not that check. Decode peers in `packages/tailscale`, and find the CLI inside the macOS application if it is not on the path. A plain address is verified when the backend says it is running, the status says that a kernel interface is used (`TUN` is true, since in userspace mode an ordinary request does not go through the tailnet), the status lists the peer, and the request connects to the tailnet address in the status without a DNS lookup. An unreadable or unknown state verifies nothing. A matching descriptor is not proof, so any other address gives "answers, not checked". An address that cannot be verified gets no credential from the check. **A link that works today must not stop.** `resolve` and `revokeAtPeer` go on as they are for the calls that exist: `PeerMcpClient` (agents' calls, forwarding, delegation, workflows), `RemoteDelegation`, which also reads a peer's capability by itself, `PeerThreadRelay`, `PeerClientPairing`, `ThreadHandoff` with its upload, unlinking, and linking again at an address that the link stores. They send to a stored address once its descriptor matches, also over a forwarded port, to another environment on this computer, with an unreadable Tailscale status and to a stock peer, until I9 moves the link to the channel. Beside `resolve`, add a client for everything new, bound to the verified connection so that no second lookup happens, and give `resolve` a closed list of the callers named here, so that a new kind of call has to use the bound client. **Linking at an address that a person gives stays as it is,** new or again: `peerOrigin` accepts TLS, loopback and tailnet hosts, and `signIn` goes on sending the code there, for `peerLinks.link` from any client, the CLI and the tools. Two environments on one computer and a forwarded port have no other way before I9, or with every feature off. Where the Tailscale status can be read and lists the machine, connect to the address given there. Where it cannot be verified, a MearCode client and the CLI say so before they send, and the server refuses nothing for it. A picked machine whose address came from a list of found machines or a report gets a code only at a verified address. This node adds that mark to what a link request carries, and D5 and D7 set it. The addresses that an app has saved for a machine it is paired with are not among them, and picking such a machine works as today. `answeringAs` refuses loopback for a picked machine, so let it accept a loopback address that this machine's link stores, or linking again from the row fails there. The address dialog, which names no machine, goes on accepting any. Keep a refused credential (401) with the link as a value of its own in the fork table, from every one of these callers. `PeerClientPairing` records no outcome today, and `last_error` is text that `statusOf` does not read. A 403 means that linked environments are off there and is not a revocation. The list shows the refusal until a call is accepted or the link is made again, and a matching descriptor does not clear it. It does not block the next call, since an impostor can refuse too. The row of a link whose addresses are not verified says so and offers to link again with a TLS address alone, which replaces the stored addresses; confirming the key joins it in I9. Give each link an identity in a fork table, new whenever it is linked again, because `linkWith` updates the row under the environment id. `departing` records it, and a move whose link has another one by now asks before it sends anything. First establish which existing request is cheapest and opens no MCP session. Cache briefly and keep the listing's time limit. Report the detail in an optional field beside `PeerLinkStatus`, never as a new status. An unchecked link that answers keeps `reachable` there, since `ThreadHandoff` offers destinations by it, and MearCode clients show the detail in its place. A refused one is `unreachable`. The row opens the link dialog with the machine filled in.
- **Accepted when:**
  - Over a verified address, revoke on one side, then list on the other with no call between: it says revoked. (#138.1, #138.2)
  - Over a stored loopback address, revoke, then list: it says "answers, not checked" and not that it works. After the next call of any existing kind is refused, the list says revoked, also after a restart and while the descriptor still answers. A later accepted call or linking again clears it. (#138.1, #138.2)
  - Linking again from the row restores the link, also at a stored loopback address and after it ran out. (#138.3)
  - Works when the revoking machine is stock.
  - A copied descriptor on a stored loopback address receives no token from a listing.
  - With Tailscale off, a stored plain `ts.net` name or tailnet address answered by an impostor receives no token from a listing and shows "answers, not checked". The same holds when the status cannot be read, when `TUN` is false or absent although Tailscale runs and lists the peer, and when Tailscale runs but the name resolves elsewhere.
  - Every call that links make today works as before over a stored loopback address and over plain Tailscale with an unreadable status, with a stock peer and after a restart: linking again, unlinking, an agent's call, a delegated task, a workflow's call, reading a linked thread, pairing an app, and a move with its upload. This node decides nothing about what a moved thread may start where it arrives.
  - The row of such a link says that its address does not prove who answers. Linking again with a TLS address alone leaves only that address stored.
  - With every optional feature off, two environments on one computer, and two over a forwarded port, are linked for the first time by a person who gives the address, from every client, a stock one included, and from the CLI, and so is a machine at a plain tailnet address when the status cannot be read. A MearCode client says beforehand that the address does not prove who answers. A picked machine whose address was only found is sent no code at an address that is not verified. A new kind of call that takes a link's token without the bound client does not compile.
  - With the bound client, the name answers correctly while the address is verified and points at the impostor for the request that follows: the request still reaches the machine that was verified.
  - A move is cut off, and the machine is then linked again under the same environment id: nothing is sent before a person agrees, and the thread is not marked as departed.
  - A link over TLS, or over plain Tailscale with a readable status, works as before, with a stock peer too.
  - A slow machine does not delay the list beyond its limit.
- **Fails without it:** `PeerLinks.testkit.ts`: revoke, then list. Without the change it says reachable. An impostor behind a `ts.net` name with a stopped Tailscale: a check that decides by the name fails it. A link stored with a loopback address, and a first link made at one: applying the check's rule to either fails it.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. `t3_environment_links` returns the same detail.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### H7: Pairing link for a machine that is already saved

- **Closes:** #139.1, #139.2, #139.3
- **Blocked by:** H3
- **Do:** Give the refusal in `assertKnownAddress` a type carrying environment, label and address. Each entry point offers "Add as a route" (repeat with `expectedEnvironmentId`) or "Pair again" (add, then remove refused routes). Show the address and the claimed name. Cover the add dialog, the pairing page, the desktop link and both mobile clients.
- **Accepted when:**
  - Both choices are in the same dialog and work with the same one-time code, exchanged once. (#139.1, #139.2, #139.3)
  - Pairing again removes refused routes and keeps those that only did not answer.
  - No existing credential reaches the new address.
- **Fails without it:** Onboarding story: refusal, then success with the same code and one exchange in total.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### H8: Keep a link's addresses current

- **Closes:** #110.2
- **Blocked by:** H6
- **Do:** After an authenticated exchange over a verified address, learn the addresses the machine reports. Take only `https` ones, since H6 can find a plain Tailscale address unverified when it is used. Refuse loopback, link-local and metadata addresses. A new address replaces a working one only after it has worked. Plain addresses, Tailscale's included, follow in I9.
- **Accepted when:**
  - When a tunnel address changes and another stored address still works, the link goes on without linking again. (#110.2)
  - A link over an encrypted address whose peer reports a plain one, a `ts.net` name included, sends nothing in clear.
  - A stranger at an old address cannot change the list.
- **Fails without it:** `PeerLinks.testkit.ts`: change the tunnel address and see the next calls succeed. Taking any reported address fails the plain address case.
- **Surfaces:** Server; the addresses show on every client's link list.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

### Run and queue liveness

Serves #57, #51 and #48.

#### R1: Scheduled tasks respect a move

- **Closes:** #89.3
- **Blocked by:** Nothing.
- **Do:** Two defects in `ScheduledTaskService`, both read from source: the gate script runs for a thread that has moved away, and a task due while a move is in progress records a failed run. Check ownership before the gate script, and treat a move in progress as not due yet, an accepted webhook delivery included. If the thread has then moved away, the delivery is recorded as failed with that reason.
- **Accepted when:**
  - No gate script process starts for a moved thread. (#89.3)
  - A task due during a move is postponed without an error.
- **Fails without it:** `ScheduledTaskService.schedule.test.ts`: count processes for a moved thread; without the change there is at least one.
- **Surfaces:** Server.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream.

#### R2: Show why a queued message is waiting, where it is and who sent it

- **Closes:** #48.1, #48.2
- **Blocked by:** Nothing.
- **Do:** One pure function in `packages/shared` for the wait reason, used by `startNextQueuedRunOnce`, the projection, `t3_queue` and the clients. Position counts every lane. Add an optional position, reason, sender and time to queue entries. Store the cause of a hold as an optional field beside `queueHeld`, at every place that sets it, such as a Stop, a failure, a missing worktree or a restart. A message that joins a held queue takes the cause it finds. A Stop replaces the cause of every message that is already held, which `holdStoppedThread` now skips. A hold with no recorded cause is shown as held, without a reason.
- **Accepted when:**
  - For each reason the starter can stop on, the shown reason is the same. (#48.1)
  - Position counts automatic notices ahead and names them, and the sender is shown. (#48.1)
  - Agents receive the same fields. (#48.2)
- **Fails without it:** Table test over the starter's exits: an exit without a reason fails to compile or fails the test.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. `t3_queue`.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### R3: Show every hold and the way to release it

- **Closes:** #57.8
- **Blocked by:** R2
- **Do:** Hold and release exactly what is held and released today, for every cause: this node only shows it. A restart goes on putting back a run that the provider had not accepted, first in line, and holding every message a person had queued, in order, whatever becomes of the cut turn. What it sends again by itself today (`resendCandidates`: a new thread's first message after an orderly shutdown, and what agents, schedules and workflow steps had sent) it still does. `releaseUnattendedHolds` stays, so what agents and schedules sent goes on once the thread's newest run completes. What a person queued waits for that person: resuming the queue, starting one message, sending a new one, or a Retry that makes the missing worktree. A provider limit is not a hold but a wait that `usageLimitHoldsQueue` works out, and the queue goes on once the limited thread has been continued, by a person or by automatic resuming, as today. On every client, show a held thread that has nothing running as held, with the cause that R2 stores, how many messages wait, and `queue.resume` as the release action. Where that command is refused, as while a worktree is still missing or the thread is at its limit, show in its place the step that has to come first. The composer says how many held messages a send will run and offers to cancel them.
- **Accepted when:**
  - After a Stop, a failure, a disabled provider and a restart, a held thread with nothing running shows on every client that it is held, the reason wherever one was recorded, and an action that lets the queue go on in order. (#57.8)
  - In a thread that already has turns, the server restarts while the first of two messages is starting: it is put back first and both are held. Releasing them runs them in order. (#57.8)
  - A turn with a message queued behind it is cut by a restart, one case each: it is continued and completes, continuing is turned off, the loss limit is reached, and it had only waited for an answer, which then arrives or is dismissed. The message stays held until a person releases it or sends.
  - A restart during worktree setup leaves the second message held, and the action offered is Retry. The message never starts in the project's own checkout. (#57.8)
  - A completed run after a failure, on any provider, leaves what a person queued held. Behind a provider limit, the thread shows the wait and offers to continue, and the queue goes on when it does today.
  - What an agent or a schedule sent is released by the same runs as before this change.
  - A stock client's send runs the held messages, as on a stock server.
- **Fails without it:** `QueueAndHolds.story.ts` for what stays, with the case of each cause added, and a test of each client's queue that a held thread shows its reason and action: without the change the reason is missing.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. Queue tool.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### R4: A held occurrence does not stop a schedule

- **Closes:** #57.9
- **Blocked by:** R2, U2
- **Do:** When a timed occurrence falls due, replace a waiting or held timed one with it and record the older as skipped. In the same transaction give the new run the `queuePosition` of the one it replaces, since an ordinary dispatch puts it last. Webhook deliveries and "Run now" neither replace nor are replaced, and only the key that a person set on the task for collecting posts merges deliveries, as today: each delivery has its own payload and its sender was told that it was accepted. `unfinishedOccurrence` matches queued runs by `scheduledTaskId` alone, so record in a fork table what triggered a run and count only timed ones there. One with no recorded trigger is not replaced, and neither is one that a person changed with `queued-run.edit`, which no longer counts as timed.
- **Accepted when:**
  - A schedule with a held occurrence runs at its next time. (#57.9)
  - At most one timed occurrence waits, and the skipped one has a reason.
  - Two timed tasks post to one thread, and each turn takes longer than the interval: both go on running, in turn.
  - Two webhook deliveries with different payloads that wait behind a running turn both run, and two that share the task's collecting key run as one. A "Run now" that waits when the next timed occurrence falls due runs as well as that one.
  - A person edits a waiting timed occurrence, and the next one falls due: both run, the first with the person's text.
- **Fails without it:** `ScheduledTaskService.schedule.test.ts`: hold one occurrence and advance the clock; without the change later ones are skipped.
- **Surfaces:** Server; the task list on every client and the scheduled task tools.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### R5: Tell the sender about a cancelled or long-waiting message

- **Closes:** #48.7, #48.8
- **Blocked by:** R2, A8
- **Do:** Notify the sending thread through the existing notification lane, once for a cancellation and once at a named waiting limit. For a person's message that somebody else cancelled, an agent or another client, show in the thread who did and the text, since a cancelled queued message is hidden from the transcript.
- **Accepted when:**
  - A cancellation and a long wait are each told once, and the notice survives a restart. (#48.7, #48.8)
  - A sender that cancelled its own message is not told.
  - An agent cancels a message that a person had queued: the thread says so on every client, and the text can be copied.
- **Fails without it:** Cancel an agent's queued message and expect one notice in its thread.
- **Surfaces:** Agent threads on every client, and scripts through the queue command.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### R6: Detect quiet and never-started runs

- **Closes:** #57.1, #57.2, #57.3, #57.5
- **Blocked by:** R2, U2
- **Do:** Record last provider activity per active run and derive the states on the liveness page, with one bound over preparing and starting for every provider. Show the state on the thread row and card with its actions. Reuse the existing usage-limit recovery. Leave alone an adapter that ends a turn because its own request went unanswered, as the Claude and Codex adapters do.
- **Accepted when:**
  - A run whose provider emits nothing is shown as quiet with what was last seen, and this state never stops it. (#57.1)
  - A provider limit is shown as such, with its reset time where the provider gives one. (#57.2)
  - A start that never completes is reported for every adapter. (#57.3)
  - Retry, move and switch provider each work from the card, and appear only where possible. (#57.5)
  - An adapter that ends an unanswered request reports a connection failure and not a quiet run.
  - A long command shows as running and names the command.
- **Fails without it:** `ProviderTurnStart.story.ts` with a provider that never starts: without the change it stays "starting".
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. Thread status and task status tools.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### R7: Report a child's failure as a failure

- **Closes:** #57.4
- **Blocked by:** R6
- **Do:** Add a typed failure (class, message, reset time, retryable) to the delegated task result and `task_status`, separate from any text the child wrote, and label the wake text.
- **Accepted when:**
  - A child that hits a limit gives the parent a failure with the reset time, not an answer. (#57.4)
  - Text written before the failure is kept and marked.
- **Fails without it:** `DelegatedTasks.story.ts`: end a child with a provider error; the result must not be its answer.
- **Surfaces:** Subagent cards on every client; delegation tools.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### R8: Context too large and failed compaction

- **Closes:** #57.6, #57.7
- **Blocked by:** R6
- **Do:** Give both their own failure class, carried as an optional field because the existing set is closed, with compact, fresh session and new thread as actions.
- **Accepted when:**
  - Both show their own message and actions, for every adapter that reports them. (#57.6, #57.7)
  - A stock client still decodes the failure.
- **Fails without it:** `ClaudeAdapter.test.ts` with each end reason: without the change both fall into a general class.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. Task status tool.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### R9: Continue a turn whose stream closed

- **Closes:** #51.5, #51.6, #51.3
- **Blocked by:** O1
- **Do:** Write the story first: end the provider stream, then restart the server. If confirmed, mark such runs as cut by loss instead of failed and send them through `RestartContinuation`, within its existing loss limit. Do the same when only the provider process exits. Two stories in `RunExecution.story.ts` assert the failure on purpose: read why, and change them with the reason.
- **Accepted when:**
  - The turn continues by itself after a restart, with no message from the person. (#51.5, #51.6)
  - It also continues when only its session ended. (#51.3)
  - A turn stopped by a person does not continue, also when the Stop came after the cut, whether the server restarted or only the provider's process ended, and from every client and the interrupt tool. Neither does one in an archived, settled or snoozed thread, or one whose provider is gone, and each says why.
  - Repeated losses stop at the limit and say so.
- **Fails without it:** `RestartAndRecovery.story.ts`: close the stream before the restart. Expected to fail before the fix.
- **Surfaces:** Server; the state shows on every client.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream.

#### R10: A turn waiting for a person survives a restart

- **Closes:** #51.1, #51.4, #51.6, #51.2
- **Blocked by:** U1, R9
- **Do:** `restartContinuationBlockReason` refuses a turn that was waiting on an approval, a question that the restart expired or a secret. Continue it instead, in every thread and in delegated children: keep a child's task open, expire the old request and let the turn ask again. **A question that the restart keeps** as a message-mode one is different. `ProviderRuntimeRecoveryService` passes `restartContinuationRun` the state from before its own changes, where that question is still live and pending, so the turn is refused in the same pass. Keep that result and make it a decision of its own: if nothing else was asked, the turn does not continue, the question stays open, and its answer starts the run that goes on with the work. If an approval, a question that expired or a secret was waiting as well, the turn continues, and the kept question stays open beside it. Upstream's merge already keeps children with open questions. An answer to an expired request is refused; O8 says what the card of a stored one shows.
- **Accepted when:**
  - A child waiting for an answer or an approval keeps its task open for the parent and finishes after the restart, without being briefed again. With a kept question it goes on when the answer arrives. (#51.1, #51.4)
  - A thread and a child each wait for nothing but a live question: after the restart the question is open once, nothing runs, and its answer starts one run that goes on with the work. With an approval waiting beside it, the turn continues and the question is still open, once. (#51.6)
  - An ordinary thread waiting for an approval asks again after the restart, and the old request cannot be used. (#51.6)
  - Lost background work is listed for the continued turn. (#51.2)
  - With continuation turned off, the thread says that it was cut and offers to continue.
- **Fails without it:** Restart with a thread and a child in each waiting state; without the change the approval cases are cancelled.
- **Surfaces:** Server; request cards on every client.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream.

### Agent tools

Serves #70 and the scripted parts of #48. Every node that changes tool text runs the repository's evals before and after.

#### A1: Smaller replies, paging and chosen fields

- **Closes:** #70.1, #70.2
- **Blocked by:** U1
- **Do:** Start from upstream's compact rows. Page `list_scheduled_tasks` and the other lists without a cursor, lower list byte caps, and add a `fields` choice to list inputs with defaults decided from measured sizes. **The new defaults are for an agent in a thread here only,** which is the test that `threadListRowFor` makes (`scope.thread`). A link, the CLI and an outside client may decode the reply with an older schema: `PeerMcpClient.call` uses the caller's own, so a new cursor is dropped without an error and one page looks like the whole list. Unless they name a page size, they get the limits, caps and fields of today. That is the whole list where the stock result has no field that says more follows: `list_scheduled_tasks`, the list of `t3_pending_request`, the status of `t3_thread_transfer` and `t3_mcp_servers_read`. The other lists that take an `environmentId` have a cursor or a count of what was left out in stock, and `t3_thread_search` says that it is not exhaustive and returns no fewer matches than today. Decide each list tool in one typed table, so that a later one cannot be forgotten. Make every new result field optional, since a stock reply lacks it. For an agent here that lists over a link, `PeerForwarding` names the default page size. If the other machine refuses the argument, or `fields`, ask again without it, as `readNewestOrRetry` does for `beforePosition`, and pass the whole reply on.
- **Accepted when:**
  - For an agent in a thread here, every list tool has a page size and a cursor, and default replies for a large fixture fit a stated budget. (#70.1)
  - Asking for a field returns it. (#70.2)
  - A stock machine lists more scheduled tasks over a link than fit on one page and gets all of them. The same for every list whose stock result cannot say that more follows.
  - Decode the default reply of every list tool to a link, to the CLI and to an outside client with the schemas from before this change: it is complete, or a field that they know says that more follows, and no field that is set is missing. A list tool without an entry in the table does not compile.
  - An agent here lists the tasks of a linked machine: from one with this change it gets a page and a cursor, and from a stock one the whole list, also when it named a page size or `fields`.
- **Fails without it:** `OrchestratorMcpService.test.ts`: size of each list on a large fixture; without the change the scheduled task list has no bound. Give a link the same default page: the case of the stock machine loses tasks without an error.
- **Surfaces:** Agent tools.
- **Upstream has the gap:** Partly: upstream has compact thread rows, not the rest.
- **Only the user:** Post the drafted fix or report upstream.

#### A2: Mute remarks on a pull request watch

- **Closes:** #70.3
- **Blocked by:** U1, U2
- **Do:** A stored filter on the watch: all, people only, none, plus muted authors. Checks, requested changes and merges still wake it.
- **Accepted when:**
  - A bot comment does not wake a watch set to people only. (#70.3)
  - Existing watches behave as before.
- **Fails without it:** `pullRequestWatch.test.ts`: a bot remark with the filter must not wake.
- **Surfaces:** Watch tool; the watch's card on every client.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### A3: Accept thread links, and follow moved threads

- **Closes:** #70.4, #70.5
- **Blocked by:** Nothing.
- **Do:** Decode a link into environment and thread at the schema boundary, before any access check. Follow a moved thread automatically for reads. A send returns the destination ids and is not forwarded.
- **Accepted when:**
  - Every tool that takes a thread id takes a link. (#70.4)
  - A read of a moved thread returns the destination and says so, and a send names the destination to send to. (#70.5)
  - A link to another machine is routed as that machine, under the caller's own link.
  - A caller fenced from a thread is refused the same way by link or id.
- **Fails without it:** `threadAccess.test.ts`: a link to a thread the caller may not read is refused. Resolving after the check fails it.
- **Surfaces:** Agent tools and CLI.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### A4: Waiting on finished background work

- **Closes:** #70.6
- **Blocked by:** Nothing.
- **Do:** Return finished, waiting and unknown items separately from `t3_background_wait`.
- **Accepted when:**
  - A finished task returns its state as success, and a mixed request reports each item. (#70.6)
  - An id never listed is still an error for that item.
- **Fails without it:** Tool test with one finished and one unknown id: without the change both fail.
- **Surfaces:** Agent tools.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### A5: Make sends over a link safe to retry

- **Closes:** #70.7
- **Blocked by:** U2
- **Do:** Create a `clientRequestId` on the forwarding side when absent, retry once in `peers.call` with it, and return it with an unknown outcome. Derive the forwarded key from the sending thread and not from `scope.requestNamespace`, which is new for each session; callers with no thread keep the session, and an unknown outcome tells them that the key ends with their sign-in. The target scopes the key once more, by the session of the link (`client:<sessionId>` in `McpOAuth.ts`), so it no longer matches after linking again. Before the first attempt store the sending thread, operation, key, target, a hash of what is sent and the link's `secret_name` in a fork table. Refuse a repeat of the key with another hash. If the stored link is not the present one, send nothing and say that the message may already be there. Remove a record when the call was refused, and one whose key was made here when its outcome is known. Do this in `PeerForwarding.forward`, for every forwarded tool that takes a `clientRequestId`, launches and `RemoteDelegation` included. The link and hash checks apply only to calls that create something (a send, a launch, a delegated task). A call that stops something, `t3_thread_interrupt` from a delegation's follower included, is always sent with what it names now, over whatever link exists. Correct the message that tells agents not to repeat.
- **Accepted when:**
  - A reply lost after commit gives one message, and an unknown outcome names the key to repeat with. (#70.7)
  - Restart the sender after the loss and repeat with that key: still one message.
  - Lose the reply, link the machines again and repeat with the key, with one made here and with one that the caller chose: no second message, thread or run, and the result says why. After a refusal the key can be used again. The same for a send, a launch and a delegated task. (#70.7)
  - The same key with another text is refused and nothing is sent, for a send, a launch and a delegated task.
  - A Stop of a delegated task whose request and retry were lost is delivered by the next attempt, after linking again and after a queued follow-up started. (#70.7)
  - A key that ends with the sign-in of a caller without a thread says so.
  - Works to a stock target, whose handling of the key already exists.
- **Fails without it:** `PeerMcpClient.test.ts`: drop the reply after commit, then retry. Without a key it duplicates.
- **Surfaces:** Agent tools and CLI.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream.

#### A6: Messages between sibling tasks

- **Closes:** #70.8
- **Blocked by:** Nothing.
- **Do:** Source shows no rule against it, but a child is not told that it has siblings. Give each child its siblings' ids, keep a test on the refusal for a provider's internal subagent, which already names its parent thread, and fix whatever else the story finds.
- **Accepted when:**
  - Two tasks delegated by one parent can message each other, on one machine and across a link. (#70.8)
  - The message is marked with its sender.
  - Permission ceilings still apply.
- **Fails without it:** Story: a delegated child's brief names its siblings. Without the change it does not.
- **Surfaces:** Agent tools; sender shown on every client.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream.

#### A7: Read a long thread at the cost of a page

- **Closes:** #70.9
- **Blocked by:** U1
- **Do:** The read of a long thread already takes only its recent and active runs. The read of one's own child, which also acknowledges the child's results, still loads every run and context transfer. Load only those that the acknowledgement needs beside the page. Count the rows read for one page, keep that count as the check, and bound whatever else grows.
- **Accepted when:**
  - Rows read for one page do not grow with the thread's length, for one's own child as well. (#70.9)
  - The page holds the same items as before, and says in the same fields that more follows, for a stock machine too.
- **Fails without it:** Count rows read for a page at two lengths: the counts must match. For one's own child they do not without the change.
- **Surfaces:** Agent tools.
- **Upstream has the gap:** Partly. The read of one's own child still grows there.
- **Only the user:** Post the drafted fix or report upstream.

#### A8: Queue command, send mode and the reason in the result

- **Closes:** #48.3, #48.4, #48.5, #48.6
- **Blocked by:** R2, U2
- **Do:** `thread queue list`, `cancel` and `move`, and `--mode` on `thread send`. Record at dispatch why an automatic send queued, and return it. Say that `queue` waits for the whole turn.
- **Accepted when:**
  - Scripts can list, cancel and move queued messages and choose a mode. (#48.3, #48.4)
  - A queued automatic send says why. (#48.5)
  - The tool text says that `queue` waits for the whole turn, and the evals show no worse tool use. (#48.6)
- **Fails without it:** `cli/thread.test.ts` and `ThreadManagementService.test.ts`: without the change the result has no reason.
- **Surfaces:** CLI and agent tools.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

### Identity and channel

Serves #131. Later chains depend on it, so it starts early even though it shows little by itself. No setting that a person can reach turns the channel on before I7 has merged.

#### I1: Move to supported `@noble` majors

- **Closes:** #131.6
- **Blocked by:** Nothing.
- **Do:** Upgrade `@noble/curves`, `@noble/ciphers` and `@noble/hashes` through the package manager to releases the maintainer supports that are older than the release-age limit. Fix import paths. Record which audits cover which versions.
- **Accepted when:**
  - The lockfile holds no unsupported major of these packages for the project's own use. (#131.6)
  - Existing signing, proof and token tests, and published vectors for each primitive, pass on server, web and both mobile clients.
- **Fails without it:** A check of the lockfile against the supported majors, which is red before the upgrade.
- **Surfaces:** All, through shared packages.
- **Upstream has the gap:** Yes: the same pins.
- **Only the user:** Post the drafted fix or report upstream.

#### I2: Machine identity key

- **Closes:** #131.1
- **Blocked by:** H1, I1
- **Do:** An Ed25519 key in the secret store, created once and fail-closed, its public half in the descriptor, and a fingerprint of 20 bytes shown in Settings and the CLI. Separate from the T3 Connect key. Port `identity.ts`, `signedMessage.ts`, `crypto.ts` and `errors.ts` from the backup branch `backup/main-before-rebuild-20261222`, with a signing context for each purpose.
- **Accepted when:**
  - The key survives a restart and an update, and a blocked secret store never leads to a new one. (#131.1)
  - A copied database without secrets gets a different key.
  - A signature for one purpose fails for another.
  - Stock clients still read the descriptor.
  - When only this key cannot be read, the descriptor leaves it out, the fault is reported, and everything that needs no key works.
- **Fails without it:** Restart and copy tests; accepting any context fails the purpose test.
- **Surfaces:** Server; fingerprint on every client and in the CLI.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### I3: Carry, keep and confirm a machine's key

- **Closes:** #131.2, #131.3, #115.14
- **Blocked by:** I2, H7, C2, C3, U2
- **Do:** Carry the key in the fragment of the pairing link; save it on the environment and the peer link. Keys read from existing connections are stored unconfirmed, and a later read of another key is shown and never replaces the stored one. Show both fingerprints on a mismatch and send nothing. **Remember what is dropped.** Whenever an app or a server drops a machine, by any way, write its environment id and the key it had, if one is known, with how it was dropped, in a record of its own: beside the catalogue in the app, in a fork table on the server. `removedEnvironmentIds` is not enough, since it holds no key and `forgetRemoved` empties it at a T3 Connect sign-out; it goes on doing what it does. A person's own pairing or linking replaces the entry and is never blocked by it; a removal record, which N2 adds, is checked separately. On a MearCode client and the CLI another key shows both fingerprints first; a stock client that links again after a rebuild gets through as today. A T3 Connect listing adds a machine back as today only if it shows the remembered key or none is remembered, and is offered with both fingerprints otherwise. N1 to N3 check introductions against this record. **One function decides whether two mentions of an environment id are the same machine,** by the rule on the identity page. A mention has the id, the key that its source holds for it if that is confirmed, and how it got here. The function is in `packages/shared`, for the clients and the server. Give each entry of a machine's list of links, `peerLinks.names` included, the confirmed key as an optional field, so that a client can judge what it reads through that machine. Move every place to it that goes by the id alone: `resolveLinkedThreadOpen`, where the app's own connection wins over the link; `movedThreadCopyKeys`, which hides a moved thread as soon as the place it moved to is listed; `buildFleetGraph`, whose nodes are `env:<id>`; following a moved thread; the origin of a thread, the sender of a message and links to threads; notifications; and the T3 Connect listing. `remoteChild` of a delegated task and the environment of a workflow step hold an id, and `links.get` finds whichever link has that now: store the link's key beside them, and beside the `departed` state of a thread that the existing move hands over, which clients get in an optional field. If the present link of a task or step has another key, read, send and stop nothing there and end the task as one whose machine was replaced. Where either side has no confirmed key, the machine that a person added goes on being the one meant, as today, unless it shows another key than the other side has confirmed. A lint rule keeps other code from comparing or filing by another machine's id without the function. **A code that a linked machine fetched,** by `peerLinks.pairClient` or `peerLinks.pairLink`, was not moved by the person: its key is stored unconfirmed, and no code is sent if the address shows another key than that machine's link has. **A machine that shows no key** is not one that shows another key: it is a stock release or an older build of this one, or its key cannot be read, and is used as today unless it is known to offer the channel. Confirming an unconfirmed key and accepting a new one when pairing again are the same step, on every client and in the CLI. This compares keys read from the public description, which catches a wrong address and not an attacker in the middle; the code says so where it is used, and proof inside a channel comes with I6. State the exception for trust decisions in `docs/internals/18_client-parity.md`.
- **Accepted when:**
  - A link that names a key leaves that key pinned on every client. (#131.2)
  - A key that the machine itself offers, and one that another machine names in its links or fetched with a code, is never used as a pin without a person. (#131.3)
  - An app is paired with A, whose link names B with one key, and has a saved machine that uses B's id with another. A thread of B that is read through A, one that moved there, a delegated task, a message's sender and a link in a thread of A all lead to B over A's link and never to the saved machine, the moved thread stays in the list, and the map shows two. The same whichever the app had first, on every client. With the same key everything opens as today. So it does where the saved machine is a stock one or was paired before keys existed and has none, or where A knows none.
  - A linked machine is replaced by one with another key under the same id while a delegated task and a workflow step run there: nothing of them is read from or sent to the new one, and both end with that reason. Linked again with the same key, or a stock one without any, they go on.
  - Where two machines have one name, each shows how it was added.
  - A server holding another key than the link names is sent no code. (#115.14)
  - A machine rebuilt with a new key can be used again after a person has paired it again, without removing it first.
  - An unconfirmed key can be confirmed, and until then nothing that needs a pin uses it.
  - A session that holds `access:write` but not every scope of the links and apps that rest on a key can neither confirm nor accept one, and the stored key stays.
  - A stock client ignores the extra part and pairs, and a stock link without a key still works.
  - Opening a pairing link for a saved machine whose address shows another key than the pin offers to accept the key and then pair again, and does not offer the address as a route.
  - Remove a machine from an app by hand, by its last route and by signing out of T3 Connect, and unlink one from a server: the id and the key are remembered each time, and a T3 Connect listing or a pairing link that names the id with another key shows both fingerprints before anything is saved.
  - With every optional feature off, removing or unlinking a machine and adding it again works as before from every client, a stock one included, and signing in to T3 Connect again brings back the account's machines.
  - A pinned machine is started with a stock release or an older build of this one, which publishes no key: apps and links go on using it.
- **Fails without it:** Server with the wrong key: count requests carrying the code; must be none.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. CLI. Agents can see the state but not change it.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### I4: Handshake and record layer

- **Closes:** #131.6, #131.4
- **Blocked by:** I2
- **Do:** Port `noiseCore`, `noise` and `cipherState` from the backup branch beside what I2 ported, in one shared module with the lint rule that keeps cryptography there. Handshake key certified by the identity key with I2's signing, short-lived and renewed. Limit records before the counter could repeat. A bench screen in development builds of both mobile clients measures handshake and record cost for a typical thread page. If it is too slow on Hermes, supply the primitives from a native module behind the same interface, here and before the review.
- **Accepted when:**
  - Published cacophony and snow vectors pass on Node, in browsers and in Hermes. (#131.6)
  - Changing, dropping, repeating, swapping or truncating any record ends the channel. (#131.4)
  - The first message cannot carry data.
  - An expired or wrongly signed certificate is refused, and a clock that is off is told apart from a wrong key.
  - The choice between JavaScript and native primitives is recorded with the figures, and a physical device is recorded as measured or not.
- **Fails without it:** The published vectors; each mutation test fails if its check is removed.
- **Surfaces:** Shared package, and a development screen in mobile and mobile-nitro.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Connect one physical low-end phone and accept its trust prompt.

#### I6: Channel endpoint, streams and proof of identity

- **Closes:** #131.4, #131.5
- **Blocked by:** I3, I4, M1
- **Do:** A WebSocket route under `apps/server/src/peer/` that ends the channel and hands structured request and socket streams to the server's own router. Prove in the first slice that this works without the old HTTP parsers; only if it fails, port them. Port `mux.ts` and `channelWebSocket.ts`. Compress each message before sealing. A linking server proves its key with a signature over the channel's handshake hash, as `signMeshInitiatorHello` did, and the link's session records it. The inner name for DPoP is derived from the target's key and refused outside a channel. Origin rule, handshake deadline and a limit for each source. A small public route answers a random value with a signed statement, under a signing context of its own, that this machine offers no channel now, and refuses while it does. It is there with every feature off, since that is when it is needed. The route exists only while a feature needing it is on, and no released feature does before I7.
- **Accepted when:**
  - A test client reads the descriptor, pairs and opens a thread through the channel, under the same permission checks as outside it, compressed inside and with cut-off reported as cut-off. (#131.4, #131.5)
  - A machine in the middle that forwards the proof of one server to another is refused, and a DPoP proof made for one target fails at another.
  - An inbound session can be found by the identity it proved.
  - Compression never spans messages.
  - A large stream does not delay an approval.
  - With features off the route does not exist.
  - Asked with a random value, a machine whose features are off signs that it offers no channel. One that offers it refuses, also when the question was passed on by a machine in the middle, and a statement made for another value is refused by the asker.
- **Fails without it:** M1 with a forwarding machine in the middle: signing a server nonce instead of the handshake passes a wrong-key test and fails this one.
- **Surfaces:** Server.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### I8: Clients use the channel, and do not fall back

- **Closes:** #131.7, #131.9
- **Blocked by:** I6, H6
- **Do:** A channel transport in `client-runtime` for web, desktop and both mobile clients, used for a pinned machine on an address that neither TLS nor Tailscale verifies in H6's sense. A phone or web page cannot ask Tailscale, so there a plain Tailscale address counts as not verified. The requirement is kept with the pinned machine: known from the pairing link, which says so beside the key, from a signed statement, or from one channel that worked. Where the pairing link says that the machine offers the channel, spend its code inside the channel, or over an address that is verified in H6's sense. Where the link names a key and does not say so, spend it as today after I3's comparison of the key: every pairing link names a key from I3 on, while a machine offers no channel before I7 or with its features off. A server never refuses a code because of the address it came by, since a stock client cannot use the channel. When a machine known to offer the channel no longer does, ask I6's route and, after a valid answer, go back to the routes from before; otherwise ask the person. Say on web what the channel cannot protect.
- **Accepted when:**
  - With the offer removed from the public description before first use, or at an address never seen before, nothing goes in clear without agreement or I6's signed answer. (#131.7)
  - The interface and the user documentation say what the channel does not hide. (#131.9)
  - Every client pairs, lists and opens a thread through the channel.
  - A stock target keeps its existing routes.
  - A code whose link says that the machine offers the channel is spent at a verified address as today, and at any other only inside the channel. With the offer removed on the way, no code is sent.
  - An app's routes from before go on as they were until a feature that needs the channel is on.
  - With every optional feature off, each client pairs from a pairing link of this build, which names a key, over a plain local network address, over loopback and over a tailnet address, and a machine that shows another key than the link names is sent no code. The same runs on the release that has this node and not I7.
  - Turn on a feature that needs the channel, connect an app, and turn it off again: the app goes back to its plain routes without a question. With the machine replaced by a stock release it asks once, and goes on after the person agrees. With the machine still offering the channel and the offer removed on the way, nothing goes in clear.
  - A stock client pairs over a plain local network address with a machine whose features are on.
- **Fails without it:** Strip the offer in M1's proxy before first use: any request in clear fails the test.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### I9: Links use the channel

- **Closes:** #110.2
- **Blocked by:** I8, H8
- **Do:** The same transport in the server for every call of a link, those in H6's list included, once the peer's key is pinned and it is known to offer the channel in I8's sense. Until both hold, the calls in H6's list go on as they were, and so does linking at an address that a person gives. When both hold and the machine then stops offering the channel, ask I6's route before the next call: after a valid answer the calls go on as before the channel was known. Without one, nothing is sent, and the link's row and the CLI offer to agree by hand or to link again. The link's row offers to confirm the key as the other way to end the exposure. The server gives its own proof of identity, recorded on the target whatever address the link otherwise uses. H6 checks a pinned machine through it. H8 then also takes plain private and Tailscale addresses, for use through the channel only. A new address from any source is added to a link once the machine has proved the pinned key there. This is the one place that adds a found address, and D5, D7 and D8 feed it. A link records the key that its peer proved in a channel.
- **Accepted when:**
  - When every stored address has changed and a new one is found, the link goes on after the pinned key is proved there, without a pairing link. (#110.2)
  - A link over plain local addresses works, and its token never appears in clear.
  - A machine that shows another key at a new address is not added.
  - A link over a forwarded port goes through the channel once the peer's key is pinned and it offers one: the list then says that it works, and an impostor at that port receives no token and no byte of a thread from any call. Before that, with a pin and no channel offered, and to a stock machine, the link works as it did.
  - The key that a peer proved in a channel is recorded with the link, and one that it only publishes is not.
  - Two machines are linked over a stored loopback and a plain tailnet address, one turns on a feature that needs the channel and off again, and nobody is present: an agent's call works in each of the three states. With the offer only removed on the way, the call sends nothing and the row says why. With the machine back on a stock release, the row offers to agree by hand, and the link then works.
- **Fails without it:** `PeerLinks.testkit.ts`: move the peer to a new address and offer that address; an impostor at it receives nothing.
- **Surfaces:** Server; the state shows on every client's link list and in `t3_environment_links`.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### I7: Independent review of the channel

- **Closes:** #131.6
- **Blocked by:** I4, I8, I9
- **Do:** Give the code, the pattern and the design to a reviewer that did not write it, with no conclusions attached. Fix findings with a test each. State in the user documentation that the channel is unaudited, and reword #131's "audited library" clause.
- **Accepted when:**
  - Every finding is fixed or answered with a reason, and the user documentation says what has and has not been reviewed. (#131.6)
  - A check in CI fails a release in which a user-reachable setting needs the channel and the recorded review does not cover its code.
- **Fails without it:** One failing test per confirmed finding.
- **Surfaces:** Documentation.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Decide whether to pay for a professional audit; nothing here waits for it.

### Reports, discovery and introductions

Serves #118, #111, #140, #110, #109 and #115.

#### D1: Report links, and show every link on the map and the list

- **Closes:** #118.1, #118.2, #115.1, #118.3, #118.4, #118.5, #131.3
- **Blocked by:** I3, H6, M1
- **Do:** Each server signs its own links with a rising number and keeps the newest per origin. A read route for links returns all it holds. Off by default, follows the linked environments policy. Fields as on the discovery page; never `urls` or `lastError`. Before signing, learn the highest own number that peers hold and go past it. Bound unpinned origins for each linked machine, and say in the reply when some were left out. An origin is its key, and a link in a report names its target by id and by the key that the reporter has confirmed, or by none; the graph joins two only by I3's function, so a machine that was paired before keys existed stays one node. Feed the result into `buildFleetGraph` and use it for the list too.
- **Accepted when:**
  - Every link shows its direction, its access level and whether it works, was not checked or was refused. (#118.1)
  - A ring and a line of machines settle with every link present once. (#118.2, #115.1)
  - A stopped machine is unknown with the time it was last seen, which looks different from having no links. (#118.3)
  - No field can hold an address: a seeded error containing one does not appear. Reading a report grants nothing. (#118.4)
  - Turning reports on needs `access:write` and `access:read`.
  - Map and list agree for the same fixture, when connected to only one machine. (#118.5)
  - An unpinned origin is marked as hearsay with its source, and no key that a report names becomes a pin. (#131.3)
  - An unpinned machine signs a report that gives a known machine's id as its own, and one that names links of that id with another key: the known machine's node, links, state and stored report stay as they were, and the other is shown beside it. The same when that report came first.
  - A server restored to an older number is heard again after its next report, and two different reports with one number are shown.
  - Off: no route and no traffic.
  - Beyond the bound on unpinned origins, the map and the list say that some were left out.
- **Fails without it:** M1 ring; a merge that ignores origin and number never settles.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. `t3_environment_links` returns the wider view to callers allowed to see it.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### D5: LAN discovery and linking

- **Closes:** #111.1, #111.6, #71.4, #115.1, #111.2, #115.6, #111.3, #131.3, #111.4, #111.5, #111.9, #111.7, #111.8, #110.2
- **Blocked by:** I7
- **Do:** Start with a throwaway harness for DNS-SD beside mDNSResponder, avahi and Windows on two hosts, a launch agent on macOS included. Decide for each platform between a user-space responder and the system's tool, and record it. Then: advertise a random instance name, port and version; browse; probe descriptors; list through a server method, so that web learns from its server. Reuse `PrivateNetworkListener` with a mode that serves only the descriptor and the channel, open while discovery is on, for the addresses that discovery alone holds. An address that T3 Connect serves in full (`DirectEndpoints`) stays so while T3 Connect is on, and drops to this mode, ending its connections, when T3 Connect goes off. `listen` closes every address missing from its latest call, so give it the addresses of both together; an explicit host wins, and if it is loopback, discovery says that this machine can find and not be found; keep the cloud exclusion; close the listener with discovery unless something else needs it. Link through a channel to the approved key, with the code inside. An address found for a machine that is already linked goes to I9 as well as to the list. The old multicast transport, tickets and hand-written parsers are not ported; identity, signing, handshake and streams are. Ask `ManagedLimits.allowsRemoteClients` before listening or announcing, at start and at every change of policy or setting; the private network listener has no check of its own.
- **Accepted when:**
  - Under a managed policy that does not allow remote clients, turning discovery on by any surface opens no listener and announces nothing, and an existing inbound link gets no way in.
  - Two machines with T3 Connect off and no account find each other, link and work, from a default desktop server and a fresh service. (#111.1, #111.6, #71.4, #115.1)
  - A found machine gets nothing until a person links it. (#111.2, #115.6)
  - A host copying a name and identifier receives no code, and a capture shows none. A code without a key needs a confirmed fingerprint. (#111.3)
  - The key in an announcement or a description is never stored as a pin without a person. (#131.3)
  - A found machine that uses the id of one that is linked, saved, dropped or known only from another machine's links, with another key, is shown as one that does so, and opens and replaces nothing. The same when it was found first.
  - A web page lists what the machine it is connected to has found. (#111.4)
  - The choice of Bonjour, and what is taken from the old mesh, is recorded with the harness's results. (#111.5, #111.9)
  - A machine that stops or loses power leaves the list. (#111.7)
  - With the managed policy or the setting off there is no socket, listener or announcement. (#111.8)
  - A linked machine whose every stored address changed is found on the network and proves its pinned key, and the link goes on. (#110.2)
  - Every other route is refused on an address that discovery alone opened.
  - With T3 Connect on and a stock client connected over the LAN address, turn discovery on and off: the client stays connected and can connect again. Then turn T3 Connect off with discovery on: only the description and the channel are left there.
  - Turning discovery on without `access:write` is refused, and no listener opens.
  - A blocked network or permission says so.
  - With an explicit loopback host, others are found, no listener opens, and the setting says that this machine cannot be found. A cloud host opens nothing outside private ranges. Turning discovery off closes the listener, except where another feature holds it open.
- **Fails without it:** M1 with an impostor: count codes received; must be none. Request each registered route on an address that discovery alone opened: a new route that is not refused fails.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. CLI. Agents can list found machines but not link them.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Allow the Local Network prompt for an installed build on one Mac, together with the one in H4. The node merges without it and records that case as not observed.

#### D6: Phone discovers by itself

- **Closes:** #111.5
- **Blocked by:** D5
- **Do:** A small Expo module and its nitro counterpart that browse the service type, with `NSBonjourServices` and the usage text. Retry after the permission is answered. The result joins the same list.
- **Accepted when:**
  - A phone that knows no machine finds one on its network and links. (#111.5)
  - Denied permission is explained.
- **Fails without it:** Unit test of the list with a fake browser; device run for the rest.
- **Surfaces:** mobile and mobile-nitro. Web cannot browse a network.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Run once on a physical iPhone and allow Local Network. No Apple entitlement is needed.

#### D7: Tailscale discovery

- **Closes:** #140.1, #140.3, #140.2
- **Blocked by:** D5
- **Do:** Use H6's peer decoding when the list is opened. Use `DNSName`; skip offline, expired and shared-out nodes; probe with a small concurrency. Label other users' machines. Addresses of machines already linked go to I9, as in D5. A machine without a key, stock ones included, is linked with its pairing code at an address that Tailscale verifies by H6's rule. An unreadable answer is an error, not an empty list. Check the open upstream pull request on tailnet addresses. Open no listener unless `ManagedLimits.allowsRemoteClients` allows it.
- **Accepted when:**
  - Under a managed policy that does not allow remote clients, turning this on opens no listener.
  - Online tailnet machines that answer as an environment are offered with no T3 Connect account, whether or not they have discovery on. (#140.1, #140.3)
  - Linking is explicit. (#140.2)
  - Fixtures from several CLI versions decode or report that they cannot.
  - Discovery runs no process unless the list is open or refreshed.
  - Turning it on without `access:write` is refused.
  - A tailnet machine that uses the id of a known one with another key is shown as such, as in D5.
  - If Tailscale stops between listing and linking, no code is sent.
  - A stock machine on the tailnet is linked with its pairing code at an address that Tailscale verifies, as without discovery.
- **Fails without it:** Fixture with an unknown format: treating it as no machines fails.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. Agents can list found machines but not link them.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### D8: Offer the T3 Connect account's machines

- **Closes:** #110.1, #110.2, #110.3, #71.5, #110.4, #109.2, #83.14
- **Blocked by:** H8, I9, D5
- **Do:** Keep the app's existing offer. Let a host signed in through the CLI list the account and add its machines to the list of found ones, so that web and unattended servers see them. This has a switch of its own on the host, off by default, which needs `access:write`, and it is off where a managed policy turns linked environments off. The app's offer needs neither. Addresses of machines already linked go to I9, as in D5. The host only lists. A page opens those it already has permission for and offers to pair with the others; the host never obtains or passes on an account credential. Web sign-in itself cannot be met here, because the account service refuses unknown web origins; the page says so. Record that a tunnel address in a pairing link already reaches a machine and survives local address changes.
- **Accepted when:**
  - A host signed in through the CLI, with no app connected, lists the other machines on the account. (#110.1)
  - With every stored address of a link changed and the new one only in the account's list, the link goes on after the pinned key is proved there. (#110.2)
  - Two hosts on one account with no link refuse every call. (#110.3, #71.5)
  - The user documentation says what a tunnel address in a pairing link covers. (#110.4)
  - A web page connected to that host opens the account machines it is paired with, without signing in. (#109.2)
  - The account listing never supplies a pin. (#83.14)
  - A machine in the account's list that has the id of a known one and shows another key is offered as such, with both fingerprints, and opens nothing of the known one.
  - A page with read-only access to the host gets no more on any other machine than it had.
  - With the switch off, or with linked environments off by policy, the host asks the account for no list and shows none, and turning it on under that policy or without `access:write` is refused. Under a policy that does not allow remote clients it opens no listener and announces nothing. The app goes on offering the account's machines as today.
- **Fails without it:** Account fixture, a host signed in and no app: the list is empty without the change. A second test asks from a read-only page for a machine it is not paired with: refused.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. Agents can list found machines but not link them.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Sign one host in to the T3 Connect account, together with D9. Ask the operator of the account service to allow MearCode's web origin, if direct web sign-in is still wanted.

#### D9: Accept T3 Connect on a release build

- **Closes:** #109.1, #109.3, #109.4, #109.5, #109.6, #109.7, #71.5, #109.9
- **Blocked by:** Nothing.
- **Do:** Script everything that needs no account: that a MearCode build offers only sign-in methods that finish inside the app, separate environment identities, and that nothing else depends on T3 Connect. Then run the steps that need the account and record evidence on the issue. A provider sign-in returns to upstream's link scheme, which a fork does not register, so the build offers the email code only. Leave the scheme alone: it is also the desktop app's own origin, which the account service sees. Passkeys stay hidden.
- **Accepted when:**
  - Desktop signs in by email code without leaving MearCode, and the CLI sign-in returns to the CLI. (#109.1, #109.3, #109.4)
  - A second device lists and connects on the same network and away from it. (#109.5)
  - MearCode and upstream's app on one computer appear as two environments, with the host slots used recorded. (#109.6)
  - Neither a passkey nor a provider sign-in is offered. (#109.7)
  - With T3 Connect unavailable, everything that does not name it works. (#71.5, #109.9)
- **Fails without it:** Test over every sign-in surface of a MearCode build. It fails where Clerk's dialog still offers a passkey, which the hidden provider buttons do not cover, and it guards the merge from upstream: removing the fork check in `signInMethods.ts`, `clerkAppearance.ts` or mobile's `AccountView.tsx` fails it.
- **Surfaces:** Desktop, CLI, mobile and mobile-nitro.
- **Upstream has the gap:** No: upstream's builds have it on.
- **Only the user:** Sign in on a release build and on a second device that is on another network.

#### N1: Introducers between machines

- **Closes:** #115.2, #115.15, #115.3, #115.11, #115.9, #115.5, #115.7, #115.8, #115.10, #115.13, #115.14, #131.2
- **Blocked by:** D1, D5, U4, W3, W5
- **Do:** A per-machine mark with a cap, preselecting read-only. Signed introductions to both sides, each naming the receiver, the other's key, the level and how to reach it, with an identity and an expiry. **Before it signs, the introducer checks the session that approves:** it needs `access:write` and `mcpClientScopes` of the level in each direction, as `clientRpcRequiredScopes` asks for `peerLinksPairLink`, and a session that is itself held to a level or to reading introduces nothing above that. The receiver cannot check this, since it sees only the introducer's signature. Accepting a suggestion and keeping a suspended link need the same, and marking an introducer or setting or raising a cap needs every scope that the cap allows. Store with an approval what it may hand out, and sign nothing higher later, for a machine that marks the introducer afterwards included. Widen the sentence on handing out access in `docs/internals/04_environment-auth.md` from routes that return a credential to every action that causes a grant, here or elsewhere. Each side checks the mark, applies the cap and the introducer's own level here, which U4's function gives for the introducer's working link into this machine and a managed policy can lower, spends the statement once, and issues a credential redeemable only by the named key inside the channel. Dropping, lowering or removing a machine by hand refuses every older statement about it, and after dropping one, by revoking, by unlinking or by dropping a suspended link, a newer introduction of it is only a suggestion here until a person adds it back. When a new machine is first linked with an introducer, ask on the new machine whether to mark it and at what cap, in the same step. If the person marks it, that step also makes the introducer's link into the new machine, at a level that the person picks, where it has no working one. **A mark needs this machine's own working link to the introducer,** because N2 asks for removals over it: marking a machine that has only a link into this one first makes the missing link, as any link is made. **Without a working link of the introducer into this machine, issue nothing on its word,** to a machine or an app, and say why: a mark and a link in the other direction give it no level here. An introduction naming an environment id that this server links to, or that a link session here has proved, changes nothing and issues nothing, and is shown as a conflict, also when that link has run out. The same goes for an id that something kept here names with another key, or without one: I3's record of dropped machines, a kept copy, an ownership statement, the place a thread moved to, or a delegated task or workflow step. Only where the confirmed pin is the introduced key is the introducer recorded and a missing or ended direction made; a working link keeps its token, level and addresses. So it never reaches the `ON CONFLICT` update in `linkWith` with another key. Do not reuse `requestForLink`, which needs full access; the check on the caller's scopes that sits in front of it has to be made here as well. Record the introducers of each link, and which introduction and mark it rests on. Store with every approval of an introduction, mark and cap, and with every change that ends or lowers one, the identity and session that made it and the value it replaced: N2 takes back what a party opened, leaves what it closed, and could learn neither afterwards. A pair with no direct route says so until P5. Warn before one machine is both an introducer and has full access. Ask `ManagedLimits.allowsRemoteClients` before issuing anything that lets another machine in.
- **Accepted when:**
  - Under a managed policy that does not allow remote clients, no introduction issues a credential or a link into the machine.
  - One approval links a new machine both ways with every machine that marked the introducer and can reach it, when the new machine marked it too and the introducer has a working link into each. If the new machine did not mark it, only the links from the new machine are made, and it says how to add the others. (#115.2, #115.15)
  - Each link has its own level, never above the cap, the introducer's own, what a managed policy on the receiver leaves the introducer, or what the approving session holds. (#115.3, #115.11)
  - A machine marks an introducer that it only links to itself, and another one whose link into it has run out or was revoked: an introduction from either issues nothing there and the reason is shown. (#115.11)
  - The introducer links to a new machine with that machine's code, and the person marks the introducer there: both directions between the two exist afterwards, each at its own level, as when the new machine linked first. The same when a machine that was linked in this way long ago marks it later. If the missing link cannot be made, no mark is set and the reason is shown. (#115.2, #115.9)
  - It works with no account. (#115.5)
  - An introduction from an unmarked, or merely introduced, machine is a suggestion. (#115.7, #115.8, #115.10)
  - A person marks a linked machine as an introducer, on each receiving machine. (#115.9)
  - Each link names its introducers. Unmarking offers to remove what rests on that introducer alone. (#115.13)
  - The introduced key is pinned before its address is used, and a credential used by another key is refused. (#115.14, #131.2)
  - An introduction that names a linked machine's environment id with another key leaves the link's token, addresses, label and level as they were, issues no credential and shows a conflict. The same holds for a stock machine, an unconfirmed pin, a link that has run out, and a machine whose link was dropped while copies of its threads are kept. (#115.14)
  - An introduction with the confirmed key raises no level and changes no working link. Where only one direction exists, or one has run out, it makes that one, and a link that a person made stays when that introducer is removed.
  - An introduction repeated after the machine was dropped or lowered changes nothing. After an ordinary revoke or unlink, a new one is a suggestion until a person adds the machine back.
  - Each approval, mark and cap, and each unmarking and lowering, names the party that made it, also after that session has ended.
  - A session with `orchestration:read`, `access:read` and `access:write`, on an introducer with full access everywhere, approves a machine at each level above reading, accepts a suggestion at one, marks an introducer with such a cap and raises a cap to it: each is refused by the machine where it asks, and no statement is signed. At read-only each works. (#115.11)
  - A machine that marks the introducer after that session approved another at read-only gets a statement for read-only and nothing higher.
  - With linked environments off by policy, no introduction is made or accepted.
  - A machine is known here only as the place a thread moved to, or from a kept copy, once with a key and once without. An introduction of its id with another key is a conflict, and saves and issues nothing. Where the introduction came first, what is heard of later does not join the introduced machine.
  - A found machine that uses the id of one that is known here only from a kept copy, with another key, is shown as in D5 and joins nothing.
  - Unlink a machine by hand, once with a known key and once a stock one without, then introduce its environment id with another key: a conflict is shown, and nothing is saved or issued.
- **Fails without it:** M1 with a hostile introducer asking for full access, chaining a second, repeating an old statement and naming a linked machine with its own key: all four are refused. Removing the cap, or storing the last through `linkWith`, fails it. Asking only for `access:write` lets the session of the criterion on approvals introduce a machine that may operate.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. CLI. Agents can see introductions but not approve or mark.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### N2: Removal that reaches everything and stays

- **Closes:** #115.2, #115.4, #115.12, #115.13, #115.8, #115.9
- **Blocked by:** N1
- **Do:** Signed removal records by identity, kept permanently, merged by their own identity and exchanged by every machine that marked an introducer, whatever the setting for reports. Apply from self or a marked introducer; otherwise suggest. Store and pass on only own records and those of marked introducers. Removing is a new action with a method of its own, "Remove this machine or app", in one transaction, also when an introducer's record is applied. **What exists stays as it is:** `revokeClient`, `revokeClientSession`, `revokeOtherClientSessions`, `revokeConnectDevice`, `revokeMcpClientToken`, `peerLinks.unlink` with its tool, the CLI and `revokePairedClientsThePolicyDisallows` end what they end today, and neither they nor lowering a party's access call the new operation or make a record. Build the replacement of secrets as a part of its own, which removal always runs and which a MearCode client offers after a revoke, an unlink or a lowering, not preselected, naming the senders, codes, guest links and running agents that will stop. That dialog says what a revoke leaves working and offers removal beside it. Keep revoked and unlinked parties in a list from which they can be removed later. Unlinking an introducer unmarks it. A session that runs out, a party that signs itself out, and pairing or linking again in place are neither a revoke nor a removal, and make no offer and no record. Undoing a removal releases what is held, puts back the marks, limits and settings that the removal took back, except where anyone changed one since, and lets the party in again. It brings back no ended session or code, no old address and no listed post. **Provenance.** Follow the rule on the discovery page: whatever has effect after its request and lets someone in, raises what someone may do, decides who is believed, sends something elsewhere or starts work stores its cause, which is the identity where there is one, the session, the sessions that one came from, and the value it replaced. A change that closes, lowers or switches off stores its cause in the same way. A cause outlives its session. **Taking back only closes.** One function computes the result for a removal by hand, an applied record, a withdrawn introduction and the hold for lack of news. For a value with an order it takes the last one that was not a raise by a removed party, so keep the chain of values with their causes, and never one above the value in force. What the party closed stays, gets this machine as its cause, which neither an undo nor adding the party back reverses, and is listed for a person to restore. For a value without an order (a pinned key, a provider's address or program, the target of an export) it clears the party's and does not put back the earlier one: the provider, the export or the calls to that machine wait for a person, who sees both. Clearing a key ends its standing as a pin and not the refusal of others: keep it as the only key that the calls of an existing link may meet if the party had confirmed what was stored as unconfirmed, let them meet none if it had accepted it in place of another, and keep the requirement of the channel in both cases. An agent's act has the cause of its turn, a scheduled run's that of the last change to the task; `createdBy` says only user or agent, so runs need the cause as well. Enforce it with one typed table, built as `RPC_REQUIRED_SCOPES` is, over every RPC method, orchestration command, MCP tool, CLI command, settings field, HTTP route that admits a request without a session, and stored secret. Each entry says that nothing outlasts the request, or names the kind, how it is taken back and which direction of it closes, or that it has no order, and says what the action can grant and what the caller must hold for it, by the page's table on handing out access; one without an entry does not compile. A grant that somebody else made is measured by its maker, such as a code by who made it and a T3 Connect device by the account, and the command line on the machine holds everything. Keeping an entry at a removal, undoing one and adding a key back need every scope that comes back or stays, and the new webhook addresses are returned only to a session with `orchestration:operate`. The kinds and what happens to each are the table on that page. Among today's methods they include pairing links, link codes, `peerLinks.link`, `peerLinks.answerRequest`, `peerLinks.pairClient`, `peerLinks.pairLink`, MCP sign-ins, T3 Connect devices, guest shares, introductions, marks, caps, pins, holders, settings with provider addresses and programs, OTLP and tool servers, approved layout commands, tasks, workflow definitions, waiting messages and running turns, one that a restart cut and that is about to continue included. A withdrawn introduction is a signed record of its own, exchanged and applied like a removal, that names the introduction. The removing client shows the list with everything set to be taken back; what is kept gets the keeper as its cause. A stock client can only revoke, so removal and replacement wait in the list of revoked parties for a client that offers them. A session that descends from the removed party may remove it, keeps nothing and ends with it. What has no recorded cause is listed as unknown. **Secrets.** Do not ask what the party could read: `scheduledTaskSummary` puts a webhook's address into tool output, and `linkThreadHttp` serves that output to a link of any level, as `subscribeOrchestrationV2Thread` and `getTurnItem` do to any client that may read. On every removal, and when a person takes the offer, once for each, rotate all `scheduled_tasks.webhook_token` and `workflow_hooks` tokens, revoke all unspent pairing and link codes, close all guest shares that nobody has redeemed, and call `McpSessionRegistry.revokeAll`, because `/mcp` takes an agent's bearer on any address and each use keeps it alive; provider sessions get a new one before their next turn. `rotateWebhookToken` does the first for tasks; workflow hooks have only `hookToken`, which never changes one, and the engine reads the token once, so both need the same. Deliveries accepted over the old address and not yet started, held ones included, go into W3's list and are not run. Keep a digest of each replaced token as W3 does, for tasks and workflow hooks: a post to one gets 404 and starts nothing, and W3's rule lists it first if it came through the relay, whatever its age, since a 404 makes the relay forget it. A task or workflow that is held because the removed party caused it takes posts into W3's store until a person keeps or ends it. List the senders to update, every stored secret that others issued with where to change it, and what was written into threads. For a party that could operate or use a terminal, say that it may have read every file of this user, and offer one action that renews the session, guest and MCP signing keys. The identity key is never renewed: a new key is a new machine, which is paired again. Where a reply or a change is encoded for a link or a guest, which one check on the session decides, pass every string of a thread, a list row, a waiting request, a search result or the transcript that the existing move sends through `withoutWebhookUrlToken`, and not a list of fields. A text that is streamed in pieces is judged as a whole. The task tools go on giving an address to callers that may run tasks. A machine that applies a record does all this even if it never knew the party, and linked machines that will not apply it are named. The rest needs no change: signed asset and upload addresses and speech audio run out soon; preview, device and socket routes check the session; the event callbacks an MCP client can subscribe to are granted for an hour at most and end with its session here; the reusable credential of development servers does not exist in a release; push registrations belong to the T3 Connect account, so the result names them. For an MCP sign-in, `McpOAuth.approve` keeps the approver in `PendingCode` and passes it through `exchangeCode` to `issueMcpClientSession`: the caller's own session, or the issuer of the pairing code, which `consumeMcpApprovalCode` has to return. After a start, a wake or a lost network, ask the marked introducers that count for it for new records before accepting a linked machine's request, until each of them has answered or cannot be reached. One to which this machine's own link has ended cannot be reached: say so where the machine shows since when removals could not be checked, and offer to link again. The reply says whether its sender has finished this round itself since its own last start, wake or lost network. Only a reply that says so counts as an answer that renews a session or releases what is held, and an introducer whose reply does not say so is asked again until it does. A request that only fetches removal records does not wait; its credential is still checked and a key known to be removed is still refused. **An introducer counts for a party** unless it is the party itself or a machine that the session was issued through, with the marks as they would be without the changes caused by the party. So one that the party marked does not count, and one that it unmarked does. It counts whether or not it can be reached, from the first time that it said it supports this exchange; a release that has only N1 could never answer. A session that rests on an introduction was not issued through the introducer, so for that the introducer counts. **Where at least one counts,** `renewPeerLinkSession` renews only if one of them has answered since the last renewal. **Where none counts, it renews as before, and nothing is held when the session runs out:** that is a machine without an introducer, and also the only introducer's own link with every session and guest share made over it. Work this out at each renewal and when a session ends, so that marking a second introducer applies to them from then on. The same holds for every session issued from a link's, directly or through others: `renewAccessToken` goes on issuing short tokens, but moves the end of the session only under this rule, and such a session, an MCP client's included, or a guest share starts with no more time than its issuer has left. Whose records about a party are applied is decided by the same evaluation of the marks. It is used for these two questions alone and changes no mark: an introducer that the party unmarked can have that party removed and answers for it, and is unmarked for everything else. Applying its record makes the unmarking this machine's own, so a second record about the same party, after a person added it back, is a suggestion. When a session for which an introducer counts runs out without its answer, and not when a person revokes it, hold all that a removal would take back or replace, on that machine, until an introducer that counts has answered. **If a person unmarks or removes an introducer and none that counts is left for a party that has lapsed,** ask about that party there and in the list of what is held. Keeping it does what an answer without a removal does, its key included, and needs what keeping an entry at a removal needs. Removing it is the ordinary removal. Unmarking alone releases nothing. What the party closed stays in force meanwhile. Webhook addresses go on taking posts into W3's store, for tasks and workflow hooks alike. They start if nothing was removed, and are listed if a removal replaced the address. A record names a machine by its identity and an app by the thumbprint of its proof key; N3 makes those of apps travel. While one is in force, refuse the key wherever a session, link, credential or trust is given to one, in one check that every such place calls: `issueConnectCredential` before it looks at `requireConnectDeviceApproval` or a pending request, `approveConnectRequest`, the exchange before it spends the code and before `trustConnectDevice`, issuing and renewing in `SessionStore`, a link made or answered in either direction, and an introduction from anyone. Only the startup link and the desktop bootstrap are exempt. Show a refused attempt with the offer to add the key back, which is a step of its own and which a pairing code does not replace. The result of a removal says that the account can still bring a new key, and offers to turn `requireConnectDeviceApproval` on. A session that lapsed for lack of news has its key refused in the same check until an introducer that counts has answered. Write every machine that a removal, a withdrawal or the dropping of a suspended link ends into I3's record, and treat an introduction that names a remembered id with another key as N1's conflict. After a withdrawal the same key may be introduced again. Hold a waiting message with a cause of its own in R2's field, so that neither a later run nor a person's next message releases it. Suspend links resting only on a removed introducer. An undone record is remembered. Links with no recorded identity are listed as ones to remove by hand.
- **Accepted when:**
  - Three machines that mark each other restart together: each gets the others' removal records without waiting on them, their links work again, and a machine removed on one is still refused. (#115.2, #115.4)
  - A machine offline during a removal drops the link when it returns, also when the introducer had been the one to link first. (#115.4)
  - A returning machine that reaches only the removed one, or one that withholds the record, ends its access within one session lifetime and shows since when removals could not be checked. (#115.4)
  - In the same case, a client that the removed machine had paired, one that this client paired in turn, and one paired on the last day all lose access by the time the removed machine's own session would have ended. (#115.4)
  - No introducer, including the remover, restores the identity; a person at the receiving machine can. (#115.12)
  - With approval of T3 Connect devices off, remove an app that came through T3 Connect and let it connect again with the same key, once with a credential issued before the removal: it is refused each time and its key is not back in the list of trusted devices. The same with a new pairing code, which stays unspent, and with a link code for a machine. After a person has added the key back, each works. (#115.4, #115.12)
  - The result of that removal says that a new key can still come through the account, and offers to turn approval on.
  - A place that gives a session, link, credential or trust to a key without the check fails the build.
  - Two introducers cannot restore each other's machines. One action removes an introducer and suspends every link that rests on it alone until a person keeps or drops each, and a machine that another marked introducer had introduced as well stays. (#115.13)
  - While an introducer is reachable, a machine that returns refuses the removed one even when that one calls first. (#115.4)
  - A, B and C mark each other, and A removes X while B and C are off. B and C start together, and the empty reply of C, which has not heard from A yet, reaches B first. B still refuses X when it calls. Where the session of X on B had lapsed before, a held webhook post does not start and is listed once the record of A arrives. (#115.4)
  - Clients that the removed machine had paired, and clients that those paired, lose their sessions, and older ones with no recorded cause are listed.
  - The same for an app whose MCP sign-in was approved with the removed machine's session, also one that may read and manage access but not operate, or with a pairing code it made: the unspent code is refused and the session ends. Its guest links close, and a T3 Connect device it approved has to be approved again where approval is on.
  - A phone approves machine Y on an introducer and is then removed there. Y is refused on every machine that marked that introducer, one that was offline included, and so is a client that Y had paired. A person can approve Y again. (#115.4, #115.8)
  - A phone links machine M, marks it as an introducer, raises its cap and that of another introducer, and is removed. An introduction from M is only a suggestion, a machine that M had introduced is refused, and the other cap is as it was before the raise. (#115.8, #115.9)
  - The same phone had unmarked the honest introducer: no answer from M renews the phone's sessions, and the record of the honest one still removes it.
  - A holder the phone chose gets no more copies, a key it confirmed is unconfirmed, a machine it added back is removed again, or dropped if it had only been dropped, and a provider whose address it changed starts nothing, at that address or the earlier one, until a person picks. Its task, its workflow and its waiting message start nothing until a person keeps them, and its running turn stops.
  - With every optional feature off, removing an ordinary paired app does all of this on that machine.
  - With every optional feature off, each existing way of revoking, unlinking and lowering does only what it did before, from MearCode with the offer declined, from a stock client, the CLI and the agents' tool: the old webhook addresses of a task and a workflow start their work, an unspent code and an unopened guest link that somebody else made work, a running agent goes on calling its tools, what the party had approved stays, and no record exists.
  - Revoking on a MearCode client names the senders, codes, guest links and running agents that the replacement would stop, and says what goes on working without it. Taking the offer replaces them all and takes nothing else back.
  - A party that was revoked, also from a stock client, can be removed afterwards with the full effect.
  - An entry kept at the removal goes on working and is the keeper's: removing the keeper takes it back. A device that the phone had paired removes the phone, can keep nothing and is signed out with it.
  - Whatever the access of the removed party, each of these is refused on the machine where the removal was made and on one that applied an introducer's record: posting to a scheduled task's and to a workflow's old address, an unspent code that somebody else had made, an unopened guest link, and an agent's old tool credential on `/mcp`. A linked machine with read-only access that had read the address in a thread's tool output is one case. No run starts, and the new addresses work and are listed.
  - A linked machine and a guest get the address withheld, in the stream, also when it is split over two changes, in a single item, the history, a list row, a waiting request, a search result and a moved transcript. A test puts the address into every string field of the contracts for a thread and its list row, so that a new field is covered.
  - The result names every stored secret that others issued, and says for a party that could operate that it may have read all files of this user. Renewing the signing keys refuses a token signed with an old one.
  - A removed machine is the only one in reach: once its session has run out for lack of news, no webhook there starts anything. Posts through a relay that holds for offline machines are answered as accepted by the machine itself and stand in the list. After more than a day an introducer answers that nothing was removed: each runs once. If it brings a removal instead, none runs and all stay listed.
  - A post that the relay had accepted while the machine was offline, for an address that a removal replaced before it was delivered, starts nothing and is listed with its body, also when it comes a second after the relay held it and with the server's clock behind. A later post to that address gets 404, and is listed too if it came through the relay.
  - A post to the new address of a task that is held because the removed party made it is stored, and runs once after a person keeps the task.
  - An RPC method, command, tool, settings field, route without a session or stored secret that has no entry in the table fails the check, and so does one that can grant something and does not say what the caller must hold.
  - For every entry of the table that can grant something, a session that holds all but one of the permissions named is refused, and nothing was signed, stored or sent.
  - A session with `orchestration:read` and `access:write` removes a phone: it can keep neither a task nor a link or app that may operate, can undo no removal and add back no key with such access, and sees which senders need a new address but not the address.
  - The same record arriving again after an undo does nothing.
  - A removal from an unmarked machine changes nothing until accepted, except the first one about the party that had unmarked it.
  - A machine restored from before the removal has it again after its next exchange.
  - With no introducer marked, link sessions renew as before, and one that runs out unused holds nothing.
  - The only introducer is gone for good, the session of a machine that it introduced has run out and a webhook post is held. A person unmarks the introducer, and the post is still held. The person keeps the machine: the held post and the next one each run once, and the machine is let in again. If the person removes the machine instead, neither runs. The same when the introducer is removed and not only unmarked. If the lapsed party had done the unmarking, nobody is asked and all stays held.
  - With exactly one introducer marked, its own link goes on in use past several session lifetimes, and so do a client, an MCP sign-in and a guest share made over it. When any of them runs out unused, no webhook, task or code is held and its key is not refused. A machine that this introducer introduced still loses access if the introducer stays away. (#115.4)
  - With a second introducer marked, by the person and not by the first, the first one's link and those sessions go on only while the second answers. When it stays away, they run out and what they caused is held, also when the first had unmarked the second. (#115.4)
  - A session that a person revoked holds nothing on this machine, whether or not an introducer has answered. The session of an app that a person paired directly, and one from before its origin was recorded, renew as before.
  - Signing out, a session that runs out, and pairing or linking again in place replace no secret, make no record and show no offer.
  - Undoing a removal gives the party back its marks, limits and settings and releases what was held. A cap that a person lowered in between stays lowered, and an introducer that the party had unmarked stays unmarked. Its ended sessions, the old codes and the old webhook addresses stay dead, and no listed post starts.
  - With link reports off, a removal still travels between machines that marked the introducer.
  - A record that names a machine also ends a link that a person made with it directly, and leaves the links that people made directly with other machines.
  - With the desktop app's own key under a removal record, the app that runs the server, and the startup link, still get in.
  - A turn that somebody else started and that is running at the removal goes on, and the next one calls this machine's tools with a new credential. A signed address of a file that was handed out before works until it runs out.
  - A turn of the removed party was cut by a restart and is about to continue: it does not.
  - The command line on the machine may keep, undo and add back everything. A code gives what its maker held, whoever spends it.
  - Withdraw the introduction of a machine, then introduce its environment id with another key: a conflict is shown and nothing is saved or issued. With the same key it is linked again.
  - An introducer that runs a release without the exchange of removals, as after N1 alone, is marked: links renew as before until it has once said that it supports the exchange, and from then on it counts, also when it stops saying so.
  - The text of a message, a task and a guest's submitted message that a removal holds or ends can be read until a person deletes it, and a message that another person queued in the same thread is held with its text.
  - A phone unmarks a compromised introducer, which then sends a removal record for that phone. The phone is removed, the introducer stays unmarked, and an introduction from it is only a suggestion. The same when a person removes the phone by hand, when an app that the phone had paired did the unmarking, and when the phone's session lapses for lack of news. After a person has added the phone back, or undone the removal, a second record from that introducer is only a suggestion too.
  - For every entry of the table that has an order, the party opens, closes, closes and then opens, and opens before somebody else closes; for every entry without one, it puts one value in place of another. After a removal by hand, by a record, by a withdrawn introduction and during the hold for lack of news, nothing is more open than directly before, and what the party had closed is listed with a way to restore it. An entry that does not say which direction closes, or that it has none, fails the check.
  - Two parties raise a cap one after the other and are removed in either order: it is at the value from before the first raise.
  - A phone accepted another key for a linked machine and is removed: that machine is sent nothing at either key until a person confirms one. A key that the phone had only confirmed is unconfirmed, the link goes on, a machine that shows another key is sent nothing, and an address without the channel is not used where the channel was required.
  - The party had switched off an export, a schedule and a tool server and turned on the approval of new devices: all stay so after its removal.
- **Fails without it:** Remove a machine while another is offline, then bring that one back with only the removed machine in reach and advance the clock, while a client paired over its link goes on renewing: no session is left. Renewing either on any use fails it. Then remove the phone of the two criteria on Y and M: taking back only its sessions leaves both. Remove a phone that had unmarked an introducer: putting back the value from before marks it again. Send an ordinary revoke through the new operation: the sender's next post is refused, and the test of the unchanged revoke fails.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. CLI. Agents can see the state but not change it.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### N3: One approval covers the apps

- **Closes:** #115.16, #131.2, #115.4, #115.12, #115.11, #115.14
- **Blocked by:** N2, O5
- **Do:** Introduce the app's own DPoP key with the scopes it asked for, lowered first by the introducer to those that the approving session holds, before it signs, and then by the receiver to the cap set for apps. Store the lowered scopes with the approval. When a machine is approved after the app, the statement carries only what both approving sessions held. **Never more than the introducer's own link allows.** Intersecting scopes does not give that: `mcpClientScopes` gives operate to every level above read-only, and what holds a link lower is `clientModeCeiling` and `linkOrigin`, which an app's session does not have. So give more than `orchestration:read` only if the introducer's link has full access here by U4's function, which `PeerClientPairingIssuer.issue` asks too and which takes a policy's `maxRuntimeMode` into account. Where the introducer has a working link here below full access, give `orchestration:read` alone and mark the session as counting as a link. Where it has none, N1's rule holds and nothing is issued. Every session issued from it inherits the mark, which is set at the introduction and changed by nothing later. Extend N2's check for withheld addresses and W5's check for copies to the mark, and let a marked session use only a named list of methods and routes, decided one by one for everything that a read scope admits. That is one list, shared with relayed sessions and built by whichever of the two comes first. Not on it are `peerLinks.names`, `peerLinks.subscribeThread`, `peerLinks.threadHistoryPage` and `peerLinks.threadItem`, which need only the read scope today, while a link below full access may not use this machine's links. A key that has a working session here keeps it unchanged. Pairing the app here with a code gives an ordinary session, so no other way to lift the mark is needed. The setting says so when the cap allows more than the introducer's link does. Reuse the existing key-bound pairing code where the target advertises it. The app asks once whether to accept machines from this introducer, then saves each with its pin, its routes and who vouched for it. Removal records name app keys too, and the rule of N2 for renewing without news covers the sessions of introduced apps and every session issued from them, with all that N2 holds when one runs out. Store who approved the app, as N1 does for a machine. An app that receives a withdrawn introduction drops the machine and the pin that rest on it. An app that accepted an introducer also applies that introducer's removal records that name a machine: it drops the machine, its routes and its pin, however it was saved. In both cases it keeps what was written for the machine by O5's rule, and adds I3's entry with the environment id and the key. An introduction that names a remembered id with another key is a conflict for a person and saves nothing. **The app also hears of machines it never met.** W5 gives it the id with the holder's confirmed key, or with none, and the links of the machines it is paired with give the same. An introduction is a conflict in the same way if copies that the app shows name the id with another key or with none, or if a machine that it is paired with holds another key for it. Where such a machine only links to the id and knows no key, save the introduced machine, and let it stand for that mention only after a person said so. Ask I3's function whenever something is shown, opened or sent, since the copies or the link can be heard of after the introduction: then keep the introduced machine apart and show the conflict. Names, projects and repositories are the introduced machine's own claims: `selectProjectWithProvider`, and the default target of a project group on each client, never choose its checkout for a new thread before a person has picked it once. A remembered id with the same key is accepted after a withdrawal. After a removal, or after a person took the machine off the list, it is a suggestion until a person adds the machine again. T3 Connect does not add back what an introducer's removal took off, and signing out of it clears no entry. The same policy function gates an app's session.
- **Accepted when:**
  - Under a managed policy that does not allow remote clients, an introduced app gets no session.
  - After one approval, web, desktop and both mobile apps each show every machine, over LAN and Tailscale. (#115.16, #131.2)
  - A machine approved later appears in every app approved before it. (#115.16)
  - After a machine is removed on the introducer, each app that accepted that introducer no longer lists it, sends it nothing and keeps the text that was written for it where the person finds it, drafts included, on an app that was closed or offline at the time too, once it next reaches the introducer. (#115.4, #115.12)
  - A lost phone is removed once, and an offline machine drops it on return. A machine that only the phone reaches ends its access, and that of any client the phone paired there, within one session lifetime, and the session of an app that a person paired there directly renews as before.
  - The same phone is signed in to the T3 Connect account and approval is off: on each machine that applied the record, and on one where its introduced session lapsed for lack of news, a credential from the account is refused for its key. (#115.4, #115.12)
  - An introducer at each level below full access, and one with full access under a policy that holds it lower, introduces an app that asks for writing: it gets `orchestration:read` and nothing else, and starting a thread, choosing a mode and answering an approval are refused. With full access it gets what it asked for, up to the cap for apps and what the approving session holds. The cap for machines stays as it was. (#115.11)
  - An introducer that is marked here, with a cap for apps that allows everything, has no link into this machine, or one that has run out or was revoked. An app that it introduces gets no session. (#115.11)
  - An introducer has full access to three machines whose caps for apps allow everything. A session there with `orchestration:read`, `access:read` and `access:write` approves a key of its own that asks for everything: on each machine that key can read and manage access, as the session can, and is refused starting a thread and opening a terminal. The same session approves a further machine: an app that an owner had approved earlier with everything gets no more there than that session held. (#115.11)
  - A session without `access:write` can approve no app.
  - Such a read-only app, and a session issued from it, finds no webhook address in the thread stream, a single item, a list, a search result or a workflow, sees no copy by list, search, read or link, and reads no thread through this machine's links. A method or route without an entry in the list is refused. (#115.11)
  - Raising or lowering the introducer afterwards changes neither the access nor the limits. After a person has paired the app on that machine with a code, it has what the code gives and sees copies.
  - An introduction never replaces or merges with a saved machine or a pin.
  - Remove the phone that approved an app: the app is refused on every machine that marked the introducer, and an app that was given a machine through the phone's approval no longer lists it.
  - The credential is useless to the introducer or a relay.
  - A web page with no device key is not introduced and is told what to use instead.
  - An app that already has a working session on a machine keeps its access and its limits there when it is introduced, above or below what the introduction gives.
  - Pair an app directly with a machine, apply the introducer's removal of it, and let the introducer name the same environment id with a key of its own: nothing is saved, a conflict is shown, and links to the old machine's threads lead nowhere else. The same after a withdrawal, after a person took the machine off the app's list, and after signing out of T3 Connect and in again in between.
  - An app is paired with H, shows A's threads only from H's copies, and has accepted introducer B. B introduces A's id with a key of its own, once where H knows A's key and once where it knows none: a conflict is shown, nothing is saved, A's copied rows stay, and links to A's threads and what is written there lead nowhere else. With the introduction first and the pairing with H after it, the rows and links stay A's as well, and the conflict is shown. Introduced with the key that H knows, the machine replaces the copied rows. (#115.14)
  - The same with no copies, where the app knows A only from H's links, a thread that is read through H or that moved from H to A, or a link in a message there. Where H knows no key, the introduced machine is saved, and opening such a link asks before it leads there. (#115.14)
  - With entries and drafts waiting for a machine, a person accepts its new key in place: they are still there for that machine, and one that had been attempted asks before it is sent. An introduced machine with the same id gets none of them.
  - An introduced machine that claims the repository and the name of a person's project, and the name of another machine, is not preselected for a new thread, also when no other checkout has a provider that is ready, and the list says who introduced it.
  - After a withdrawal the same key can be introduced again. After a removal, or after a person took the machine off the list, it is only a suggestion.
- **Fails without it:** Redeem an app's code with a different key: refused. An introducer that names a saved machine's identifier with its own key changes nothing. An introducer linked at `approval-required` introduces a key of its own that asks for operate: lowering by scopes alone lets it start a thread in full access.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. CLI. Agents can see the state but not change it.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

### Relaying

Serves #71, #83 and #85.

#### P1: Forward for linked callers along a named path

- **Closes:** #71.1, #83.6, #131.4, #83.2, #83.8, #131.8, #83.11, #83.12
- **Blocked by:** I7, D1, M1
- **Do:** A route under `peer/` that takes the remaining path of identities. Each hop is a key, and the next address is that of this server's own link that has the key as its confirmed pin. Check the caller's session or link, refuse guests, repeats and unlinked next hops before dialling, dial only addresses from the server's own link, pass ciphertext, end with the caller's session. Limits for each caller at the relay, and for each relay at the target. Port the checks from `backup/feat/mesh-relay-20261218`. One setting, off by default, that also gates the capability. Accept no caller unless `ManagedLimits.allowsRemoteClients` allows it.
- **Accepted when:**
  - Under a managed policy that does not allow remote clients, the machine accepts no relayed caller.
  - Four machines in a line work; a repeated machine is refused before any connection. (#71.1, #83.6, #131.4)
  - The same setting makes every machine a relay, and none is appointed. (#83.2)
  - An unlinked caller, and a guest, is refused and the target sees nothing. The relay's database is unchanged. (#83.8, #131.8)
  - A capture at each relay contains no known plaintext. (#83.11)
  - Off, or with linked environments off, there is no route. (#83.12)
  - Turning relaying on without `access:write` is refused.
  - A hop with the environment id of a linked machine and another key is refused before any connection.
  - Removing a link ends its relayed connections.
  - One caller that uses up its allowance does not stop another behind the same relay.
- **Fails without it:** M1 chain and loop; counting connections at the target for a refused caller.
- **Surfaces:** Server; setting on every client and CLI. Agents can see the state but not change it.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### P2: Read an already paired machine through a relay

- **Closes:** #71.1, #83.1, #71.4, #109.8, #83.10, #83.11, #131.4, #83.9, #83.13
- **Blocked by:** P1, L3, C2, O5
- **Do:** Add a relayed kind to the connection routes, owned by the supervisor, for a path the person picks. Get a separate read-only session while directly connected with relaying on, and state inside the channel that the connection is relayed. That session belongs to the one that obtained it: bound to the same key where there is one, never holding more than the other holds at that moment, and ending with it. The target then allows only a named list of methods, decided one by one for everything declared under a read scope. It is the list that also limits an app from an introducer without full access.
- **Accepted when:**
  - A client that can reach only one machine shows the lists and threads of another through it, over LAN and Tailscale with no account. (#71.1, #83.1, #71.4)
  - The same works when the first machine is reached through T3 Connect. (#109.8)
  - Every method not on the list is refused at the target, with an honest relay and with one that hides itself. A new method with no entry is refused. (#83.10)
  - The client needs the target's key and nothing from the relay. (#83.11, #131.4)
  - Off, against stock, and with or without an account, direct routes and traffic are unchanged. A stock target is refused by name. (#83.9, #83.13)
  - Revoking, lowering or letting run out the client's own session does the same to its relayed one at once, and open channels end.
  - The client never sends its broader credential on a relayed route.
  - Waiting outbox entries say they need a route that can write.
- **Fails without it:** M1: drop the "relayed" statement and present a full credential; the client test that forbids it fails.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. Agents can see the path but not choose it.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### P6: Choose and change paths

- **Closes:** #83.7, #71.1, #83.3, #83.4, #83.5
- **Blocked by:** P2, L6
- **Do:** Choose paths from reports: direct, then fewer hops, then better measured, by L6's figures. Share one connection per relay with separate flow control for each target. Open the new route beside the old, then switch.
- **Accepted when:**
  - A shorter path is preferred, no path repeats a machine, and a path whose link a report shows as dropped is replaced. (#83.7)
  - A report that names a target's id with another key gives no path to that target.
  - Each target can use a different relay at the same time. (#71.1, #83.3)
  - Killing a relay mid-stream resumes elsewhere with no missing or repeated item, and a better route that has been steady is moved to in the same way. (#83.4)
  - Two targets behind one relay use one client connection. (#83.5)
- **Fails without it:** M1: stop the relay in use during a stream and count items on both sides of the switch.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### P3: Reach introduced machines through a relay

- **Closes:** #83.1
- **Blocked by:** P2, N3
- **Do:** Redeem an introduced, key-bound credential through the relay for a machine the app never met directly.
- **Accepted when:**
  - A new device paired with one introducer reads all machines through it, never having reached them directly. (#83.1)
  - The credential cannot be used by the relay that carried it.
  - Where the introducer has no full access, the relayed session is limited as the app's own is: no copies, no webhook addresses, nothing through the target's links.
- **Fails without it:** M1 with no direct route from client to target: without the change there is no credential.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### P4: Write through a relay

- **Closes:** #71.3, #85.1, #85.2, #85.3
- **Blocked by:** P6, O6, O8, O9
- **Do:** A setting on the target that lets relayed clients write, issuing a session with the client's own grant, tied to the client's own session as in P2. Outbox entries then use relayed routes. Decide each command without a receipt: terminals, previews and force stop are not repeated and report an unknown outcome; uploads are attached once.
- **Accepted when:**
  - Send, answer, approve and stop work through a chain, once each when the path drops after commit, under the client's own grant. (#71.3, #85.1)
  - A relay that changes a byte ends the channel. (#85.2)
  - Off, and against stock, as before. (#85.3)
  - A target that does not allow it refuses, whatever relays do.
  - Allowing relayed writes needs `access:write` and every scope that a relayed session can then carry. A session that lacks one is refused, and relayed sessions go on reading only.
  - Revoking or lowering the client's own session stops its relayed writes at once.
  - Terminal input, opening a preview and a forced stop whose reply was lost are reported as unknown and not sent again.
- **Fails without it:** For every changing method, cut the path between commit and reply, retry elsewhere, count one effect. A method with no decision fails the test.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. The setting is on every client and the CLI. Agents can see the state but not change it.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### P5: Links between servers through other machines

- **Closes:** #83.1, #115.2
- **Blocked by:** P4, N1, A5
- **Do:** Let a linking server use a relayed path for agents' calls, link checks and introductions, with the access of the link and the same choice of path. A relayed link says so inside the channel, so the target's setting for writes applies to it too.
- **Accepted when:**
  - Two machines with no direct route, introduced by one that reaches both, are linked both ways and work. (#83.1, #115.2)
  - An agent's send over such a link happens once when the path drops after commit.
  - A target that allows no relayed writes refuses them from links as well.
- **Fails without it:** M1 with three machines in a line: without the change the outer two each say that the other cannot be reached.
- **Surfaces:** Server; the path shows on every client's link list and in `t3_environment_links`.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### M4: Measure relaying and the channel

- **Closes:** #82.3, #82.4, #82.5, #82.6, #82.13, #82.14
- **Blocked by:** P6
- **Do:** Extend M1 and M2 with a relay leaving, several relays, chains and attempted loops. Record handshake and record overhead for each number of hops and the cost of a switch. Compare one shared connection with separate ones and keep the simpler if equal.
- **Accepted when:**
  - Each case is in the fixture and passes. (#82.3, #82.4, #82.5, #82.6)
  - Handshake, overhead by hops and switching are recorded as round trips and bytes, stable ones as budgets. (#82.13, #82.14)
  - The choice of shared connections is confirmed or changed with the figures.
- **Fails without it:** A budget on bytes sent again after a switch; resending whole snapshots fails it.
- **Surfaces:** None. Test support.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

### Ownership and replication

Serves #84 and #86 to #91. Only a move keeps a thread's identity. "Continue here" makes a new thread, and is also the way out of every case that cannot be decided safely.

#### W1: Order and owner of a thread

- **Closes:** #87.1, #87.2, #87.3, #87.4
- **Blocked by:** U2, U3
- **Do:** Expose the existing per-stream version as an optional thread sequence. A fork table holds the owner's environment id and the ownership number; no row means owned by this environment from the start. The number rises with each move that the target accepted, and no decision about who owns a thread goes by it alone. The identity key joins it in W3. A position is owner, ownership number, `eventLogId`, thread sequence and the database-wide sequence, because `holdsCursor` works on the last scale. It answers known, gone back or too old. `holdsCursor` gives one answer for a run it has forgotten and for one that began after a backup, so keep the id of every server run in the fork table: one that is there and no longer kept by upstream is too old, and one that is not there means that the server went back.
- **Accepted when:**
  - The sequence rises by one per thread across pruning and never repeats. (#87.1)
  - Every thread has an owner and an ownership number. (#87.2)
  - No visible change; stock clients decode the events. (#87.3)
  - A position from after a backup is answered with "gone back" on the restored server, and one from a forgotten run with "too old". (#87.4)
- **Fails without it:** Prune everything, append, compare numbers: letting pruning drop the newest row fails it. A position without the database-wide sequence passes on a restored server.
- **Surfaces:** Server and contracts.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### W5: Copy the list to chosen machines, and show it

- **Closes:** #71.2, #84.1, #84.3, #84.5, #84.6, #84.7
- **Blocked by:** W1, I3, C2, C3, H6, L1, L3, M1
- **Do:** First check that the projection schema and `applyStoredEvents` can run against a second SQLite file opened only by the copy service, applying each event type twice. If not, use fork-owned tables holding contract JSON. An owner-side choice of holders on a link, none by default. The holder asks over its own link: a new route and capability serve list snapshots and changes in contract form with the W1 position. These calls repeat with nobody present, so they go only through H6's verified client, or the channel from I9 on, and otherwise the copy says that the address was not verified. File every copy under the identity of the link it came over, from H6, and not under the owner's environment id. A deletion, a request to delete, a new snapshot and a change act only on copies of that same link. Copies of an ended link stay as a set of their own until a person clears them, or until W10 joins them. A key read from the public description proves nothing here, since it can be copied. Pass every string of the list snapshots and changes through `withoutWebhookUrlToken` at the owner, and not only the newest message: the rows also hold titles, errors, waiting requests, goals and background tasks. A separate method serves copies to the holder's own signed-in clients and to threads with no link origin. One check on the caller decides that, and every later way to a copy uses it, since introduced apps will be added to those it refuses. Clients paint from one machine's copies and replace each machine's rows as it answers with the credential the client holds for it; a description alone replaces nothing. **Whose rows they are:** send with each owner's copies its environment id and the key that is the confirmed pin of the holder's link, or that there is none. The client files them under the holder, the link's identity, the id and that key. A machine that answers replaces them, and a link to one of the threads opens it, only by I3's function. If a person adds a machine that shows another key than the copies name, show both fingerprints first and keep the copies. Stopping, clearing, the size limit and the age are part of this node.
- **Accepted when:**
  - A new device that is paired with one machine and reaches no other shows every machine's list, with owners off. Bytes to a full list fall against M2. (#71.2, #84.1)
  - Types that are not safe to apply twice are listed and handled, and no database row crosses the link. (#84.3)
  - A stock client against MearCode (C2) and a stock machine linked with it (C3) pass with copying off and on, and see no copy. Off, or with linked environments off by policy, messages are the same as before, and a policy turned off later stops copying. (#84.5)
  - It works over one link from holder to owner, on the existing peer links. (#84.6)
  - A holder is chosen, and a machine that forwards needs to hold nothing. The choice says what a holder can read. (#84.7)
  - Choosing a holder without `access:write` or `orchestration:read` is refused, and nothing is served to it.
  - Live states carry their time, no command can be sent to a copy, and a thread never appears twice when its owner answers.
  - A link of any access level, a thread it started and a guest see no copy by list, search, read or link.
  - An app has a saved machine with the owner's environment id and another key than the holder names, added before the copies arrive and after: the copied rows stay, none is replaced or hidden, and both are shown. With the same key the rows are replaced. Where the holder knows no key, or the saved machine was paired before keys existed and has none, a machine that a person added replaces them, and each thread is in the list once. Two holders that name different keys for one id are shown apart.
  - Stopping ends copying at once, the holder deletes on its next call, and the owner shows "asked to delete" until then.
  - With Tailscale off or its status unreadable, an impostor answers for the owner's plain `ts.net` name while nobody is at the holder: it receives no token, none of its answers changes a copy, and the state says that the address was not verified.
  - At the limit, what was skipped is named.
  - With a webhook address in every string field of a list row, the newest message included, no list copy holds its token, in the snapshot or in a later change.
  - A holder whose link only reads gets the copies it was chosen for.
- **Fails without it:** M1 with owners off: without the change nothing shows. A linked caller of each level that asks for the list with copies: any copied entry fails.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. Thread list tool can include copies, marked, for the holder's own threads. Agents can see holders but not choose them.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### W7: Copy whole threads, and read them

- **Closes:** #86.1, #86.4, #88.1, #88.4, #88.5, #88.6, #88.7, #88.8, #88.9, #88.10, #86.3
- **Blocked by:** W5, A5
- **Do:** Export a family at one point (children, side chats, nested ones, and fork ancestors up to the shared run, marked as inherited history) with receipts and A5's record of the keys it sent, then changes in commit order, reading restored payloads and not raw rows. Choose by project or thread. Task definitions as data, without webhook tokens, and every string of the export through `withoutWebhookUrlToken`, since an agent's tool output holds the address. Whoever compares histories compares this form. The position carries the owner's schema generation, since migrations rewrite records without events; a change refreshes the copy. A holder may keep records that the owner's retention has dropped. A copy is replaced only by a history that contains it. Define "contains" once, for copies here and for the check on a returning thread: every run that had started in the other is present with the same id, thread and user message, whatever its status, end, checkpoint or delegation is now (a rewound run counts); every finished message is present with the same id, role, text and attachments; and a child thread that is absent counts only if the export carries the record of its deletion, so the export carries that record. A child that is merely missing is not contained. Waiting messages and runs that had not started are not compared. Otherwise it stays as a copy of its own. W5's binding to the link and its check of who may see a copy apply to whole threads as well.
- **Accepted when:**
  - A holder that slept from the middle of a run until after its end, and one that slept through a rewind, take the new snapshot in place of the old, with no second copy. (#86.1)
  - Chosen linked machines hold full copies; none do by default. (#86.1)
  - It works with relaying off. (#86.4)
  - With the owner off, every client opens a copied thread and reads its conversation, side chats and subagents. (#88.1, #88.4, #88.5)
  - The holder shows task definitions, its live task table stays empty and no gate script runs. (#88.6)
  - A machine the owner did not choose is refused. (#88.7)
  - Choosing a holder of whole threads needs `filesystem:read` as well, since checkpoints hold the project's files. Without it the holder gets the list at most.
  - With the link cut, the age grows and the state says it cannot be checked. (#88.8)
  - The limit names skipped threads and never presents part of a thread as whole, and clearing a thread, an owner or everything leaves no rows. (#88.9, #88.10)
  - Restore the owner to a point behind the holder: no turn the holder had is lost, and both histories open. (#86.3)
  - No copied record holds the token of a webhook address that stands in tool output, in the snapshot or in a later change.
  - At the point of copying, every record matches by id and hash what the owner serves. A side chat created during the copy arrives.
  - After an upgrade of the owner the copy matches again. A newer or unknown kind stops it with a named reason.
  - Deleting the thread at its owner deletes the copy at the next exchange.
  - Remove an owner, then link another key under its environment id, by hand. Have it ask for deletion, report every thread as deleted and offer a snapshot: the old copies stay and can be read. The same when it publishes the old owner's key without proving it.
  - Tool output that the owner's retention drops stays in the copy, and the copy is not replaced or set apart because of it.
- **Fails without it:** Create a child mid-copy and compare the family; a per-thread export misses it. Restore the owner behind the holder: taking the new snapshot loses the turns.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. CLI and thread read tools, under the same limits as the list. Agents can see holders but not choose them.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### W8: Copy checkpoints and attachments, and measure copies

- **Closes:** #88.2, #88.3, #82.12
- **Blocked by:** W7
- **Do:** Incremental Git bundles into a ref space or bare store named for the link's identity, each checkpoint kept by its commit. Attachments by hash and size, including those named only inside tool output. Validate every peer-supplied id and path. Measure through M1.
- **Accepted when:**
  - A diff opens on every client with the owner gone. (#88.2)
  - Every attachment referenced by a copied record opens there too. (#88.3)
  - Bytes for each replicated turn, snapshot size and catching up are recorded, stable ones as budgets, and a turn costs in proportion to its own content. (#82.12)
  - A hostile id or path writes nothing outside the store.
  - Refs never collide with the holder's own, and clearing removes them and the files.
- **Fails without it:** Peer sends a traversing attachment id; an attachment referenced only from tool output, which a message-only copy misses; one turn at two thread lengths, where resending the thread fails.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### W3: Only the owner acts

- **Closes:** #84.2, #86.2, #89.3, #89.4, #89.5
- **Blocked by:** W1, R1, R2, I3
- **Do:** One ownership check used in three places: the dispatch entry, after the receipt lookup and with its own allow-list (making a fork, and state that is only local), since the list in `refuseImportedThread` allows deleting and archiving, which here act only on what this machine still shows of the thread: a person can go on clearing away a thread that moved, and its statement stays; the outbox claim and recovery queries; and `EventSink` on both the transactional and progress paths, where a write to a thread owned elsewhere is a defect and fails loudly. A thread is given up only when no turn is running in it. Generate the list of automatic work from the owner-only inventory so that a new kind needs an entry. Add the signed statement with which a machine gives up a thread, or only its automatic work: an id of its own, the thread, its ownership number, the owner from then on by environment id and key, and the new thread that goes on if there is one. Both sides keep it, also after the thread is deleted, the signer before it sends it. It covers the thread and everything that moves with it, and so do the check and the wait below. A move that was refused is recorded as void by the signer and as refused by the target, and is shown to nobody. No node before this one sends statements. **A thread that waits for a choice.** Add one state, with a cause of its own among R2's: nothing automatic starts in the thread until a person chooses, a turn that is running finishes, and a message sent by hand runs and releases nothing else. A move of it is refused until then. Record the owning identity key and the environment id for the whole database, since the id is a file beside it and a copy of the database alone gets a new one. If the present key or id differs, put every thread that has ever moved and is owned here in this state, judged by the recorded id and not the present one, and record the present ones in the same transaction. A thread in this state counts as owned here until the choice; a later node adds the way for a restored machine. **"Go on here"** records the present key and environment id in the ownership rows and releases what waited. **"It goes on elsewhere"** writes the existing `departed` state with the machine that the statement or the recorded key names, switches the schedules off, ends resumes and watches, keeps queued messages readable, and lists held posts. A person chooses for one thread or for all that wait, and the choice is kept with the statement or the key, so that it is not asked again. Keep the earlier keys of this database, because statements signed with them are its own. A key that cannot be read at the moment is not a different one and holds nothing. A database from before this record takes the present key and id without a question. **Held webhook deliveries.** Build one store for every reason to wait, those that later nodes add included. Never answer 503 for one: `HookForwarder` turns 502, 503, 504 and 530 into `202 {queued: true}` where holding is on, `HookInboxStore.deliverDue` ends its run at the first of them, so that posts for other hooks wait too, and it deletes what is older than `HOOK_INBOX_TTL_MS` without telling the machine or the sender. `HookInboxObject` keeps a post on 429 and 500 in the same way until it is too old, and any other answer, 404 included, removes it there. While a reason to wait holds, `triggerWebhook` and `Workflows.deliver` check the token, the signature and the filters as today, then store the whole request in a fork table with its delivery id, the time it was received and the reason, in one transaction with the relay's delivery id and the task's replay key, and answer 202. The delivery log is no store, since it is trimmed and cuts bodies. It shows the post under an outcome that stock clients know, and the list of held ones is a read of its own. What was accepted before the wait and has not started goes into the table too, from an open window or from memory. The task's own coalesce key goes on merging, and nothing else does. When the reason ends, start each once, in order, under its delivery id and within the limits per minute, and leave one listed that is past `maxDeliveryAgeMinutes`, by then or already when it came. When the address stops starting work instead, start none and keep them listed until a person dismisses each. Held ones have a limit of their own and do not count towards `WEBHOOK_MAX_QUEUED_PER_TASK`. **At an address that starts nothing,** store every post with a valid delivery proof in the same list before answering as today with 409, 404 or 410. Such an address is a task that is switched off, by a person or a move, a task or workflow hook that was deleted, a task that no longer starts by webhook, and a token that was replaced; a post past `maxDeliveryAgeMinutes` is treated in the same way at any address. Mark it as one that does not run and whose sender may have been told that it arrived. **No age and no clock decides this.** `HookForwarder` holds a post at once when the tunnel is down and `HookInboxObject.wake` sends everything pending as soon as it is back, so an accepted post can be seconds old, and the time of receipt comes from another clock. Check the token first, against the present one and the digests kept, because the relay signs a proof for any token. Store the post in the transaction that claims the relay's delivery id and before `triggerWebhook` looks at whether the task is on, at the signature and at the filters, or a repeat would be answered as a duplicate of something that was never kept; the entry says whether the signature was good. `Workflows.deliver` does the same. `verifyRelayJwt` refuses a proof that was issued more than a minute ahead of this server's clock, and `RelayDeliveryProof` then calls the post direct: let it say when only the times were wrong, and treat such a post as one with a valid proof everywhere in this node, at the limits and at an address that waits included. A proof whose key cannot be checked yet gets 503, as today, and stays with the relay. Keep a digest of every token that stops being used, at each place that replaces or clears one or deletes its task or hook, the update of a task included, and never drop one for its age, since a post for it can come at any time. **The limits.** Posts that wait and posts that are listed at an address that starts nothing have a limit each. At a limit, answer 429, claim nothing and remember the relay's delivery id. The relay passes the 429 on to a sender whose post it only forwards and never uses that id again, while its inbox keeps a held post on 429 and brings it back under the same id. So store a post whose id is remembered also beyond the limit, which the inbox bounds. Keep these ids as long as `scheduled_task_webhook_relay_deliveries` keeps its own, which is longer than the relay holds a post. A post first refused so late that the relay's day ends before the next round is lost to that limit. A managed policy that blocks webhooks goes on answering 403 before any lookup and keeps nothing. The deliveries that R1 records as failed because their thread moved away go into the list.
- **Accepted when:**
  - Commands for a thread owned elsewhere are refused, and nothing else writes to it. (#84.2, #86.2)
  - For such a thread no queued run, schedule, gate script, limit resume, watch, continuation, compaction or title job starts. (#89.3, #89.4, #89.5)
  - A command that was accepted before the owner changed is still answered as accepted.
  - On a database copied without its keys, once with the `environment-id` file and once without it, and on one copied with its keys but without that file, a thread that has moved before starts no schedule, queued message, limit resume, watch or continuation until a person chooses, and neither does a side chat or a child of it. A message sent there by hand, from a stock client too, runs and releases nothing else. A thread that never moved works as before. After "Go on here" each waiting thing runs once. After "It goes on elsewhere" none runs, the queued text and attachments can be read and copied on every client, and the question does not come back after a restart.
  - Choosing for such a thread, and starting a held post, need `orchestration:operate`; without it both are refused and everything goes on waiting.
  - In such a thread, post to a scheduled task's webhook and to a workflow's through a relay that holds for offline machines, restart the server, and move the clock on by more than a day before the person chooses: the relay holds nothing, every post stands in the list with its whole body, a post to another webhook is not kept waiting, and each runs once after "Go on here". After "It goes on elsewhere" none runs, all stay listed, and a new post gets 409.
  - Fill the list to its limit: a new sender gets 429 and not `queued`, and a post that the relay had accepted while the server was off is stored when the relay brings it again, also with the server's clock an hour behind. Filling the list for addresses that start nothing leaves room for posts that wait. No reason to wait is answered with 503.
  - For a scheduled task and a workflow hook, at an address that was switched off by a move or a person, replaced by hand, or deleted: the relay holds a post and the server is back a second later, once with its clock right, once an hour behind and once an hour ahead; the relay brings a post that waited most of a day; and the relay forwards a new one. Each stands in the list with its whole body, starts nothing and gets the usual 409 or 404. A post with a token that was never used for that address, and one sent to the server directly, get the same answer and are not listed.
  - A post through the relay that is past its task's age limit does not run and is listed, whether or not the address waits.
  - Threads owned here behave as before.
  - With webhooks blocked by a managed policy, a post to any address gets 403 and is neither stored nor listed.
  - Archiving and deleting a thread that moved away, by the existing move, work at the old machine as before and change nothing at the new owner.
  - After an update of a database that recorded no owner, and with a key that cannot be read for a while, schedules and webhooks go on.
- **Fails without it:** For each kind of automatic work, own the thread elsewhere and count spawns and claims. Removing any of the three checks fails a case. Answering 503 for a wait loses the post of the case with the relay after a day. Judging by its age whether the relay had accepted a post loses the one that comes after a second.
- **Surfaces:** Server; the choice for a thread that waits and the list of held webhook posts, with starting and dismissing one, are on every client and the CLI. Agents can see the state but not change it.
- **Upstream has the gap:** Partly: upstream fences a moved thread at some calls only.
- **Only the user:** Post the drafted fix or report upstream.

#### W11: Continue a thread whose machine is gone

- **Closes:** #84.4, #89.1, #89.3, #89.4, #89.5, #89.6, #86.3
- **Blocked by:** W3, W8, O5
- **Do:** "Continue here" writes the copied family, in one transaction, as a new thread with identities of its own that names what it continues, the machine by environment id and key. Every id in the records goes through one map from old to new, driven by the branded id types in the contracts so that a new kind of record cannot be missed. Fork ancestors are not written as threads. Their records, checkpoints and attachments go to a table of inherited history that belongs to the new thread, and everything that follows `forkedFrom` (`readInheritedHandoffItems`, `readForkHistoryItems`, the thread as shown) reads them there for a thread that arrived, and never from a live thread with the ancestor's id. The copy stays in the copy store as it was, and nothing in the live tables refers to it. A run that was open is closed as interrupted, and the first run gets the history as after a change of provider. The new thread starts in the most restricted mode until the person picks one. Of what is automatic only scheduled tasks are written, switched off in the form stock builds know. Waiting messages are listed with their text for the person to send and never placed in the queue, since any send releases a held queue. Continuations, limit resumes, watches and lasting approvals are not written. Build the rule of the ownership page for what arrives and can run, in a form that W12 reuses. Each record kind and field of the export gets one of the page's five treatments in one typed table, and one without an entry does not compile. Store with every trust in a folder and approval of a script, and with every withdrawal of one, who made it and what it replaced, as the rule on removal asks. Two gates, both checked where a process is started and both recording which machine the content came from. On the folder: no provider, gate script, setup, settle, layout or project script and no Git hook starts in it before a person here trusts it, nor in a fork or another folder prepared from it. The gate follows the files and not only the folder. Record every commit, checkpoint and branch that arrives with its origin and whether a person here trusted it. A commit, checkpoint, branch or merge made here takes over the mark of what it was made from, whether that is a waiting folder or a marked commit, until a person trusts it. One function writes files from a commit, and everything that does so calls it: `CheckpointService.restore`, `TaskFolders`, `restoreMissingWorktree` and the same step in `CheckpointRollbackService`, every caller of `createWorktree` (launch, scheduled tasks, delegated children, the worktree tool, the client's request), `switchRef`, the branches that a move made for subagents, and `HandoffGit` and `HandoffScratch`. If the content arrived and is not trusted, it first stores that the folder waits, then ends the provider sessions in it, then writes with hooks off, whoever owns the folder. Content without a mark is written as today, Git hooks included, since large-file and setup hooks depend on it. `CheckpointRollbackService` opens the provider session before it restores, so for such a checkpoint the files come first and the session, with the rewind of its conversation and the edited message, only after trust. The edited message is stored with the waiting step, and goes back to the composer if the person declines. The state is kept by path beside the origin and is not dropped when the folder is removed. While a folder waits, a webhook post for a task or a workflow that would work in it goes into W3's store with that reason and is answered as accepted, and starts once after trust. If the person declines the files, it waits until the thread has a checkout of their own, or is listed when the task is switched off. A lint rule keeps other modules from writing a commit's files. On a command that arrives in a record, today `gateScript` alone: `checkGate` runs it only if a person here approved the hash of that text, whichever folder it would run in, as `LayoutCommandApprovals` does for layout commands. Until then the task shows that it waits, with no process and no run. Only an approval, or a different text saved by a person here, opens it. Trusting the folder, switching the task on, also from a stock client that does not show the script, or saving the same text does not. Leave out model options that set the agent's own mode (`withoutAgentModePicks`) and `toolOverrides` that switch something on, hold each task's own mode to the thread's, and map every stored path (worktree, checkpoint, workspace strategy, workflow handles) to a folder prepared here or drop it. The dialog lists what in the folder would run, as each adapter declares for its provider (hooks, MCP servers, environment, plugins), with the project file's commands, and says that this approval covers every file from the other machine that is there now, and none that comes later. Gate scripts are shown and approved one by one. A script that a person here writes needs no approval, and removing the script lets the task run without one. What a person does with Git by hand, and a command that an agent runs within its mode, stay outside the gate. A thread that waits may still be copied to a holder, since whatever is continued from a copy waits. Without trust the person picks a checkout of their own. A thread that this machine gave up is offered in the same way, and so is one that waits for the answer to a move. Continuing the latter marks it as continued in the new one, and an answer that comes later never starts it again. Whether the owner answers is asked over the copy's own link. After that link has ended the copy is offered at once, whatever answers under the environment id. The dialog also says how old the copy is, which files it starts from, what is missing, and that the old machine may still work.
- **Accepted when:**
  - It is offered on a full copy whose owner does not answer, by a person, never after a delay. (#84.4, #89.1)
  - It is offered on the copies of a removed owner while another machine answers under its environment id.
  - Nothing automatic runs in the new thread until a person switches it on. This holds for every kind in the same change, and with the link cut each runs on the old side only. (#89.3, #89.4, #89.5, #89.6)
  - Switching a scheduled task on says that the old machine may do the same work, and starts it at its next time without catching up.
  - A hostile copy recorded with full access, queued messages, a gate script, an agent mode among the model options, a switched-on tool server, and a checkpoint holding a provider hook, an MCP server, a setup and a settle script and a Git hook runs none of them before the folder is trusted, for every adapter, and the gate script not before its own approval either. Nothing runs in more than the chosen mode afterwards.
  - The person declines the files, picks a checkout of their own and switches the task on, from any client, a stock one included: no gate process and no run starts until the text of the script is approved. The same when only the folder was trusted. A text changed by one character asks again.
  - The present files are clean and trusted, and only a checkpoint from the start of the thread holds a provider hook. Going back to it puts the hook on disk and starts nothing, a session already open included, until a person trusts the restored files, for every adapter. The same when the person declined the files and works in a checkout of their own, when the folder was deleted and made again from the arrived branch, when the project's folder is switched to that branch, and when a fork, a scheduled task or a delegated child starts from it. Killing the server between the mark and the last file leaves the folder waiting. A checkpoint or commit made here in the waiting folder, or on top of the arrived branch, waits in the same way when it is checked out somewhere else. Going back to one that was made here after the files were trusted asks nothing.
  - A field added to an exported record without a treatment does not compile.
  - A session without `terminal:operate` cannot trust a folder, and one without `orchestration:operate` can neither continue a thread, approve a script nor switch on what arrived. Each is refused before anything is written.
  - Continuing twice from two copies, and on a machine that already holds the thread as a former owner, gives separate threads. Each still shows what it started from after the copy was refreshed, cleared or replaced. (#86.3)
  - No thread, run, item, message or checkpoint of the copy appears in the live tables under its old id.
  - Continuing a forked thread shows and hands over the inherited turns, and adds one thread to the list and not two.
  - Killing the server at any step leaves the copy, or the copy and a whole new thread.
  - Workflow steps, webhooks and tasks delegated to a third machine are listed as not following, the last with a link to where they run.
  - Waiting messages and links offer the new thread and do not follow by themselves; one that may have run on the old machine says so.
  - A person here writes a new gate script for such a task, or removes the script: the task runs at its next time without an approval.
  - A thread whose folder waits is copied to a holder and continued there: it waits there too, whatever access the owner has on the holder.
  - Deleting the original thread at its owner afterwards deletes the copy and not the new thread.
  - A worktree, a branch switch and a rollback of content that did not arrive from another machine run the same Git hooks and scripts as before.
  - A message that was edited for a rollback to an untrusted checkpoint is still there after a restart, and is back in the composer when the person declines the files.
  - A draft in the composer of the copied thread is offered in the new thread and stays until it is used.
  - A thread with a webhook task is rolled back to an untrusted checkpoint, and posts come for the task and for a workflow in that folder, directly and through T3 Connect: each is accepted, listed with the reason, survives a restart, starts nothing before trust and runs once after it. After the person declined the files and switched the task off, its posts stay listed and none runs.
- **Fails without it:** Two servers: cut mid-turn, continue, and count spawns and claims on each. Inheriting the mode, or starting a provider in a folder with a hook before it is trusted, fails it. A gate on the folder alone fails the case with a checkout of one's own. A gate that opens once for a folder fails the case with an earlier checkpoint.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. CLI. Agents can see that a copy exists but not continue from it, trust its files, approve a script or switch on what arrived.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### W10: The old machine returns

- **Closes:** #86.3, #90.1, #90.2, #89.3, #89.4, #89.5
- **Blocked by:** W11, I9
- **Do:** Copies of an earlier link join those of a later one when the later one's peer has proved, in a channel, the key that was the earlier link's confirmed pin. The holder reports the continuation on its next call, with whether the new thread has turns since the copy. The holder sends it only over the link that the copy came over, or one joined to it. A machine that once owned the thread may report as a holder does, since it can continue a thread it once had. Only a person at the old machine confirms it, only for a thread which that machine owns and that does not wait for W3's choice, and once no turn is running there or about to continue after a restart. Until then the old thread goes on as it was. On confirming, compare the sides by the table on the ownership page, from the position that the new thread stored when it was made. The copy may have been refreshed since, so its own end is not used. Where the new thread goes on, or both stay, the old machine signs W3's statement, with itself as the owner and naming the new thread, gives it to the holder at its next call, and ends automatic work in the old one: accepted webhook deliveries, those in W3's store included, turned into waiting messages, schedules off, webhook addresses answering 409 by W3's rule for an address that starts nothing, waiting messages held, resumes and watches ended. Where only the old thread has turns, the holder signs one for the new thread instead. A holder whose thread gained turns since its report signs nothing and reports again. The marker for "continued there" is the existing `departed` state. For a thread that was given away since, the answer says so and where it went, and nothing changes on either side. The answer names the waiting messages that already ran, so that the list in the new thread marks them, and brings the text of those that people queued on the old side since the cut and that did not run, which the new thread lists as well. Nothing on either side switches automatic work on, no setting is carried over, and there is no undo: "Continue here" goes on from a thread that is marked as continued elsewhere. Switching a schedule on in either of two threads that stay says where else it may be running.
- **Accepted when:**
  - Every turn written on either side exists afterwards, also when the cut was mid-turn and both finished. (#86.3)
  - Where only one side has turns the other is marked as continued there, with nothing to merge. (#90.1)
  - Where both have turns, the old thread stays usable beside the new one, as a fork from the last shared turn, with its automatic work off. (#90.2)
  - Heal after a queued message, a schedule and a limit resume came due on the old side during the cut: one effect of each across both machines, and none in the new thread that a person did not switch on. (#89.3, #89.4, #89.5)
  - The old side raises its permission mode, changes a gate script and edits a task during the cut: after confirming, the new thread has none of it and the differences are shown.
  - The new thread gains a turn between its report and the confirmation: both stay, and neither is marked as continued in the other.
  - Two holders both continued the thread: the second report changes nothing, its answer names the first, and automatic work is off in both until a person switches it on.
  - Continuing from the old thread after confirming gives a third thread with its automatic work off.
  - A report from a machine that is neither a holder of that thread nor a former owner of it changes nothing. One about a thread that has moved on is answered with where it went, and automatic work at the new owner and in the continued thread stays as it was.
  - Confirming without `orchestration:operate` is refused, and no statement is signed.
  - Link an owner again with the same key: once it has proved the key in a channel, its earlier copies follow it again and it can have them deleted. A machine that only publishes that key gets neither.
  - A person queued a message on the old side during the cut and it did not run before the confirmation: it is readable in the old thread, is listed in the new one, and starts nothing by itself. Where the old thread goes on instead, the same holds for a message queued in the new one.
- **Fails without it:** M1: cut, continue, let each kind of automatic work come due, heal, confirm, count effects. Switching the new thread's tasks on by itself fails it.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. The result links both threads. Agents can see a report but not confirm it.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### W14: Propose a merge for what overlaps

- **Closes:** #90.3, #90.4, #90.5
- **Blocked by:** W10
- **Do:** A delegated task in a temporary worktree with both branches, no forge credentials and no permission to change either thread. One branch came from another machine, so W11's gate on the folder holds the worktree until a person trusts it, and the approval card lists what in the changes would run from the folder they go into. The existing `thread.merge_back` passes on conversation and no files, so applying the approved result is new: it goes through W11's function for writing files, with hooks off, and the approval is recorded as trust for exactly those files. List pull requests from thread links and pushes from remote tips against the shared checkpoint, naming those sources. An approval card bound to both positions.
- **Accepted when:**
  - An agent proposes a merge in a worktree of its own and cannot push or change either thread. (#90.3)
  - Pushes and pull requests from both sides are listed, with what the list was built from. (#90.4)
  - Nothing is applied before approval, and the card survives a restart. (#90.5)
  - Approval after either side moved on is refused.
  - Applying the result needs `orchestration:operate` and `terminal:operate`, since it also trusts the files.
  - A provider hook in the other side's branch starts nothing before a person trusts the worktree, and the card names it. Applying the approved result opens nothing else that waits in the folder.
- **Fails without it:** Add a turn on one side, then approve: must be refused.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. Agents can request the proposal; only a person approves.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### W12: A planned move keeps the thread

- **Closes:** #89.2, #89.3, #89.4, #89.5, #70.5
- **Blocked by:** U4, W11, S1, A3
- **Do:** Between machines that both support it, replace the existing move. As now, it starts at the owner and uses the owner's own link to the target, and needs no link back. Stop starting work. Webhook posts go into W3's store, and a message that a person or an agent sends goes into the queue with the reason that the thread is moving, so that it is among what moves, or starts here if the move ends. Where a message cancels a waiting move today, it still does. From the statement on, a message is refused with a reason of O2 that leaves it with its sender. Wait for the running turn, for one that a restart cut and that is about to continue, and for tasks delegated to a third machine, then push the family in the export form of W7 and W8, leaving out content that the target says it holds by hash. It can be cancelled until the last step: the owner sends W3's signed statement, and from then on starts nothing until it knows the answer. Only the thread and its children change owner. Fork ancestors go into W11's table of inherited history under the ids they have, whether or not the target has such a thread. The target takes the family over in one transaction, which also stores that statement and the earlier ones, which travel with the thread for the check below. On its acknowledgement the owner writes the existing `departed` state and takes out the thread's scheduled tasks in one transaction. Taking out a webhook task would delete `scheduled_task_webhook_pending` and the replay keys with it and answer the sender 404, so those stay, switched off: the old address then answers 409 and the delivery log shows the post, and W3's list keeps every one that came through the relay. From the start of the move until its end W3's store takes every post for the thread, since neither the wait for a turn nor the one for the target's answer has a limit. Directly before the statement, in the transaction that fixes what is sent, turn every accepted delivery that has not started into a waiting message, held ones and those in an open window or only in memory included, with its delivery id in the command id as today. A post after that stays in the store: it starts here if the move is cancelled or refused, and otherwise is listed here and in the result of the move, with its text to send on to the thread. A post to the new address waits in the new owner's store while the folder there waits for trust. Run no gate script for it: `runTask` runs one only for a timed run, while a webhook task can still store one from when it was timed. R1 postpones what falls due during a move, and these are the exception, since they have to go along. A cancelled or refused move ends the hold. The replay keys and the outcome that a task still watches for go with it, the receiver makes the address, and the schedule keeps `signature`, with which `triggerWebhook` refuses a task that has no secret. A thread that returns takes up the rows kept for it, with their address and secret. **One typed table says for every table and record that names the thread or one of its tasks** whether it is finished before the last step, goes along, or ends and is listed for the person: pending deliveries, replay keys, the delivery log, pending settle scripts, watches, limit resumes, guest links, workflow steps and A5's keys are some. A test over the schema finds one without an entry. At an address that H6 cannot verify, and without the channel, the existing move is used. Reuse the existing handling of a lost reply. The target stores a refusal under the statement's id before it answers, so that a late copy of the same request is refused too. If a person continued the thread here before the answer came, a refusal leaves it marked as continued there. The target refuses the whole move and writes nothing unless all of this holds: it does not own the thread and did not delete it as its owner; every record belongs to the thread or its children, or to the chain of `forkedFrom` runs that leads to it; no id or command id of the thread or its children exists here outside them; and if it gave the thread away, no turn is running in it, the statements that arrive lead from the one it signed to the sender, each signed by the owner that the one before names, and the arriving history of the thread and its children contains the one it has. After a refusal the existing import into a new thread is offered. Rewrite each receipt's `resultSequence` to the place of the takeover in the target's log. The ids of O3's last changes travel with the thread. Carry uncommitted and unpushed work and the native session. Lower the mode with `modeWithinLink` and keep `linkOrigin` as the existing move does. The sender does the lowering, so the target checks it too: it holds the thread, its children, each task record and every thread a task starts to the link's level and gives them its origin, and refuses an agent mode among the model options with `refuseAgentModePick`, as the existing import does. What arrived by a move before this node has no mark and goes on as it did. Apply W11's table to everything that arrives from now on, the existing import included, since a sender chooses which kind of move it asks for. If the sending machine has full access here by U4's function, modes are kept and neither gate applies; the rest of the table does. In every other case, a link with full access that a managed policy holds lower included, both gates apply, to files as well as to scripts: the gate on every folder this server prepares from another machine's files, and the gate on the text of a script whether or not files came with it. A second move into a folder that was trusted before makes it wait again for whatever is new. Checkpoints and branches keep W11's record of origin: the target takes over the mark that the sender gives, also over a full-access link, and an import by a machine that knows no such mark gets only the thread's present files, and none of the marked ones. A moved task arrives switched on, so the second is what holds its script. The owner refuses to move a thread while its folder or a script of its tasks still waits, by this move and by the existing one, except back to the machine it came from. Replace checks on the `thread:import:` prefix with a stored origin. A request that names a thread which kept its identity goes to its present owner, a read and a send alike, under the caller's own link, on top of A3's routing. The present owner is the machine that the statement names with its key, which goes into I3's field beside `departed`: a link, a saved machine or an outbox entry is used for it only by I3's function.
- **Accepted when:**
  - A to B to A keeps one identity and the whole history, and a move works with a link from source to target only. (#89.2)
  - Move a thread with a side chat from A to B, rewind at B past a turn that ran on A and delete the side chat, then move back: the thread keeps its id, the turn shows as rewound and the side chat stays deleted. (#89.2)
  - Move a thread with a waiting message, edit it on the target, then move it back: the move is accepted, the thread keeps its id and the edited text is what runs. (#89.2)
  - Move a fork from A to B while its parent goes on at A, and back: the parent keeps every turn, only A owns or lists it, and the fork shows its inherited turns on both. Then moving the parent to B works. (#89.2)
  - A fork that names as its parent a private thread of B, with or without history for it, neither changes that thread nor shows or hands over any of it.
  - Automatic work follows and runs on the new owner only. (#89.3, #89.4, #89.5)
  - Accept a webhook delivery into an open window and another without one, move before either starts, and count: one run each across both machines, also when the move is cancelled or either side restarts at any step. A post during the wait for the running turn is accepted and is among them. (#89.3)
  - Through a relay that holds for offline machines, post while the move waits, and again after the statement was sent and its answer lost, and let more than a day pass at each: the relay holds nothing and no post gets 503. The first runs once. The second runs once at the old owner if the target refused, and is otherwise listed there and in the result of the move, also after a restart. (#89.3)
  - The same for a webhook task that still stores a gate script which fails: its delivery runs once and no script process starts. (#89.3)
  - A post that T3 Connect accepted while the old owner was offline, and brings after the move, starts nothing and stays in the list at the old owner, whole and marked as one whose sender may have been told that it arrived. This holds when it comes a second after it was held, with the old owner's clock behind, and after more posts than the delivery log keeps.
  - After the move the task has a new address, and the move named it beforehand as one whose sender needs updating. A task that asked for signatures refuses an unsigned post there until a secret is set. A post to the old address starts nothing and shows in the log at the old owner. Moved back, the old address works again. (#89.3)
  - A table that names a thread or a task and has no entry fails the check.
  - An agent's send over a link lost its reply, and the thread then moves: a repeat with the key is not sent from the new owner.
  - Outbox entries never attempted follow to the owner; attempted ones without a receipt ask. (#70.5)
  - An app, and a linked machine, know a machine that uses the new owner's environment id with another key: no waiting entry, read or send goes there, the moved thread is not hidden behind one of its threads, and the person is told.
  - Archiving and deleting the thread at the old owner after this move work there and change nothing at the new one.
  - A message accepted by A whose reply was lost is not run again on B.
  - With A's log far ahead of B's, repeat at B a settle that A accepted: the client's pending state clears and later changes on B show.
  - The answer to the last step is lost, and the person continues the thread in a new one at the sender. Then the target answers, once that it took the thread and once that it refused: nothing starts in the old thread at the sender in either case.
  - A target refuses, and the same request reaches it again later, after the reason for the refusal has gone: it is refused again.
  - Move X from A to B and on to C, and back to A: it works, and A has the whole history.
  - A lost acknowledgement leaves one owner, and so does a restart of either side at any step.
  - A peer that offers a thread B owns, a thread, child, message or command id that B uses for something else, a record outside the thread, its children and the runs it was forked from, or a thread B gave away without the statements that lead to the sender, changes nothing on B.
  - If A holds turns of the thread that the present owner never had, moving the thread back to A is refused and those turns are kept.
  - Uncommitted edits, new files and unpushed commits arrive, and the native session resumes where it can.
  - The thread has no more access on B than A has there. Over a link without full access here, a provider hook, a Git hook or a setup, settle or layout script in the arriving files runs only after a person at B trusts them. The same checkout sent through the existing import, by a peer that says it is a stock one or after a refused move, is held in the same way.
  - Starting a move without `orchestration:operate` is refused before the thread stops accepting work. Trusting what arrived needs `terminal:operate` at the receiver, and approving a script `orchestration:operate`.
  - C3's move from a stock machine over a link below full access arrives whole, the sender shows the thread as moved, and a stock client at the receiver shows its message as waiting with a note that says why. After a person trusts the files from a MearCode client or the CLI, it goes on by itself. Over a full-access link C3 passes unchanged.
  - Over a limited link, move a thread from M to A whose present files are clean and whose first checkpoint holds a hook. After a person at A trusted the files, or declined them for a checkout of their own, going back to that checkpoint starts nothing before approval. Move it on to B, where A has full access: the checkpoint still waits there, and a stock B does not receive it.
  - Move the thread back to M, add a hook there and move it to A again into the folder that was trusted: the folder waits.
  - Over a link with less than full access, move a thread with a due, enabled task whose record holds a gate script: with no files, into the project root; into a worktree that B already has; and with files that the person at B declines for a checkout of their own. In none of them does a process or a run start before a person at B approves that text, and the task shows that it waits. Over a link with full access here it runs as before.
  - The same moves over a link that was given full access, to a machine whose policy holds modes at each lower level: the script waits for approval, and a hook, a setup, settle or layout script in the files waits for trust, by this move and by the existing import. When the policy is lifted before a person decided, what had arrived goes on waiting.
  - Over a link with full access here, the sender's project scripts as settings, tool server definitions, sign-in details, a webhook secret and a lasting approval still do not arrive, a path of the sender is not opened, and a kind of record without an entry is refused.
  - A restart cuts the turn while a move waits for it: the turn continues and ends at the old owner, and then the thread moves. The continuation runs on one machine.
  - An agent that reads a thread which moved with its identity, or sends to it, reaches the new owner without following a pointer, and is refused where its own link does not allow it.
  - A hostile sender that does not lower a mode, sends a task recorded with full access, an agent mode as a model option, a switched-on tool server or a path of B's own in a record gets none of them.
  - Move a thread with a provider hook, or with a gate script and no files, from M to A over a limited link, then on to B, where A has full access, while nobody has approved it on A: A refuses, by either kind of move and to a stock B, and moving it back to M works. A fork made of it on A runs nothing either.
  - An upstream build with the same newest migration, opened on A's database, starts nothing for the thread.
  - Moves to and from stock keep using the existing import. Over a full-access link they work as before, and over any other only the wait for trust is new.
  - A thread that B owned and deleted is sent to B by a peer under the same id: B refuses the move and writes nothing.
  - A thread that a limited link had moved here before the update goes on working after it, its scheduled tasks included, without waiting for trust.
  - A message sent from MearCode and from a stock client while the move waits for a running turn runs once, at the new owner, or here when the move is cancelled or refused. One sent after the statement is refused and its text is still with the sender.
  - A draft in a composer for the thread, with an attachment, is offered at the new owner on every client and is not cleared by the move.
- **Fails without it:** Drop the reply, move, retry: without the change the message runs twice. Writing a fork's ancestors over live threads fails the fork case. A gate on arriving folders alone runs the script of a move without files.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. Handoff tool. Agents can see what waits but not approve it.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### W13: Ask when this machine was restored from a backup

- **Closes:** #86.2, #89.3, #86.3
- **Blocked by:** W10, W12, M3
- **Do:** When two linked machines meet, after a start, a wake or a lost link and in either direction of call, each shows the other the statements of W3 that the other signed, or one digest where nothing changed. Nothing is passed on for a third machine, and nothing is ticked off as told, since the receiver can be restored. A statement that is signed with this machine's key, or an earlier one of its database, and that it does not have means that its history went back. It then puts the thread that the statement names, and every other one that has ever moved and is owned here, into W3's waiting state. A statement by anyone else changes nothing. The question shows where the statement says that the thread went. A statement for which a person chose does not ask again. Offer "Continue here" also on a thread that moved away, when its new owner does not answer or no longer has it. Do not compare histories between machines, and start work without waiting for the first contact: an unnoticed restore is a limit that the design states.
- **Accepted when:**
  - Move a thread from A to B and restore A to before that, with a schedule, a queued message and a limit resume in it and in a side chat of it. Once A has been in touch with B, none of them starts at A until a person chooses, and a turn that was running finishes. After "It goes on elsewhere" A shows the thread as moved, and B is its only owner. (#86.2, #89.3)
  - The same after a confirmed "continued there".
  - With B gone for good after the contact, "Go on here" lets A's thread go on, and the same statement does not ask again, also after a restart.
  - Another thread of A that had moved before the backup waits too. One that never moved goes on.
  - A statement that the server never signed, and one that it has, change nothing.
  - Turns run since the restore stay in the thread at A and can be continued in a new one. (#86.3)
  - Restore the new owner to before the move: the former owner says that the thread is not there and offers to continue in a new one.
  - With no machine in touch, work goes on.
- **Fails without it:** M1: move, restore the old owner, and let it meet the new one with a schedule due. Without the question both run it for ever.
- **Surfaces:** Server; the question and "Continue here" on every client and the CLI. Agents can see the state but not choose.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### S1: Provider sessions that can move: contract and Claude

- **Closes:** #91.1, #91.2, #91.3
- **Blocked by:** Nothing.
- **Do:** An optional export and import on the provider adapter with a format and version. Implement Claude from the backup branch's hash-checked copy into the target's own location. Never include sign-in, settings or the copies of project files that some providers keep with a session for going back. Withhold webhook addresses in what is exported, or export no session where the format does not allow it. On the target, start it with that machine's settings, the thread's mode and the folder prepared there, whatever the files name. Stop or snapshot at a known length. Every other adapter declares no until shown otherwise. Use it first in the existing move, so that it stands alone.
- **Accepted when:**
  - Every adapter has an answer. (#91.1)
  - A moved Claude thread resumes its native session, with no transcript injected. (#91.2)
  - A refused import continues from the transcript and says so. (#91.3)
  - Files outside the session are never exported, and a webhook address in its tool output is withheld.
  - A session whose files name a broader mode, another folder or a tool server, or end in an unfinished command, resumes in the thread's mode here and runs none of it by itself.
- **Fails without it:** Contract test over every adapter; a move that checks the native id resumed.
- **Surfaces:** Server and provider packages; the note shows on every client.
- **Upstream has the gap:** Yes: upstream moves only a transcript.
- **Only the user:** Post the drafted fix or report upstream.

#### S2: Decide session moves for the other providers

- **Closes:** #91.1, #91.2
- **Blocked by:** S1
- **Do:** One real run each with the cheapest model for providers whose store looks movable (Codex, Pi, Antigravity, Muse), and for a vendor export where one exists (OpenCode, Cursor). Implement those that work; record why not for the rest.
- **Accepted when:**
  - Each provider is declared from an observed run, not from reading. (#91.1)
  - Those that work pass the S1 contract test. (#91.2)
- **Fails without it:** The S1 contract test for each one enabled.
- **Surfaces:** Provider packages.
- **Upstream has the gap:** Yes, as S1.
- **Only the user:** Sign in to any of these providers that has no existing login on the test machines.

#### S3: Include the native session in full copies

- **Closes:** #91.2
- **Blocked by:** S1, W11
- **Do:** Carry the export in the copy when the thread is idle. "Continue here" starts the new thread from a copy of it, once the files are trusted. Its native ids lead to the new thread's records and never to those of the thread it continues.
- **Accepted when:**
  - Continuing after the owner is lost resumes the native session where supported. (#91.2)
  - A session from an older point than the transcript is not used silently.
  - The old thread's own session is untouched, and on a machine that holds both threads a resumed subagent reports to the new one.
- **Fails without it:** Copy, stop the owner, continue: the provider reports the copied session.
- **Surfaces:** Server.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### E1: Run every feature together on a poor link

- **Closes:** #119.1, #119.2
- **Blocked by:** O6, O7, L5, L8, H5, H11, H12, H13, R3, R4, R5, R7, R8, R10, A1, A2, A3, A4, A6, A7, D6, D7, D8, D9, P3, P5, M4, W13, W14, S2, S3
- **Do:** One scenario in M1 with several machines, a slow lossy link, one machine asleep and one gone: read, send, answer, stop, relay, continue. Compare with M2. Read every clause below against the released product before closing anything. Update the user documentation and #119, #71 and #86, and delete this page.
- **Accepted when:**
  - No step waits for a link when the device has something to show, and every action takes effect once. (#119.1)
  - Every related issue is closed, or says what is left and why. (#119.2)
  - Totals are no worse than M2 with optional features off.
- **Fails without it:** The scenario itself.
- **Surfaces:** Every client.
- **Upstream has the gap:** Not applicable.
- **Only the user:** Nothing.

## Every clause and where it is closed

A clause is numbered in the order the issue states it, "Also" lines and acceptance lines included. It is closed when every node listed has merged. Each listed node has an acceptance criterion that names the clause.

### #44 Send to a disconnected thread

| Clause | What it asks                                          | Nodes      |
| ------ | ----------------------------------------------------- | ---------- |
| 44.1   | Text is lost by a reload or quit after sending starts | O5         |
| 44.2   | The row disappears on thread switch                   | O5         |
| 44.3   | Cannot send while the machine is disconnected         | O5         |
| 44.4   | Cannot send while messages are loading                | O5         |
| 44.5   | Stored on the device first and shown as waiting       | O10, O5    |
| 44.6   | Survives switching thread, reload and restart         | O5, O6     |
| 44.7   | Delivered when the machine is reachable               | O5         |
| 44.8   | Never sent twice                                      | O3, O5     |
| 44.9   | Can be cancelled or edited while it waits             | O3, O5, O7 |

### #120 Answer, approve and stop offline

| Clause | What it asks                                                      | Nodes                  |
| ------ | ----------------------------------------------------------------- | ---------------------- |
| 120.1  | Answer without waiting                                            | O8                     |
| 120.2  | Approve or deny without waiting                                   | O8                     |
| 120.3  | Stop without waiting                                              | O1, O9                 |
| 120.4  | Stored on the device and shown as waiting                         | O4, O8, O9             |
| 120.5  | Delivered once                                                    | O8, O9                 |
| 120.6  | Checked first; dropped if already answered or the run moved on    | U3, O1, O2, O3, O8, O9 |
| 120.7  | I am told when it is dropped                                      | O8, O9                 |
| 120.8  | An approval never applies to anything other than what I was shown | O8                     |

### #132 Open a thread at once

| Clause | What it asks                                                                                         | Nodes |
| ------ | ---------------------------------------------------------------------------------------------------- | ----- |
| 132.1  | Opens at once with whatever the device holds                                                         | L1    |
| 132.2  | Says how old the copy is                                                                             | L1    |
| 132.3  | Catches up behind without blocking reading, typing or sending                                        | O5    |
| 132.4  | Saves a thread already idle at app start, or finished while the app was closed                       | L4    |
| 132.5  | Saves a thread running on a machine I have not opened                                                | L4    |
| 132.6  | Saves those past the newest few, and settled or snoozed ones                                         | L4    |
| 132.7  | Recent and unread threads on every machine are saved ahead, newest messages first, within the budget | L4    |
| 132.8  | With no copy: title, state and newest messages as they arrive                                        | L5    |

### #55 Answer before history

| Clause | What it asks                              | Nodes  |
| ------ | ----------------------------------------- | ------ |
| 55.1   | Question and options come with the signal | L2     |
| 55.2   | Answer before the messages have synced    | L2     |
| 55.3   | History loads behind, newest first        | L2, L3 |
| 55.4   | Prefetch threads that need me             | L4     |

### #121 Load what matters first

| Clause | What it asks                                 | Nodes |
| ------ | -------------------------------------------- | ----- |
| 121.1  | The open thread loads first                  | L3    |
| 121.2  | Anything waiting on me loads first           | L3    |
| 121.3  | One slow machine does not hold up the others | L3    |
| 121.4  | A low-data mode I can switch on              | L7    |
| 121.5  | Puts off background sync                     | L7    |
| 121.6  | Puts off large tool output                   | L7    |
| 121.7  | Puts off attachments                         | L8    |
| 121.8  | Puts off previews                            | L8    |
| 121.9  | Puts off update downloads                    | L8    |
| 121.10 | Until I ask or the link improves             | L7    |
| 121.11 | Prefetch then fetches only the question      | L7    |
| 121.12 | Load order is measured first                 | M2    |

### #48 Queued message position and reason

| Clause | What it asks                                | Nodes |
| ------ | ------------------------------------------- | ----- |
| 48.1   | Position, reason and sender shown to me     | R2    |
| 48.2   | Position, reason and sender shown to agents | R2    |
| 48.3   | A queue command for scripts                 | A8    |
| 48.4   | A send mode for scripts                     | A8    |
| 48.5   | The reason in the send result               | A8    |
| 48.6   | Say that `queue` waits for the whole turn   | A8    |
| 48.7   | Tell the sender about cancelled messages    | R5    |
| 48.8   | Tell the sender about long-waiting messages | R5    |

### #57 Stalled or never-started runs

| Clause | What it asks                                                 | Nodes |
| ------ | ------------------------------------------------------------ | ----- |
| 57.1   | Detect a stalled run                                         | R6    |
| 57.2   | Detect a provider limit                                      | R6    |
| 57.3   | Detect a run that never started                              | R6    |
| 57.4   | A child's provider failure does not arrive as its answer     | R7    |
| 57.5   | Offer an action: retry, move, switch provider                | R6    |
| 57.6   | "Prompt is too long"                                         | R8    |
| 57.7   | Failed compaction                                            | R8    |
| 57.8   | Queued messages that never start although nothing is running | R3    |
| 57.9   | A scheduled task stopped by its earlier held run             | R4    |

### #51 Restart cancels subagents

| Clause | What it asks                                   | Nodes   |
| ------ | ---------------------------------------------- | ------- |
| 51.1   | Delegated children survive a server restart    | R10     |
| 51.2   | Their background work is picked up or reported | R10     |
| 51.3   | An ended session, not only a restart           | R9      |
| 51.4   | The parent does not brief them again           | R10     |
| 51.5   | Turns ended by a closed provider stream resume | R9      |
| 51.6   | Sessions come back by themselves               | R9, R10 |

### #94 One blocked read hangs the server

| Clause | What it asks                             | Nodes  |
| ------ | ---------------------------------------- | ------ |
| 94.1   | Bound the secret store read              | H1     |
| 94.2   | Bound the session scanner's path lookups | H9     |
| 94.3   | Unrelated requests keep working          | H1, H9 |
| 94.4   | Report which path is blocked             | H2     |

### #138 Revoked link shows as reachable

| Clause | What it asks                           | Nodes |
| ------ | -------------------------------------- | ----- |
| 138.1  | Reachability is an authenticated check | H6    |
| 138.2  | A revoked link says so                 | H6    |
| 138.3  | Offer to link again                    | H6    |

### #50 Why a machine or route is unavailable

| Clause | What it asks                                 | Nodes  |
| ------ | -------------------------------------------- | ------ |
| 50.1   | A blocked file read                          | H2     |
| 50.2   | A denied macOS permission                    | H2, H4 |
| 50.3   | A version mismatch                           | H4     |
| 50.4   | An untrusted certificate                     | H4     |
| 50.5   | A link still loading                         | H4     |
| 50.6   | Cause and fix on the connection row          | H2, H4 |
| 50.7   | Where each route came from                   | H3     |
| 50.8   | A first-run check lists missing permissions  | H5     |
| 50.9   | The last route that worked                   | H3     |
| 50.10  | The latest failure for each route            | H3     |
| 50.11  | Show when a connection is slow               | L6     |
| 50.12  | Show when what is on screen is a cached copy | L1     |
| 50.13  | Show when it last synced                     | L1     |

### #139 Pairing link for a saved machine

| Clause | What it asks                              | Nodes |
| ------ | ----------------------------------------- | ----- |
| 139.1  | Offer to add the address as another route | H7    |
| 139.2  | Offer to renew the pairing                | H7    |
| 139.3  | In the same dialog                        | H7    |

### new-1: Reach a machine when one of its routes works (needs an issue)

| Clause  | What it asks                                   | Nodes |
| ------- | ---------------------------------------------- | ----- |
| new-1.1 | What worked last leads, on every attempt       | H10   |
| new-1.2 | Dead routes do not delay a live one            | H10   |
| new-1.3 | A slow machine is not treated as an absent one | H10   |

### new-2: Offer only addresses another device can use (needs an issue)

| Clause  | What it asks                                                | Nodes |
| ------- | ----------------------------------------------------------- | ----- |
| new-2.1 | A machine does not report addresses no other device can use | H11   |
| new-2.2 | A client does not try such addresses from an older machine  | H11   |

### new-3: Keep answering while the server is busy (needs an issue)

| Clause  | What it asks                                                                       | Nodes |
| ------- | ---------------------------------------------------------------------------------- | ----- |
| new-3.1 | What held the server up is known                                                   | H13   |
| new-3.2 | Starting processes does not hold up requests                                       | H13   |
| new-3.3 | The public description and a sign-in refusal are answered while the server is busy | H13   |

### new-4: A session that has ended is shown as a timeout (needs an issue)

| Clause  | What it asks                                                        | Nodes |
| ------- | ------------------------------------------------------------------- | ----- |
| new-4.1 | The case is reproduced                                              | H12   |
| new-4.2 | The client says that the session has ended and offers to pair again | H12   |

### new-5: A managed policy also limits a link with full access (needs an issue)

| Clause  | What it asks                                                                           | Nodes |
| ------- | -------------------------------------------------------------------------------------- | ----- |
| new-5.1 | What such a link starts or sends is held to the policy like the work of a limited link | U4    |
| new-5.2 | Every check asks the same function                                                     | U4    |

### #70 Agent tool noise

| Clause | What it asks                                               | Nodes   |
| ------ | ---------------------------------------------------------- | ------- |
| 70.1   | Compact replies by default, with paging                    | A1      |
| 70.2   | Choosing fields                                            | A1      |
| 70.3   | Mute bot comments on pull request watches                  | A2      |
| 70.4   | Accept a `t3-thread://` link wherever a thread id is taken | A3      |
| 70.5   | Follow a moved thread                                      | A3, W12 |
| 70.6   | `t3_background_wait` returns the state of a finished task  | A4      |
| 70.7   | Sends over a dropped link are safe to retry                | A5      |
| 70.8   | Sibling child threads can message each other               | A6      |
| 70.9   | Reading a very long thread is not slow                     | A7      |

### #103 Stock upstream in CI

| Clause | What it asks                             | Nodes      |
| ------ | ---------------------------------------- | ---------- |
| 103.1  | A stock client against a MearCode server | C2         |
| 103.2  | The reverse                              | C2         |
| 103.3  | Peer links both ways                     | C3         |
| 103.4  | Each optional feature on and off         | C1, C2, C3 |

### #82 Baseline and fixture

| Clause | What it asks                                                                                                  | Nodes |
| ------ | ------------------------------------------------------------------------------------------------------------- | ----- |
| 82.1   | Phone on a mobile network: connections, round trips and bytes to the list                                     | M2    |
| 82.2   | Isolated fixture with several environments, never a real data folder                                          | M1    |
| 82.3   | A relay peer leaving                                                                                          | M4    |
| 82.4   | Several peers relaying at once                                                                                | M4    |
| 82.5   | Chains of relays                                                                                              | M4    |
| 82.6   | Loops between peers                                                                                           | M4    |
| 82.7   | A machine sleeping                                                                                            | M1    |
| 82.8   | Read-only operation                                                                                           | M1    |
| 82.9   | Power loss                                                                                                    | M3    |
| 82.10  | Network loss mid-turn                                                                                         | M3    |
| 82.11  | Rejoining after divergence                                                                                    | M3    |
| 82.12  | Bytes per replicated turn and snapshot size                                                                   | W8    |
| 82.13  | Channel handshake round trips and bytes through each number of hops                                           | M4    |
| 82.14  | Cost of switching path                                                                                        | M4    |
| 82.15  | Desktop connected directly to several environments over a slow, lossy link: what is fetched and in what order | M2    |
| 82.16  | Bytes moved while idle                                                                                        | M2    |
| 82.17  | Time to the open thread and to anything waiting on me                                                         | M2    |

### #131 End-to-end encryption

| Clause | What it asks                                                                                  | Nodes          |
| ------ | --------------------------------------------------------------------------------------------- | -------------- |
| 131.1  | Each environment has an identity key                                                          | I2             |
| 131.2  | The client gets it at pairing or from an introducer, and pins it                              | I3, N1, N3     |
| 131.3  | A key offered on the path is never accepted on its own                                        | I3, D1, D5     |
| 131.4  | One channel per target through any number of relays, detecting replay, reordering and cut-off | I4, I6, P1, P2 |
| 131.5  | Compression inside the channel                                                                | I6             |
| 131.6  | An established protocol and a maintained, audited library                                     | I1, I4, I7     |
| 131.7  | No silent downgrade                                                                           | I8             |
| 131.8  | A peer forwards only for clients and peers it is linked with                                  | P1             |
| 131.9  | What it does not hide is stated                                                               | I8             |

### #118 See all links

| Clause | What it asks                                                                   | Nodes |
| ------ | ------------------------------------------------------------------------------ | ----- |
| 118.1  | Direction, access and whether each link works                                  | D1    |
| 118.2  | Each environment reports what its links link to, until no new machine turns up | D1    |
| 118.3  | A machine that cannot be asked is unknown, with when it was last seen          | D1    |
| 118.4  | Reporting grants no access; no addresses or credentials                        | D1    |
| 118.5  | The map and the list show the same                                             | D1    |

### #111 LAN discovery

| Clause | What it asks                                                    | Nodes  |
| ------ | --------------------------------------------------------------- | ------ |
| 111.1  | Finds machines with no account, hosted service or VPN           | D5     |
| 111.2  | Heard is not trusted; linking is explicit                       | D5     |
| 111.3  | No pairing code to an unverified address or in clear            | D5     |
| 111.4  | The web app learns from a machine it is paired with             | D5     |
| 111.5  | The iPhone app can discover; choose Bonjour or multicast        | D5, D6 |
| 111.6  | Two machines with T3 Connect off find each other, link and work | D5     |
| 111.7  | A machine that leaves stops being offered                       | D5     |
| 111.8  | The managed policy turns it off                                 | D5     |
| 111.9  | Decide how much of the old mesh to port                         | D5     |

### #140 Tailscale discovery

| Clause | What it asks                               | Nodes |
| ------ | ------------------------------------------ | ----- |
| 140.1  | Tailnet machines are offered automatically | D7    |
| 140.2  | Linking stays explicit                     | D7    |
| 140.3  | No T3 Connect account needed               | D7    |

### #110 T3 Connect for linked environments

| Clause | What it asks                                                                | Nodes          |
| ------ | --------------------------------------------------------------------------- | -------------- |
| 110.1  | A machine on my account offers the others for linking                       | D8             |
| 110.2  | Links keep working when an address changes                                  | H8, I9, D5, D8 |
| 110.3  | Linking stays explicit with its own level; the same account gives no access | D8             |
| 110.4  | Check what a tunnel address in a pairing link already covers                | D8             |

### #109 T3 Connect in builds

| Clause | What it asks                                                             | Nodes                                                                         |
| ------ | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| 109.1  | Sign in from desktop                                                     | D9                                                                            |
| 109.2  | Sign in from the web client                                              | D8 (web sign-in cannot be met here; replaced by a list from a signed-in host) |
| 109.3  | Sign in from the CLI                                                     | D9                                                                            |
| 109.4  | Desktop sign-in returns to MearCode                                      | D9                                                                            |
| 109.5  | A second device lists and connects, on the same network and away         | D9                                                                            |
| 109.6  | MearCode and upstream's app stay separate environments under one account | D9                                                                            |
| 109.7  | Passkeys are not expected to work                                        | D9                                                                            |
| 109.8  | An instance reached through T3 Connect relays on to the others           | P2                                                                            |
| 109.9  | Upstream could object to a distributed fork                              | D9                                                                            |

### #115 Approve a machine once

| Clause | What it asks                                                                                         | Nodes      |
| ------ | ---------------------------------------------------------------------------------------------------- | ---------- |
| 115.1  | Each instance discovers, and tells its peers what it knows                                           | D1, D5     |
| 115.2  | Approving once links a new machine both ways with all of mine                                        | N1, N2, P5 |
| 115.3  | Each link keeps its own access level                                                                 | N1         |
| 115.4  | Removal reaches every machine, including ones offline at the time                                    | N2, N3     |
| 115.5  | No T3 Connect, account or hosted service                                                             | N1         |
| 115.6  | A discovered machine gets nothing                                                                    | D5         |
| 115.7  | A peer's say-so alone grants nothing                                                                 | N1         |
| 115.8  | A compromised machine cannot add others                                                              | N1, N2     |
| 115.9  | I mark a linked machine as an introducer                                                             | N1, N2     |
| 115.10 | No automatic chaining                                                                                | N1         |
| 115.11 | Access is capped, never above the introducer's own                                                   | N1, N3     |
| 115.12 | My removal sticks                                                                                    | N2, N3     |
| 115.13 | Each link records its introducer; unmarking takes its introductions; two cannot restore each other's | N1, N2     |
| 115.14 | Identity is pinned before an introduced address is trusted                                           | I3, N1, N3 |
| 115.15 | Linking both ways takes a code from each end                                                         | N1         |
| 115.16 | Approving once covers the app's saved connections over LAN and Tailscale                             | N3         |

### #71 Peer relaying

| Clause | What it asks                                                                     | Nodes      |
| ------ | -------------------------------------------------------------------------------- | ---------- |
| 71.1   | Any peer relays, several at once and chained, with no fixed relay or coordinator | P1, P2, P6 |
| 71.2   | A replicated read-only catalogue                                                 | W5         |
| 71.3   | Writes through the relay                                                         | P4         |
| 71.4   | LAN discovery and relaying work with no account or hosted service                | D5, P2     |
| 71.5   | T3 Connect is a second, separate way                                             | D8, D9     |

### #83 Relay to linked environments

| Clause | What it asks                                                                                                        | Nodes      |
| ------ | ------------------------------------------------------------------------------------------------------------------- | ---------- |
| 83.1   | A client reaches other machines through one instance over LAN, Tailscale or T3 Connect                              | P2, P3, P5 |
| 83.2   | No relay role to declare                                                                                            | P1         |
| 83.3   | The client picks a path per machine, several at once, with no coordinator                                           | P6         |
| 83.4   | Moves to another relay or route when one goes or a better one appears                                               | P6         |
| 83.5   | Streams through one relay share one client connection                                                               | P6         |
| 83.6   | A path may chain through any number of peers                                                                        | P1         |
| 83.7   | Paths come from reports, never loop, prefer fewer hops, and are replaced when a link drops                          | P6         |
| 83.8   | The relay forwards ciphertext, adds no credentials, keeps no durable state, and the target authenticates the client | P1         |
| 83.9   | Off by default, unchanged when off, tested with stock both ways                                                     | P2         |
| 83.10  | Read-only, enforced by the target                                                                                   | P2         |
| 83.11  | End-to-end encrypted; only the target key is needed on the path                                                     | P1, P2     |
| 83.12  | Needs linked environments on; without them direct routes are unchanged                                              | P1         |
| 83.13  | Works beside T3 Connect and without an account                                                                      | P2         |
| 83.14  | Decide whether the T3 Connect listing may vouch for a key                                                           | D8         |

### #85 Writes through the relay

| Clause | What it asks                                                                  | Nodes |
| ------ | ----------------------------------------------------------------------------- | ----- |
| 85.1   | Commands go inside the channel and the target enforces the client's own grant | P4    |
| 85.2   | Relays cannot read or change a command                                        | P4    |
| 85.3   | Off by default, unchanged when off, tested with stock both ways               | P4    |

### #87 Order and owner number

| Clause | What it asks                   | Nodes      |
| ------ | ------------------------------ | ---------- |
| 87.1   | A per-thread sequence          | W1         |
| 87.2   | An ownership epoch             | W1         |
| 87.3   | No visible change in behaviour | W1         |
| 87.4   | A base for replication         | U2, U3, W1 |

### #84 Replicated catalogue

| Clause | What it asks                                                    | Nodes |
| ------ | --------------------------------------------------------------- | ----- |
| 84.1   | Lists load without asking every environment                     | W5    |
| 84.2   | One writer for each thread                                      | W3    |
| 84.3   | Replication carries operations, not database rows               | W5    |
| 84.4   | Taking over is explicit, never on a timeout                     | W11   |
| 84.5   | Off by default, unchanged when off, tested with stock both ways | W5    |
| 84.6   | Built on the existing peer links                                | W5    |
| 84.7   | A holder can read it; forwarding does not require holding one   | W5    |

### #88 Full read-only copy

| Clause | What it asks                     | Nodes |
| ------ | -------------------------------- | ----- |
| 88.1   | Messages and tool calls          | W7    |
| 88.2   | Checkpoints                      | W8    |
| 88.3   | Attachments                      | W8    |
| 88.4   | Side chats                       | W7    |
| 88.5   | Subagents                        | W7    |
| 88.6   | Scheduled task definitions       | W7    |
| 88.7   | Only to linked machines I choose | W7    |
| 88.8   | Show when the copy last synced   | W7    |
| 88.9   | Cap its storage                  | W7    |
| 88.10  | A way to clear it                | W7    |

### #89 Continue elsewhere

| Clause | What it asks                                              | Nodes                      |
| ------ | --------------------------------------------------------- | -------------------------- |
| 89.1   | "Continue here" on a copy whose owner is quiet            | W11                        |
| 89.2   | A planned move is an ownership transfer that keeps the id | W12                        |
| 89.3   | Scheduled tasks run only on the owner                     | R1, W3, W11, W10, W12, W13 |
| 89.4   | Queued follow-ups run only on the owner                   | W3, W11, W10, W12          |
| 89.5   | Automatic continuations run only on the owner             | W3, W11, W10, W12          |
| 89.6   | These ship in the same change                             | W11                        |

### #90 Reconcile a split

| Clause | What it asks                                    | Nodes |
| ------ | ----------------------------------------------- | ----- |
| 90.1   | Merge automatically only where nothing overlaps | W10   |
| 90.2   | Keep the losing side as a fork                  | W10   |
| 90.3   | An agent proposes a merge in a scratch worktree | W14   |
| 90.4   | List pushes and pull requests already made      | W14   |
| 90.5   | Wait for my approval                            | W14   |

### #91 Carry the provider's session

| Clause | What it asks                                              | Nodes      |
| ------ | --------------------------------------------------------- | ---------- |
| 91.1   | Each adapter declares whether it can relocate its session | S1, S2     |
| 91.2   | A relocatable session moves                               | S1, S2, S3 |
| 91.3   | Otherwise fall back to the transcript                     | S1         |

### #86 Epic: thread usable when its machine is gone

| Clause | What it asks                                                | Nodes             |
| ------ | ----------------------------------------------------------- | ----------------- |
| 86.1   | Chosen linked machines can hold full copies, off by default | W7                |
| 86.2   | One owner at a time                                         | W3, W13           |
| 86.3   | Nothing discarded when copies diverge                       | W7, W11, W10, W13 |
| 86.4   | Uses peer links and does not need the relay                 | W7                |

### #119 Epic: slow or unstable connection

| Clause | What it asks                                                   | Nodes |
| ------ | -------------------------------------------------------------- | ----- |
| 119.1  | Works over a slow, lossy or metered link with several machines | E1    |
| 119.2  | Related issues under other epics are covered                   | E1    |
