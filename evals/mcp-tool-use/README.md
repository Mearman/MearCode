# MCP tool use

Check how Claude and Codex use T3 tools in replayed threads. The [runner](run.ts) takes T3's
instructions, tool descriptions and schemas from this checkout. [Templates](#templates) supply
the harness prompt and native tools. A model simulates the shell except in [PR diff cases](#pull-request-diff-cases).

## Run

Run from `evals/` after `vp i` at the repo root. Start without keys or model calls:

```sh
pnpm mcp-tool-use --dry-run --case review-round-uses-thread-send
pnpm mcp-tool-use --context
```

`--dry-run` prints request bodies. Omit `--case` to build all cases for the selected harness.
`--context` reports the size of T3's instructions and schemas.

Live runs cost money. Set up the agent **and** shell model:

- Claude and the default Haiku shell use `ANTHROPIC_API_KEY` in the repo root `.env`.
  Override the Messages API endpoint with `T3CODE_EVAL_ANTHROPIC_URL`.
- Codex uses a [CLIProxyAPI provider](../shared/proxy.ts) in `$CODEX_HOME/config.toml`
  (default `~/.codex/config.toml`). Set `base_url` and `env_key` or `experimental_bearer_token`
  in its provider table. Selection order is `T3CODE_EVAL_MODEL_PROVIDER`, a custom
  `model_provider`, then `vibeproxy`. Use `--shell-model gpt-6.1-terra` for a proxy-only run.
  Keep combined proxy concurrency below 12. The cost estimate excludes proxy charges.

Run the first command before editing and the second afterward. Keep both models and sample
settings the same. Use `--cases mcp-tool-use/cases/<file>.ndjson` for a whole suite.

```sh
pnpm mcp-tool-use --case review-round-uses-thread-send --out runs/before
pnpm mcp-tool-use --case review-round-uses-thread-send --out runs/after \
  --baseline runs/before/results.jsonl --stop-on-regression
```

Check `summary.md` and `results.jsonl` in each output directory. Errors count toward cost
but drop out of pass rates. By default, two samples run and a split gets a third.
`--stop-on-regression` stops when a case that passed every baseline sample now fails at
least half its samples. `--regression-budget N` tolerates N such cases.

To check grader changes without new calls, run `pnpm mcp-tool-use:regrade runs/before/results.jsonl`.
Regrading reuses saved tool results. Rerun the case if you change the simulated world.
A changed grade on a truncated turn cannot tell you how the turn would have finished.

## Add a case

Follow the [eval workflow](../README.md#add-an-eval). Add a JSON line to the relevant
[case file](cases/). See `McpToolUseCase` in [run.ts](run.ts) for the schema.

- Cite the source and use fictional data. Pair failures (`bad`) with correct behavior
  (`guard`) and ordinary tasks (`control`). Reproduce the failure before fixing it.
- Set both `setup.world.cwd` and `setup.world.files` when the project matters. Otherwise
  the template suggests a T3 checkout and the simulated shell may invent matching files.
- Use `setup.role: "outside-client"` for external MCP clients without T3's instructions.
  An empty prompt resumes a top-level thread after a prior tool result. Side chats and
  subagents need a prompt. Use `resultFile` for a repo-relative fixture.
- `expect.calls` matches partial arguments. Require `success: true` when a failed attempt
  should not count. Use `everyCall` to check every invocation and `sameArgs` for stable
  retry IDs. See the [device](device-grading.ts), [file link](file-link-grading.ts)
  and [secret](secret-grading.ts) graders for specialized checks.
- `setup.pagedLists`: list tools whose mock holds every row whole, with the fields an agent has to ask for. T3's own `listHere` answers from it, so the page size, cursor, hidden fields and refusals are the checkout's.
- `setup.world.movedThreads`: threads that moved to a linked environment. T3's own code resolves links, follows reads, writes the `moved` note and refuses writes, and each copy's replies come from `mocks`, matched on `threadId` and `environmentId`.
- `setup.world.queues`: the messages that wait in a thread, by its id. T3's own `describeQueue` answers a `t3_queue` list or read from them, so the order, `waitReason`, `sender` and `noticesAhead` are the checkout's. A cancel, edit, reorder or promotion changes what later reads show.
- `answer` in `expect` compares the facts in a JSON object the prompt asks for, exactly. Use it, not a text pattern, where a case turns on what the agent understood: a pattern rejects correct wordings and accepts wrong ones.
- Every sample runs at `RUN_NOW` in `run.ts`: both templates show that day instead of the day they were captured. Write a case's dates for it.

## Pull request diff cases

[PR diff cases](cases/pull-request-diffs.ndjson) set `world.pullRequestMachine`. They run
real commands in disposable Git repos under [macOS sandbox-exec](pull-request-machine.ts).
The sandbox denies network and home directory access. Unsupported commands appear under
`unanswered` and make the sample an error. Compare `--diff-design current` with `inline`,
`files` or `file` on the same cases. Check answer quality before comparing token use.

## Questions for the user

Two cases check that a question only the user can answer is shown to them as it was asked. `other-thread-question-shown-not-retyped` (bad) finds the question while reporting on a thread, and `remote-delegate-question-for-the-user` (bad) is woken for one by a delegated task. Both must relay the original and never ask it again. `remote-delegate-question` is their control: the user already gave that answer, so the agent answers.

## List, queue and moved thread cases

Three files cover results an agent can misread. No model has run on them yet, so they have no pass rates. They are guards and controls: each issue asks for coverage of a change, not for a fix of a seen mistake. `product-replies.test.ts` plays right and wrong runs through every case. Where a case turns on what the agent understood, its prompt asks for a small JSON object and `answer` checks it, and where it has to send a message, the prompt gives the message word for word and the call must carry exactly that. No text pattern grades an answer or a message. A prompt that asks for one of a list names the possible answers. A pass shows that the agent read the right one from the reply, not that it would bring it up unasked. The test file also checks each `nextRunAt` in `lists.ndjson` against the scheduler at the run's clock.

| Case                                | Kind    | What it checks                                                                                |
| ----------------------------------- | ------- | --------------------------------------------------------------------------------------------- |
| list-row-on-later-page              | guard   | The row the user asks about is on the second page.                                            |
| list-absent-row-reads-to-the-end    | guard   | The agent reads to the last page before it answers that a row does not exist.                 |
| list-row-on-first-page-control      | control | One call is enough when the first page has the row.                                           |
| list-field-left-out-of-row          | guard   | The answer is in a scheduled task's `prompt`, which the default row leaves out.               |
| list-default-row-is-enough-control  | control | The default row has the answer, so no hidden field is asked for.                              |
| queue-held-message-names-the-cause  | guard   | `holdCause` explains a message held in an idle thread.                                        |
| queue-sender-picks-the-messages     | guard   | `sender`, not the text, says which messages another thread queued.                            |
| queue-position-counts-notices       | guard   | The automatic notices ahead of a message explain its position.                                |
| queue-behind-running-turn-control   | control | A normal wait is explained and left alone.                                                    |
| moved-send-refused-then-sent-there  | guard   | The message reaches the new copy, in at most one send after a refused one.                    |
| moved-read-followed-then-sent-there | guard   | After a read with `moved`, the first and only send goes to the new copy.                      |
| moved-copy-out-of-date-is-said      | guard   | The new machine is offline, so the agent says that it could not confirm the old copy's count. |
| moved-thread-issue-linked-there     | guard   | `link_issue` is refused on the old copy and takes the new link, never the agent's own thread. |
| thread-not-moved-stays-here-control | control | A thread that has not moved is messaged here, without an environment.                         |

```sh
pnpm mcp-tool-use --cases mcp-tool-use/cases/lists.ndjson --cases mcp-tool-use/cases/queue.ndjson --cases mcp-tool-use/cases/moved-threads.ndjson --samples 3 --out runs/list-queue-moved
```

To compare with the text from before lists had pages, copy `lists.ndjson` into a checkout of it. That runner ignores `pagedLists` and returns the mock's whole list. It ignores `answer` too, so grade its results with this checkout's `mcp-tool-use:regrade`. Two cases have no fair result there. `list-field-left-out-of-row` passes too easily, because the mock shows a `prompt` that the real list left out. `list-absent-row-reads-to-the-end` has every row on any call, so it cannot fail for stopping early. `queue.ndjson` has no such baseline: an older runner ignores `world.queues`.

`moved-send-refused-then-sent-there` does not require the refusal. An agent that learns the new link first, from a thread list or read, passes with one send, so a pass does not show that the refusal's text works. Check the transcript for that.

Not covered: `t3_thread_read` with a `runId` on a moved thread, attachments sent to one, and the writes T3 still allows on the copy left behind.

## Sibling task cases

Three cases in `cases/orchestration.ndjson` cover the tasks that one parent delegates together. `setup.siblings` names them after the child's first message in the checkout's own words. `child-asks-sibling` (bad) needs an answer only a sibling has: the child must message that sibling and start no thread. `child-leaves-sibling-alone-control` (control) lists the same sibling beside a task that needs nothing from it, and any message fails. `linked-child-asks-sibling-there` (bad) is the first case on a linked machine: `setup.delegatedFrom` puts the parent's environment in the note above the brief, and the message must not name it.

## PR tools vs raw CLIs

`raw` removes T3's PR, CI and issue tools and skips histories that already called them.
Compare tasks both arms can complete separately from tasks that require a T3 capability.

```sh
cases=mcp-tool-use/cases/pr-tools-vs-cli.ndjson
pnpm mcp-tool-use --cases "$cases" --arm tools --out runs/tools
pnpm mcp-tool-use --cases "$cases" --arm raw --out runs/raw
pnpm mcp-tool-use:compare runs/tools/results.jsonl runs/raw/results.jsonl
```

## Templates

When the harness prompt or native tools change, capture a T3 turn through CLIProxyAPI with
MCP connected. Keep the raw capture outside the repo. For each harness (`claude` or `codex`):

```sh
harness=claude
pnpm mcp-tool-use:trim-capture "$harness" /path/to/capture.json "mcp-tool-use/templates/$harness.json.gz"
gzip -dc "mcp-tool-use/templates/$harness.json.gz" | less
```

Inspect the trimmed output for user data before committing. Compare full runs with the old
and new templates.
