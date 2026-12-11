# Explicit quit and replacement

Explicit Quit (recovery button, window close, native app Quit, and Cmd+Q) shares one coordinator with a 35 second overall deadline. It first stops new renderer mutations, waits for already accepted requests and attempts the existing view-draft saver for up to five seconds. The remaining deadline is used for owned service cleanup. Missing acknowledgements, failed view writes, or failed/stalled cleanup cannot prevent app exit. Repeated Quit requests share one cleanup operation.

Recovery navigation removes the replaced scientific page from the draft-listener set. A crashed or replaced renderer never writes an empty/default draft; its last valid draft remains intact and latest-view persistence is reported as unconfirmed. Already committed database changes and failed backup coverage are reported separately. Draft storage, autosave timing, recovery snapshots and scientific operation identities are reused; quit does not apply drafts or repeat scientific mutations.

The authenticated backend quit path pauses admission and inbox producers before waiting for accepted requests/jobs. It retains that pause on failure. Update installation, restoration, and ordinary project close continue to require positive drain, clean database, and actual process-exit receipts. Explicit app exit does not manufacture those receipts and does not terminate uncertain writers.

The existing desktop ownership registry records an explicit quit attempt before cleanup. A failed receipt write does not prevent a later safe ownership check: the new main must own the same profile's single-instance lock and verify the exact process, entry point, and user-state arguments before cleanup. If cleanup remains incomplete, the registry is retained. On relaunch the packaged supervisor can retry cleanup without the old renderer: it verifies the same-user process, exact executable, unique session and port arguments, creation time when recorded, and that process's current loopback listener. Only then does it read the single private desktop capability into memory and verify fresh health identity before requesting safe quit/stop. A verified older backend that returns 404 for the new quit control uses its existing strict drain/stop path; busy or failed cleanup never triggers that fallback. Capabilities and process environments are never persisted or logged. A denied ownership check or an unclean crashed-child database receipt remains an explicit retry/recovery state; it does not admit conflicting writes.

Regression tests cover healthy exit, final accepted writes, failed drafts, committed writes with failed backup coverage, active jobs, missing acknowledgements, crashed/replaced renderers, failed/stalled cleanup, repeated Quit, strict restoration, and exact-owned restart cleanup. An isolated local Python listener verifies the runtime ownership inspection on macOS; this is not a live research-project shutdown test. The original trigger that sent the reported installed app into recovery remains unestablished.

Signed desktop releases still download verified updates quietly. Both signed and unsigned desktops require **Restart to update** for installation; ordinary Quit is bounded exit and retains the current app. Source-installation next-launch staging is unchanged.

Project-directory enumeration is isolated in a fixed read-only helper. Explicit
Quit cancels only those owned helpers before draining the parent requests. This
addresses an OS-blocked project-list read without treating all GETs as harmless or
loosening writer/database shutdown. See the existing
[project inventory contract](../../python/disco/projects/CONTRACT.md#bounded-project-inventory).


The root supervisor requires a positive stop response and the exact spawned
process's normal zero exit before reporting services closed. Sending stop alone,
a negative/missing stop acknowledgement, a nonzero exit or a signal exit cannot
release the session profile or authorize replacement. Interrupted ownership
records remain available for recovery, including on a repeated close attempt.
Once that child exits, its former loopback port is no longer authorized for
control requests. Startup also rejects a health response arriving after its
spawn exits. These are evidence checks, not extra waits: the existing deadlines,
polling intervals and ordinary close path are unchanged.

When its service-cleanup phase begins, explicit Quit cancels pending root
startup synchronously. Startup checks this intent both on entry and immediately before spawning, with no intervening
await. A Quit completed during asynchronous manifest/recovery/directory work
cannot be followed by a new backend spawn. This adds no wait and does not cancel
or terminate a process that has already started.

## Quit during startup

Once Quit or recovery takes control of the window, a pending startup operation
can finish its cleanup. Its completion or error must preserve the current status
and recovery reason. The composition tests in
`desktop/tests/main-startup-restoration.test.cjs` replay Quit while chooser
authorization or document loading is outstanding.

On Apple silicon macOS with a packaged unsigned-testing app under
`desktop/dist/mac-arm64`, run `node desktop/e2e/startup-quit.e2e.cjs`.
The driver opens a copy through LaunchServices under a private home, requests
ordinary OS Quit while a project is reopening, and checks the next session
against the synthetic recording. It writes the observed phase, elapsed times
and outcome to `docs/dev/desktop-ui-e2e/startup-quit-receipt.json`.
The installed-channel PR workflow runs this scenario on lifecycle changes.
Candidate smoke runs it on the verified testing archive.

The synthetic seed runs the existing hash-pinned parser preflight before native
startup. Its proof appears in the install-stage receipt; missing, redirected or
different parser bytes and parser warnings fail before the app opens.

On import failure, the driver snapshots the matched API job plus that UUID's
owned `logs/app-jobs/<uuid>.json`, progress sidecar and worker-log tail before
ordinary Quit. A failed progress sidecar can also identify one worker UUID under
`logs/imports/`: the collector requires its exact job/traceback paths, a matching
API/worker source, and consistent error, stage and commit facts before capturing
that worker's traceback tail. This covers the ordinary worker catch/write/SystemExit
path, whose standard log contains only a one-line failure. Referenced absolute
paths and raw source identities are never copied into the receipt.
Only canonical regular files with one hard link, owned by the current user and
inside the synthetic project, are read. A stdlib-only helper uses descriptor-relative
`os.open(..., dir_fd=...)` with `O_NOFOLLOW` for every directory and leaf on
Darwin/Linux. Replacing an ancestor cannot redirect the read outside the owned
directory descriptors. Unsupported platforms refuse the snapshot. JSON is capped
at 64 KiB and each log/traceback tail at 16 KiB.
The receipt preserves known states, commit uncertainty, counters, error classes,
diagnostic categories, selected source-frame locations and content hashes.
Free-form messages, traceback source lines, environment, credentials and arbitrary
job fields are withheld. Missing, refused, changing or truncated evidence stays
explicit; these summaries cannot establish an unknown interruption's cause.
The first failure receipt is saved before cleanup and remains failed even when
cleanup succeeds. The workflow uploads the same compact receipt, not raw logs or
the fixture. No terminal import status or scientific assertion is relaxed.
