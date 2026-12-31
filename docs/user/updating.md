# Updating MearCode

On web or desktop hover over **Update** in the sidebar to preview affected apps, servers and providers. Check active threads before confirming. Choose **Later** to postpone desktop restart.

Use **Settings → Environments** for a single server or **Settings → Providers → Update** for one agent. Running chats keep their CLI until the session ends. On mobile use **Update all** in either section and the app store for the app itself.

## Update track

MearCode publishes Stable releases only, so leave **Settings → About → Update track** on Stable.

## Continue threads after restarts

**Settings → Maintenance → Continue threads after restarts** is enabled by default. After an update, crash, or reboot (once MearCode starts again), supported active threads automatically resume—and threads waiting on subagents or monitors are woken and notified that background work stopped.

- A turn whose provider exits or whose connection to it drops also resumes, without MearCode restarting. An error the running provider reports does not.
- A turn that was cut short and is not resumed says why in the thread. You can stop it while it waits to be resumed, and a turn you stopped stays stopped.
- Threads waiting for your approval/answer/secret—or archived, snoozed, or settled—are not auto-resumed.
- After 3 consecutive recoveries of an unfinished turn, the thread waits for your next message.

## Update a connected server manually

| Situation                           | Action                                                                                                                                                                              |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Background service / desktop server | Click **Update server** in **Settings → Environments** (desktop hosts relaunch automatically).                                                                                      |
| Installed `mearcode` CLI            | Run `mearcode update <version>` on the host (then `mearcode service restart` if you declined the restart prompt). Homebrew and Scoop installs use `brew upgrade` or `scoop update`. |
| Package manager (Nix, AUR)          | Update via your package manager.                                                                                                                                                    |

Each server checks npm/Homebrew/pnpm using its own local registry and proxy settings.

## Troubleshooting

For a version mismatch, update the side named in the notice. Reload the web app. Check that only one server owns the T3 home. If desktop reports incompatible migrations, use the last build that wrote the database or a compatible update.

### Update refused: old service launcher

If the error gives a `mearcode service restart` command, run it on the host including any `--base-dir`, wait for reconnect and retry the app update. Otherwise, for an unverified launcher or database timeout directing you to update manually, follow these steps.

**Manual updates make no automatic database backup.** Work from a terminal outside MearCode. Stopping the service closes integrated terminals.

1. Identify the home with `mearcode service status`. Check `T3CODE_HOME` in the systemd unit or macOS LaunchAgent, or `--base-dir` in Windows Task Scheduler. Substitute that path throughout.
2. Disconnect all desktop SSH environments for this home until recovery finishes. Stop the service without uninstalling it. Wait for both launcher and server to exit.
   - If you ran `__service-launcher` in the foreground, press `Ctrl-C` in its terminal.
   - Linux: `systemctl --user stop mearcode.service` then check `systemctl --user status mearcode.service` for inactive.
   - macOS: `launchctl bootout gui/$(id -u)/com.t3tools.t3code.service` then wait until `launchctl print gui/$(id -u)/com.t3tools.t3code.service` reports no service.
   - Windows: disable then end `t3code-<domain>-<user>` in Task Scheduler. Verify no `t3.exe` for this home remains.
3. Copy the database and any `-wal` and `-shm` files to a **new directory**. Verify all copies before proceeding. Before 0.1.0 use `state.sqlite`. For the default home on Linux or macOS:

   ```sh
   mkdir -m 700 ~/t3-backup && cp ~/.mearcode/userdata/statev2.sqlite* ~/t3-backup/
   ```

- **"has no download for this Mac yet"**: A release's macOS files can be added some hours after the rest. The Mac stays on its version; try again later.

  On Windows use PowerShell:

  ```powershell
  New-Item -ItemType Directory "$HOME\t3-backup" -ErrorAction Stop | Out-Null
  Copy-Item "$HOME\.mearcode\userdata\statev2.sqlite*" "$HOME\t3-backup\" -ErrorAction Stop
  ```

4. Run the host's update command, typically `mearcode update --yes --base-dir ~/.mearcode`. Use `"$HOME\.mearcode"` in PowerShell. Keep the correct home and add `--channel nightly` for Nightly. Follow database progress in `userdata/logs/boot-service.log`.
5. Check `mearcode service status --base-dir <home>`. If stopped, disabled or missing, run `mearcode service install --base-dir <home>` with the updated CLI. Reconnect SSH once running.

## Recover V1 threads

First launch copies `state.sqlite` to `statev2.sqlite`. Later changes don't sync. Messages carry over, live sessions and checkpoints don't. Repeat key constraints on the next turn.

MearCode does not have a whole-thread export command. Before a major server update, stop the server and back up your `userdata` directory (`~/.mearcode/userdata` by default, or `<base-dir>/userdata`).

If a migrated transcript is missing, inspect your backup read-only without pointing a server at it:

```sh
sqlite3 -readonly /path/to/recovery-copy/state.sqlite
```

```sql
-- List legacy threads
.headers on
.mode tabs
SELECT thread_id, title, updated_at
FROM projection_threads
ORDER BY updated_at DESC;

-- Print one transcript
SELECT role, text, created_at
FROM projection_thread_messages
WHERE thread_id = '<thread-id>'
  AND role IN ('user', 'assistant')
ORDER BY created_at, message_id;
```
