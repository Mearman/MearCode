# Performance regression checks

Compare matched workloads with `ab <checkoutA> <checkoutB>` on one machine.
Use each runner's `--help` for cases.

- [Server](../../scripts/metrics/server) — `vp run report:server run --only rest,quiet,working`
  measures fixed cost, thread scaling and editing throughput. Requires the real Claude CLI.
  Use `--no-agent-scope` **only on Linux** to match macOS and Windows.
- [Web](../../scripts/metrics/web) — install with `node scripts/node_modules/playwright-core/cli.js install --only-shell chromium`.
  For `vp run report:client`, inspect later long tasks in `--trace` for shortcut latency.
  Compare `--renders` runs separately. Use at least two independent runs per side.

## Wire and payload budgets

Capture both checkouts for stream, schema, sync or subscription changes.
[CI](../../.github/workflows/ci.yml) runs the checks. [The reporter](../../.github/workflows/thread-transfer-report.yml) posts results.

```sh
vp run report:wire run --out /tmp/before.json
# In the changed checkout
vp run report:wire run --out /tmp/after.json
vp run report:wire compare /tmp/before.json /tmp/after.json
```

- Bound bytes and rows before decoding. Represent skipped history as gaps only for clients
  that render them. Never detach visible fork ancestry. A page can start mid-run without a prompt.
- Keep raw command, tool and file-change bodies off snapshots. Stream command output through
  [CommandOutputHub](../../apps/server/src/orchestration-v2/CommandOutputHub.ts) before ingestion
  and only to expanded rows. Per-chunk events stall every thread.
- Seek indexes for cursors and recovery. Serialize log writes asynchronously.
  Coalesce background work per thread and ignore output deltas.

## Direct connection

A whole connect, from an empty device to the thread list, the open thread and the first waiting
request on several machines, is measured in
[`directConnection.benchmark.ts`](../../packages/client-runtime/benchmarks/directConnection.benchmark.ts),
which runs the client runtime against real servers over shaped links and adds its report to the CI
job summary. Its budgets are exact, for a saving as much as for a cost, and hold what does not
depend on timing: WebSockets, what the open thread's machine is asked before the thread, and the
round in which the list, the thread and the request are asked for. A round is one more answer that
the client has to wait for before it can ask. A client asks a second time when an answer is slow, so
those attempts are in the report and not in the budgets. Bytes, TCP connections, summed round trips
and the order across machines vary between runs, so they are only reported.

Run it on macOS or Linux; it is skipped on Windows:

```sh
cd packages/client-runtime
vp test run --config vite.benchmark.config.ts
```

It prints the report, then fails on the first client whose counts moved. Each client's budget is in
its entry of `CLIENTS` in the benchmark: when a change means to move one, set it to the new counts in
the same change.

What each client mounts first is listed by hand in
[`firstScreens.ts`](../../packages/client-runtime/benchmarks/directConnection/firstScreens.ts), and
where its app does so in
[`firstScreenReads.ts`](../../packages/client-runtime/benchmarks/directConnection/firstScreenReads.ts).
A change to an app's first screen belongs in both files.
[`first-screen-reads.test.ts`](../../scripts/first-screen-reads.test.ts) checks the second against
the apps' sources. From the repository root:

```sh
vp test run scripts/first-screen-reads.test.ts
```

It fails when an app gains or loses a live subscription that is not listed, and when what an app
mounts for every machine, such as a row of its thread list, uses a read that is listed for the open
thread's machine alone. The benchmark compares the list with what each machine was asked for.
Neither can see a changed condition on a listed read, a new one-shot query, or a row that reaches a
read through a second module. The benchmark's folders are not Git repositories, so what an app asks
only for a repository, such as the diff behind web's **Changes** row, is not measured.

## Mobile switch metrics

Use [`vp run mobile:metrics`](../../scripts/metrics/mobile) on one device model with matching native
fingerprints and `--ab-rounds 2` or more. Dev supports render counts but tooling distorts heap growth.
Use iOS `--build release --soak <n>` for leaks. Android requires an attached emulator and dev build.

Nitro shares UIKit's thread. Mount first-screen atoms before app load, read synchronously and
submit rows in a layout effect. Measure the first Core Animation commit after `CellForItem`.
The next-frame mark can lag.

In `apps/mobile`, looping Reanimated commits can starve React under keyboard avoidance.
Use [Animated with the native driver](../../apps/mobile/src/features/threads/thread-work-log.tsx).
