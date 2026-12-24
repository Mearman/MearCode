# Connectivity plan

The [design](README.md) as a graph of changes. Each node is one standalone pull request that builds, passes and is useful without the nodes after it. Once a node has an issue, the issue is the record of its progress and this page is only the map. The page is deleted when the last node has merged.

## Reading a node

- **Closes** names clauses, numbered in the [table at the end](#every-clause-and-where-it-is-closed).
- **Fails without it** is the check that is red before the change. Whether it stays in the suite is decided by the [keep bar](../15_testing.md).
- **Surfaces** follows [client parity](../18_client-parity.md). "Every client" is one pull request, not one per client.
- **Upstream has the gap** says whether T3 Code, the upstream project, shares the defect or lacks the capability. Where it says yes, confirm against upstream's `main` when the node starts, build so that it can be offered there, and leave a draft. Posting it is the user's step and never holds up the merge here.
- **Only the user** names the one thing nobody else can do. Everything else in the node is finished first, and the node merges without it unless its acceptance needs the evidence. In that case the issue stays open and names that step.

## Rules for every node

- Read the code again before starting. Symbols named here are starting points, and upstream moves them.
- New optional behaviour is off by default and joins the on and off runs of C1 to C3 in the same change.
- A safety condition is sent only to a server that advertises it.
- Fork-only state goes in fork-owned tables and new files. Edits to upstream's lines are kept to one call where possible.
- Tests use M1 or existing testkits with temporary data, never a real installation.
- Agent-facing text runs the repository's evals before and after.
- User-facing copy is translated, and the user documentation is updated in the same change.
- Anything touching pairing, discovery, relaying, the channel or copies has a security review by a reviewer that did not write it.

## Where this differs from the issues

These change the tracker when the nodes become issues.

| Issue | Change                                                                                                                            | Reason                                                                                    |
| ----- | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| #82   | Split. The direct-connection part (M1, M2) comes first; relay and copy measures (M4, M5) follow the code they measure             | One cannot measure a relay that does not exist, and #121 needs only the first part        |
| #83   | Relaying to machines already paired (P2) does not wait for #115. Relaying to introduced machines (P3) does                        | A target's key is not permission to read it                                               |
| #84   | Not blocked by #83                                                                                                                | Copies use links directly. #86 says the same                                              |
| #85   | Not blocked by #84. Blocked by the outbox and the channel review instead                                                          | Writing needs safe repetition and a reviewed channel, not a copied list                   |
| #87   | Not blocked by #82                                                                                                                | Order and ownership numbers change no traffic, so there is nothing to measure first       |
| #91   | Not blocked by #88 for planned moves (S1, S2). Only carrying a session in a copy (S3) waits                                       | A move can use it without any copy                                                        |
| #110  | Not blocked by #109                                                                                                               | Releases already have T3 Connect on. What is left of #109 is evidence from a real account |
| #115  | Also blocked by #118 and the channel review                                                                                       | Introductions and removals travel with signed reports                                     |
| #111  | Blocked by the key and channel parts of #131                                                                                      | A code may not cross the local network in clear                                           |
| #118  | Blocked by the key part of #131                                                                                                   | Reports are signed                                                                        |
| #131  | "Maintained, audited library" becomes "audited primitives, a published pattern with published vectors, and an independent review" | No audited implementation was found                                                       |
| #89   | Ships with the split detection of #90 (W10) before it                                                                             | Taking over without it could lose the old side's work                                     |
| #109  | Web sign-in cannot be met by this repository                                                                                      | The account service refuses unknown web origins                                           |

## Order

A node can start when everything it is blocked by has merged. Each step below lists nodes whose blockers are all in earlier steps. Within a step, repairs of existing behaviour come before new features.

| Step | Nodes                                                                                           |
| ---- | ----------------------------------------------------------------------------------------------- |
| 1    | M1, O1, O2, L1, L2, H1, H3, R1, R2, R9, A3, A4, A5, A6, A7, I1, S1, U1, C1, D3, D9, W1          |
| 2    | M2, O4, L5, H9, H4, H7, R3, R4, R5, R6, R10, A1, A2, A8, W3, S2, M3, C2, C3, O3, I2, I4, W2, W4 |
| 3    | O8, O9, L3, L6, H2, H6, R7, R8, O10, O11, I3, I5                                                |
| 4    | O5, L4, H5, H8, I6, D1, W5                                                                      |
| 5    | O6, O7, L7, I8, D2, D4, D8, P1, W6, W7                                                          |
| 6    | L9, L8, I7, W8, W9                                                                              |
| 7    | D5, P2, W10, M5                                                                                 |
| 8    | D6, D7, D10, N1, P4, M4, W11, W12                                                               |
| 9    | N2, W13, S3                                                                                     |
| 10   | N3, W14, E1                                                                                     |
| 11   | P3                                                                                              |

## Nodes

### Foundations

Nothing here changes what a person sees. It makes later claims checkable.

#### U1: Merge upstream into the default branch

- **Closes:** Nothing by itself. A prerequisite.
- **Blocked by:** Nothing.
- **Do:** Wait for the open pull request from the `upstream` branch, which has its own owner, and do not repeat it. New files written before it lands import contract and Effect modules directly and not through barrels, which upstream removed.
- **Accepted when:**
  - The merge is released and its checks pass.
  - Nodes that name U1 are re-read against the merged source before they start.
- **Fails without it:** None of its own; the full suite.
- **Surfaces:** None directly.
- **Upstream has the gap:** Not applicable.
- **Only the user:** Nothing.

#### M1: Isolated multi-environment fixture with a controllable link

- **Closes:** #82.2, #82.7, #82.8
- **Blocked by:** Nothing.
- **Do:** Build on `PeerLinks.testkit.ts` and `scripts/scenarios/second-server.ts`: several real servers in one test, each with a temporary base directory, home and database, joined through a counting proxy that adds delay, loss, rate limits and cuts. Expose a topology API that later nodes extend.
- **Accepted when:**
  - Refuses to start when any base directory is outside a temporary root.
  - Can suspend and wake one server and run a client with read-only scope.
  - Counts connections, round trips, frames and compressed bytes for each link.
- **Fails without it:** Pointing the fixture at a non-temporary folder must fail; removing the guard makes the test fail.
- **Surfaces:** None. Test support.
- **Upstream has the gap:** Yes: upstream has no multi-environment byte fixture.
- **Only the user:** Post the drafted fix or report upstream.

#### M2: Measure a direct connection and record the baseline

- **Closes:** #82.1, #82.15, #82.16, #82.17, #121.12
- **Blocked by:** M1
- **Do:** A benchmark in `packages/client-runtime/benchmarks` driving real server handlers through M1. Tag every request so that order is recorded. Cover a phone profile with several environments and a desktop profile over a slow, lossy link.
- **Accepted when:**
  - Reports connections, round trips and bytes until the list, the open thread and the first waiting request show, and bytes in an idle window of simulated time.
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
  - After each case the client's projection equals a fresh snapshot, with no duplicate or missing item.
  - A cursor from a dropped history is refused and leads to a snapshot.
- **Fails without it:** Accepting a bare sequence number without its `eventLogId` makes the restored-database case fail.
- **Surfaces:** None. Test support.
- **Upstream has the gap:** The behaviour exists upstream; this proof does not.
- **Only the user:** Nothing.

#### C1: Decode check against a pinned upstream release

- **Closes:** #103.4
- **Blocked by:** Nothing.
- **Do:** Encode MearCode's descriptor, config, shell, thread, peer link and error values, and decode them with contracts from a separate checkout at the pinned release tag. Generate the feature list from the capability and settings definitions so that a new optional feature must state its on and off cases.
- **Accepted when:**
  - Every optional feature appears with on and off values.
  - A new feature with no entry fails the check.
  - With all features off, encoded values equal those from before the feature apart from absent fields.
- **Fails without it:** Adding a value to a closed literal, such as a peer link status, fails.
- **Surfaces:** Contracts and CI.
- **Upstream has the gap:** Not applicable.
- **Only the user:** Nothing.

#### C2: Stock client against MearCode, and MearCode client against stock

- **Closes:** #103.1, #103.2
- **Blocked by:** C1
- **Do:** Download the pinned server archive by version and checksum in CI, start each server with its own `--base-dir`, `HOME` and loopback port, and drive each web client in Chromium. A packaged release may lack the replay provider, so use a small scripted ACP agent, added on both sides as a local ACP command, for runs, questions and approvals. Run the newest upstream build as a separate job that cannot block.
- **Accepted when:**
  - Both directions pair, list, open, send, answer, approve and stop, and recover from a dropped socket.
  - Runs once with every optional feature off and once with all on.
- **Fails without it:** Renaming a field used by the shell fails the stock client run.
- **Surfaces:** Web client; the shared client runtime stands in for desktop and mobile.
- **Upstream has the gap:** Not applicable.
- **Only the user:** Nothing.

#### C3: Peer links between MearCode and stock, both ways

- **Closes:** #103.3
- **Blocked by:** C1
- **Do:** Two servers, pairing codes from each, one read and one launch each way, then revoke and link again. Include the off and on runs from C1's list.
- **Accepted when:**
  - Works in both directions with every optional feature on and off.
- **Fails without it:** Requiring a new field in the link exchange fails against stock.
- **Surfaces:** Server.
- **Upstream has the gap:** Not applicable.
- **Only the user:** Nothing.

### Device outbox

Serves #44 and #120. The two server nodes come first because clients must know what a server promises.

#### O1: Bind Stop to the run on screen

- **Closes:** #120.6
- **Blocked by:** Nothing.
- **Do:** Bug first. Add an optional expected run to `thread.stop` with its own capability; if the active run differs or has ended, return a typed no-op result. Web passes the run it shows, as both mobile clients already do for `run.interrupt`. Without the capability, use `run.interrupt` with the run id. Never send the expected run to a server that does not advertise it. Extend `t3_thread_interrupt` in the same way.
- **Accepted when:**
  - Stop for run A, arriving while run B is active, leaves B running and says so.
  - Stop still ends the run's delegated tasks on a MearCode server.
  - Against stock the frame is `run.interrupt` with the run id, never a `thread.stop` carrying a condition.
- **Fails without it:** Story in `SteeringAndStop.story.ts`: delay Stop until the next run is active. The current web path stops the wrong run.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. Agent interrupt tool.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream.

#### O2: Typed refusals, and no refusal recorded for a server fault

- **Closes:** #120.6
- **Blocked by:** Nothing.
- **Do:** Return a reason with refusals of `runtime-request.respond`, dismiss, `run.interrupt` and dispatch to a moved thread, as an optional field on the existing dispatch error. In `dispatchCommandWithReceipt`, store a rejected receipt only for a decision about the command, and leave none when planning failed for an infrastructure reason. Refuse a known command id that arrives with a different command type.
- **Accepted when:**
  - "Already answered", "expired", "run ended", "moved" and "not allowed" can be told apart without reading text.
  - A command that failed because storage was briefly unavailable succeeds under the same id.
  - A stock client still decodes the error.
- **Fails without it:** Inject one planning fault and repeat the id: without the change the repeat answers "previously rejected".
- **Surfaces:** Server and contracts.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream.

#### O3: Ask for or withdraw a command's outcome

- **Closes:** #44.9
- **Blocked by:** O2
- **Do:** A new method, with a capability, that takes a command id and the history cursor it was attempted against. In one transaction it returns accepted, rejected or unknown history; or, for a withdrawal, writes a rejected receipt so that a later arrival is refused. Record next to the receipt store that receipts may not be pruned while clients can hold unexpired entries.
- **Accepted when:**
  - Withdraw before arrival: the late command is refused and has no effect.
  - Withdraw after arrival: the original outcome is returned and nothing changes.
  - A cursor from a dropped history reports unknown history.
- **Fails without it:** Race withdrawal and dispatch in `Orchestrator.receipt-race.test.ts`: exactly one wins every time.
- **Surfaces:** Server and contracts.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### O4: One shared outbox core, with settle and snooze on it

- **Closes:** #119.1
- **Blocked by:** O2
- **Do:** A command outbox in `packages/client-runtime` with a platform store: IndexedDB with Web Locks for web and desktop, each mobile client's own store. Entry: command id, message id, environment, thread, command, what was shown, attempted cursor, state, failure. Generalise the triage outbox's lane, `attempted` flag and wake-up across tabs, move settle and snooze onto it, and import their stored entries once.
- **Accepted when:**
  - Settle and snooze stored by the previous version of each app are delivered after the update.
  - Two tabs and a crash between store and send lead to one effect.
  - A refused settle or snooze is shown instead of forgotten.
  - Failure to persist is reported to the caller.
- **Fails without it:** Refuse a stored settle at the server: without the change it disappears silently.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### O10: Move the React Native message queue onto the shared outbox

- **Closes:** #119.1
- **Blocked by:** O4
- **Do:** Replace the queue in `apps/mobile` (`thread-outbox-*`, `threadOutboxDelivery`) with O4, keeping its settings sync, compaction-before-send, edit hold and new-thread behaviour, and import its stored files once.
- **Accepted when:**
  - Every stored schema version is delivered after the update.
  - Its existing tests pass against the shared outbox.
- **Fails without it:** Load a stored entry of each old version and restart: dropping the import fails it.
- **Surfaces:** mobile. No visible change, so the other clients have nothing to match.
- **Upstream has the gap:** Not a defect. The same code is upstream.
- **Only the user:** Nothing.

#### O11: Move the nitro new-thread queue onto the shared outbox

- **Closes:** #119.1
- **Blocked by:** O4
- **Do:** The same for `apps/mobile-nitro/src/state/threadOutbox.ts`.
- **Accepted when:**
  - A stored new thread is delivered after the update.
- **Fails without it:** Load the old file and restart: dropping the import fails it.
- **Surfaces:** mobile-nitro. No visible change.
- **Upstream has the gap:** Not a defect. The same code is upstream.
- **Only the user:** Nothing.

#### O5: Send to any thread at any time, without losing or repeating it

- **Closes:** #44.1, #44.2, #44.3, #44.4, #44.5, #44.6, #44.7, #44.8, #132.3
- **Blocked by:** O3, O4, O10, O11, C2
- **Do:** Route message sends through O4 on every client and remove the gates on connection and loading (`environmentUnavailable`, `sendDisabledReason`, the nitro equivalent). Draw waiting rows from the outbox. Capture model and modes at send, and derive ids for the settings commands from the message's id. Deliver steer and restart as `auto` when their target run is no longer active. When a thread is missing, restore the text instead of deleting it. Ask before resending if the server reports unknown history. New threads started while disconnected use the same path. Guest sessions keep the present behaviour.
- **Accepted when:**
  - Send while disconnected or loading, switch thread, reload, quit and reopen: the message is still there and is delivered once.
  - Cutting the link after the frame is written and before the reply gives one message, against MearCode and against stock.
  - A refused message returns its text and pauses later ones, which can still be sent.
  - A late restart does not interrupt a newer run.
- **Fails without it:** M1 cuts the link between commit and reply, then the client restarts. The present web path loses the text or sends twice.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. Command palette and keybindings use the same send.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream.

#### O6: Attachments in waiting messages

- **Closes:** #44.6
- **Blocked by:** O5
- **Do:** Store attachment bytes with the entry and upload them at delivery over their own request, which can outlive a socket. If the store is full or refuses, keep the draft and say which file.
- **Accepted when:**
  - A message with an image and a file sent offline arrives with both after a restart.
  - Exceeding storage leaves the draft intact with a named reason.
- **Fails without it:** Restart between enqueue and delivery on web: the attachments are present. A store that keeps only references fails.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream.

#### O7: Edit and cancel a waiting message

- **Closes:** #44.9
- **Blocked by:** O3, O5
- **Do:** Follow the outbox page: local when never attempted, withdraw when unknown, `queued-run.edit` or cancel when accepted and still queued. Hold delivery while an editor is open. Against stock, look for the message id and otherwise say the outcome is not known. Check with the open issue about losing an edit to a queued message, so that both use one rule.
- **Accepted when:**
  - Cancelling during a lost reply never results in the message running on MearCode.
  - An edit never produces two messages.
  - Against stock an unknown outcome is shown as unknown.
- **Fails without it:** Hold the frame in the proxy, cancel, release it: the run must not start.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream.

#### O8: Answer, approve, deny and dismiss without the link

- **Closes:** #120.1, #120.2, #120.4, #120.5, #120.7, #120.8
- **Blocked by:** O4, L2
- **Do:** Queue `runtime-request.respond` and dismiss with the request id and displayed content. Before delivery, read the pending request and compare. Offer lasting approvals only on a live link. Never store secret cards. Cover side-thread approvals (`ChildThreadApprovals`), answer attachments and `t3_pending_request`, which gains a retry key. Make the adapter contract state that a request's content does not change under its id.
- **Accepted when:**
  - An answer given offline reaches the provider once after reconnection and restart.
  - If the request was answered elsewhere, expired, or shows different content, nothing is sent and the card says why.
  - A new request with identical text is not answered by the stored entry.
  - "Always" is unavailable offline, with the reason.
- **Fails without it:** Change the pending request's content under the same id before reconnecting: the entry must be dropped. Removing the comparison fails it.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. Agent request tool.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream.

#### O9: Stop without the link

- **Closes:** #120.3
- **Blocked by:** O1, O4
- **Do:** Queue Stop with its run through O4, ahead of messages. Cancel locally when the message has not left. Do not store a Stop with no run.
- **Accepted when:**
  - Stop pressed offline ends that run on reconnection.
  - If that run ended, or a newer one is active, nothing is stopped and I am told.
  - The entry against stock says that delegated tasks may continue.
- **Fails without it:** Queue Stop, finish the run and start another while offline, reconnect: the new run survives.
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
  - Reopening a thread with its machine off shows the copy at once with the earlier time.
  - The time advances when the server confirms there are no changes.
- **Fails without it:** Sync, advance the clock, drop the host, reopen: the state holds the sync time and not the snapshot's own time.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### L2: Read a waiting request without its thread

- **Closes:** #55.1, #55.2, #55.3, #120.1
- **Blocked by:** Nothing.
- **Do:** A method that returns the pending requests of a thread by request id, with question, options, command text and response capability, bounded and marked when cut. The card uses it until the thread arrives. For stock, take the bounded newest page, which always includes pending requests. Do not enlarge the shell row unless M2 shows the extra round trip matters, and then only for clients that ask.
- **Accepted when:**
  - A question is answered before any thread frame arrives.
  - A thread with two requests shows both.
  - A cut approval cannot be accepted until the rest has loaded.
  - A secret card carries only its prompt.
- **Fails without it:** Client test: block thread frames, answer from the request read, and see the answer dispatched.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. `t3_pending_request` uses the same read.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### L3: Load the open thread, then what waits on me

- **Closes:** #121.1, #121.2, #121.3
- **Blocked by:** M2, L2
- **Do:** Let the thread subscription use the opening session when the descriptor names paging support, as the shell does. Add one planner in `client-runtime` that orders work across environments by the tiers on the load page. Find list views still gated on every shell (`hasSynchronizingShell`) and let each machine fill in by itself.
- **Accepted when:**
  - The open thread's request is sent before lists and mounted extras.
  - With one silent machine, the others' lists show and are usable.
  - Round trips to the open thread fall against M2's baseline.
- **Fails without it:** Record request order with `FakeHost`: the thread is first. A second case has a silent host, for which the lists wait for ever without the change.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### L4: Save recent and unread threads ahead of opening

- **Closes:** #132.4, #132.5, #132.6, #132.7, #55.4
- **Blocked by:** L1, L3
- **Do:** Replace the "stopped working" trigger in `idleThreadPages.ts` with a queue that compares each listed row with the saved copy, for every environment. Allow a one-off page of a running thread to be saved with its cursor. Use `saveLatestPage`, never a subscription. Add a byte budget and eviction to all three stores, and a switch.
- **Accepted when:**
  - Cold start with an empty cache saves already idle, already waiting and running threads, waiting ones first, with no thread subscription.
  - More threads than the old limit stopping together are all saved eventually.
  - Eviction spares the open thread, waiting threads and those with unsent messages.
  - Bytes stay within the budget on a counted link.
- **Fails without it:** Cold-start story with idle rows: without the change nothing is saved.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### L5: Open a thread that has no copy

- **Closes:** #132.8
- **Blocked by:** L1
- **Do:** Show title, state and `latestVisibleMessage` from the shell as a provisional row, then replace it. If M2 shows the first page is too large for one unit, add an optional smaller first window for clients that ask.
- **Accepted when:**
  - The newest message text is on screen before any thread frame.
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
  - A link with high delay or loss is shown as slow and stays connected.
  - A brief spike does not change the state.
  - No extra traffic is sent to measure.
- **Fails without it:** Fake clock and delays around the threshold: no flapping. Removing the margin fails it.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### L7: Low-data mode: background sync and prefetch

- **Closes:** #121.4, #121.5, #121.6, #121.10, #121.11
- **Blocked by:** L4, L6
- **Do:** A device setting with off, on and automatic, and one service that answers whether a class of work may run now. Gate prefetch, keep-alive subscriptions and mounted extras. Prefetch only waiting requests through L2. Large tool output is already withheld until opened; assert it. Automatic uses system hints where available, else L6.
- **Accepted when:**
  - With the mode on, an idle client sends only keep-alives and waiting requests.
  - Asking to sync or opening a thread loads it at once.
  - Sends and answers are never delayed.
  - With the mode off, traffic equals the baseline.
- **Fails without it:** Count requests in M1 with the mode on: background work appears if a consumer skips the service.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. Settings and command palette.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### L8: Low-data mode: attachments and previews

- **Closes:** #121.7, #121.8
- **Blocked by:** L7
- **Do:** Show name, kind and size until opened, and do not start previews or streamed views by themselves. Add a request for a reduced image only if the server advertises it.
- **Accepted when:**
  - No attachment or preview request is made before the person opens it.
  - Opening one loads only that one.
- **Fails without it:** Browser and mobile component tests: no request before the tap.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### L9: Low-data mode: update downloads

- **Closes:** #121.9
- **Blocked by:** L7
- **Do:** Make the desktop updater's metered check and the mobile update check ask the service. An update needed to connect is offered with its size.
- **Accepted when:**
  - No update download starts while the mode is active until the person asks.
  - The present metered behaviour on desktop is unchanged when the mode is off.
- **Fails without it:** Extend the metered case in `DesktopUpdates.test.ts` with the mode, and add the mobile equivalent.
- **Surfaces:** Desktop, mobile and mobile-nitro. Web has no download to defer.
- **Upstream has the gap:** Partly: upstream skips only on some desktop systems.
- **Only the user:** Post the drafted fix or report upstream.

### Routes and health

Serves #50, #94, #138, #139 and the address part of #110.

#### H1: Bound the secret store read

- **Closes:** #94.1, #94.3
- **Blocked by:** Nothing.
- **Do:** In `ServerSecretStore`, share one read per name, fail after a limit with a typed error, and do not read a name again while the first read is stuck. Bound how many distinct names can be stuck. A blocked read never reaches the branch of `getOrCreateRandom` that creates a secret.
- **Accepted when:**
  - A blocked secret gives a typed error, and no new key is written.
  - Repeated requests for it hold one thread between them, and unrelated requests complete.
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
  - With every probe stalled, an ordinary read and an RPC reply still complete.
  - A stalled scan reports partial results.
  - A helper that stalls is replaced.
- **Fails without it:** A file system layer whose calls never settle, saturating every probe together, then an RPC call.
- **Surfaces:** Server.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream. Optionally confirm against a real stalled network mount.

#### H2: Report blocked paths and permissions on the connection

- **Closes:** #94.4, #50.1, #50.2, #50.6
- **Blocked by:** H1, H9
- **Do:** A service that lists path, operation and since, published as an optional config field and limited to clients with manage access. Add folder checks when a project is added. Show it in the connection diagnosis.
- **Accepted when:**
  - A blocked path shows on the row with its fix and clears on recovery.
  - A client without manage access sees that something is blocked, without the path.
  - A stock client still decodes the config.
- **Fails without it:** Server test with a blocked path and two scopes; decode test from C1.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. Reachable by the environment read tool.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### H3: Keep each route's last success, latest failure and origin

- **Closes:** #50.7, #50.9, #50.10
- **Blocked by:** Nothing.
- **Do:** Return a map of route to failure and time from `connectOverRoutes` on success as well as failure, keep it in supervisor state, and store the last success with its time. Record the source of a route when it is saved.
- **Accepted when:**
  - With two routes failing differently and a third connected, both failures are still shown with times.
  - When disconnected, the last working route is shown.
  - Every route says where it came from; older saved ones say it is not known.
- **Fails without it:** Driver test with those three routes: without the change both failures are dropped.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### H4: Name local network, certificate, version and pending causes

- **Closes:** #50.2, #50.3, #50.4, #50.5, #50.6
- **Blocked by:** H3
- **Do:** Add causes for a denied local network permission and an untrusted certificate, read natively on desktop and mobile, and worded as possible on web. Check the open upstream pull request on local network permission first and adopt it if suitable. Assert the existing version and pending causes.
- **Accepted when:**
  - Each cause has its own text and fix, and a likely cause is worded as likely.
  - Web never claims a certificate failure as certain.
- **Fails without it:** One case per cause in `diagnosis.test.ts`; each fails if mapped to the generic cause.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream. Confirm the real macOS permission prompt once on an installed build.

#### H5: First-run check

- **Closes:** #50.8
- **Blocked by:** H2, H4
- **Do:** Run the same checks as a list after installation and from Settings and the CLI.
- **Accepted when:**
  - A missing permission is listed with its fix and disappears when granted.
  - The check can be run again at any time.
- **Fails without it:** Test with one denied and one granted permission: only the denied one is listed.
- **Surfaces:** Desktop and web, both mobile clients for their own permissions and the connected machine's, and the CLI.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### H6: Check a link with its own credential

- **Closes:** #138.1, #138.2, #138.3
- **Blocked by:** C3
- **Do:** After the descriptor proves the machine, make one cheap authenticated request with the link's token, reusing `resolve`'s rule for where tokens go. First establish which existing request is cheapest and opens no MCP session. Cache briefly and keep the listing's time limit. Report the detail in an optional field beside `PeerLinkStatus`, never as a new status. The row opens the link dialog with the machine filled in.
- **Accepted when:**
  - Revoke on one side, then list on the other with no call between: it says revoked.
  - Works when the revoking machine is stock.
  - A slow machine does not delay the list beyond its limit.
  - Linking again from the row restores the link.
- **Fails without it:** `PeerLinks.testkit.ts`: revoke, then list. Without the change it says reachable.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. `t3_environment_links` returns the same detail.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### H7: Pairing link for a machine that is already saved

- **Closes:** #139.1, #139.2, #139.3
- **Blocked by:** H3
- **Do:** Give the refusal in `assertKnownAddress` a type carrying environment, label and address. Each entry point offers "Add as a route" (repeat with `expectedEnvironmentId`) or "Pair again" (add, then remove refused routes). Show the address and the claimed name. Cover the add dialog, the pairing page, the desktop link and both mobile clients.
- **Accepted when:**
  - Both choices work with the same one-time code, exchanged once.
  - Pairing again removes refused routes and keeps those that only did not answer.
  - No existing credential reaches the new address.
- **Fails without it:** Onboarding story: refusal, then success with the same code and one exchange in total.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### H8: Keep a link's addresses current

- **Closes:** #110.2
- **Blocked by:** I3
- **Do:** After an authenticated exchange with a machine whose pin or certificate is proved, replace the link's stored addresses with those it reports, tunnel included.
- **Accepted when:**
  - A changed local address is followed without linking again.
  - A stranger at the old address cannot change the list.
  - A link without a proved identity never changes.
- **Fails without it:** `PeerLinks.testkit.ts`: move the peer and see the next call succeed. Skipping the proof fails the stranger case.
- **Surfaces:** Server; the addresses show on every client's link list.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

### Run and queue liveness

Serves #57, #51 and #48.

#### R1: Scheduled tasks respect a move

- **Closes:** #89.3
- **Blocked by:** Nothing.
- **Do:** Two defects in `ScheduledTaskService`, both read from source: the gate script runs for a thread that has moved away, and a task due while a move is in progress records a failed run. Check ownership before the gate script, and treat a move in progress as not due yet.
- **Accepted when:**
  - No gate script process starts for a moved thread.
  - A task due during a move is postponed without an error.
- **Fails without it:** `ScheduledTaskService.schedule.test.ts`: count processes for a moved thread; without the change there is at least one.
- **Surfaces:** Server.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream.

#### R2: Show why a queued message is waiting, where it is and who sent it

- **Closes:** #48.1, #48.2
- **Blocked by:** Nothing.
- **Do:** One pure function in `packages/shared` for the wait reason, used by `startNextQueuedRunOnce`, the projection, `t3_queue` and the clients. Position counts every lane. Add an optional position, reason, sender and time to queue entries.
- **Accepted when:**
  - For each reason the starter can stop on, the shown reason is the same.
  - Position counts automatic notices ahead and names them.
  - Agents receive the same fields.
- **Fails without it:** Table test over the starter's exits: an exit without a reason fails to compile or fails the test.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. `t3_queue`.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### R3: Release holds when their cause has gone

- **Closes:** #57.8
- **Blocked by:** R2
- **Do:** Release a failure hold on the thread's next completed run, and a restart hold when its continuation completes. Keep a Stop hold until the person releases it. A new message from a person starts at once and does not inherit a hold. Update the stories that assert the old rule, and read the closed upstream attempts first for their objections.
- **Accepted when:**
  - After a provider failure and a later completed run, the queue proceeds in order.
  - After Stop, earlier messages wait and a new one runs.
  - A held thread with nothing running always shows the reason and a release action.
- **Fails without it:** `QueueAndHolds.story.ts`: fail a run, complete another, expect the queue to drain. Without the change it stays held.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. Queue tool.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### R4: A held occurrence does not stop a schedule

- **Closes:** #57.9
- **Blocked by:** R2
- **Do:** Replace a waiting or held occurrence with the newer one and record the older as skipped.
- **Accepted when:**
  - A schedule with a held occurrence runs at its next time.
  - At most one occurrence waits, and the skipped one has a reason.
- **Fails without it:** `ScheduledTaskService.schedule.test.ts`: hold one occurrence and advance the clock; without the change later ones are skipped.
- **Surfaces:** Server; the task list on every client and the scheduled task tools.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### R5: Tell the sender about a cancelled or long-waiting message

- **Closes:** #48.7, #48.8
- **Blocked by:** R2
- **Do:** Notify the sending thread through the existing notification lane, once for a cancellation and once at a named waiting limit.
- **Accepted when:**
  - Each is sent once and survives a restart.
  - A sender that cancelled its own message is not told.
- **Fails without it:** Cancel an agent's queued message and expect one notice in its thread.
- **Surfaces:** Agent threads on every client, and scripts through the queue command.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### R6: Detect quiet and never-started runs

- **Closes:** #57.1, #57.2, #57.3, #57.5
- **Blocked by:** R2
- **Do:** Record last provider activity per active run and derive the states on the liveness page, with one bound over preparing and starting for every provider. Show the state on the thread row and card with retry, stop, continue in a fresh session, move and switch provider where possible. Reuse the existing usage-limit recovery.
- **Accepted when:**
  - A run whose provider emits nothing is shown as quiet with what was last seen, and is not stopped.
  - A start that never completes is reported for every adapter.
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
  - A child that hits a limit gives the parent a failure with the reset time, not an answer.
  - Text written before the failure is kept and marked.
- **Fails without it:** `DelegatedTasks.story.ts`: end a child with a provider error; the result must not be its answer.
- **Surfaces:** Subagent cards on every client; delegation tools. Run the tool evals.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### R8: Context too large and failed compaction

- **Closes:** #57.6, #57.7
- **Blocked by:** R6
- **Do:** Give both their own failure class, carried as an optional field because the existing set is closed, with compact, fresh session and new thread as actions.
- **Accepted when:**
  - Both show their own message and actions, for every adapter that reports them.
  - A stock client still decodes the failure.
- **Fails without it:** `ClaudeAdapter.test.ts` with each end reason: without the change both fall into a general class.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. Task status tool.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### R9: Continue a turn whose stream closed

- **Closes:** #51.3, #51.5, #51.6
- **Blocked by:** Nothing.
- **Do:** Write the story first: end the provider stream, then restart the server. If confirmed, mark such runs as cut by loss instead of failed and send them through `RestartContinuation`, within its existing loss limit. Do the same when only the provider process exits.
- **Accepted when:**
  - The turn continues by itself after a restart, with no message from the person.
  - A turn stopped by a person does not continue.
  - Repeated losses stop at the limit and say so.
- **Fails without it:** `RestartAndRecovery.story.ts`: close the stream before the restart. Expected to fail before the fix.
- **Surfaces:** Server; the state shows on every client.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream.

#### R10: Delegated children survive a restart while waiting

- **Closes:** #51.1, #51.2, #51.4
- **Blocked by:** U1, R9
- **Do:** After the upstream merge, which keeps children with open questions, reproduce the remaining case: a child waiting for approval. Keep the task open, expire the old request and continue the child so that it can ask again. Assert that lost background work is listed for the continued turn.
- **Accepted when:**
  - A child waiting for an answer keeps it, and a late answer arrives.
  - A child waiting for approval raises a new request, and the old one cannot be used.
  - The parent's task stays open and receives the result.
- **Fails without it:** Restart with a child in each state; without the change the approval case is cancelled.
- **Surfaces:** Server; request cards on every client.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream.

### Agent tools

Serves #70 and the scripted parts of #48. Every node that changes tool text runs the repository's evals before and after.

#### A1: Smaller replies, paging and chosen fields

- **Closes:** #70.1, #70.2
- **Blocked by:** U1
- **Do:** Start from upstream's compact rows. Page `list_scheduled_tasks`, lower list byte caps, and add a `fields` choice to list inputs with defaults decided from measured sizes.
- **Accepted when:**
  - Every list tool has a page size and a cursor.
  - Default replies for a large fixture fit a stated budget.
  - Asking for a field returns it.
- **Fails without it:** `OrchestratorMcpService.test.ts`: size of each list on a large fixture; without the change the scheduled task list has no bound.
- **Surfaces:** Agent tools.
- **Upstream has the gap:** Partly: upstream has compact thread rows, not the rest.
- **Only the user:** Post the drafted fix or report upstream.

#### A2: Mute remarks on a pull request watch

- **Closes:** #70.3
- **Blocked by:** U1
- **Do:** A stored filter on the watch: all, people only, none, plus muted authors. Checks, requested changes and merges still wake it.
- **Accepted when:**
  - A bot comment does not wake a watch set to people only.
  - Existing watches behave as before.
- **Fails without it:** `pullRequestWatch.test.ts`: a bot remark with the filter must not wake.
- **Surfaces:** Watch tool; the watch's card on every client.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### A3: Accept thread links, and follow moved threads

- **Closes:** #70.4, #70.5
- **Blocked by:** Nothing.
- **Do:** Decode a link into environment and thread at the schema boundary, before any access check. Return the destination ids when a send meets a moved thread, and follow automatically for reads.
- **Accepted when:**
  - Every tool that takes a thread id takes a link.
  - A link to another machine is routed as that machine, under the caller's own link.
  - A caller fenced from a thread is refused the same way by link or id.
  - A read of a moved thread returns the destination and says so.
- **Fails without it:** `threadAccess.test.ts`: a link to a thread the caller may not read is refused. Resolving after the check fails it.
- **Surfaces:** Agent tools and CLI.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### A4: Waiting on finished background work

- **Closes:** #70.6
- **Blocked by:** Nothing.
- **Do:** Return finished, waiting and unknown items separately from `t3_background_wait`.
- **Accepted when:**
  - A finished task returns its state as success.
  - A mixed request reports each item.
  - An id never listed is still an error for that item.
- **Fails without it:** Tool test with one finished and one unknown id: without the change both fail.
- **Surfaces:** Agent tools.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

#### A5: Make sends over a link safe to retry

- **Closes:** #70.7
- **Blocked by:** Nothing.
- **Do:** Create a `clientRequestId` on the forwarding side when absent, retry once in `peers.call` with it, and return it with an unknown outcome. Correct the message that tells agents not to repeat.
- **Accepted when:**
  - A reply lost after commit gives one message.
  - An unknown outcome names the key to repeat with.
  - Works to a stock target, whose handling of the key already exists.
- **Fails without it:** `PeerMcpClient.test.ts`: drop the reply after commit, then retry. Without a key it duplicates.
- **Surfaces:** Agent tools and CLI.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream.

#### A6: Messages between sibling tasks

- **Closes:** #70.8
- **Blocked by:** Nothing.
- **Do:** Reproduce first: source shows no rule against it. Fix the cause found, give each child its siblings' ids, and make the refusal for a provider's internal subagent name the thread to use.
- **Accepted when:**
  - Two tasks delegated by one parent can message each other, on one machine and across a link.
  - The message is marked with its sender.
  - Permission ceilings still apply.
- **Fails without it:** Story with two delegated children exchanging messages; the first run records whether it fails.
- **Surfaces:** Agent tools; sender shown on every client.
- **Upstream has the gap:** Not known until reproduced.
- **Only the user:** Post the drafted fix or report upstream.

#### A7: Read a long thread at the cost of a page

- **Closes:** #70.9
- **Blocked by:** Nothing.
- **Do:** Bound the read that acknowledges a child's result by task id instead of loading every run, turn and request.
- **Accepted when:**
  - Rows read for one page do not grow with the thread's length, for one's own child as well.
- **Fails without it:** Count rows read for a page at two lengths: the counts must match.
- **Surfaces:** Agent tools.
- **Upstream has the gap:** Yes, read from shared source and not reproduced.
- **Only the user:** Post the drafted fix or report upstream.

#### A8: Queue command, send mode and the reason in the result

- **Closes:** #48.3, #48.4, #48.5, #48.6
- **Blocked by:** R2
- **Do:** `thread queue list`, `cancel` and `move`, and `--mode` on `thread send`. Record at dispatch why an automatic send queued, and return it. Say that `queue` waits for the whole turn.
- **Accepted when:**
  - Scripts can list, cancel and move queued messages and choose a mode.
  - A queued automatic send says why.
  - The evals show no worse tool use.
- **Fails without it:** `cli/thread.test.ts` and `ThreadManagementService.test.ts`: without the change the result has no reason.
- **Surfaces:** CLI and agent tools.
- **Upstream has the gap:** Yes, read from shared source.
- **Only the user:** Post the drafted fix or report upstream.

### Identity and channel

Serves #131. Later chains depend on it, so it starts early even though it shows little by itself.

#### I1: Move to supported `@noble` majors

- **Closes:** #131.6
- **Blocked by:** Nothing.
- **Do:** Upgrade `@noble/curves`, `@noble/ciphers` and `@noble/hashes` through the package manager to releases the maintainer supports that are older than the release-age limit. Fix import paths. Record which audits cover which versions.
- **Accepted when:**
  - Existing signing, proof and token tests pass unchanged on server, web and both mobile clients.
  - No unsupported major remains in the lockfile for our own use.
- **Fails without it:** Existing `dpop` and `relayJwt` tests plus published vectors for each primitive.
- **Surfaces:** All, through shared packages.
- **Upstream has the gap:** Yes: the same pins.
- **Only the user:** Post the drafted fix or report upstream.

#### I2: Machine identity key

- **Closes:** #131.1
- **Blocked by:** H1, I1
- **Do:** An Ed25519 key in the secret store, created once and fail-closed, its public half in the descriptor, and a fingerprint shown in Settings and the CLI. Separate from the T3 Connect key. Port `identity.ts` and `signedMessage.ts` from the backup branch `backup/main-before-rebuild-20261222`, with a signing context for each purpose.
- **Accepted when:**
  - The key survives a restart and an update.
  - A copied database without secrets gets a different key.
  - A blocked secret store never leads to a new key.
  - A signature for one purpose fails for another.
  - Stock clients still read the descriptor.
- **Fails without it:** Restart and copy tests; accepting any context fails the purpose test.
- **Surfaces:** Server; fingerprint on every client and in the CLI.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### I3: Pin the key at pairing and on links

- **Closes:** #131.2, #131.3, #115.14
- **Blocked by:** I2, H7, C2
- **Do:** Carry the key in the fragment of the pairing link; save it on the environment and the peer link. Record the caller's identity on inbound link sessions, proved by a signature over a server nonce. Keys read from existing connections are stored unconfirmed. A mismatch sends nothing and shows both fingerprints. Fork-owned storage goes in the fork's own tables (W1's ledger, or created there if this lands first).
- **Accepted when:**
  - A link naming key X answered by a server holding Y sends no code.
  - An inbound session can be found by identity.
  - An unconfirmed key is not used where a pin is required.
  - A stock client ignores the extra part and pairs, and a stock link without a key still works.
- **Fails without it:** Server with the wrong key: count requests carrying the code; must be none.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. CLI pairing.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### I4: Handshake and record layer

- **Closes:** #131.4, #131.6
- **Blocked by:** I1
- **Do:** Port `noiseCore`, `noise`, `cipherState` and `crypto` from the backup branch into one shared module with the lint rule that keeps cryptography there. Handshake key certified by the identity key, short-lived and renewed. Limit records before the counter could repeat.
- **Accepted when:**
  - Published cacophony and snow vectors pass.
  - Changing, dropping, repeating, swapping or truncating any record ends the channel.
  - The first message cannot carry data.
  - An expired or wrongly signed certificate is refused.
- **Fails without it:** The published vectors; each mutation test fails if its check is removed.
- **Surfaces:** Shared package, run on Node, browsers and Hermes.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### I5: Measure the cipher on phones

- **Closes:** #131.6
- **Blocked by:** I4
- **Do:** A bench screen in development builds of both mobile clients: handshake and record cost for a typical thread page. If it is too slow on Hermes, supply the primitives from a native module behind the same interface and run the vectors there.
- **Accepted when:**
  - Cost relative to the existing connection is recorded for the simulator, and for a device or as not measured on one.
  - A choice between JavaScript and native primitives is recorded with the numbers.
- **Fails without it:** The vectors run in Hermes; a budget on work per byte against the baseline.
- **Surfaces:** mobile and mobile-nitro.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Connect one physical low-end phone and accept its trust prompt.

#### I6: Channel endpoint and streams

- **Closes:** #131.4, #131.5
- **Blocked by:** I3, I4, M1
- **Do:** A WebSocket route under `apps/server/src/peer/` that ends the channel and hands structured request and socket streams to the server's own router. Prove in the first slice that this works without the old HTTP parsers; only if it fails, port them. Port `mux.ts` and `channelWebSocket.ts`. Compress each message before sealing. Origin rule, handshake deadline and a limit for each source. One agreed inner name for DPoP, refused outside a channel. Absent unless a feature needing it is on.
- **Accepted when:**
  - A test client reads the descriptor, pairs and opens a thread through the channel, under the same permission checks as outside it.
  - Cut-off is reported as cut-off.
  - Compression never spans messages.
  - A large stream does not delay an approval.
  - With features off the route does not exist.
- **Fails without it:** Proxy that truncates at every record boundary; capture containing no known plaintext.
- **Surfaces:** Server.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### I8: Clients and linking servers use the channel

- **Closes:** #131.4, #131.7, #131.9
- **Blocked by:** I6
- **Do:** A channel transport in `client-runtime` for web, desktop and both mobile clients, and the same transport in the server for links. Used for a pinned machine on an address that is not otherwise encrypted, when the target offers it. Remember that an address was used through the channel. Say on web what the channel cannot protect.
- **Accepted when:**
  - Every client pairs, lists and opens a thread through the channel.
  - A link over plain local addresses works through it, and its token never appears in clear.
  - A machine used through the channel is never reached in clear at that address without agreement.
  - A stock target keeps its existing routes.
- **Fails without it:** Turn the target's channel off after use and reconnect: any clear request to that address fails the test.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. Linking servers.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### I7: Independent review of the channel

- **Closes:** #131.6
- **Blocked by:** I8
- **Do:** Give the code, the pattern and the design to a reviewer that did not write it, with no conclusions attached. Fix findings with a test each. State in the user documentation that the channel is unaudited, and reword #131's "audited library" clause.
- **Accepted when:**
  - Every finding is fixed or answered with a reason.
  - The user documentation says what has and has not been reviewed.
- **Fails without it:** One failing test per confirmed finding.
- **Surfaces:** Documentation.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Decide whether to pay for a professional audit; nothing here waits for it.

### Reports, discovery and introductions

Serves #118, #111, #140, #110, #109 and #115.

#### D1: Signed link reports

- **Closes:** #118.2, #118.3, #118.4, #115.1
- **Blocked by:** I3, H6
- **Do:** Each server signs its own links with a rising number and keeps the newest per origin. A read route for links returns all it holds. Off by default, follows the linked environments policy. Fields as on the discovery page; never `urls` or `lastError`.
- **Accepted when:**
  - A ring and a line of machines settle with every link present once.
  - A stopped machine becomes unknown with a time.
  - An unpinned origin is marked as hearsay with its source.
  - No field can hold an address: a seeded error containing one does not appear.
  - Off: no route and no traffic.
- **Fails without it:** M1 ring; a merge that ignores origin and number never settles.
- **Surfaces:** Server; `t3_environment_links` returns the wider view to callers allowed to see it.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### D2: Show every link on the map and the list

- **Closes:** #118.1, #118.5
- **Blocked by:** D1
- **Do:** Feed reports into `buildFleetGraph` and use the same result for the list. Show direction, level, state, last heard and source.
- **Accepted when:**
  - Map and list agree for the same fixture.
  - Unknown and none look different.
  - Works when connected to only one machine.
- **Fails without it:** One fixture through both views.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### D3: Check DNS-SD beside the system responder

- **Closes:** #111.5
- **Blocked by:** Nothing.
- **Do:** A throwaway harness: advertise and browse beside mDNSResponder, avahi and Windows on two hosts. Decide by platform between a user-space responder and the system's tool, and record it. Browsing from a launch agent on macOS is part of the check.
- **Accepted when:**
  - Both responders answer on each platform, or the fallback for it is chosen and shown to work.
  - The launch agent case is recorded as not observed if the prompt could not be answered, and D5 goes ahead.
- **Fails without it:** The harness itself; no permanent test.
- **Surfaces:** None.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Allow the Local Network prompt for an installed build on one Mac.

#### D4: Restricted private listener

- **Closes:** #111.3, #111.6
- **Blocked by:** I6
- **Do:** Reuse `PrivateNetworkListener` with a mode that serves only the descriptor and the channel. Open while discovery is on; an explicit host wins; keep the cloud exclusion. Where the tunnel already opened a full listener, leave it unchanged.
- **Accepted when:**
  - With T3 Connect off, a default desktop server and a fresh service answer on private addresses only while discovery is on.
  - Every other route on that listener is refused.
  - Turning discovery off closes it.
- **Fails without it:** Request each registered route on the listener: a new route that is not refused fails the test.
- **Surfaces:** Server and desktop.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### D5: LAN discovery and linking

- **Closes:** #111.1, #111.2, #111.3, #111.4, #111.6, #111.7, #111.8, #111.9, #71.4, #115.6
- **Blocked by:** D3, D4, I3, I7
- **Do:** Advertise a random instance name, port and version; browse; probe descriptors; list through a server method, so that web learns from its server. Link through a channel to the approved key, with the code inside. The old multicast transport, tickets and hand-written parsers are not ported; identity, signing, handshake and streams are.
- **Accepted when:**
  - Two machines without an account find each other, link and work.
  - A machine that stops or loses power leaves the list.
  - A host copying a name and identifier receives no code; a capture shows none.
  - A code without a key needs a confirmed fingerprint.
  - Policy off: no socket and no announcement.
  - A blocked network or permission says so.
- **Fails without it:** M1 with an impostor: count codes received; must be none.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. CLI. Agents can list found machines but not link them.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### D6: Phone discovers by itself

- **Closes:** #111.5
- **Blocked by:** D5
- **Do:** A small Expo module and its nitro counterpart that browse the service type, with `NSBonjourServices` and the usage text. Retry after the permission is answered. The result joins the same list.
- **Accepted when:**
  - A phone that knows no machine finds one on its network and links.
  - Denied permission is explained.
- **Fails without it:** Unit test of the list with a fake browser; device run for the rest.
- **Surfaces:** mobile and mobile-nitro. Web cannot browse a network.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Run once on a physical iPhone and allow Local Network. No Apple entitlement is needed.

#### D7: Tailscale discovery

- **Closes:** #140.1, #140.2, #140.3
- **Blocked by:** D4, D5
- **Do:** Decode peers in `packages/tailscale` when the list is opened. Use `DNSName`; skip offline, expired and shared-out nodes; probe with a small concurrency. Label other users' machines. Find the CLI inside the macOS application if it is not on the path. An unreadable answer is an error, not an empty list. Check the open upstream pull request on tailnet addresses.
- **Accepted when:**
  - Online tailnet machines running the feature are offered, and linking is explicit.
  - Fixtures from several CLI versions decode or report that they cannot.
  - No process runs unless the list is open or refreshed.
- **Fails without it:** Fixture with an unknown format: treating it as no machines fails.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### D8: Offer the T3 Connect account's machines for linking

- **Closes:** #110.1, #110.3, #110.4, #71.5
- **Blocked by:** H8
- **Do:** Keep the app's existing offer. Let a host signed in through the CLI list the account and offer its machines, so that web and unattended servers see them. Record that a tunnel address in a pairing link already reaches a machine and survives local address changes.
- **Accepted when:**
  - A machine the app is not connected to is offered.
  - Two hosts on one account with no link refuse every call.
  - The account never supplies a pin.
- **Fails without it:** Two hosts, one account fixture, no link: every call is refused.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Sign one host in to the T3 Connect account.

#### D9: Accept T3 Connect on a release build

- **Closes:** #109.1, #109.3, #109.4, #109.5, #109.6, #109.7, #109.9
- **Blocked by:** Nothing.
- **Do:** Script everything that needs no account: the sign-in return scheme, separate environment identities, and that nothing else depends on T3 Connect. Then run the steps that need the account and record evidence on the issue. Passkeys stay hidden.
- **Accepted when:**
  - Desktop and CLI sign in and return to MearCode.
  - A second device lists and connects on the same network and away from it.
  - MearCode and upstream's app on one computer appear as two environments, with the host slots used recorded.
- **Fails without it:** Test that the sign-in callback uses MearCode's registered scheme.
- **Surfaces:** Desktop, CLI, mobile and mobile-nitro.
- **Upstream has the gap:** No: upstream's builds have it on.
- **Only the user:** Sign in on a release build and on a second device that is on another network.

#### D10: Web client reaches account machines without signing in

- **Closes:** #109.2
- **Blocked by:** D8, P2
- **Do:** The account service refuses unknown web origins, so record that web sign-in cannot be met by MearCode. Show the machines listed by the connected signed-in host and reach them by their tunnel addresses or through that host.
- **Accepted when:**
  - From a web page connected to one signed-in host, the other account machines can be opened.
  - The page explains why it has no sign-in.
- **Fails without it:** Browser test: machines from the host's listing appear with no sign-in request.
- **Surfaces:** Web, served and hosted.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Ask the operator of the account service to allow MearCode's web origin, if direct web sign-in is still wanted.

#### N1: Introducers between machines

- **Closes:** #115.2, #115.3, #115.5, #115.7, #115.8, #115.9, #115.10, #115.11, #115.13, #115.15
- **Blocked by:** D1, D5
- **Do:** A per-machine mark with a cap, preselecting read-only. Signed introductions to both sides; each checks the mark, applies the cap and the introducer's own level, and issues a credential redeemable only by the named key inside the channel. When a new machine is first linked with an introducer, ask on the new machine whether to mark it and at what cap, in the same step. Do not reuse `requestForLink`, which needs full access. Record the introducers of each link. Unmarking offers removal of its introductions.
- **Accepted when:**
  - One approval links a new machine both ways with every machine that marked the introducer, when the new machine marked it too. If it did not, only the links from the new machine to the others are made, and it says how to add the others.
  - An introduction from an unmarked, or merely introduced, machine is a suggestion.
  - The level is never above the cap or the introducer's own.
  - A credential used by another key is refused.
  - Unmarking removes what rests on that introducer alone.
  - Works with no account.
- **Fails without it:** M1 with a hostile introducer asking for full access and chaining a second: both are limited. Removing the cap fails it.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. CLI. Agents can see introductions but not approve or mark.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### N2: Removal that reaches everything and stays

- **Closes:** #115.4, #115.12, #115.13
- **Blocked by:** N1
- **Do:** Signed removal records by identity, kept permanently and carried with reports. Apply from self or a marked introducer; otherwise offer. End sessions by identity, links, channels and copy permission. Ask reachable peers for records on return, before serving links. Refuse re-introduction from anyone. Suspend links resting only on a removed introducer. Undo is local. End copy permission as well; if the copy nodes land later, they wire it up. Mark links with no recorded identity as ones to remove by hand on each machine.
- **Accepted when:**
  - A machine offline during a removal drops the link when it returns.
  - No introducer, including the remover, restores the identity; a person at the receiving machine can.
  - A compromised introducer's new identity stays within the cap and goes with it in one action.
  - A removal from an unmarked machine changes nothing until accepted.
  - A stock machine, or a link made before keys, is listed on each machine that still links to it as needing removal there.
- **Fails without it:** Remove while one is offline, let a second introducer re-introduce, bring it back: no session exists.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. CLI.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### N3: One approval covers the apps

- **Closes:** #115.16
- **Blocked by:** N2
- **Do:** Introduce the app's own DPoP key with the scopes it asked for, capped. Reuse the existing key-bound pairing code where the target advertises it. Deliver the pin and routes, and save the machine.
- **Accepted when:**
  - After one approval, web, desktop and both mobile apps each show every machine, over LAN and Tailscale.
  - The credential is useless to the introducer or a relay.
  - An app is not given more than the cap.
  - A web page with no device key is not introduced and is told what to use instead.
- **Fails without it:** Redeem an app's code with a different key: refused.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

### Relaying

Serves #71, #83 and #85.

#### P1: Forward for linked callers along a named path

- **Closes:** #83.2, #83.6, #83.8, #83.11, #83.12, #131.8
- **Blocked by:** I6, D1, M1
- **Do:** A route under `peer/` that takes the remaining path of identities. Check the caller's session or link, refuse repeats and unlinked next hops before dialling, dial only addresses from the server's own link, pass ciphertext, end with the caller's session. Limits for each caller. Port the checks from `backup/feat/mesh-relay-20261218`. One setting, off by default, that also gates the capability.
- **Accepted when:**
  - Four machines in a line work; a repeated machine is refused before any connection.
  - An unlinked caller is refused and the target sees nothing.
  - A capture at each relay contains no known plaintext and its database is unchanged.
  - Removing a link ends its relayed connections.
  - Off, or with linked environments off, there is no route.
- **Fails without it:** M1 chain and loop; counting connections at the target for a refused caller.
- **Surfaces:** Server; setting on every client and CLI.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### P2: Reach already paired machines through a relay, read only

- **Closes:** #71.1, #83.1, #83.3, #83.4, #83.5, #83.7, #83.9, #83.10, #83.13, #83.14, #109.8
- **Blocked by:** P1, L3, C2, I7, O5
- **Do:** Add a relayed kind to the connection routes, owned by the supervisor. Choose paths from reports. Get a separate read-only session while directly connected with relaying on, and state inside the channel that the connection is relayed, which caps it at the target. Share one connection per relay. Open the new route beside the old before switching. Write in the design that the account listing does not vouch for a key.
- **Accepted when:**
  - A client that can reach only one machine shows the lists and threads of the others, over LAN, Tailscale and T3 Connect.
  - Each target can use a different relay at the same time.
  - Killing a relay mid-stream resumes elsewhere with no missing or repeated item.
  - Every changing method is refused at the target, with an honest relay and with one that hides itself.
  - The client never sends its broader credential on a relayed route.
  - Waiting outbox entries say they need a route that can write.
  - Stock targets are refused by name; off, traffic is unchanged.
- **Fails without it:** M1: drop the "relayed" statement and present a full credential; the client test that forbids it fails.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### P3: Reach introduced machines through a relay

- **Closes:** #83.1, #83.11
- **Blocked by:** P2, N3
- **Do:** Redeem an introduced, key-bound credential through the relay for a machine the app never met directly.
- **Accepted when:**
  - A new device paired with one introducer reads all machines through it, never having reached them directly.
  - The credential cannot be used by the relay that carried it.
- **Fails without it:** M1 with no direct route from client to target: without the change there is no credential.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### P4: Write through a relay

- **Closes:** #71.3, #85.1, #85.2, #85.3
- **Blocked by:** P2, O5, O8, O9
- **Do:** A setting on the target that lets relayed clients write, issuing a session with the client's own grant. Outbox entries then use relayed routes. Decide each command without a receipt: terminals, previews and force stop are not repeated and report an unknown outcome; uploads are attached once.
- **Accepted when:**
  - Send, answer, approve and stop work through a chain, once each when the path drops after commit.
  - A target that does not allow it refuses, whatever relays do.
  - A relay that changes a byte ends the channel.
  - Off, and against stock, as before.
- **Fails without it:** For every changing method, cut the path between commit and reply, retry elsewhere, count one effect. A method with no decision fails the test.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### M4: Measure relaying and the channel

- **Closes:** #82.3, #82.4, #82.5, #82.6, #82.13, #82.14
- **Blocked by:** P2
- **Do:** Extend M1 and M2 with a relay leaving, several relays, chains and attempted loops. Record handshake and record overhead for each number of hops and the cost of a switch. Compare one shared connection with separate ones and keep the simpler if equal.
- **Accepted when:**
  - Each figure is recorded as round trips and bytes, stable ones as budgets.
  - The choice of shared connections is confirmed or changed with the figures.
- **Fails without it:** A budget on bytes sent again after a switch; resending whole snapshots fails it.
- **Surfaces:** None. Test support.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

### Ownership and replication

Serves #84 and #86 to #91.

#### W1: Fork-owned migrations, thread order and owner number

- **Closes:** #87.1, #87.2, #87.3, #87.4
- **Blocked by:** Nothing.
- **Do:** Port the separate `fork_migrations` ledger from the backup history, keeping its already used numbers and names reserved. Expose the existing per-stream version as an optional thread sequence. A fork table holds the epoch and owner; no row means owned here from the start. Define the cursor as owner, epoch, `eventLogId` and sequence.
- **Accepted when:**
  - The sequence rises by one per thread across pruning and never repeats.
  - Two copies that both take over from one state compare as split.
  - A database opened by this build still passes upstream's migration history check.
  - A restored backup's cursor is refused.
  - No visible change; stock clients decode the events.
- **Fails without it:** Prune everything, append, compare numbers: letting pruning drop the newest row fails it.
- **Surfaces:** Server and contracts.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### W2: Identities that differ after a change of owner

- **Closes:** #87.4, #86.3
- **Blocked by:** W1
- **Do:** Make the ownership number an explicit input of `derive.run`, checkpoint scope and everything derived from them, at every caller including provider adapters that rebuild run ids. Starting ownership keeps the original identities byte for byte.
- **Accepted when:**
  - Two sides of a split give different ids to the same ordinal.
  - Every id of a thread that never changed owner is unchanged.
- **Fails without it:** Golden ids from before the change, and a two-owner case that collides without the change.
- **Surfaces:** Server and provider packages.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### W3: Only the owner acts

- **Closes:** #86.2, #89.3, #89.4, #89.5
- **Blocked by:** W1, R1
- **Do:** One ownership check used in three places: the dispatch entry (an allow-list, extending `refuseImportedThread`), the outbox claim and recovery queries, and `EventSink` on both the transactional and progress paths. Writes refused at the third go to a holding area. Generate the list of automatic work from the owner-only inventory so that a new kind needs an entry.
- **Accepted when:**
  - For a thread owned elsewhere: no queued run, schedule, gate script, limit resume, watch, continuation, compaction or title job starts.
  - Output of a running provider is kept aside, not written and not lost.
  - Threads owned here behave as before.
- **Fails without it:** For each kind of automatic work, own the thread elsewhere and count spawns and claims. Removing any of the three checks fails a case.
- **Surfaces:** Server.
- **Upstream has the gap:** Partly: upstream fences a moved thread at some calls only.
- **Only the user:** Post the drafted fix or report upstream.

#### W4: Prove a separate store for copies

- **Closes:** #88.1
- **Blocked by:** W1
- **Do:** Spike: run the projection schema and `applyStoredEvents` against a second SQLite file opened only by the copy service, applying each event type twice. If it cannot be done cleanly, use fork-owned tables holding contract JSON.
- **Accepted when:**
  - A family copied and read back equals the owner's records.
  - Types that are not safe to apply twice are listed and handled.
  - The choice is recorded in the plan's issue.
- **Fails without it:** Apply every event type twice and compare.
- **Surfaces:** None.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### W5: Copy the list to chosen machines

- **Closes:** #71.2, #84.1, #84.2, #84.3, #84.5, #84.6, #84.7
- **Blocked by:** W4, I3, C3
- **Do:** An owner-side list of holders, none by default, with depth and consent. A new route and capability serve list snapshots and changes in contract form with the W1 cursor. The holder keeps them apart and serves them by a separate method to its own signed-in clients only.
- **Accepted when:**
  - Lists of a stopped machine show from a holder with the last sync time, and live states are marked as old.
  - A machine the owner did not choose is refused.
  - A holder does not serve copies to its links or guests.
  - A stock client sees no copied entry.
  - Off: identical messages to before.
  - Unknown fields are kept; an unknown kind stops with a named reason.
- **Fails without it:** Stock client connected to a holder: any copied entry in its list fails.
- **Surfaces:** Server, and holder choice on every client.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### W6: Use copied lists in the clients

- **Closes:** #84.1, #84.4
- **Blocked by:** W5, L1, L3
- **Do:** Paint from one machine's copies, then replace each machine's rows as it answers. No action on a copy except opening it.
- **Accepted when:**
  - A new device shows every machine's list after reaching one.
  - A thread never appears twice when its owner answers.
  - No command can be sent to a copy.
  - Bytes to a full list fall against M2.
- **Fails without it:** M1 with owners off: without the change nothing shows.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. Thread list tool can include copies, marked.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### W7: Full copy: conversation, children and definitions

- **Closes:** #86.1, #86.4, #88.1, #88.4, #88.5, #88.6, #88.7
- **Blocked by:** W5
- **Do:** Export a family at one point (children, side chats, nested ones, fork ancestors up to the shared run) with receipts, then changes in commit order, reading restored payloads and not raw rows. Choose by project or thread. Task definitions as data, without webhook tokens.
- **Accepted when:**
  - Every record matches the owner's by id and hash.
  - A side chat created during the copy arrives.
  - The holder's live task table stays empty and no gate script runs.
  - Older and newer owners and holders either work or say what is needed.
  - Continuing needs a separate permission.
- **Fails without it:** Create a child mid-copy and compare the family; a per-thread export misses it.
- **Surfaces:** Server; choice on every client, project settings and agent-readable state.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### W8: Full copy: checkpoints and attachments

- **Closes:** #88.2, #88.3
- **Blocked by:** W7
- **Do:** Incremental Git bundles into an owner-named ref space or a bare store. Attachments by hash and size, including those named only inside tool output. Validate every peer-supplied id and path.
- **Accepted when:**
  - A diff opens on the holder with the owner gone.
  - Every attachment referenced by a copied record opens.
  - A hostile id or path writes nothing outside the store.
  - Refs never collide with the holder's own.
- **Fails without it:** Peer sends a traversing attachment id; and an attachment referenced only from tool output, which a message-only copy misses.
- **Surfaces:** Server.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### W9: Copy age, storage limit and clearing

- **Closes:** #88.8, #88.9, #88.10
- **Blocked by:** W7
- **Do:** Holder's receipt time and position; a limit and a free-space reserve; clear a thread, an owner or everything on the holder; stop and ask to delete from the owner, with confirmation tracked. Owner deletion removes copies unless continued.
- **Accepted when:**
  - With the link cut, the age grows and the state says it cannot be checked.
  - At the limit, skipped threads are named and no partial copy is shown as whole.
  - Clearing leaves no rows, files or refs.
  - An offline holder shows "asked to delete" until it confirms.
- **Fails without it:** Small limit: a silent eviction or an unlabelled partial copy fails.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. CLI.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### W10: Notice a split and keep both sides

- **Closes:** #86.3, #90.2
- **Blocked by:** W2, W3, W8
- **Do:** When sides meet, compare ownership, owner and position from the split, and check for a restored history. Nothing after the split: become a holder. Otherwise fork the old side from the last shared run with its checkpoints, attachments and held-aside output. Acknowledge the new owner.
- **Accepted when:**
  - Every event written on either side exists afterwards.
  - Both sides' checkpoints open.
  - A restored backup is not taken for a split.
  - Two claims with the same number ask a person.
- **Fails without it:** Two owners each complete a turn, then meet: count records before and after.
- **Surfaces:** Server; the fork is linked from the thread on every client.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### W11: Continue a thread whose owner is gone

- **Closes:** #84.4, #89.1, #89.3, #89.4, #89.5, #89.6
- **Blocked by:** W3, W8, W9, W10, I3
- **Do:** Offer on a full copy with permission to continue. Verify the holder's identity and signed claim. Show what is missing and that the old machine may still work. Promote the family in one transaction after preparing files: signed claim with a raised number, close open runs and requests, attach a checkout. Automatic work arrives paused until the old owner acknowledges or a person turns it on. The old owner asks reachable holders before automatic work after a start, wake or lost link.
- **Accepted when:**
  - Killing the server at any step leaves a copy or a whole owned thread.
  - With the link cut, automatic work runs on the old side only.
  - After healing, the old owner starts nothing further.
  - A holder without permission cannot claim.
  - Nothing offers or takes ownership after a delay.
  - Workflow steps and webhooks that do not follow are listed.
  - Works from a copy whose owner is offline while the client is remote.
- **Fails without it:** Two servers: cut, continue, run both, heal; count spawns and outbox claims on each. Unpausing on takeover fails it.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. Agents can see that a copy exists but not take it over.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### W12: A planned move keeps the thread

- **Closes:** #89.2, #70.5
- **Blocked by:** W10, O3
- **Do:** Stop accepting work, bring the target up to the last position, wait for its acknowledgement, record the new owner. Carry receipts. Reuse the lost-reply handling of the existing move. Replace checks on the `thread:import:` prefix with a stored origin. Outbox entries never attempted follow to the owner; attempted ones without a receipt ask. Fall back to the existing move with a stock machine.
- **Accepted when:**
  - A to B to A keeps one identity and the whole history.
  - A lost acknowledgement leaves one owner.
  - A message accepted by A whose reply was lost is not run again on B.
  - Moves to and from stock keep using the existing import.
- **Fails without it:** Drop the reply, move, retry: without the change the message runs twice.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. Handoff tool.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### W13: Merge what does not overlap

- **Closes:** #90.1
- **Blocked by:** W10, W11
- **Do:** A table of turns, files and settings by old, new and both. Apply only the old side's settings that the new side did not touch.
- **Accepted when:**
  - Two sides with turns always become a fork.
  - Independent settings from both sides are kept.
  - Nothing is interleaved by time.
- **Fails without it:** The table as a test; adding a setting without a row fails.
- **Surfaces:** Server; the result is shown on every client.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### W14: Propose a merge for what overlaps

- **Closes:** #90.3, #90.4, #90.5
- **Blocked by:** W13
- **Do:** A delegated task in a temporary worktree with both branches, no forge credentials and no permission to change either thread. List pull requests from thread links and pushes from remote tips against the shared checkpoint, naming those sources. An approval card bound to both positions.
- **Accepted when:**
  - The agent cannot push or change either thread.
  - Pushes from both sides are listed, with what the list was built from.
  - Approval after either side moved on is refused.
  - Nothing is applied before approval, and the card survives a restart.
- **Fails without it:** Add a turn on one side, then approve: must be refused.
- **Surfaces:** Web and desktop, mobile and mobile-nitro, with the logic in `packages/client-runtime`. Agents can request the proposal; only a person approves.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### S1: Provider sessions that can move: contract and Claude

- **Closes:** #91.1, #91.2, #91.3
- **Blocked by:** Nothing.
- **Do:** An optional export and import on the provider adapter with a format and version. Implement Claude from the backup branch's hash-checked copy into the target's own location. Never include sign-in or settings. Stop or snapshot at a known length. Every other adapter declares no until shown otherwise. Use it first in the existing move, so that it stands alone.
- **Accepted when:**
  - A moved Claude thread resumes its native session, with no transcript injected.
  - A refused import continues from the transcript and says so.
  - Every adapter has an answer.
  - Files outside the session are never exported.
- **Fails without it:** Contract test over every adapter; a move that checks the native id resumed.
- **Surfaces:** Server and provider packages; the note shows on every client.
- **Upstream has the gap:** Yes: upstream moves only a transcript.
- **Only the user:** Post the drafted fix or report upstream.

#### S2: Decide session moves for the other providers

- **Closes:** #91.1, #91.2
- **Blocked by:** S1
- **Do:** One real run each with the cheapest model for providers whose store looks movable (Codex, Pi, Antigravity, Muse), and for a vendor export where one exists (OpenCode, Cursor). Implement those that work; record why not for the rest.
- **Accepted when:**
  - Each provider is declared from an observed run, not from reading.
  - Those that work pass the S1 contract test.
- **Fails without it:** The S1 contract test for each one enabled.
- **Surfaces:** Provider packages.
- **Upstream has the gap:** Yes, as S1.
- **Only the user:** Sign in to any of these providers that has no existing login on the test machines.

#### S3: Include the native session in full copies

- **Closes:** #91.2, #88.1
- **Blocked by:** S1, W7, W11
- **Do:** Carry the export in the copy when the thread is idle, and use it on "Continue here".
- **Accepted when:**
  - Continuing after the owner is lost resumes the native session where supported.
  - A session from an older point than the transcript is not used silently.
- **Fails without it:** Copy, stop the owner, continue: the native id resumes.
- **Surfaces:** Server.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### M5: Measure copies

- **Closes:** #82.12
- **Blocked by:** W8
- **Do:** Bytes per replicated turn, size of a snapshot and cost of catching up, through M1.
- **Accepted when:**
  - Figures recorded and stable ones made budgets.
  - A turn costs in proportion to its own content and not the thread's length.
- **Fails without it:** Replicate one turn at two thread lengths: resending the thread fails.
- **Surfaces:** None. Test support.
- **Upstream has the gap:** No. The feature is only in MearCode.
- **Only the user:** Nothing.

#### E1: Run every feature together on a poor link

- **Closes:** #119.1, #119.2
- **Blocked by:** O6, O7, L5, L8, L9, H5, P4, W11, W12, N2
- **Do:** One scenario in M1 with several machines, a slow lossy link, one machine asleep and one gone: read, send, answer, stop, relay, continue. Compare with M2. Update the user documentation and #119, #71 and #86.
- **Accepted when:**
  - No step waits for a link when the device has something to show.
  - Every action takes effect once.
  - Totals are no worse than M2 with optional features off.
- **Fails without it:** The scenario itself.
- **Surfaces:** Every client.
- **Upstream has the gap:** Not applicable.
- **Only the user:** Nothing.

## Every clause and where it is closed

A clause is numbered in the order the issue states it, "Also" lines and acceptance lines included. It is closed when every node listed has merged.

### #44 Send to a disconnected thread

| Clause | What it asks                                          | Nodes  |
| ------ | ----------------------------------------------------- | ------ |
| 44.1   | Text is lost by a reload or quit after sending starts | O5     |
| 44.2   | The row disappears on thread switch                   | O5     |
| 44.3   | Cannot send while the machine is disconnected         | O5     |
| 44.4   | Cannot send while messages are loading                | O5     |
| 44.5   | Stored on the device first and shown as waiting       | O5     |
| 44.6   | Survives switching thread, reload and restart         | O5, O6 |
| 44.7   | Delivered when the machine is reachable               | O5     |
| 44.8   | Never sent twice                                      | O5     |
| 44.9   | Can be cancelled or edited while it waits             | O3, O7 |

### #120 Answer, approve and stop offline

| Clause | What it asks                                                      | Nodes  |
| ------ | ----------------------------------------------------------------- | ------ |
| 120.1  | Answer without waiting                                            | O8, L2 |
| 120.2  | Approve or deny without waiting                                   | O8     |
| 120.3  | Stop without waiting                                              | O9     |
| 120.4  | Stored on the device and shown as waiting                         | O8     |
| 120.5  | Delivered once                                                    | O8     |
| 120.6  | Checked first; dropped if already answered or the run moved on    | O1, O2 |
| 120.7  | I am told when it is dropped                                      | O8     |
| 120.8  | An approval never applies to anything other than what I was shown | O8     |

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

| Clause | What it asks                              | Nodes |
| ------ | ----------------------------------------- | ----- |
| 55.1   | Question and options come with the signal | L2    |
| 55.2   | Answer before the messages have synced    | L2    |
| 55.3   | History loads behind, newest first        | L2    |
| 55.4   | Prefetch threads that need me             | L4    |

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
| 121.9  | Puts off update downloads                    | L9    |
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

| Clause | What it asks                                   | Nodes |
| ------ | ---------------------------------------------- | ----- |
| 51.1   | Delegated children survive a server restart    | R10   |
| 51.2   | Their background work is picked up or reported | R10   |
| 51.3   | An ended session, not only a restart           | R9    |
| 51.4   | The parent does not brief them again           | R10   |
| 51.5   | Turns ended by a closed provider stream resume | R9    |
| 51.6   | Sessions come back by themselves               | R9    |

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

| Clause | What it asks                             | Nodes |
| ------ | ---------------------------------------- | ----- |
| 103.1  | A stock client against a MearCode server | C2    |
| 103.2  | The reverse                              | C2    |
| 103.3  | Peer links both ways                     | C3    |
| 103.4  | Each optional feature on and off         | C1    |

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
| 82.12  | Bytes per replicated turn and snapshot size                                                                   | M5    |
| 82.13  | Channel handshake round trips and bytes through each number of hops                                           | M4    |
| 82.14  | Cost of switching path                                                                                        | M4    |
| 82.15  | Desktop connected directly to several environments over a slow, lossy link: what is fetched and in what order | M2    |
| 82.16  | Bytes moved while idle                                                                                        | M2    |
| 82.17  | Time to the open thread and to anything waiting on me                                                         | M2    |

### #131 End-to-end encryption

| Clause | What it asks                                                                                  | Nodes          |
| ------ | --------------------------------------------------------------------------------------------- | -------------- |
| 131.1  | Each environment has an identity key                                                          | I2             |
| 131.2  | The client gets it at pairing or from an introducer, and pins it                              | I3             |
| 131.3  | A key offered on the path is never accepted on its own                                        | I3             |
| 131.4  | One channel per target through any number of relays, detecting replay, reordering and cut-off | I4, I6, I8     |
| 131.5  | Compression inside the channel                                                                | I6             |
| 131.6  | An established protocol and a maintained, audited library                                     | I1, I4, I5, I7 |
| 131.7  | No silent downgrade                                                                           | I8             |
| 131.8  | A peer forwards only for clients and peers it is linked with                                  | P1             |
| 131.9  | What it does not hide is stated                                                               | I8             |

### #118 See all links

| Clause | What it asks                                                                   | Nodes |
| ------ | ------------------------------------------------------------------------------ | ----- |
| 118.1  | Direction, access and whether each link works                                  | D2    |
| 118.2  | Each environment reports what its links link to, until no new machine turns up | D1    |
| 118.3  | A machine that cannot be asked is unknown, with when it was last seen          | D1    |
| 118.4  | Reporting grants no access; no addresses or credentials                        | D1    |
| 118.5  | The map and the list show the same                                             | D2    |

### #111 LAN discovery

| Clause | What it asks                                                    | Nodes  |
| ------ | --------------------------------------------------------------- | ------ |
| 111.1  | Finds machines with no account, hosted service or VPN           | D5     |
| 111.2  | Heard is not trusted; linking is explicit                       | D5     |
| 111.3  | No pairing code to an unverified address or in clear            | D4, D5 |
| 111.4  | The web app learns from a machine it is paired with             | D5     |
| 111.5  | The iPhone app can discover; choose Bonjour or multicast        | D3, D6 |
| 111.6  | Two machines with T3 Connect off find each other, link and work | D4, D5 |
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

| Clause | What it asks                                                                | Nodes |
| ------ | --------------------------------------------------------------------------- | ----- |
| 110.1  | A machine on my account offers the others for linking                       | D8    |
| 110.2  | Links keep working when an address changes                                  | H8    |
| 110.3  | Linking stays explicit with its own level; the same account gives no access | D8    |
| 110.4  | Check what a tunnel address in a pairing link already covers                | D8    |

### #109 T3 Connect in builds

| Clause | What it asks                                                             | Nodes                                                                                    |
| ------ | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| 109.1  | Sign in from desktop                                                     | D9                                                                                       |
| 109.2  | Sign in from the web client                                              | D10 (cannot be met here; replaced by reaching account machines through a signed-in host) |
| 109.3  | Sign in from the CLI                                                     | D9                                                                                       |
| 109.4  | Desktop sign-in returns to MearCode                                      | D9                                                                                       |
| 109.5  | A second device lists and connects, on the same network and away         | D9                                                                                       |
| 109.6  | MearCode and upstream's app stay separate environments under one account | D9                                                                                       |
| 109.7  | Passkeys are not expected to work                                        | D9                                                                                       |
| 109.8  | An instance reached through T3 Connect relays on to the others           | P2                                                                                       |
| 109.9  | Upstream could object to a distributed fork                              | D9                                                                                       |

### #115 Approve a machine once

| Clause | What it asks                                                                                         | Nodes  |
| ------ | ---------------------------------------------------------------------------------------------------- | ------ |
| 115.1  | Each instance discovers, and tells its peers what it knows                                           | D1     |
| 115.2  | Approving once links a new machine both ways with all of mine                                        | N1     |
| 115.3  | Each link keeps its own access level                                                                 | N1     |
| 115.4  | Removal reaches every machine, including ones offline at the time                                    | N2     |
| 115.5  | No T3 Connect, account or hosted service                                                             | N1     |
| 115.6  | A discovered machine gets nothing                                                                    | D5     |
| 115.7  | A peer's say-so alone grants nothing                                                                 | N1     |
| 115.8  | A compromised machine cannot add others                                                              | N1     |
| 115.9  | I mark a linked machine as an introducer                                                             | N1     |
| 115.10 | No automatic chaining                                                                                | N1     |
| 115.11 | Access is capped, never above the introducer's own                                                   | N1     |
| 115.12 | My removal sticks                                                                                    | N2     |
| 115.13 | Each link records its introducer; unmarking takes its introductions; two cannot restore each other's | N1, N2 |
| 115.14 | Identity is pinned before an introduced address is trusted                                           | I3     |
| 115.15 | Linking both ways takes a code from each end                                                         | N1     |
| 115.16 | Approving once covers the app's saved connections over LAN and Tailscale                             | N3     |

### #71 Peer relaying

| Clause | What it asks                                                                     | Nodes |
| ------ | -------------------------------------------------------------------------------- | ----- |
| 71.1   | Any peer relays, several at once and chained, with no fixed relay or coordinator | P2    |
| 71.2   | A replicated read-only catalogue                                                 | W5    |
| 71.3   | Writes through the relay                                                         | P4    |
| 71.4   | LAN discovery and relaying work with no account or hosted service                | D5    |
| 71.5   | T3 Connect is a second, separate way                                             | D8    |

### #83 Relay to linked environments

| Clause | What it asks                                                                                                        | Nodes  |
| ------ | ------------------------------------------------------------------------------------------------------------------- | ------ |
| 83.1   | A client reaches other machines through one instance over LAN, Tailscale or T3 Connect                              | P2, P3 |
| 83.2   | No relay role to declare                                                                                            | P1     |
| 83.3   | The client picks a path per machine, several at once, with no coordinator                                           | P2     |
| 83.4   | Moves to another relay or route when one goes or a better one appears                                               | P2     |
| 83.5   | Streams through one relay share one client connection                                                               | P2     |
| 83.6   | A path may chain through any number of peers                                                                        | P1     |
| 83.7   | Paths come from reports, never loop, prefer fewer hops, and are replaced when a link drops                          | P2     |
| 83.8   | The relay forwards ciphertext, adds no credentials, keeps no durable state, and the target authenticates the client | P1     |
| 83.9   | Off by default, unchanged when off, tested with stock both ways                                                     | P2     |
| 83.10  | Read-only, enforced by the target                                                                                   | P2     |
| 83.11  | End-to-end encrypted; only the target key is needed on the path                                                     | P1, P3 |
| 83.12  | Needs linked environments on; without them direct routes are unchanged                                              | P1     |
| 83.13  | Works beside T3 Connect and without an account                                                                      | P2     |
| 83.14  | Decide whether the T3 Connect listing may vouch for a key                                                           | P2     |

### #85 Writes through the relay

| Clause | What it asks                                                                  | Nodes |
| ------ | ----------------------------------------------------------------------------- | ----- |
| 85.1   | Commands go inside the channel and the target enforces the client's own grant | P4    |
| 85.2   | Relays cannot read or change a command                                        | P4    |
| 85.3   | Off by default, unchanged when off, tested with stock both ways               | P4    |

### #87 Order and owner number

| Clause | What it asks                   | Nodes  |
| ------ | ------------------------------ | ------ |
| 87.1   | A per-thread sequence          | W1     |
| 87.2   | An ownership epoch             | W1     |
| 87.3   | No visible change in behaviour | W1     |
| 87.4   | A base for replication         | W1, W2 |

### #84 Replicated catalogue

| Clause | What it asks                                                    | Nodes   |
| ------ | --------------------------------------------------------------- | ------- |
| 84.1   | Lists load without asking every environment                     | W5, W6  |
| 84.2   | One writer for each thread                                      | W5      |
| 84.3   | Replication carries operations, not database rows               | W5      |
| 84.4   | Taking over is explicit, never on a timeout                     | W6, W11 |
| 84.5   | Off by default, unchanged when off, tested with stock both ways | W5      |
| 84.6   | Built on the existing peer links                                | W5      |
| 84.7   | A holder can read it; forwarding does not require holding one   | W5      |

### #88 Full read-only copy

| Clause | What it asks                     | Nodes      |
| ------ | -------------------------------- | ---------- |
| 88.1   | Messages and tool calls          | W4, W7, S3 |
| 88.2   | Checkpoints                      | W8         |
| 88.3   | Attachments                      | W8         |
| 88.4   | Side chats                       | W7         |
| 88.5   | Subagents                        | W7         |
| 88.6   | Scheduled task definitions       | W7         |
| 88.7   | Only to linked machines I choose | W7         |
| 88.8   | Show when the copy last synced   | W9         |
| 88.9   | Cap its storage                  | W9         |
| 88.10  | A way to clear it                | W9         |

### #89 Continue elsewhere

| Clause | What it asks                                              | Nodes       |
| ------ | --------------------------------------------------------- | ----------- |
| 89.1   | "Continue here" on a copy whose owner is quiet            | W11         |
| 89.2   | A planned move is an ownership transfer that keeps the id | W12         |
| 89.3   | Scheduled tasks run only on the owner                     | R1, W3, W11 |
| 89.4   | Queued follow-ups run only on the owner                   | W3, W11     |
| 89.5   | Automatic continuations run only on the owner             | W3, W11     |
| 89.6   | These ship in the same change                             | W11         |

### #90 Reconcile a split

| Clause | What it asks                                    | Nodes |
| ------ | ----------------------------------------------- | ----- |
| 90.1   | Merge automatically only where nothing overlaps | W13   |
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

| Clause | What it asks                                                | Nodes   |
| ------ | ----------------------------------------------------------- | ------- |
| 86.1   | Chosen linked machines can hold full copies, off by default | W7      |
| 86.2   | One owner at a time                                         | W3      |
| 86.3   | Nothing discarded when copies diverge                       | W2, W10 |
| 86.4   | Uses peer links and does not need the relay                 | W7      |

### #119 Epic: slow or unstable connection

| Clause | What it asks                                                   | Nodes            |
| ------ | -------------------------------------------------------------- | ---------------- |
| 119.1  | Works over a slow, lossy or metered link with several machines | O4, O10, O11, E1 |
| 119.2  | Related issues under other epics are covered                   | E1               |
