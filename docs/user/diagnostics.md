# Maintenance, power, and diagnostics

Control how aggressively MearCode runs background checks, keep your computer awake while agents work, inspect server health, and analyze local trace files.

## Background activity and power

Configure under **Settings → Maintenance** (per environment):

- **Background activity**: Choose **Balanced**, **Performance**, or **Battery saver**—or expand **Advanced** to customize pausing on host lock / low-power / battery, **Git fetch interval**, and provider health check intervals.
- **Keep awake while agents work**: Prevents the host OS from sleeping while an agent turn or background agent is running, or while a pull request watch waits on running checks to resume its thread.
- **Continue threads after restarts**: Automatically resumes supported active threads after an update, crash, reboot, or lost provider connection ([details](./updating.md#continue-threads-after-restarts)).
- **Provider update checks**: Enables checking for newer provider CLIs and updated model catalogs.
- **Artifacts and logs / Delete now**: Manage disk cleanup ([Storage cleanup](./project-settings.md#storage-cleanup)) and database compaction ([Reclaim database space](./background-service.md#reclaim-database-space)).

## Diagnostics view

Open **Settings → Maintenance → Diagnostics** (select an environment) to inspect:

- Live server logs and recent failures
- Trace spans and CPU/memory resource history
- Running child processes (with controls to signal or stop them)
- **OpenTelemetry export** (OTLP HTTP endpoints; see [Export diagnostics](./telemetry.md#export-diagnostics-to-your-own-opentelemetry-receiver))

On mobile, startup crashes from the last 7 days are recorded under **Settings → Diagnostics** for bug reports.

## When a machine cannot read a folder

When MearCode cannot read a project folder, a disk or a saved secret, it says so with the path and what to do about it. For the machine you are on, look under **Settings → Sharing & access**. For another machine, look at its row in the environment list. The usual causes are a disconnected network drive and a macOS privacy permission that was never granted. The notice goes away by itself once the path can be read again. If one drive never answers, notices for other paths that work again stay until that drive answers or MearCode is restarted there.

What macOS has to allow depends on how MearCode was started there: the desktop app, the terminal app, SSH or the [background service](./background-service.md). The notice names the right one.

Only devices with permission to maintain that environment see the path. Other devices see that something is blocked.

### Permission check

To see everything that is missing in one list, run the check whenever you like:

- **Web and desktop:** **Settings → About → Permission check**. The [Welcome page](./welcome-page.md) runs it for a new installation and shows what is missing.
- **Mobile:** **Settings → About → Diagnostics → Permission check**.
- **Command line:** `mearcode permissions`, on the machine itself while MearCode is running there.

It looks into the project folders of every connected machine, and at what this device does not let the app use, such as the local network, the microphone or notifications. Each entry says how to fix it. Grant the permission and check again, and it is gone. The check never asks for any of this device's permissions, and one you were never asked for is not listed. Looking into the project folders is different: on a Mac it can make the system ask, on that machine, whether the program that started MearCode may read one. A browser page that is not served over HTTPS cannot read this device's permissions and says so. The desktop app cannot read whether the system allows its notifications, and says so if you turned them on. A machine that runs an older version, or T3 Code, shows what it already reported, and says that it cannot run the check. An agent that reads the environment gets the list as it stands and starts no check. <!-- product-name: keep -->

## Inspect local trace files (`mearcode trace`)

Summarize latency, rates, interrupts, and failures from the server's rotated trace files directly from the host terminal:

```sh
mearcode trace summary                    # Top 25 busiest spans
mearcode trace summary --since 30m        # Spans ended in the last 30 minutes
mearcode trace summary --since 2h --limit 50
```

Pass `--base-dir <path>` (or set `T3CODE_HOME`) for a non-default data directory.
