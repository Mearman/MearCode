# Import from T3 Code <!-- product-name: keep -->

MearCode keeps its data apart from T3 Code's, so it starts empty. `mearcode import` copies T3 Code's threads, projects, and settings into MearCode so that you can read them here. T3 Code keeps its own copy, is never changed, and can stay open while you import. <!-- product-name: keep -->

## Import your threads

MearCode's own data folder must be empty and in no use, so import before you start MearCode for the first time:

```sh
mearcode import
```

This reads `~/.t3`. Use `--from <folder>` if T3 Code's data is elsewhere, and `--base-dir <folder>` to import into another folder than `~/.mearcode`. <!-- product-name: keep -->

If you have already used MearCode, quit it (and stop its [background service](./background-service.md)), then either move `~/.mearcode/userdata` away first or import into another folder with `--base-dir`. An import never merges with or replaces what is there.

The command ends with a list of what it copied and what it left out.

## Reading and continuing imported threads

Imported threads are read-only. You can read, search, rename, settle, and archive them, but not send to them or rewind them, because T3 Code still owns the agent session and the checkpoints behind each one. <!-- product-name: keep -->

To continue one, choose **Fork from this response** under a reply. The fork starts a new agent session with the [conversation as context](./portable-handoffs.md). A thread without a completed turn has nothing to fork; open a [side chat](./thread-sidebar.md) on it instead.

A fork works in the project's folder, which both products share. Diffs of old turns stay readable while T3 Code keeps their checkpoints. <!-- product-name: keep -->

## Agents' own sessions

A folder you imported into cannot list, import, or delete sessions from the agents' own histories. That covers **Import recent agent threads** and the session list of an ACP agent, including for sessions you started in a terminal. T3 Code keeps starting sessions after the import, and MearCode cannot tell which of them are its own. New threads and forks work as usual. <!-- product-name: keep -->

## What is copied

- **Copied**: projects, threads with their messages and activity, attachments, themes, keybindings, settings, and the API keys and tokens you entered for providers, MCP servers, and source control.
- **Stopped**: turns that were running, queued messages, questions waiting for an answer, and pull request watches. They carry on in T3 Code only. <!-- product-name: keep -->
- **Not copied**: scheduled tasks, webhooks, workflow runs, guest links, paired devices, linked environments, T3 Connect, provider and MCP sign-ins that MearCode manages, worktrees, and logs. Set these up again if you want them here.
- **Turned off**: automatic settling, cleanup, pulling, resuming, provider updates, workflows, and guest links. Turn on the ones you want in **Settings**.

An invalid entry in the settings is copied but not used until you correct it in `settings.json`. The command names each one.

A project whose folder is inside T3 Code's data folder keeps its threads, but its folder is not copied. The command names each one. <!-- product-name: keep -->

## If the import is refused

- **The folder already holds data, or a server is using it**: see [Import your threads](#import-your-threads).
- **Older threads are not converted, or the database cannot be read**: update T3 Code, start it once, and try again. <!-- product-name: keep -->
- **The database is from a newer version**: update MearCode, then try again.
