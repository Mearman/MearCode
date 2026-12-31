# Subagents and delegation

For parallel edits, ask the agent to delegate each task in a separate Git worktree. **Uncommitted edits stay behind.** Without isolation, agents can edit the same files.

- **Same machine**. The worktree starts at the parent thread's commit. Commit any required edits first.
- **[Linked machine](./remote-access.md#link-another-environment)**. The worktree uses the target project's remote default branch when available. If it needs changes from your feature branch, give the agent a patch or a commit it can fetch.

Use `@` to suggest another model. A delegated agent can't exceed the parent's [permissions](./permission-modes.md).

Expand the work duration or tap the mobile agent count. Open a delegated thread to send instructions or approve work. Provider-native agents are read-only here. Message their parent instead.

Stopping the parent also stops delegated work. Finish or cancel it before archiving. Ask the parent to [watch PRs](./source-control.md#linked-pull-requests-and-watching).

- **Failures**: If a delegated subagent's provider fails, its card says why, with the reset time if it hit a usage limit. The parent agent is told that this is a failure and not an answer. Text the subagent wrote before it is passed on, marked as such.
- **Working together**: A delegated subagent is told which other tasks its parent has running when it starts, and they can message each other. One on a linked machine is told only of the tasks on that machine, and of none if it works in its own worktree there. One whose task names a skill, or starts with a command, is not told of any. Antigravity can run a command from anywhere in the task, so a subagent on it, or on an [ACP registry](./providers-acp.md) agent, is not told of any if the task holds a word such as `/health`, `./gradlew` or `</Foo>`. Each message shows which subagent sent it. They cannot message one that runs with broader permissions than their own, and one on another machine needs a [link](./remote-access.md#link-another-environment) with enough access from there to message a task here.

## Questions from other threads

When a thread is waiting on a question that only you can answer, the agent of another thread, such as one that launched or delegated the work, can show you that question in its own thread. You see the original text and options above the composer, with a link to the thread that asked. This works for any thread the agent can reach, also on a linked machine.

- **Answer in either place.** Your answer goes straight to the thread that asked, and only the first one counts. The question leaves both threads once it is answered, dismissed or no longer needed.
- **Attachments**: To attach files to an answer, open the thread that asked.
- **Remove from this thread** hides the question where it was shown. It stays open in the thread that asked.
- **Machines you are not connected to**: You see which thread asked and can open it, but need to connect to that machine to answer. The same goes for a machine that is offline.
