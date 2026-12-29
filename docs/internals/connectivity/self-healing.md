# Self-healing of stored records

One record that will not decode must not cost a person a thread, a list or the server. MearCode finds such a record when it is read, repairs it where the right value follows from other stored facts, and otherwise sets it aside. A thread's or project's own row is left alone and read in part. It keeps the original of whatever it changes and says what it did.

This covers records: rows and events in the server's database, and the lists that a client or the server saves. A hung server, pairing, and damage to the database file itself are not covered.

## What happens today

Read from source, not reproduced here:

- **One bad row fails the whole read.** `decodeRows` in `ProjectionStore.ts` stops at the first row it cannot decode, and every reader of a thread uses it. The thread list and the project list decode the same way, so one bad thread or project row can fail the list for all of them.
- **It can stop the server starting.** Start-up recovery reads each thread with unfinished work, and one failed read fails the pass. `pingdotgg/t3code#65251`, open upstream, reproduces this and skips the thread. It leaves the row as it is.
- **It uses up the message, upstream.** When planning a command fails on such a read, `dispatchCommandWithReceipt` stores a rejected receipt there, so sending the same message again is answered "previously rejected". MearCode (#165) stores none for a fault on the server.
- **One bad event breaks catching up.** Replay skips unknown event types, but fails on a known type whose payload will not decode.
- **The scan for unreadable threads exists, and only a home import uses it.** `getUnreadableThreadIds` reads all 16 thread tables and repairs nothing.

Upstream T3 Code has all of these.

### The known case

An earlier build of this fork gave recovered history negative positions and widened the contract to read them. MearCode's `main` has neither change: `ordinal` is `NonNegativeInt`, as in T3 Code, so those positions cannot be read. A thread with 12 or more turns of a person fails to open. A shorter one usually opens and takes messages, but its recovered history is hidden without an error, because the first window reads only from position 0 up. Upstream declined to widen the field (`pingdotgg/t3code#61235`, closed), so the rows have to change, not the contract.

**Nothing on `main` creates a negative position,** so no change is needed to stop a writer. `TurnItemPositionStore.ts` hands out numbers from 0 upwards. It does return the number an item already has, so a negative one in the positions table lives on through later updates and has to be healed there too. A home import copies rows as they are and can bring old ones in.

In the thread contract file (`orchestrationV2.ts`), comparing the fork's published branches and tags with `main`, the signed position is the only change found that widened a stored field. The others add optional fields, which `main` ignores.

## Design

Two kinds of row are treated differently. A **thread or project row** says what exists, who owns it and what it may do, so it is never moved or rebuilt: MearCode reads what it can of it. **Every other row** can be repaired or set aside.

### Detect

- **A failed read is the trigger.** Opening a thread, sending to it, listing threads and start-up recovery all report the same decode failure to one healer. A bad event is not healed but passed by (SR3). There is no scan at start-up and no version marker. An old database, a home import and a restored backup are all healed the same way, on the first read.
- **What counts is a value the contract refuses, or JSON that will not parse.** Many queries parse the JSON inside SQL, so broken JSON often arrives as SQLite's `malformed JSON` error and names no record. That one error counts as a decode failure. The healer then checks the tables that the query reads to find the record. Every other database error (busy, disk full, I/O, a corrupt file) changes nothing and is reported as it is today.
- **A negative position counts as a failed read too,** since a read can pass over it without an error. Opening or sending to a thread looks up the lowest position of each thread that it shows, one lookup each on the existing index.
- **What is healed is all that the thread shows:** the thread itself, the thread a run fork starts from, and that one's source in turn. A deleted source is included while a live fork still shows it. Every record of each is checked in one pass.
- **The healer runs outside the failed read and holds nothing from it.** A command that fails this way gives up its locks and stores no receipt. The healer then takes one thread at a time, sources first, each under its own lock and in its own write transaction. After that the read or command runs again from the start. It goes round again only while the error names a thread that was not healed yet, since one list can hold several. A failed heal changes nothing and can be tried again.

### Repair

A repair is a small named rule that uses only other stored facts. Three rules have a known need:

1. **Rebuild a finished turn item, message, plan or run from its newest event.** Allowed only when that event holds the whole record, decodes, and says the record was finished. An older event is never used, since that would undo later changes. Events are pruned after about a day, so this helps with recent rows only.
2. **Rebuild a run from its `running` event,** which pruning keeps. Fields of the bad row that decode are kept, then the table's own columns are used (status, times), and only the rest comes from the event. A run that was not finished ends as interrupted. This keeps the conversation of that run visible.
3. **Renumber negative positions** (SR2).

Rules 1 and 2 are not used for a thread that a home import copied. The import closes open work and removes links to the original in the rows only, so an event can still hold what it removed. Bad rows there are set aside.

A rule never makes up message text, an identity, a time or a result. Tests check that each result decodes with the stock contract (#161). The server does not contain a stock decoder.

### Set aside

If no rule applies, the row moves out of its table, so that every reader, and a stock build using the same database, can open the thread:

| Record                                                                     | When it is set aside                                                                                                                                         |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Turn item, message, plan, node, subagent, provider turn, handoff, transfer | Only that record is missing, and the note says how many. A delegated task or a merge that was still open ends                                                |
| Checkpoint, checkpoint scope                                               | Going back to that point is not offered. No other checkpoint takes its place, and its Git ref is kept                                                        |
| Run that rules 1 and 2 cannot rebuild; run attempt                         | A run and all that belongs to it move as one unit. The note says how many messages are hidden, also in a fork that starts from that run                      |
| Runtime request (an approval or a question)                                | It never counts as answered or granted                                                                                                                       |
| Provider session, provider thread                                          | Nothing is resumed by guess. The next message starts a new provider conversation from the stored history. Every thread that shared the session gets the note |

**A heal that touches unfinished work stops it.** This holds for rules 1 and 2 as well as for setting aside. The provider session is stopped first, the run ends as interrupted, and queued messages are held, as after a Stop. The session is closed before the healer takes the thread's lock, since closing it waits for the event it is storing, which can wait for that lock. A session that something else is already closing counts as at work until its process has ended. From the commit to the last stop of an abandoned task, the heal cannot be interrupted, because it can cancel the very effect that runs it.

**A heal offers the thread's undelivered task results again.** The read that failed can have come between storing such a wake and offering it, and the work that held one back can have gone with its conversation. The wake goes to the conversation that the thread has by then.

A number that a set-aside record used (position, run, provider turn, checkpoint) is never given out again. Today the next run number is taken only from the runs that can be read.

### Thread and project rows

The row stays as it is in its table. MearCode reads each field by itself, takes a field that will not decode from its column where there is one (title, project, permission mode, times, archived, deleted), and treats the rest as unreadable, which is not the same as absent. Lists read the columns alone, so a column that will not decode takes its value from the row the other way round, and one row never fails a list. The healer saves nothing in a row that still parses, so a build that can read the whole row loses nothing, and a stock build behaves as it does today. A later write to the thread keeps both the stored value and the column of each field that is still unreadable, since what it carries for them is only a stand-in.

- **A field that only affects display** (a tag, the pinned order, a linked issue) is left out until it is set again. The code names these fields. Any field that it does not name counts as deciding, and a test fails for a contract field without a class.
- **Where the thread came from** is set when it is made, so such a field that will not decode is taken from `thread.created`, which pruning keeps: the parent, the fork's source, `linkOrigin`, `delegatedFrom`, `workflowRun` and `launchedFrom`. `linkOrigin` limits a thread that a link below full access started, and its absence means no limit. The only later change to it lifts that limit, so the first value can only be stricter. If the event cannot be read either, the thread counts as limited: it can be read, but not sent to, forked or set by hand.
- **A field that decides where, as what or within what limits a turn runs** is never guessed: folder, branch, project, provider, model, permission mode and tool switches. The thread opens to read. Sending, and every other action that uses such a field, is refused with its name: with an unreadable folder, no terminal, file, Git, pull request or move action runs from the thread. A person who may change them sets them on the thread, and it takes messages again: every client shows a notice with one press for each named field, and moving the thread to a project sets its folder and branch as well. A client sends a permission or interaction mode that is named unreadable even when the choice equals the stand-in, because only the command counts as a choice. Setting one of these fields holds what is queued as after a Stop, so that a first choice on the way to a narrower one starts nothing. What is queued cannot start before the field is set, so it does not count as unfinished work for the command that sets it, the move to a project included.
- **A move in progress or the mark of an imported copy** cannot be set by hand. If one of these will not decode, the thread stays to read. A person who may start threads here can carry on in a fork of it. A guest share that will not decode shares nothing.
- **Broken JSON**, or a row without its own id, leaves only the columns and the thread's events: `thread.created`, the newest event that names a move, and the newest event that holds the whole thread. That last one is used only while no event after it was pruned, since a pruned event can have changed the thread again, and never for a field that it names unreadable itself. No build can read such a row, and every query over the threads would have to work round it, so the healer replaces it with what those hold and keeps the original. Work under way in it is stopped. A deciding field that none of these tells then has to be set. Tool switches count as such only if something left of the thread names them, because most threads never had any. The note says to do so only if the thread was not being moved, and setting them counts as confirming that. In an imported home it stays to read.
- **A project** works in the same way: a bad setting or script is left out and named. If its choice between a worktree and the project folder will not decode, a new thread there must say which. The project stays in the list. Its row keeps each stored value that cannot be read until a person sets that one, and a scan of the project's folder does not replace a list of folders that cannot be read.

**What clients see.** A required field carries a fixed stand-in that stock contracts decode: the narrowest permission mode, the default interaction mode, and a provider, model, project or folder that does not exist. An unreadable worktree folder is also sent as the folder that does not exist, never as empty, because empty means the project's own folder. The same goes for any other field whose empty value has a meaning. Every other field that may be empty is empty. One new optional field on the thread, its shell and the project shell names the unreadable fields, so that a MearCode client can ask for them. A stock client gets the refusal, which names them in plain words, since it is shown as it is. The refusal also has a reason of its own, so that a MearCode client can say it in the person's language and take the message away once the settings are set. Only the command that sets a field counts as setting it, even to the value of its stand-in. A message that repeats the stand-ins does not. A provider or model that does not exist is refused, and so is the stand-in as a folder: a thread is neither made, launched nor moved there. Clients never copy, open or reuse that path, and show it only through `shownFolder`, which gives it a name in the person's language. The lint rule `t3code/no-raw-folder-path` finds the direct case: `.workspaceRoot` or `.worktreePath` read where a text, a label or a message is made. It does not see a folder that arrives under another name, as a prop or a variable, nor one passed through a function first, apart from the few that take a file name from a path, nor one inside an error text. An error text that can hold the folder of a thread or project goes through `errorDisplayMessage`, `thrownErrorMessage` or, for pull requests and issues on the web, `readableFailure`, which name the folder too. Nothing checks that, and texts from elsewhere, such as voice input or a sign-in, are shown as they are. The stored error of a turn or of a move is wrapped where it is shown and where it is copied. The server names the folder itself when it refuses to move a thread, since the agent that asked reads that text.

Only a person's own change, archiving or deleting writes such a row while a deciding field cannot be read. The first write of any kind keeps a copy of the original, and each value that still cannot be read is stored as it was, never as its stand-in. Clean-up of deleted threads, old steps, Git refs and worktrees holds back while the source or the folder of any live thread, or the source of a deleted one that a fork still shows, cannot be read. It could be any thread or folder, so all of them wait. For the same reason the folder of a project that cannot be read holds clean-up back, and either kind refuses a forced removal of a worktree and a rewind that restores files, naming the thread or project to repair. Two such projects on one machine stay apart in the project lists, since each is keyed by its id then. A project takes a new folder through the same offer as one whose folder is gone, since the stand-in counts as missing. A project row whose id cannot be read is nothing that a client could name, so no list holds it: the server report counts it, and a readable folder of it still refuses the removal of a worktree around it. No editor is started on the stand-in or anything below it. `getThreadWorktreePaths` gives such a thread with no path, so that every caller has to decide what it means there. A partial index of such rows keeps the question cheap.

A restore of files asks the same of every live thread, since another one may work in the folder. While one names a folder that cannot be read, the restore is refused with the title of that thread, and a rewind that leaves the files alone still works. A new read over all threads must not fail for one bad row: a test names each such read of the projection store and does not compile without a new one.

### Back up

The original goes into a fork table (#155) in the same transaction as the change: the whole row with its table and key, the reason, the build, and for SR2 the old number of every projection row, position and event that changes. If the copy cannot be written, nothing changes. A thread row that already has a copy gets another one when it holds an unreadable value that no copy has.

- The copy holds conversation text, so it is removed when its thread is purged, and never appears in a log or a diagnostic report. A home import does not carry these copies. The home it was copied from still has them.
- **An original may be good.** A newer build may have written it, or a faulty release may refuse valid rows. When a different build opens the thread and can decode an original, it puts it back. This applies to set-aside and to repaired rows, and only if nothing else has changed the row or taken its key since.
- **Only finished records come back.** An original that is running, queued, pending or open stays a copy to read, and so do provider sessions, provider threads and anything that SR2 renumbered. A run comes back with its finished records, or not at all. So putting back starts and resumes nothing. A turn that was set aside does not come back once the thread is rewound past it, by a person or by the agent, since only the turns still in the thread are marked as rolled back.
- **The agent still remembers a turn that was set aside.** So a rewind or a fork to a point before it also counts the turns set aside, from what their originals still tell, when it finds where to cut the agent's conversation. If the place of one of them cannot be read, the agent's adapter is told that the turn is there but not where, and it alone decides, since most can cut by the turn that is kept. One that cannot must refuse, or the agent would keep the turn. A refused rewind changes no file, and a refused fork starts from the stored history.
- **The user can still go back to a turn that was set aside,** as long as its run is there. The thread no longer holds the turn, so the heal names it on its attempt. That tells a client that the agent has such a turn, and in which conversation, before it offers the rewind. An attempt that names no turn never had one.
- Each build tries an original once. A build is named by its version and the source it was made from, so another build of the same version tries again. The try counts only after it is saved.

### Report

- **In the thread:** one note per heal, with what was repaired, what was set aside and what that means for the next message. It stays after its turn is rewound away, so it is worded as what happened when the thread was read. It belongs to no run, so it asks for a place in the newest run. Otherwise it would land before the first run, where clients drop it. A live fork that shows a changed source gets a note too.
- **On the server:** an optional field of the server configuration, which older clients never read. It is not in the list of configuration issues, because a reload of the keybindings replaces that list. It gives counts and record kinds, and never says which thread, a path or the content. A row that is read in part is not counted there, because the thread or project itself names its unreadable fields to every client that may read it.
- **In the log:** once per heal, without content.

Clients with a saved copy must see the result. The note is an ordinary event, so it moves the thread's sequence on. The note is stored in the same transaction as the change, for the thread and for each live fork that shows it, so its position needs no record of its own. A client whose missing events hold a note gets a fresh snapshot instead of them. That is already the answer for a position older than the pruned history. A client that is connected at the time gets that snapshot in its open stream of the thread or the fork, right after the change. Stock clients already replace the thread when one arrives. Putting an original back does all of this too, with a note and a position of its own.

A thread or project row that is read in part stores no event, so its saved copies go stale in another way: a build that reads a stored value differently, in either direction, would replay nothing to a client that missed no event. The `eventLogId` that a client keeps with its position therefore also names the build that read the rows, and a client that resumes at another build gets a snapshot, for the thread list and for each thread it opens. A row that something other than MearCode changes under the same build is not noticed until the next event of its thread.

### Security boundary

- A read-only viewer or a guest can cause a heal, but cannot steer it. The result follows from stored data alone, never from the request.
- Healing and putting back never allow more than before. What limits a thread is never replaced by a wider value, and an unreadable limit never counts as no limit.
- They start no work: no run, queued message, scheduled task or webhook post.
- Login sessions, links, grants, keys and policy are never repaired or set aside. One that will not decode gives no access. SR4 covers listing them.

### Limits

- A thread that nobody opens stays as it is. A stock build on the same database still cannot read it until MearCode has opened it once.
- A thread or project row that will not decode still fails in a stock build, as it does today, until a person has set the unreadable fields in MearCode.
- Once a person has set such a field, the value that could not be read is only in the copy. A newer build does not put it back.
- An unreadable source or folder that nobody can recover or set keeps clean-up waiting until its thread is deleted.
- A turn that runs while its thread's row stops decoding goes on until it ends or is stopped. The next one is refused.
- A record of unfinished work does not come back. After a faulty release, a person sends the message again.
- In a copied thread, bad rows are set aside even when an event could have rebuilt them.
- A value that is wrong but decodes is not found.
- A row set aside is hidden from a stock build that might have read it, until a MearCode build puts it back.
- Text whose only copy will not parse cannot be recovered. The original is kept for a person to read.

## Changes

New nodes are SR1 to SR4 here. The connectivity plan already uses R for other nodes.

### SR1: A record that will not decode no longer closes its thread

- **Existing issues:** #155 gives the fork its own tables. #165 stops a rejected receipt being stored for a server fault. #161 decodes MearCode's values with stock contracts. `pingdotgg/t3code#65251` skips such a thread at start-up. None of them repairs a record, sets one aside or tells the person.
- **Do:**
  - Add the healer with rules 1 and 2, setting aside, the table of originals with putting back, the notes and the server entry.
  - Call it from thread reads, the thread list, command planning (before any receipt is written) and start-up recovery. Use the scan behind `getUnreadableThreadIds` to find the records.
  - Read thread and project rows field by field, each in one shared place, as a type of its own that names the unreadable fields. Refuse every action that uses one of them. Give the fields their classes, and send the stand-ins and the optional field. Guard the queries that take values from a thread row's JSON, as some already do with `json_valid`, and make clean-up hold back.
  - Take each new number from the set-aside records too. Purge the originals with their thread.
  - State the result for each table in one list, taken from the same table list as the scan. Add healing to "What is always on" in the compatibility document.
- **Accepted when:**
  - With one bad row in any of the 15 other thread tables, the thread opens and takes a message under the first command id that was sent.
  - With a bad thread row, the thread opens. It takes a message at once if only display fields are bad, and otherwise after a person has set the named fields. Nothing runs in another folder, or with another permission mode or tool switches, without that person's choice.
  - From a thread whose folder will not decode, a terminal, a commit, a push, a pull, a branch switch and a file save do nothing in the project's own folder, also from a stock client.
  - A thread that a limited link started, and whose `linkOrigin` will not decode, runs no project script and changes no work outside its link. If its `thread.created` will not decode either, it can only be read.
  - With a bad row in one thread or project, the lists show them all, and the server starts.
  - All of this holds for a refused value and for broken JSON. Any other database error changes nothing, and the next read can heal.
  - A live fork opens when both it and its deleted source hold bad rows. A command to a side chat does not lock up with a delete of its parent.
  - While a live fork's row is broken, clean-up keeps its deleted source's messages and refs.
  - No heal, and no putting back, ends with a wider permission mode, a granted request, a resumed run or a sent queued message, also after the next start. A run that was working when its row was healed has stopped.
  - In an imported home, a healed copy is still a copy and has no worktree, guest share or link to the original's agent session.
  - A finished row that this build refuses, and that a different build can read, comes back unless something changed it since. An unfinished one does not.
  - A second read and a restart change nothing and add no second note. The original can be read back byte for byte. A failed copy leaves the row unchanged.
  - A client whose saved copy is exactly at the newest event before the heal shows the healed thread, and so does a client of a live fork. Two clients that stay connected, one on the thread and one on a fork, show it at once, and still do after they disconnect and resume. The same holds when an original is put back. The note shows at the end of the thread.
  - After the newest run is set aside, the next run gets a higher number and its items share no position with the old ones.
  - A message that was sent while the heal ran is delivered once.
  - Stock contracts decode every repaired row, the note, the server configuration, and a partly read thread, its shell and a project shell, with each required field unreadable in turn. Purging the thread removes its originals.
- **Fails without it:** A test generated from the table list damages one row in each table, once with a refused value and once with broken JSON, then lists, opens, sends and restarts. On `main` the open fails. A table without a stated result fails the test. Further cases: a working run, a run fork with a deleted source, and an imported copy.
- **Blocked by:** #155, #161.
- **Upstream has the fault:** Yes. The start-up part is reproduced in `pingdotgg/t3code#65251`; the rest is read from source.

### SR2: Negative positions are renumbered in order

- **Existing issues:** #68 describes the fault. Its text still expects the upstream change that was declined, and it has no acceptance criteria. This node closes it.
- **Do:** Add the rule to the healer. It also runs in a copied thread, since it changes only numbers. It applies to a thread with a negative position on an item that belongs to no run.
  - Take each item's current position from the positions table, else from the projection, else from its newest event. Collect every one below 1,000,000, the range before the first run. Sort by position, then by item id, and number them from 1. Positive ones in that range move too, so the order stays. Later items keep their numbers, including items of no run that were placed in a run's range.
  - In one transaction, write the new numbers to the positions table, to the projection's column and payload, and to every stored event of each moved item. An item that now sits in a run's range keeps its number, and a negative one in its older events is replaced with it. The positions table allows a number once per thread, so move the rows clear of the range first.
  - Remove the thread's mark for expired tool output, which is a position. It is worked out again. The one other stored reference to positions that was found, `omittedRuns` in a handoff, counts inside a run and does not change.
  - A negative position on an item of a run is not this case, and is set aside by SR1. If the range is too small, the negative items are set aside.
- **Accepted when:**
  - A thread written by the earlier build opens with its history in the old order and takes a message, with fewer than 12 turns and with more.
  - No negative position is left in the projection, the positions table or the events, and the history counts match the rows.
  - Rebuilding the projection from the events gives the same positions.
  - Later items of no run go after the renumbered ones, and later updates of a renumbered item keep its number.
  - A second pass changes nothing. A pass that is cut off leaves the thread as it was.
  - The same holds when the rows arrive by home import.
- **Fails without it:** Seed two threads with negative and positive items before the first run, one with fewer than 12 turns of a person and one with more. Open each, send, then rebuild with the `ProjectionReplay` test kit and compare positions. On `main` the longer one fails to open and the shorter one hides the recovered history. Leaving out the events makes only the rebuild fail.
- **Blocked by:** SR1.
- **Upstream has the fault:** No. It never writes such rows. It can read the thread after this repair.

### SR3: An event that will not decode no longer breaks catching up

- **Existing issues:** None. #165 and `pingdotgg/t3code#65251` do not touch replay.
- **Do:** When replay meets a known event type whose payload will not decode, leave the event as it is. Answer that thread's clients with a fresh snapshot, as SR1 does after a heal, since the projection already covers it. The thread and project list replays the same events, so a list that resumes across a bad one takes the snapshot path it already has. Keep the event's place in the sequence, and do not remove an event whose prompt a later one borrows. Internal consumers go past it and log it once.
- **Accepted when:**
  - A client that resumes from before the bad event reaches the current state, and clients of other threads receive no thread snapshot for it.
  - A list that resumes across a bad thread event, such as a deletion, or a bad project event shows the current threads and projects.
  - Sequence numbers, the newest position of each stream and borrowed prompts are unchanged.
  - A consumer inside the server goes past the event once and does not act on it.
- **Fails without it:** Damage one event in the middle of the retained history and resume two clients, on two threads, and a list from before it. Repeat the list with a bad project event. On `main` the stream fails.
- **Blocked by:** SR1.
- **Upstream has the fault:** Yes, read from source.

### SR4: Other saved lists keep a bad entry and show the rest

- **Existing issues:** #98 covers provider instances in the settings file. `main` already skips a bad entry there, keeps it and writes it back, so #98 looks fixed and needs only a check before closing. #184 reports blocked paths, not bad records. Upstream, `pingdotgg/t3code#34076` and `pingdotgg/t3code#4750` cover the desktop's saved connections.
- **Do:** Use the pattern that the settings file and the desktop's connection list already follow: keep the original, go on with the rest, and say so.
  - **Mobile's saved connections:** today a list that will not decode is deleted, with only a log line. Keep it under a dated key in the same secure storage, and show a notice. Take over the entries that decode by themselves.
  - **Login sessions:** list the others, and show the bad one as unreadable with only the option to revoke it. It gives no access.
  - **Scheduled tasks:** a task that will not decode is skipped today with only a log line. Show it in the list as unable to run.
  - **Home Screen widgets:** one bad entry fails the list. Show the others.
  - Not checked yet for the same fault, and part of this node: workflows, peer links, pairing links, feedback, issue tracker bindings, provider credentials, task folders and thread title links. Credentials, links and pairing links follow the rule for login sessions.
- **Accepted when:**
  - In each list, one bad entry leaves the others usable, is reported once and can still be read back.
  - Saving another entry does not remove the bad one.
  - No bad entry gives access or starts a task.
- **Fails without it:** One test per store with a good and a bad entry, from a list of stores that a new store must join. On `main` the mobile case finds the saved list deleted.
- **Blocked by:** Nothing for mobile. SR1 for reporting the server's lists.
- **Upstream has the fault:** Yes, read from source.
