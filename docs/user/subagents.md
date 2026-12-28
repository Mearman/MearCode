# Subagents and delegation

MearCode supports running parallel agents—either spawned natively by a provider or delegated through MearCode's orchestration tools—so a parent thread can split up research, implementation, or reviews across models, worktrees, or machines.

## Two kinds of subagents

| Type                         | How it starts                                                                                                                                                        | Interactive?                                | Where approvals go                                       |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------- |
| **T3-delegated subagent**    | Agent calls `delegate_task` (supports choosing another provider/model, an isolated git worktree, or a [linked machine](./remote-access.md#link-another-environment)) | Yes—has its own composer                    | In the child thread (and surfaced via parent)            |
| **Provider-native subagent** | Spawned internally by Claude, Codex, Grok Build, GitHub Copilot, Antigravity, fx, or Pi                                                                              | Read-only—message the parent thread instead | Bubbles up to the parent thread with the subagent's name |

> Tip: Type `@` and part of a model name (such as `@opus` or `@opus:opencode`) in your prompt to tell the agent which model to delegate to without changing the current thread's model.

## Follow and manage subagents

- Expand the work duration and select a subagent to see its timeline. Use **Show more** to reveal the remaining agents in place and **Show less** to shorten the list. On mobile, tap the agent count beside the collapsed duration to open **Agents**.
- **Side panel vs. main view**: On web and desktop, subagents open as a tab in the right panel by default (`Cmd`/`Ctrl`-click or middle-click opens in the main view). Change the default in **Settings → Chat → Open subagents and side chats in**.
- **Stopping & archiving**: Pressing **Stop** on a parent thread also stops its delegated subagents. Wait for or cancel active delegated tasks before archiving the parent thread.
- **Failures**: If a delegated subagent's provider fails, its card says why, with the reset time if it hit a usage limit. The parent agent is told that this is a failure and not an answer. Text the subagent wrote before it is passed on, marked as such.
- **Deleting**: On web and desktop, open the subagent in the main view and choose **Delete** from its title menu. On mobile, touch and hold a finished subagent in **Agents** and choose **Delete**.
- **Permissions**: A delegated subagent can never exceed its parent thread's [permission mode](./permission-modes.md).
- **Working together**: A delegated subagent is told which other tasks its parent has running when it starts, and they can message each other. One on a linked machine is told only of the tasks on that machine, and of none if it works in its own worktree there. One whose task names a skill, or starts with a command, is not told of any. Antigravity can run a command from anywhere in the task, so a subagent on it, or on an [ACP registry](./providers-acp.md) agent, is not told of any if the task holds a word such as `/health`, `./gradlew` or `</Foo>`. Each message shows which subagent sent it. They cannot message one that runs with broader permissions than their own, and one on another machine needs a [link](./remote-access.md#link-another-environment) with enough access from there to message a task here.
- **PR watching**: Subagents cannot watch pull requests—the parent thread watches PRs instead.
- **Linked machines**: Delegating to a linked machine runs a regular thread on that host and wakes the parent when done; you can watch it live (read-only) without pairing directly ([Read a linked machine's threads](./remote-access.md#read-a-linked-machines-threads)).

## Questions from other threads

When a thread is waiting on a question that only you can answer, the agent of another thread, such as one that launched or delegated the work, can show you that question in its own thread. You see the original text and options above the composer, with a link to the thread that asked. This works for any thread the agent can reach, also on a linked machine.

- **Answer in either place.** Your answer goes straight to the thread that asked, and only the first one counts. The question leaves both threads once it is answered, dismissed or no longer needed.
- **Attachments**: To attach files to an answer, open the thread that asked.
- **Remove from this thread** hides the question where it was shown. It stays open in the thread that asked.
- **Machines you are not connected to**: You see which thread asked and can open it, but need to connect to that machine to answer. The same goes for a machine that is offline.
