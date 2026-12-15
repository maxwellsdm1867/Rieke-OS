# Organization acceptance: parent gate before execution

This is a narrow actual packaged UI/native correctness harness, not a benchmark,
installer test or release qualification. The implementation is initially
**syntax-checked only**. No fixture generation, parser/native imports, app launch,
native tests or runtime provisioning are authorized merely by this file existing.
Parent reviews exact source, scripts, fixture/schema, runtime, app bytes and quiet
window before each execution stage. Preserve failed/unrun evidence.

## Optional no-signal import-barrier feasibility

`--scenario import-barrier-feasibility-v1` requires a distinct **version 7**
execution gate with only `owned-import-advisory-lock` and
`scoped-import-wait-observation` authorities, in that order. It replaces only the
import step in the full 63-epoch oracle/export/readback/Quit/reopen workflow. It
does not signal, interrupt, invoke root fault controls, issue SQL shutdown/KILL,
write scientific data, change production code, or qualify recovery. Passing two
fresh native repetitions may support a separately reviewed future fault proposal;
it never grants permission to execute that proposal.

The gate additionally hashes `tools/organization_import_barrier.py`,
`desktop/e2e/organization-import-barrier.cjs`, and the inert decoding/runtime
admission dependency `desktop/e2e/organization-writer-control.cjs`. No writer
control is instantiated. `feasibility_prerequisites` binds exactly two `mask`
and two `writer` receipt references (`path`, `sha256` each): all sixteen checks,
both ordinary exits, exact candidate/bundle/fixture, distinct homes and projects
must have passed. Missing prerequisites block preflight before any clone/launch.
Require matching harness commits within each pair, distinct process sessions,
and complete ordinary retirement and exit evidence. Revalidate these hashes and
the source pins at launch, readback and immutability. Require the existing sealed
bb69c7ec managed package and observation policy before cloning and both launches.
Cold reopen retains the v2 document and trace checks. The import_barrier fields are

- `schema_version: 1`, `source_sha256` matching the sealed donor-free original H5;
- `source_runtime`, the existing separate Python 3.11.13/psutil 7.2.2 descriptor
  with executable, pyvenv and complete package-file hashes;
- `driver`: name `pymysql`, version `1.2.3`, canonical package `root`, complete
  `.py/.so/.dylib` `files` map, dist-info `metadata` and `metadata_sha256`, and
  `absent_optional_modules: ["cryptography", "nacl"]`;
- `hold_seconds: 20`, `witness_seconds: 10`,
  `lock_name: "recording_workspace_import"`,
  `wait_query: "SELECT GET_LOCK('recording_workspace_import', 30)"`,
  `wait_state: "User lock"`, and `driver_init_sql: ["SET NAMES utf8mb4"]`.

The pinned unmodified driver emits the one approved connection-local charset
statement during handshake. It receives `autocommit=None`, no initialization
command, no SQL mode, default file or selected database. Authentication requiring
absent optional support fails; no retry/subclass/fallback is permitted. The
remaining fixed SQL is server/connection identity, GET_LOCK with timeout zero,
IS_USED_LOCK, RELEASE_LOCK and endpoint-filtered processlist reads only.
MySQL 8.4 documents the admitted `User lock` state in
[General Thread States](https://dev.mysql.com/doc/refman/8.4/en/general-thread-states.html).
The candidate's `--skip-name-resolve` is required; hostname aliases and any other
wait-state literal fail rather than being inferred.

The external source helper runs with isolated import flags and no bytecode writes,
an owned cwd/HOME/preferences, private pipes, nonce and strict sequence. The actual
root service command is the bundled interpreter, `-B`, the bound desktop script,
and closed options including `--host 127.0.0.1`. The project monitor uses that
interpreter and script without `-B` or `--host`, with its exact project path and
required positive `--ready-fd`. These distinct shapes follow the production
supervisor and monitor constructors. Isolation reads each actual process's HOME
and optional preferences override; only an absent override resolves to that
observed HOME's `.rieke-os`. A present empty, relative or foreign override fails.
Source controls exercise the real supervisor start method over inert surfaces
and the monitor's actual command expression; they do not launch either process.
The actual UI import is submitted only after its exact owned database connection holds the
advisory lock and acknowledges positive IS_USED_LOCK ownership. The helper binds
the scientific child's PID/birth/executable/UID/parent/full expected command,
source hash, progress and project/session to its established TCP endpoint and one
exact waiting SQL row. It rechecks identities around that witness. Child/monitor
open lease descriptors plus nonblocking lock denial are corroboration only:
`child_kernel_lock_ownership_proven` is always false.

The ten-second witness cutoff and twenty-second release cap begin conservatively
before lock acquisition. Release occurs immediately after witnessing, before
readbacks. An independent timer closes only the helper's own TCP socket at the
cap; deadline closure is failed evidence, never confirmed SQL release or a
real-time scheduling guarantee. EOF, authentication, observation, pipe and release
failures remain failures. The helper never controls the app, importer or database
process lifetime.

File refusals distinguish fixed file classes and predicates without exposing
paths or contents. Missing, unlinked, multiply linked, changed or incorrectly
owned evidence still fails. A failed barrier run remains failed even if its
cleanup succeeds. After confirmed release and helper exit, a known job and
child permit one terminal inspection. Only on failure may that inspection
first observe the same owner and source through the active job states until
the monitor publishes completion after reaping the importer. Allow at most
15 seconds, reserving three seconds for inspection and 55 seconds for diagnosis
and Quit within the controller cap. Recheck live ancestry, require the child
PID absent and verify committed job and progress records. Never repeat an
attempted terminal inspection, reacquire the lock or retry an invalid read.

Normal UI Quit requires actual terminal complete/committed import, the witnessed
child's absence and the live owned monitor. Lease acquirability is deliberately
not required while that monitor holds it. Uncertain helper release, child identity
or completion retains the live owned fixture and records failed cleanup; ordinary
Quit is not attempted. Socket-only instrumentation disconnection does not stop
those processes. Cleanup registration remains blocked until all owned resources
have independently exited. Source controls in
`python/tests/test_organization_import_barrier.py` and
`desktop/tests/organization-import-barrier.test.cjs` use doubles and do not prove
Darwin visibility, native timing, authentication, actual waiting or recovery.

Start with root AGENTS and `docs/dev/releasing-rieke-os.md`,
`docs/dev/macos-compatibility.md` and existing ownership rules. Do not change
product runtime, source profile, guard catalog, security policy or cleanup logic
to make this harness pass. No paused legacy/Ovation/newH5port/nativeexport donor,
fixture, database or experiment may be used. No real projects, installed apps,
new accounts, publication, installation or downloads.

## Files and interfaces

- `tools/organization_e2e_fixture.py`: fresh donor-free 63-epoch H5 plus independent
  oracle, direct raw verification and real pinned-parser preflight. Scientific
  imports happen only during its explicit main invocation. It creates no project
  or database. Output directory is exclusive and retained even on failure.
- `organization-acceptance.e2e.cjs`: reviewed exact package gate, owned clone,
  rendered workflow and normal quit/reopen. Only native project-folder chooser
  return values and download destinations are scoped by the controller.
- `organization-owned-launcher.cjs`: owned spawn and public custom CDP transport,
  exact root-owned loopback listener proof, bounded main inspector adapter and
  socket-only disconnect. No Playwright process launcher or signal fallback.
- `organization-ownership.cjs`: bundled psutil read-only PID/creation time,
  actual child environment, process-tree/socket/port evidence. No signal/stop API.
- `tools/organization_e2e_readback.py`: independent read-only SQLite/MAT/H5 oracle;
  no application imports, server connection, scientific mutation or cached parser
  output injection.

All executable paths must be selected explicitly by parent. Use existing pinned
dependencies only; missing dependencies are blockers. The fixture parser imports
`h5py`, NumPy, SciPy, `bin2py` and matplotlib; availability in the approved Python
environment remains a preflight requirement. No stub import or runtime fallback.

After source review and authorization to generate this fresh fixture:

```sh
<approved-python-3.11.13> -B tools/organization_e2e_fixture.py \
  --output-dir <new-owned-absolute-fixture-directory> \
  --namespace <new-uuid> \
  --parser-source <owned-pinned-parser>/src/retinanalysis/utils/parse_data.py
```

This command is **not** a syntax check: it generates and parses H5 and must not
run before the parent gate. Pinned parser SHA-256 is
`0d63fa4df6e087cda60fd85305ea3c4a7d287949abab325b9f1dd2e5f12779d2` at commit
`5dc9018ff754e1a01f60d929ceaf4e7f40815e70`. A changed parser requires deliberate
schema/review rebinding; do not replace the hash to silence a failure. Oracle is
written before H5. Its values are `ordinal + sample_index / 256` and all identities
derive from its new namespace. The expected raw parser experiment UUID is the
animal UUID; native import must emit exactly `experiment_identity_restored` with
the oracle's distinct animal/root UUIDs. Unknown parser/native warnings fail.

Then parent binds the exact clean packaged source and a separately reviewed clean
harness checkout, retaining packaging checks for the candidate. A version 2
external JSON execution gate names both commits explicitly:

```json
{
  "format": "disco-organization-execution-gate",
  "version": 2,
  "status": "passed",
  "parent_review": "approved",
  "quiet_window_reference": "concrete reviewed window reference",
  "valid_until": "actual future ISO UTC deadline",
  "candidate_commit": "exact 40-character packaged source commit",
  "candidate_source_root": "/canonical/clean/packaged-source-checkout",
  "harness_commit": "exact 40-character harness checkout commit",
  "candidate_bundle": "/canonical/owned/build/Disco.app",
  "bundle_inventory_sha256": "inventory(root).sha256",
  "packaged_parser_relative": "actual relative parser source path within bundle",
  "fixture_receipt_sha256": "SHA256 of fixture-receipt.json",
  "local_author": "select-existing-default",
  "extra_environment_keys": [],
  "harness_files": {
    "desktop/e2e/organization-acceptance.e2e.cjs": "SHA256",
    "desktop/e2e/organization-ownership.cjs": "SHA256",
    "desktop/e2e/organization-owned-launcher.cjs": "SHA256",
    "desktop/e2e/renderer-target.cjs": "SHA256",
    "tools/organization_e2e_fixture.py": "SHA256",
    "tools/organization_e2e_readback.py": "SHA256",
    "desktop/e2e/ORGANIZATION-ACCEPTANCE.md": "SHA256",
    "desktop/runtime-generations.cjs": "SHA256",
    "desktop/runtime-store.py": "SHA256",
    "desktop/bootstrap.cjs": "SHA256",
    "desktop/updater-validation.cjs": "SHA256",
    "desktop/physical-fs.cjs": "SHA256"
  },
  "launcher_dependencies": {
    "lib/coreBundle.js": "549070af3acabb3efcc4f55bfe6210f9f7c2fcf633cf7eaa59bfe60719969171",
    "types/types.d.ts": "2806f6d7810fba0306066d500cd716a6d1128d90af2c3cf71723e3ea0a8904c4"
  },
  "evidence": {
    "mapped_checks": {"status":"passed","candidate_commit":"same commit","path":"/owned/receipt","sha256":"SHA256"},
    "source_closure": {"status":"passed","candidate_commit":"same commit","path":"/owned/receipt","sha256":"SHA256"},
    "assembled_closure": {"status":"passed","candidate_commit":"same commit","path":"/owned/receipt","sha256":"SHA256"},
    "native_audit": {"status":"passed","candidate_commit":"same commit","path":"/owned/receipt","sha256":"SHA256"},
    "relocated_imports": {"status":"passed","candidate_commit":"same commit","path":"/owned/receipt","sha256":"SHA256"}
  }
}
```

These fields are review bindings, not a mechanism to manufacture authorization or
replace reading each underlying receipt. Evidence must genuinely be for the
candidate, and parent reviews completeness before populating the gate. Gate is
not checked in or auto-generated as approved. The exported inert `inventory`
helper hashes regular bytes, file modes, directory entries and internal links;
parent may use it for the exact candidate snapshot in a read-only packaging
preflight. It does not execute bundled programs. Existing runtime-manifest,
application-profile, ASAR closure and whole-native audit remain prerequisites.

After parent approval of the concrete package/fixture gate:

```sh
node desktop/e2e/organization-acceptance.e2e.cjs \
  --gate /absolute/reviewed-gate.json \
  --candidate-bundle /canonical/owned/build/Disco.app \
  --fixture-directory /canonical/owned/new-fixture \
  --output /canonical/owned/new-evidence-directory
```

Output must be outside both source checkouts and the candidate bundle; it must
not exist. Version 2 requires canonical, nonsymlink Git checkout roots: the harness
root is this script's repository, and `candidate_source_root` is a clean checkout
at `candidate_commit`. The harness root must be clean at `harness_commit`. All
listed harness files must be regular files within that root, with exact reviewed
hashes; the gate and prerequisite receipt files must also be canonical regular
files. The receipt records both commits and roots. Package manifest
`source_commit` and `source_dirty: false` always describe the candidate, never the
harness. This permits repaired verification code to test unchanged released app
bytes without relabeling those bytes or manufacturing prerequisite passes.

Version 1 remains supported with its original single-source contract: the
harness checkout must be clean at `candidate_commit`. Unknown versions fail.
Git status explicitly includes untracked files, independent of local status
configuration. Invalid candidate roots produce a failed preflight receipt when
the output location is safe; evidence paths inside either source checkout or the
package are refused before writing, including resolved aliases.
Both source identities and cleanliness are rechecked before each work step;
source drift blocks new work but never prevents ordinary Quit or failure cleanup.
The existing gate/fixture/launcher rechecks and final bundle inventories remain.
The assembled bundle must include the exact parser source and bundled Python at
`Contents/Resources/runtime/python/bin/python3.11`. Node Playwright is pinned to
1.63.0; expected Electron is 44.9.2. Pin changes need reviewed rebinding.

## Workflow and authority checks

One fresh temp HOME clones app bytes under `home/Applications/Disco.app`. Version 2
then uses the existing `RuntimeGenerations.stage` and `activate` operations in that
owned home before starting the process observer. Seal, platform, quarantine and
copy verification remain production-owned; the physical generation must have the
same complete inventory as the reviewed candidate. These preparation operations
can execute ordinary verification/copy helpers, but do not launch the application.
The five runtime-preparation source dependencies above are hash-bound with the
harness and must also match the separately pinned packaged-source checkout. No maintenance, updater or installation operation is invoked by the
controller.

Before each launch, including cold reopen, `prepareLaunch` reserves the exact
generation/profile. The custom launcher accepts only its canonical bundle, exact
profile and single admission argument; it directly spawns that physical generation
with the existing debug arguments. It never calls LaunchServices or Playwright
Electron.launch, fabricates an admission ticket, or launches the front door.
Production entry consumes the admission, and the harness checks its PID/creation
time, selected profile and generation against the owned session. The initial
process anchor and debugger announcements share one startup budget of at most
45 seconds, clipped to the remaining workflow deadline. The anchor receives that
explicit remaining budget; other helper deadlines stay unchanged. Expiry still
fails without retrying or signalling the process. Ordinary Quit
must retire that same admission. The front-door copy, selected generation and
original candidate all remain inventory-checked. Version 1 retains its original
flat-bundle launch path. Allowlisted environment provides only OS
runtime paths, isolated HOME/userData/preferences/TMPDIR, locale and unchanged OS
USER/LOGNAME. No inherited API credentials, project roots, development paths or
test fixture reuse variables. Sandbox and CSP stay enabled. The ownership helper
checks **actual child** HOME and effective preferences (explicit path or the
backend’s production HOME/.rieke-os fallback); a mismatch or inaccessible evidence
fails, not a presumed pass. No full environment/command dump is emitted.

After binding a new or reopened project renderer, bounded read-only health checks
require the exact project UUID/path and wait only for `not_loaded` or `loading`
to become `ready`. Failed, unknown or inconsistent states fail immediately.
The production renderer performs activation; the controller never activates or
retries project data. Existing process/session/native-socket ownership checks
still run after readiness, before navigation or scientific actions.

Create one real native project; after readiness and ownership proof, wait for the
first-run Tag author modal and select the existing default through its actual UI
before sidebar/navigation. Confirm the persisted choice by a read; do not create
a profile or bypass preferences. This writes only disposable local attribution and
isolated preferences, not an external account. Import via actual file input,
verify the managed library copy and the one expected restoration warning, visit pages and
actual split tree, select epochs 60/61 across the 60-row page boundary, inspect
trace and compare response values against the analytic oracle. Require a fresh
renderer request in each session and cursor sample 17 with actual chart readouts
for index, time and response; supplemental controller API reads cannot qualify
rendering. Both selected
rows are verified on their respective pages; neither is assumed simultaneously
present in the DOM. Branch/revision and ordered native page identities are
checked. No React state injection.

Tag cell B's two-epoch group through group-preview/group-save, not ordinary
highlighted-epoch tagging. Read back both exact UUIDs/actor and one negative
control. Export **all 63 protocol recordings** through actual Wheeler SQLite and
MAT UI. Inspector highlighting does not control export membership. Read-only
readback checks exact identities, parameters, every sample/pointer, SQLite
integrity/foreign keys, SQLite/MAT group tags and MAT chronological sequence.
Enumerate the entire MAT hierarchy, rejecting unknown/duplicate identities and
all stimuli; verify associations, timestamps, source hash, sample counts and Hz
units in both formats. Root label/properties are checked in the native overview
source metadata and MAT experiment metadata; SQLite has no root metadata field.

Quit records actual socket-error events separately from protocol failures. Errors
before the explicit Quit request, malformed protocol messages and forbidden
commands remain permanent failures. Socket errors during a requested Quit stay
provisional and visible in the receipt; they cannot support new work. Both
controller sockets are deliberately disconnected after Quit delivery. A deferred
or unconfirmed request is never bypassed or repeated by cleanup. Only after the
owned root exits zero without a signal, owned processes/listeners/sockets are
proved gone, runtime admission is retired and native clean shutdown is verified
can the Quit step pass with those transport observations retained. Their cause is
not inferred from their timing, and disconnect alone never establishes shutdown.

Normal quit, new-session cold reopen of same UUID/path, tag/export/trace readback,
and final normal quit are mandatory. UI selectors are source-bound but unrun;
missing controls or contract changes fail and require reviewed source adjustment,
not silent alternate actions or fallback mocking. Actual macOS chooser UI is
not qualified by the owned return-path substitution.

The fresh project's recording is exactly the sibling
`<owned-projects-root>/recordings/<sealed-sha256>/synthetic.h5`. Both the harness
and the independent readback oracle require canonical nonsymlink project/library
paths, the exact project manifest UUID, a valid `.disco-library.json` UUID, and
the version 2 `.disco-recordings.json` entry matching that library UUID, relative
path and sole project consumer (UUID plus directory name). The harness also
checks the `managed_library` receipt's library path and checksum. Each verifier
hashes the actual source; the oracle accepts export pointers only to that exact
file, including MAT experiment and epoch pointers. Neither a legacy file inside
the project nor arbitrary sibling/parent containment substitutes for this proof.
The oracle receives explicit `--projects-root` and `--project-uuid` bindings;
it imports no application storage code. Existing identity, sample, tag and
membership expectations remain unchanged.

## Managed database identity observation

For the reviewed bb69c7ecc26a7db78d6192bedef2009fa41c051d package only,
managed organization gates 2, 3, 4, 5, 6 and 7 may observe the production database
identity read. The opt-in requires the pinned inventory, supervisor source
and reviewed app.asar, plus matching candidate and packaged bytes of
workspace_desktop.py and workspace_native_mysql.py. This rule grants no
maintenance permission. Version 1 and unrelated candidates keep their
existing policy.

The sole external command is `/usr/sbin/ioreg -rd1 -c IOPlatformExpertDevice`.
The observer never invokes it and never reads its output. The direct parent
must be the packaged project Python launched by workspace_desktop.py,
its direct parent the packaged root Python launched by supervisor.cjs,
and the latter a direct child of the anchored generation Electron process.
Require exact command forms, the same canonical v4 service session, loopback
root host, distinct unprivileged ports, numeric ready descriptor, matching
active desktop-service.json, canonical managed resources and backend,
and exactly the owned home/projects/synthetic-project directory. Verify
each PID, birth, PPID, real UID, executable, live status, actual HOME and
effective preferences. Check the observed arguments again before closing
the snapshot. No unavailable argument, zombie, partial observation or
disappearance is admitted. No maintenance retry or absence policy applies.

The activation-time root registry must contain its seven original fields
plus exactly one service. The matching backend/desktop-services.json must
be version 1 with the same sole service and no database operations. Require
exact record shapes, bound=true, data_deferred=true, workspace_formats=[1],
database_compatibility=1, current source and application version, matching
Python executable, session, child PID and port, project path and project
UUID verified against the owned recording-project v1 project.json. The
service created_at must match the Darwin kernel birth observed both before
and after reading the registries via packaged psutil 7.2.2. Its adjusted
display timestamp remains separately verified for process inventory.
Reject initial-only, recovery, shutdown and ambiguous registry states.

Complete each short-lived helper snapshot immediately on discovery, with
no listening ports or named sockets. Reconcile the three ancestors against
the normal process inventory. Retain the operation, observer session,
candidate commit and lineage identities alongside ordinary process evidence.
Never retain raw arguments, service secrets, host identity or command output.
The helper PID and creation time remain subject to the normal post-Quit
exit proof. Zombie uncertainty there also fails.

A refused database identity snapshot reports only the code-defined stage,
process role (helper, project, service or Electron), bounded PID, birth and
parent PID from that role's discovery facts, an error category from a fixed
set and elapsed monotonic milliseconds clamped to 0–9999. Invalid numeric
facts become null. Unknown exceptions map to other. The diagnostic omits
raw errors, class names, arguments, file paths, registry contents, service
identifiers, environment and machine identity. It grants no admission or
retry and emits no partial inventory.

## Managed-runtime maintenance observation

The version 2 observer admits only these read-only system helpers used by the
unchanged production maintenance path. This is not a general system-executable
allowlist; other helpers and argument forms fail closed.

| Canonical executable | Exact arguments after executable | Required parent |
| --- | --- | --- |
| `/usr/libexec/PlistBuddy` | `-c`, `Print :DiscoRuntimeGenerationProtocol`, exact owned front-door `Contents/Info.plist` | Anchored generation Electron PID/creation time |
| `/usr/bin/defaults` | `export`, `com.apple.dock`, `-` | Owned bundled Python running the exact reviewed runtime-store script, directly under the anchored root |
| `/bin/ps` | `-axww`, `-o`, `pid=,command=` | Same runtime-store Python parent |

The script SHA comes from the hash-bound runtime-store source, which must match
`candidate_source_root` during preflight and source rechecks. It is never learned
from a running process. Parent Python argv must be exactly its owned executable,
`-I`, `-B`, `-c`, and script bytes matching that SHA. Before and after transient
argv observation, the probe checks the helper, parent and root PID/creation time,
UID, executable and lineage. Each must retain the fixture HOME and preferences.
The front-door plist must be a canonical regular file in the owned home.

Only the three executable and parent pairs above may retry an argv
`AccessDenied` or `PermissionError`. Each child identity shares at most 250 ms
of active maintenance inspection across discovery and final row verification
within one probe, with at most 32 argv reads and backoff of at most 10 ms.
Fresh root, parent and child identity checks surround each read. A live denial
at expiry, a zombie or dead status, a changed identity or a missing anchor fails.
A denied read or failed syscall alone never proves disappearance.

After verifying child identity and parent provenance, the probe may omit the
child only when a fresh lookup of that exact child PID raises
`NoSuchProcess` with the anchors still verified. The exit receipt records
`maintenance_absences` separately with PID, birth, PPID, executable path hash,
stage, attempt count, observation session and verified missing flag. These
events establish neither operation nor isolation. Limits are 16 per probe
and 256 per session. Overflow fails. Previously recorded identities and
endpoints still require ordinary exit checks.

The unexpected-descendant refusal appends a bounded JSON diagnostic from
the discovery snapshot only. Its seven fields are child PID and birth time,
parent PID and birth time, child executable availability (`reported` or
`unavailable`), and SHA-256 digests of the already canonicalized child and
parent executable paths. Missing or nonabsolute reports yield null digests.
They never substitute the working directory. PID values outside the positive
signed 32-bit range and birth times outside positive Unix seconds before
year 10000, including nonfinite or nonnumeric values, become null.
These facts authorize no retry, ownership or exit inference. The rejection
remains fatal and does not perform a new process inspection.

Raw argv, script contents and arbitrary environment values are never returned or
logged. Admitted helpers retain the named operation and existing process and
isolation facts. Rejection never yields a partial green inventory. Unknown executables, different commands/paths/parents, PID reuse or
changed script bytes remain failures. Maintenance is neither disabled nor
replaced. Supervisor process probes and installer/update helpers are outside this
policy. Version 1 retains the strict bundle-only observer.

The regression suite exercises the actual Python observation policy against
controlled process facts, including every admitted operation and negative
controls. It does not execute those system helpers or qualify their native use.
The original failed launch remains failed; this compatibility change requires a
new independently reviewed gate and fresh native run.

## Teardown and failures

Ten-minute cooperative work budget and eleven-minute controller cap. Deadline
stops new steps; bounded operations unwind into normal quit. A total deadline
exits only the controller and explicitly records cleanup blocked/fixture retained.
The harness provides no signal/kill/application.close fallback. Pinned Playwright
launcher startup-failure behavior must also be reviewed before execution. No new writes or retries after
uncertain import/tag/export outcomes. Ordinary quit losing its IPC channel is
accepted only if actual exit 0 and full owned process/resource checks succeed.

Ownership proof records PID plus creation time, executable, parent and session,
project path/UUID, actual environment containment and owned listeners/sockets.
The observer excludes itself, anchors the root creation time before environment
inspection, and skips ticks while a bounded probe is pending. Probe timeout does
not signal the helper. Ordinary quit is attempted even when evidence gathering
failed; launch without an available renderer uses the production app.quit path. Normal teardown additionally checks no root service
record, empty/removed userData/backend/desktop-services.json child registry, native owner clean_shutdown, matching project
path and removed native-runtime record. Lock files are not removed to force a
pass; directory contents remain for review. Inaccessible process/socket metadata,
deferred quit, lingering owned children, reused-port ambiguity or surviving socket
files fail cleanup and preserve the fixture. Parent handles any subsequent normal
recovery; never retry by launching another instance.

Darwin can report a disappearing process's environment read as `AccessDenied`
instead of `NoSuchProcess`. Only that environment error (or `PermissionError`)
gets a single 250 ms observation budget. Each retry constructs fresh process
objects and checks creation time, executable, UID and parent against the original
identity before and after the actual environment read. Only a fresh
`NoSuchProcess` inspection may use the existing vanished-process path; zombies,
changed identity, unavailable identity proof and persistent live permission denial
remain failures. Actual HOME/preferences are never inferred from a parent.
Failure diagnostics retain bounded identity hashes, stage and error type, not
environment values, argv or raw exception text. The inert
`organization-environment-policy.test.cjs` controls exercise these distinctions;
they do not establish the cause of an earlier failed native observation.

During work on managed bb69c7ec gates 2, 3, 4, 5, 6 and 7, each ownership probe
enumerates the process list once. Keep a private frozen copy of each
discovery record, including records seen before their parents. Resolve
descendants against that same census until the graph stops growing.
Never re-enumerate the host to complete that graph. Require each owned
row to reach the Node controller through the anchored Electron root or an
ordinary, fully isolated canonical bundled Python direct child of the
controller. The latter cannot use the trace exception. Duplicate PIDs,
incomplete owned facts,
foreign descendants, cycles, missing parents and unverifiable live rows
fail the observation. An already proved maintenance absence cannot own
a subtree or trigger another lookup during graph closure.

If an ordinary managed work row raises NoSuchProcess (including ZombieProcess)
during the final inventory pass, fail without partial results. Report only
fixed image, stage, exception and parent relationship categories plus two
booleans for prior PID and parent PID membership. These are discovery facts
only and never establish identity or authorize absence. Do not inspect the
process again or report arguments, paths, identifiers or exception text.

An owned row without an absolute executable still fails during metadata
validation. Its diagnostic identifies only the scan stage, image availability,
parent image class, root relationship and prior PID membership. Derive those
categories from the census without another process lookup.

The census is a bounded sample. New arrivals after enumeration belong to
a later independent capture. Preserve each completed row and its endpoints
through final exit checks. A previously owned PID seen again must remain
accounted for with the same birth, parent, executable and role. The existing
narrow maintenance absence proof still applies. Quit and non-opted-in
probes retain their prior discovery and rediscovery rules.

For the independently hash-verified bb69c7ec managed candidate only, a
work-phase probe captures an exact canonical runtime/python/bin/python3.11
row immediately when discovered in either the bundle or descendant scan.
Require stable PID, creation time, parent, real UID and executable, actual
HOME and effective preferences, all endpoints, applicable socket proofs,
non-zombie status and final stable identity. The iterator's cached executable
and creation time are insufficient. On the pinned Darwin psutil 7.2.2 runtime,
use independent new Process handles before and after the single inventory
and at every later sighting. Compare the kernel PID/birth tuple, reported
creation time, real UID, parent, known live status and exact direct native
image from _proc.exe(). An empty, denied or unavailable image cannot be
replaced by an argv guess. The ordinary guarded environment observation
policy still applies, using the same direct identity checks on fresh
handles under the original deadline. No second inventory attempt is made.
A missing process during the snapshot, a zombie, an incomplete observation
or a contradictory rediscovery fails the probe. The fully verified row
continues to participate in descendant discovery, ordinary JS validation,
endpoint retention and post-Quit exit checks even if later scans omit it.
For this immediate snapshot alone, an isolation refusal reports only the
validated PID, parent PID and creation time plus fixed stage, reason and
category. Distinguish missing, null, empty and different HOME from a different
effective preferences directory. Separate unavailable reads, guarded retry
failures, denial, disappearance, zombies and other exceptions. Do not report
environment values, exception names or messages. No diagnostic initiates
another read or permits admission. This does not change Quit-phase ordering
or helper admission.

The one observation exception to ordinary Python HOME and preferences
applies only during work in the pinned managed bb69c7ec generation on gates
2, 3, 4, 5, 6 and 7. The startup ABI check in workspace_trace_native.py uses an empty
environment. Require an empty dictionary on the first successful syscall
without a preceding denial, plus exactly the empty raw Darwin psutil
environment string. A missing HOME alone is insufficient. An ordinarily
isolated Python remains ordinary and creates no trace evidence. Never infer
that the helper ran or passed when it was not observed.

Verify the pinned interpreter, workspace_desktop.py, workspace_trace_native.py,
literal ABI script and dylib digests, exact seven arguments including
-I -S -B -c, runtime working directory, fresh direct process identity,
no connections of any kind and no children. Verify the live startup service
or synthetic project parent and its entire ancestry through the anchored
Electron, including both birth clocks, user, exact Python commands, session,
working directories, ordinary isolation and matching inventory. The service
may precede initial publication only while both registries are absent.
Require the exact root registry for a project, its exact single project
record in the backend registry including kernel birth, and matching project
identity. An unbound project record omits `data_deferred`. A bound project
record requires the literal boolean `data_deferred: true` in the backend and
in the root services list whenever present. This matches the packaged
project startup identity. No contradictory record, recovery, operation or additional service
qualifies. The helper provides no readiness, availability or scientific
evidence. Keep the closed trace_startup proof and empty isolation separate
from ordinary isolation. At normal Quit require exact PID absence even on
reuse and list empty_environment_trace_exits separately if observed.
No changed deadline, signal, retry, zombie or disappearance permission.

One existing native-runtime exception is explicit: MySQL uses a short socket
directory `/tmp/rieke-mysql-<uid>-<token>` on macOS. The observer verifies token
derivation from this exact project path and descriptor instance UUID, current UID,
0700 directory mode, runtime project identity and recorded PID/creation time. It
accepts only that socket and its canonical `/private/tmp` spelling, never a broad
temporary-directory prefix. It reads only owned service/runtime descriptors, not
native-credentials.json. Socket files must disappear on normal shutdown; the
empty private socket directory may remain as production normally leaves it.

For the hash-pinned bb69c7ec package and managed gates 2, 3, 4, 5, 6 and 7 only,
successful live native socket verification also seals a same-sweep inventory
of bundled mysqld, its project Python, the root Python service and anchored
Electron. Verify both active service registries, the single bound deferred
project, exact isolated paths, loopback listeners, runtime identity, PID,
birth and PPID chain, and actual HOME and effective preferences. The project
and MySQL registry kernel birth values must agree with their inventory
timestamps. Both MySQL socket spellings and prior endpoints remain mandatory
cleanup evidence. Seal the SHA-256 of the verified backend registry bytes.
At live socket verification also bind the private 0600 native runtime and
dirty owner to that project, instance, local machine and process inventory.
Derive internal SHA-256 digests from the original bytes with only the
production shutdown_requested addition and clean_shutdown change. Do not
read credentials or emit these digests or machine identity in receipts.

Only after entering ordinary Quit observation, if that exact previously
verified mysqld PID, birth and PPID are rediscovered with no executable
reported, require native-runtime.json absent and native-owner.json exactly
clean as sealed, without rereading service registries. If the runtime still
exists, verify the exact shutdown-requested bytes and permit at most one
Darwin vnode delete wait of up to 200 ms on that file. Require NOTE_DELETE
alone or with NOTE_LINK from the same unlink. Require zero links and actual unlink,
including when racing registration. Reject a replacement, rename, timeout,
unexpected event or malformed evidence. Within 250 ms monotonic overall,
including ancestry checks, make one fresh PID lookup after unlink. NoSuchProcess
alone proves absence. Require matching live isolated ancestry before and
after, including the project kernel birth, exact supervised Python commands
and matching service session. A zombie, live or reused PID, identity drift,
denial, missing parent, contradictory inventory or repeated event fails.
The separate mysql_absences receipt retains only bounded observation-session
and PID/birth facts plus unlink timing, timeout and elapsed milliseconds. It grants no executable claim or new process admission.
The original process record and all ordinary exit and cleanup proofs remain
required. Even PID reuse at final exit is refused for this sealed identity.

A separate Quit-only case covers the exact previously inventoried project
Python under that same sealed proof. Preserve the owned project identity,
project listener and sockets, native listener and verified socket aliases.
Require the same observer session, PID, creation time and root-service PPID
with a missing executable report. Reject any contradictory row or attached
project child. Before and after the absence checks require live, stable,
isolated Electron and root Python, including the exact service command,
port and session. First require one fresh lookup of the sealed mysqld PID
to raise exactly NoSuchProcess. Before the single project PID lookup,
require the canonical backend desktop-services.json to match the exact empty
registry published by the packaged service. If still populated, its bytes
must match the sealed hash. Allow one passive Darwin vnode wait for atomic
replacement of that file. Check the path after registration to handle an
already completed replacement. Require a new inode and the exact empty
bytes. Reject unknown records, ownership or mode changes, event errors and
timeouts. Limit the wait to 200 ms within a shared 250 ms monotonic budget
including both identity checks. Record the timing path, timeout and elapsed
milliseconds. Neither the registry nor its event proves exit. Require exactly
NoSuchProcess for the project PID. A zombie, live or reused PID, access
failure, parent loss, identity drift, simultaneous MySQL exception or
repeated event fails. The bounded project_absences record identifies both
verified missing PIDs. It creates no current process or executable claim.
Final exit independently requires both PIDs absent and all original endpoint,
native owner, registry and cleanup checks still pass.

Receipt is private: it includes synthetic project paths, process metadata and
screenshots. OS display name is not intentionally included in the structured
author receipt, but UI screenshots may display it. Share only sanitized summaries.
Each step starts unrun, moves through running to passed/failed; aggregate pass
requires every required step and zero observed renderer failures. On failure,
subsequent checks stay unrun and cleanup has a separate result. Full bundle/source
inventory must remain identical after both quits. Successful cleanup never turns
a failed workflow into passed.

## Permitted source-only validation before execution gate

```sh
node --check desktop/e2e/organization-acceptance.e2e.cjs
node --check desktop/e2e/organization-ownership.cjs
node --test desktop/tests/organization-acceptance-gate.test.cjs desktop/tests/organization-provenance.test.cjs desktop/tests/organization-runtime-admission.test.cjs desktop/tests/organization-maintenance-policy.test.cjs
python3 -B - <<'PY'
import ast
from pathlib import Path
for name in ('tools/organization_e2e_fixture.py', 'tools/organization_e2e_readback.py'):
    ast.parse(Path(name).read_text(), filename=name)
PY
```

The provenance tests create only temporary Git repositories and validate real
source identities, dirty-state refusal, regular paths, hashes and package manifest
binding. They do not launch the app, Playwright or native dependencies.

These checks do not establish parser compatibility, SQL population, GUI selectors,
native import compatibility, process ownership observability or orderly shutdown.
No broad existing packaged/scientific E2E entrypoint is required or authorized.

## Source review status

Independent review corrections are source-only. The actual export radio comes
from ProtocolExports and says “Wheeler SQL database”; the initial contrary
exportFormats-based observation was withdrawn. No runtime pass is implied.
Existing desktop dependency package versions and Electron executable presence
were observed in the owned stable-ports checkout, but integrity and usability
remain unqualified. The pinned Python runtime location remains unresolved.
Recheck gate expiry, clean commit, harness/oracle/receipt hashes before launch,
readback and final immutability. Long operation limits use remaining work time.

## Historical launcher finding

The historical harness stopped unconditionally at preflight. Read-only review of pinned Playwright
1.63.0 coreBundle.js (SHA256
`549070af3acabb3efcc4f55bfe6210f9f7c2fcf633cf7eaa59bfe60719969171`)
found Electron startup catch calling kill(), which sends SIGKILL to the process
group. This violates the authorized no-force-kill boundary. A parent gate cannot
silently waive it. The replacement below uses owned spawn/attach rather than
the affected launch API. The historical stopped snapshot remains external
evidence; no launch or failure-path experiment established its safety.

## Replacement launcher and explicit execution gate

The reviewed replacement design is implemented in organization-owned-launcher.
It does not call Electron.launch or any browser launch API. Node24.13.0 spawns the
owned bundle with loopback inspector/CDP ports chosen by the application; both
exact URL host-and-port pairs must belong to the anchored root before either
attach. IPv4 and IPv6 listeners are not interchangeable; exit checks probe the
same observed addresses. A public
custom ConnectOverCDPTransport closes only its owned client socket, and
noDefaults avoids default context overrides. Target/window identity is mapped
through the native BrowserWindow and actual CDP target before selecting a page.

Main evaluation binds an explicit default context and invalidates it on context
replacement/destruction. Raw app lines and endpoint capabilities are not retained;
only line byte counts, endpoint hashes and ports are recorded. Unsupported or
ambiguous endpoints fail without connecting. No broad host discovery occurs. Observation errors stop new work admissions,
while ordinary quit remains independent of observation health. If normal quit
fails with an owned process retained, the controller hard cap and non-forwarding
signal handlers remain active; no child pipe closure is used to force cleanup.
Transport guards refuse app-close/crash/target-create and certificate-relaxation
commands. Ordinary quit may close the inspector socket to release debugger exit
waiting; socket disconnection alone never qualifies app shutdown.

The source freeze removes the unconditional stop. Version 1 binds a shared
harness/package commit; version 2 binds independently reviewed harness and
packaged-source commits. Execution still requires the explicit parent-approved,
unexpired gate, exact source and package identities, passed prerequisite receipts,
and qualified synthetic fixture. Source review does not authorize execution.
Missing, unapproved, expired or mismatched gates fail before application launch;
the inert negative tests exercise these refusals without loading Playwright.
No helper/app/native execution was performed during implementation.
Pin both reviewed Playwright-core source hashes in the external gate, and bind
the new helper alongside all existing harness source files. Any changed runtime
or dependency pin needs deliberate review, never automatic hash replacement.

## Visible renderer binding

The owned launcher reuses the hash-bound `renderer-target.cjs` qualification
helper. It selects the one visible main-owned attached WebContentsView (or legacy
scientific BrowserWindow), maps its exact CDP target to WebContents ID, checks DOM
visibility, and rechecks attachment after asynchronous reads. The helper is a
harness dependency, not a packaged runtime dependency. Discovery diagnostics are
disabled here so failures remain in the external receipt; no source-tree dump or
raw debugger endpoint is written. Hidden retained documents never qualify.

After project creation and cold reopening, the controller rebinds and attaches
request/error observers once per actual page. Cold reopening accepts ordinary
startup restoration or a visible launcher followed by the actual Open button;
both require the same visible project name and existing UUID/path checks. A
restored hidden project rail is exposed only through its visible Show sidebar
control before checking that name. Exact project/session readiness and native
socket ownership still precede subsequent navigation and scientific reads.

On version 2 baseline, version 4 writer and version 7 feasibility reopen, bind the new service session before attaching
the first renderer observer. Before Project overview, protocol, Inspect, Split
tree, Next Epochs page and epoch focus, and again after painting, require 400 ms
of stable observed request sequence after all initiated renderer traces finish
and decode. This covers delayed 180 ms neighbor warming without assuming any
cache misses. Each observation has at most five seconds within existing bounds.
Require the same verified project, path, page owner, origin and session, GET 200,
exact epoch and stream, source SHA-256 and all 256 analytic samples at 10 kHz
in pA without decimation. Retain action and request sequence stamps. Headers
alone cannot qualify. No refetch, controller substitution or failure waiver.

Pin the project document root before confirming reopened project identity.
Workspace history changes can emit main-frame navigation events. Admit only
the original base address with its unchanged query and the ordinary
\`#/overview\` and \`#/protocol/<encoded original protocol UUID>\` transitions.
Check the expected destination and the same live document root within each
trace deadline. A document request, reload at the same address, inaccessible
root or foreign history route fails with a fixed reason that omits URLs.

Inspect tab reselection resets display modes, not saved tree authority. On cold
reopen only, the controller observes one visible hierarchy owner. The exact
retained stale-root message may invoke its own ordinary Show tree control once;
that production path re-admits a root read with current generation checks. A
single shared 30-second bound requires the error and loading state to clear and
the hierarchy to become visible. Unknown errors, repeated stale results, missing
controls or ambiguous owners fail. No React state or controller API resets are used.

Subsequent branch traversal waits for the unique visible hierarchy's `aria-busy`
and loading states to clear and its leaf/branch controls to be enabled. A retained
page without loading text does not prove readiness. Expansion follows actual
expanded-state controls and exact epoch UUIDs, independent of saved split labels.
On reopen, the page containing the first selected oracle UUID owns its Next Epochs
pager. The harness requires the exact first 60 UUIDs before that click and the
exact final UUID afterward, with current-session renderer page evidence, matching
branch path/revision and a fresh request after paging. The page observer assigns
request identity, session and controller-read provenance at the actual request
initiation, then binds the response to that same request object. A request begun
before the pager action cannot become fresh by responding afterward. Responses
whose initiation was not observed supply no qualifying evidence, including requests
already in flight when observation attached. Trace and group evidence use the same
initiation binding. Already restored final pages require the same native membership
proof. One shared 30-second page bound
fails missing, duplicate, disabled, stale, foreign or wrong-offset evidence;
no other branch is clicked while the requested page is still loading.
The reopen receipt retains this page identity in addition to existing tag,
export, trace, project/session and ownership checks.

The controller records each instrumentation socket-close request and socket error.
A controller close is not an application Quit: errors before the explicit Quit
request remain permanent, including errors following controller-requested closure.
During requested Quit, observations follow the complete shutdown proof above;
protocol errors always remain fatal. Socket closure alone never proves application
exit. Disconnect receipts retain each channel's own settled result, socket ready
state, close-request flag and observed-close-event flag. Launcher snapshots retain
those current states as well. These fixed fields omit endpoint URLs and close-event
payloads. Launcher evidence preserves one independent first-disconnect snapshot
before any caller assertion, so failure cleanup's later disconnect observation
cannot replace the original failed channels. A late close cannot rewrite an
earlier disconnect receipt. The existing one-second socket-close deadline and strict all-channel predicate remain unchanged.
An actual close event observed before settling satisfies the same closure criterion
as an event arriving during the wait; the adapter's eager closed flag and process
exit never substitute for that event or a WebSocket CLOSED state.

Completed import review waits for the unique visible open native import dialog,
checks its heading, and uses Done reviewing before continuing. Retained hidden
dialogs do not qualify; the controller never clicks the background review launcher
under an automatically opened modal.

Every initial/project/reopen binding checks sandbox, context isolation, disabled
Node integration and web security on that exact scientific WebContents ID, with
visible attachment rechecked around the read. Shell preferences cannot qualify
a different attached document.

## Chromium singleton socket observation

The observer can admit Chromium's exact live `SingletonSocket` outside isolated
TMPDIR only after proving all of these facts in the anchored root observation:
PID/creation time, UID and executable are stable; HOME/preferences remain owned;
the canonical owned userData has a same-UID `SingletonSocket` symlink; its target
is the root's actual UNIX socket; and its non-symlink `scoped_dir` parent is mode
0700, same UID and directly inside the OS-reported per-user temporary directory.
The target itself must be a same-UID socket. Link, directory and socket identities
are rechecked along with process identity and socket ownership while alive.

Only the observed spelling and proven canonical socket path are admitted. Other
external sockets still fail cleanup unless covered by the existing independent
native MySQL proof. Both singleton spellings must disappear after normal Quit;
absence without the earlier ownership proof does not count as cleanup success.

Before ordinary Quit delivery, the controller finishes any pending work-phase
capture and then marks subsequent probe invocations as quitting. The timer stays
active; failed captures remain permanent errors and never prevent ordinary Quit
delivery. A work-phase probe cannot gain permission retrospectively. Each owned
launch has a fresh observation-session UUID; prior singleton proofs are bound to
that session, root PID/birth/parent/executable and exact profile.

Only ENOENT from the initial lstat of that exact profile's SingletonSocket link,
after observing the anchored root socket, permits one fresh root snapshot during
quitting. Its exact socket must already have the complete live proof above. One
shared 250 ms monotonic budget covers fresh identity, actual environment, all
socket/listener reads and complete singleton revalidation; an environment retry
cannot reset that budget. A surviving singleton with a missing link, foreign or
unproved path, changed identity, unavailable metadata, zombie, other filesystem
error, second failure or expired budget fails. Only a fresh identity inspection
returning NoSuchProcess may report the root absent; a socket/environment syscall
error alone is insufficient.

After the initial history check and fresh root identity and isolation proof,
one Darwin kqueue EVFILT_PROC registration observes NOTE_EXIT for that
anchored PID. The original 250 ms monotonic budget covers all observations.
Every gate except the verified managed v7 feasibility scenario retains one
passive wait of at most 100 ms with no sleep. Only for v7, request at most
180 ms in that same single wait. Only after a validated NOTE_EXIT and
successful queue close, allow one 15 ms scheduling interval before the
existing independent lookup. Require sufficient remaining time and reject
any deadline overrun. Record the interval and total elapsed milliseconds.
No interval follows a timeout, error or already absent root. Disappearance
during identity verification remains a failure. There is no polling loop,
signal, reaping or fallback.
A registration, event or queue error fails. Record the outcome and timeout.
A delivered exit notification still requires an independent fresh PID lookup
returning NoSuchProcess. Live, zombie, changed and unavailable identities
cannot establish exit. A wait timeout leaves the ordinary single fresh
endpoint check in force, including renewed identity and isolation checks.
An already absent root needs a fresh lookup and records no wait.

The observer retains and validates the fresh endpoints immediately, before
a later identity lookup can establish absence. Any additional UNIX socket
names seen while reproving ownership remain subject to the same final checks.
The samples cannot establish continuous endpoint coverage between reads.

The fresh row contains only fresh facts. The discarded snapshot's endpoints are
retained separately in cumulative cleanup sets; an unproved external endpoint in
either snapshot fails. Refresh never grants an external path admission merely
because it disappeared. Both previously verified singleton aliases, every
observed port/socket, all PID/birth identities, admission and native cleanup
remain subject to the unchanged final checks. A bounded refresh observation is
retained in a successful Quit receipt, but actual Quit delivery and every final
shutdown proof are still required. Existing failed native receipts stay failed.

The per-user temporary root lookup is explicitly Darwin-only and uses numeric
`confstr(65537)`, the `_CS_DARWIN_USER_TEMP_DIR` selector in Darwin `unistd.h`.
CPython 3.11 may omit its symbolic name despite supporting the numeric selector.
A focused real-interpreter check executes that exact lookup without process scans
or app launch; other platforms remain refused for this external-socket proof.

After binding a created or reopened project renderer, the controller reads the
authenticated current project UUID and proves the native service/process/socket
ownership before waiting on navigation controls. It then uses the visible Show
sidebar control when needed and retains the Project overview visibility assertion.
A name/path match alone never grants native socket ownership. A later navigation
failure therefore retains the already established ownership evidence for Quit.

## Failure diagnostics before Quit

On workflow failure, one five-second diagnostic budget attempts a bounded visible
DOM/control summary and its exclusive JSON write before ordinary Quit. Only the
already bound page from the owned CDP browser is eligible: exact visible
attachment and WebContents identity are checked before and after the reads. No
hidden-page fallback, navigation, scientific write or source-tree dump occurs.
Capture or write failure is recorded and never prevents the normal quit attempt.

For the first managed bb69c7ec Task05 launch only, an ownership capture
failure during initial service binding may race the launcher's private
backend readiness receipt. With no bound page, use at most the otherwise
unused five-second diagnostic slot, bounded by the remaining work and gate
time. The original failure is terminal and page diagnostics remain unavailable.
Require the validated unchanged initial service record, previously observed
isolated root and service PID, parent, birth and executable identities, the
same live attached browser and observer, no prior session or project, no
interrupt and no Quit request. Read only cached main-frame URLs from that
browser and watch for the single exact launcher root at its recorded
loopback origin. File and blank shell pages cannot satisfy this hint.
The optional `failed_launch_timing` label records launcher-frame, ambiguous,
expired or skipped. It conveys no renderer, service, shutdown or isolation
authority. No page is adopted, no request is made and the workflow never
resumes. On every outcome continue to the same ordinary Quit attempt with
the observer active and all original deadlines and exit checks intact.

Failure screenshots are withheld by policy: input values, placeholders and canvas
pixels cannot be proven free of debugger endpoint text by inspecting DOM text.
Successful named workflow screenshots retain their existing separate path. The
DOM summary excludes input values, limits text/control counts, and redacts URLs.

The external exclusive run output retains `failure-visible-page.json` with a
SHA-256 reference only when capture and write both complete within the shared
budget. Timeout aborts the write and records any started artifact as unsealed;
partial or late-completed bytes never receive a hash or qualification claim.
Diagnostics neither clear the original failure nor establish cleanup or success.

## Inspection and group-tag controls

Inspection enters through the always-visible Inspect tab, whose production handler
resets inspection navigation even when the prior Inspect panel was retained. Group
tagging first focuses a cell-B epoch, opens View tree, and uses the visible column
editor's unique exact two-epoch Tag control. A joint split can label this group by
start time; cell display labels are not an identity requirement. Missing or
ambiguous two-epoch controls fail before opening the tag editor. After the dialog
is visible, a plain-cell epoch choice is used when present; joint groups preview
epochs automatically. The browse-only split tree does not provide group-tag
controls. One fresh group preview and one group-save
response from this session are required, followed by exact UUID/profile readback.
The controller returns through Back to split tree before opening export controls.

The export controller arms the owned destination before the actual Save & export
action, then captures that action's first automatic download. It never follows a
second manual download link. The POST must return the source-defined 201 receipt
for the requested format, empty export filters, include-unreviewed policy and 63
epochs. The file must originate from the exact renderer and receipt dataset URL;
its SHA-256 must equal the saved artifact hash. Dataset and event UUIDs remain in
the evidence. Unknown download owners/URLs are synchronously cancelled with the download
event's preventDefault before reporting failure. Mismatched receipts also fail
without a scientific retry; independent SQLite/MAT readback still checks all exact members.

## Optional JSON mask round-trip

This scenario remains pending on qualified macOS. It needs independent review of
the exact source and a fresh parent-approved execution gate. Neither the earlier
organization passes nor a hosted startup test qualifies it. Omitting the selector
retains the original 16-step organization workflow and version 1/2 gates.

For the new workflow only, add `--scenario mask-json-roundtrip-v1` to the existing
invocation. Use the complete version 2 gate above with version set to 3,
`scenario` set to `mask-json-roundtrip-v1`, `control_authority` exactly
`["ordinary-ui-mask-roundtrip"]`, and one additional hash in `harness_files`
for `tools/organization_mask_readback.py`. Neither a selector alone nor a gate
alone enables this workflow. Keep all runtime, source, ownership, quiet window,
deadline and teardown obligations. No controller curation writes or fault
injection are authorized.

The distinct `disco-organization-mask-roundtrip` v1 receipt shares the baseline
through group save. Mark ordinal 0 reviewed, exclude 59 and 61, open the cell A
inspector through Overview, and download the whole-protocol mask. Require a fresh
renderer validation GET and the exact renderer-owned attachment. Restore the two
decisions through the inspector. Return from ordinal 61 to ordinal 0 to obtain
a fresh renderer page whose revision matches the restored state. Curation
overlays alone cannot prove this revision for import. Submit the original file
through the chooser and verify the committed 61/2 vector, review, fingerprints,
profile and group tags. Compare complete shared target records at every read.
Only a digest of the full records and the tag/profile associations are retained
so the OS display name stays private.
Re-export before and after seven refused files. Truncated JSON and wrong protocol
must fail locally. Foreign, missing, duplicate, non-Boolean and wrong-source cases
must produce one specific HTTP 400 each. All seven must preserve every decision
and revision. No uncertain write is retried.

Retain the original downloads and submissions with the isolated home, and their
hash-verified copies and state snapshots in exclusive output directories
`mask-first` and `mask-reopened`. The corresponding sibling
`mask-<phase>-expected.json` binds the sealed oracle and H5, checker, fixed
ordinals, project, protocol, profile, tag and each artifact digest. The harness
runs the following read-only check before each ordinary Quit. The second phase
first cold-reopens the same project in a new session and saves another mask.

```sh
"$PYTHON" -I -B tools/organization_mask_readback.py \
  --oracle "$FIXTURE/oracle.json" --expected "$OUT/mask-$PHASE-expected.json" \
  --artifacts "$OUT/mask-$PHASE" --output "$OUT/mask-$PHASE-result.json"
```

The result path must be unused. The checker validates original bytes and strict
JSON against the external expectation. It cannot prove UI execution. This
scenario contains no SQLite or MAT export, supplies no baseline receipt, and
does not change the scientific coverage adapter. Focused source controls are
`node --test desktop/tests/organization-mask.test.cjs desktop/tests/organization-provenance.test.cjs`
and `python -m unittest python.tests.test_organization_mask_readback`.

## Included-only export scenario B

The explicit selector `--scenario inclusion-mask-export-v1` requires a version 6 gate.
Only the fixed authorities `ordinary-ui-mask-roundtrip` and
`ordinary-ui-included-export` in that order qualify. Its 19-step
`disco-organization-inclusion-export` version 1 receipt remains separate from
baseline full63, mask v3 and frozen browse v5. B grants no controller
scientific POST, SQL write, fault or signal authority.

The v6 gate retains the full v2 source, package, runtime and prerequisite
bindings, plus the A mask checker in the exact executable file set. Require
the sealed bb69c7ec managed package and the same verified process policy
before cloning and on both launches. The fixed `inclusion_export` object is

~~~json
{"schema_version":1,"excluded_ordinals":[59,61],"reviewed_ordinals":[0],"formats":["wheeler-sqlite","matlab-mat"],"source_epochs":63,"included_epochs":61,"samples_per_response":256,"samples_per_format":15616}
~~~

The parent reviews two complete v3 A receipts and binds their exact
`{path,sha256}` records in `evidence.mask_roundtrip_pair`. Require the same
candidate, inventory and sealed fixture as B, a matched A harness, fresh
owned roots and projects, and four distinct process sessions. Every A step,
both ordinary Quits, admission retirement and both independent mask readbacks
must pass. Recheck the receipts at launch, readback and immutability.
A separate post-exit audit cannot replace a failed step.

Before the v6 Create & open action, require completion of outstanding mask
reads and any pending ownership probe. One new work capture must verify the
same anchored Electron root and original session backend, parent, births and
loopback listener. Require the same launcher, target path and enabled control.
Capture failures remain failures. The regular observer keeps its schedule.
No retry or inferred absence is permitted.

B starts in a fresh project with the original 63 epochs. Repeat the full A
UI workflow including review of ordinal 0, exclusion of 59 and 61, export
and reimport of the complete mask, and all seven invalid mask refusals.
The A checker verifies the mask state within B. Only separate A runs qualify
as prerequisites.

For both Wheeler SQLite and MATLAB MAT, select All protocol recordings
and include_unreviewed. Verify the dialog shows 63 matching, 61 included,
2 excluded and 2 cells. Require a fresh unfiltered summary and one renderer
POST after the action boundary carrying its query revision, optional
annotation generation and saved split order. Reject duplicates, missing
or foreign evidence and controller substitution. Bind the automatic download
to the same renderer and its exact HTTP 201 dataset URL, hash and 61 epochs.
Never retry uncertain delivery. Baseline downloads still require 63.

Copy and rehash both original files exclusively into inclusion-first and
inclusion-reopened as included-recordings.sqlite and included-recordings.mat.
The closed expectation binds the exact gate, fixture, source, checker, oracle,
bundle, project, protocol, profile, tag, exclusions and review, dataset and
event identities and artifact hashes. Retain the mask expectation and result,
final whole mask, curation snapshots and hashed shared-target snapshot.
Keep raw attribution in the bounded snapshot. Receipts use stable identities
and hashes.

The independent read-only checker derives the 61 epochs from the original
oracle minus ordinals 59 and 61. Check both ancestor chains and all 15,616
analytic samples per format. Check all 16,128 source samples in the original
and managed H5. For SQLite check integrity, foreign keys, exact streams,
parameters, timestamps, ticks, lazy pointers, curation, annotations, revisions,
recipe partition, bounded frozen-record decoding and declared H5 attributes.
For MAT enumerate the actual hierarchy, reject foreign, duplicate or empty
members and stimuli, then check chronology, recipe, curation and tag surfaces.
The live shared tags remain on 61 and 62. Only 62 is exported with its
original profile and revision 1.

Verify unchanged inclusion, review, curation and shared-target digest after
each export and cold reopen. Recheck both dataset identities, counts, formats,
source hashes and original bytes on reopen without exporting again. Preserve
ordinary Quit, immutability, cleanup and the 10-minute work and 11-minute
controller deadlines. Future coverage requires two fresh complete B passes.
The independent source controls in
desktop/tests/organization-inclusion-export.test.cjs and
python/tests/test_organization_inclusion_readback.py grant no native credit.

## Mask request lifecycle for A and B

The two mask scenarios record admitted request lifecycles from initiation.
Successful completion requires both the terminal request-finished event and the
bounded, parsed response body. A response/body alone, an empty fence or a saved
download never replaces an action's required fresh renderer witness. The actual
new desktop-service session is read and validated before mask page observation
attaches, including on cold reopen; requests never acquire a different session
after initiation. The canonical regular service record must match the exact
packaged Python executable/entry and candidate source/version. Fresh ownership
captures bracket a repeated unchanged record read, bind the backend's PID/birth
and direct current-Electron ancestry, and prove its exact loopback listener.
One shared 45-second startup bound permits an otherwise validated backend to
finish binding its listener; changed or unavailable process identity fails.
The receipt retains the observed backend/root births and session. Baseline v1/v2 retains its request categories and body-error
verdicts without these new lifecycle or fence prerequisites.

Before mask focus/page changes, curation/import actions, Overview/cell navigation,
cell-scope clearing, split-tree transitions and Save JSON mask, the controller
waits for admitted outstanding requests. It also waits after focus control
readiness and committed curation/download readback. Each fence has one five-second
budget capped by the existing work deadline, includes matching requests initiated
while it waits, and admits at most 2,048 lifecycle records for the run. It uses
event completion rather than sleeps or browser-wide network idle. The observer
stays attached after a fence resolves. The fence proves only completion of the
observed request set, not that no future request can begin.

On version 3 and version 6 mask reopen, reuse the baseline reopened root, route, session,
source and exact trace checks before Project overview, protocol, Inspect and
Split tree and at the mask focus, Previous Epochs page, leaf and focus-ready
fences. Each existing mask completion check shares its five-second budget
with the 400 ms quiet interval for delayed neighbor warming. Include newly
initiated mask reads and require both terminal and decoded body completion.
Cache hits need no request. Mask lifecycle ownership, action labels, terminal
order and all navigation failures remain in force even on same-document routes.

Cancellation (including ERR_ABORTED), missing bodies, invalid JSON, oversized
bodies, timeouts, pending reads losing their page/session, and navigation/closure
while reads remain pending are permanent failures. Old-owner requests cannot be
silently filtered out of a fence. Late success, body failure or cancellation never
clears a previous failure. No body refetch, diagnostic request retrigger, action
retry, interception, held response or product cancellation change is used.
Failure receipts retain bounded method/path (without host/query), request/session/
owner identity, resource type, response status, action label and event ordering;
raw bodies, headers, URLs and error payloads are not copied into these diagnostics.
Observed main-frame navigation is recorded without asserting that it caused a
body-read error. Playwright's generic navigation hint is not causal evidence.

Only successful mask first/final Quit steps use the completion fence before the
existing ordinary Quit path, followed by a final check for late/incomplete reads.
Failure cleanup calls ordinary Quit directly: a failed or expired fence cannot
block its delivery or turn a failed run green. Every original scientific readback,
download, process, socket, admission and native cleanup requirement remains.

B adds protocol summary GET and included export POST to the same lifecycle.
Require terminal completion and a bounded parsed body for each. Fence the
dialog, format, scope, policy and single Save & export actions. Also fence
the completed download and unchanged state before closing or proceeding.
Both successful Quits use the fenced wrapper. Cleanup after failure still
uses ordinary Quit directly.

## Optional causally active writer drain

`--scenario writer-drain-v1` is separate from the baseline and JSON mask scenario.
It requires gate version 4 with exactly
`control_authority: ["owned-recording-flock", "strict-root-drain-once"]`, the
matching scenario, all version-2 package/source/runtime prerequisites, and two
additional harness hashes: `tools/organization_fault_controls.py` and
`desktop/e2e/organization-writer-control.cjs`. Version 3 never grants this
control. Source review and a fresh exact parent-approved gate precede execution.
Before cloning and on both launches, the v4 gate must also pass the sealed
bb69c7ec managed process policy. The verified source-runtime receipt must match
the reviewed pin. No new process exception, launcher or controller HTTP route
is admitted. Reopen uses the same full63 root, trace and quiet checks as v2.

The v4 gate additionally has a closed `writer_control` object:

```json
{
  "source_sha256": "original sealed synthetic H5 SHA256",
  "source_runtime": {
    "python": "/exact/source-venv/bin/python",
    "python_realpath": "/exact/source-python/bin/python3.11",
    "python_sha256": "SHA256 of the resolved executable",
    "prefix": "/exact/source-venv",
    "pyvenv_sha256": "SHA256 of source-venv/pyvenv.cfg",
    "version": "3.11.13",
    "psutil_root": "/exact/source-venv/lib/python3.11/site-packages/psutil",
    "psutil_version": "exact reviewed version",
    "psutil_files": {"relative.py": "SHA256 of every Python/native package file"}
  }
}
```

These are independently reviewed pins, not values the controller fills in to
make admission pass. The source environment must remain outside all app bundles
and the new fixture. There is no installed-app, bundled-Python or PATH fallback.
The helper verifies interpreter version, executable, venv and complete psutil
source/native-file hashes. Its isolated `-I -B` invocation uses a fresh absent
`pycache_prefix`, so existing package bytecode cannot bypass those source pins.
The parent separately anchors the helper's PID, creation time, executable and
parent and actual HOME read from the owned process. Spawn environment intent alone
is insufficient. Its lifecycle is separate from the app-only observer; a helper is never
silently admitted as an app descendant.

The helper owns only the fresh project's parent `.disco-recordings.lock`.
It opens descriptor-bound nonsymlink ancestors and a same-UID, single-link,
non-group/world-writable regular lock, with exclusive creation if absent and no
truncation. It retains device/inode proofs for the parent, project and lock;
replacement fails even for a byte-identical project.json. The manifest binds its
original device/inode/UID/link count; owned fixture/home/project parents and staged
upload directories must retain the current UID, and manifests, registries and
staged files must be regular same-UID single-link files. A separate nonblocking descriptor must observe actual flock
contention before a held acknowledgement. No registry, source recording or
application data is edited. Release unlocks/closes only the helper's own file
descriptor and never deletes the lock path.

The controller uses private bounded NDJSON pipes with a random per-run nonce,
monotonic message sequence and an exact operation set: bind, status,
root-drain-once, release or abort. Receipts retain the nonce digest, not the nonce.
Both endpoints reject malformed UTF-8, duplicate JSON keys, nonfinite numbers and
unknown fields. The controller validates the complete state-specific ACK schema,
including nested evidence, before retaining it or accepting a release witness.
Only one drain may be attempted. The helper has an absolute maximum 45-second
hold, and an independent deadline thread releases its own flock even if a local
observation stalls. This grants no process-signal authority. EOF, invalid messages,
expired deadlines or uncertain controls release the lock and remain failures.

Before the actual file-chooser submission, the controller requires the held
acknowledgement. It captures the real renderer import initiation and matching 202
job UUID, then the same active `checking_duplicates` job with `monitor_alive:true`,
`catalog_committed:false` and no job warnings. A held job does not yet persist
`source_sha256`: the controller/helper instead hash the exact owned staged upload
named by that job and compare it to the sealed H5. The eventual terminal job must
bind that same source hash. This proves an accepted asynchronous monitor, not a
scientific importer child, child lease or import transaction barrier.

The strict control targets only the proved root service's
`POST /api/desktop/drain`, with empty JSON. It does not invoke
`ServiceSupervisor.drain()`, which adds stop/resume operations and hides raw error
responses. Before reading a private capability, the source helper proves the
owned root and child PID/creation-time/executable/parent/UID, exact startup
arguments, session and the exact singleton 127.0.0.1 listener set against the
run's registries. Additional or nonloopback listeners fail admission. It checks
actual HOME and effective preferences (explicit RIEKE_PREFERENCES_DIR or the
HOME/.rieke-os default). psutil materializes an environment mapping for these
checks; only the two isolation fields are extracted and that mapping is discarded.
After identity admission, a separate transient read extracts only
RIEKE_DESKTOP_CAPABILITY. Neither mapping is iterated, logged or returned, and the
capability stays solely in helper memory.
Fixed authenticated health reads bind the project through the child health; the
root health correctly has a null project identity. Only root/child health and
child job reads accompany the one root drain. No proxy, redirects, alternate
host, generic URL, pause, resume, stop or child drain operation is supported.

At least 25 seconds of held time must remain before sending drain. The raw HTTP
response has one absolute client deadline of at most 10 seconds and bounded
headers/body; a peer dripping bytes cannot extend it. Success requires HTTP 409,
`ready:false`, `busy:true` and exactly the known active-scientific-operations error.
At least 10 seconds remain for postproof and release. A generic 409, missing busy
flag, successful drain, changed service/job/lock, early release or timeout fails.
A client timeout **does not mean server cancellation**. Never retry an uncertain
drain. Preserve that uncertainty, release the owned lock and attempt the existing
single ordinary-Quit cleanup. Missing helper release/exit or app cleanup proof
retains failed receipts and owned resources; no force-stop fallback exists.

After the refusal, the same job, lock, project services and native ownership must
remain present. Commanded release is acknowledged and the helper exits normally
before import completion is accepted. The existing all-63-epoch import,
selection/trace, group tags, SQLite/MAT downloads and independent readback then
run unchanged, followed by ordinary Quit, cold reopen and final cleanup.
Empty import-job warnings remain distinct from the one expected data-store parser
`experiment_identity_restored` warning. Both assertions remain intact.

The distinct `disco-organization-writer-drain` v1 receipt replaces only the
baseline import step name with `writer-drain-import`, retaining its control and
helper evidence separately. It does not satisfy the old coverage adapter or
qualify interrupted import, included-only export, performance or release. Two
fresh reviewed repetitions are required for scenario acceptance. The source-only
controls are `desktop/tests/organization-writer-drain.test.cjs` and
`python/tests/test_organization_fault_controls.py`; they use owned fake native
surfaces, files, pipes and loopback HTTP servers, never a real app or database.

## Task05 live selection and frozen browsing: gate version 5

`--scenario live-complete-selection-frozen-browse-v1` selects the inert
`organization-source-boundary.cjs` helper through this same runner and reviewed
owned staged-generation launcher. It never creates another launcher. The receipt
is `disco-organization-source-boundary` version 1, with its own 16 named steps;
it cannot satisfy the organization baseline or mask coverage adapters. Version 4
requires the separate writer gate and selector. Baseline v1/v2 and mask v3 behavior
remain unchanged. The ten-minute work and eleven-minute controller caps remain.

On first launch and cold reopen, v5 binds the current owned service before
attaching its renderer observer. It uses the existing read-only canonical-record,
PID/birth, source/version, executable/entry, direct ancestry and loopback-listener
proof under the same bounded startup window. Its receipt records this as
`boundary_service_bindings`. An early request therefore captures the validated
current session at initiation; later binding never relabels captured requests.
This admission check does not add mask request ledgers, completion fences or
request-failed policy to v5. Default baseline launch ordering remains unchanged.

This scenario requires the complete version 2 source/runtime gate, with version
5, exact `scenario: "live-complete-selection-frozen-browse-v1"`, and
`control_authority: ["ordinary-ui-pinned-selection-frozen-browse"]`. Add only
`desktop/e2e/organization-source-boundary.cjs` to the reviewed harness-file set.
Also provide the closed `second_fixture` object:

```json
{
  "directory": "/canonical/owned/sealed-second-fixture",
  "namespace": "db649560-152a-5fa9-9975-1046efab2e73",
  "fixture_receipt_sha256": "reviewed SHA256",
  "oracle_sha256": "reviewed SHA256",
  "h5_sha256": "reviewed SHA256"
}
```

The first fixture is the retained namespace
`7d0b2031-230f-4d74-9ee2-2064df325fdc`. The second namespace is UUIDv5 of the first
namespace with name `task05-native-second-recording-v1`. Generate it only under a
separate parent-approved fixture stage using the unchanged donor-free generator
and strict pinned-parser preflight. This harness only reads existing sealed
inputs. It requires both receipts to bind the reviewed generator, disjoint
scientific identities, different H5 hashes, the same recorded Protocol ID and
the original 63-epoch/2-cell/256-sample/10-kHz/pA oracle. Equal labels, timestamps
and sample values are intentional; UUIDs and source hashes identify each input.

Before the second chooser, Task05 copies sealed B exclusively (no link or rename)
to the fresh owned run root's `task05-input/synthetic-task05-b.h5`, using
`COPYFILE_EXCL` and mode `0400`. Existing staging is refused. The canonical,
regular, single-link file must hash to sealed B before the chooser and at final
immutability; fixture refresh preserves its witness. Sealed A/B remain unchanged.
This fixed basename avoids the product's intentional experiment-name collision
refusal when both original fixtures are named `synthetic.h5`.

After B completes, the managed-library verifier requires exactly the sealed A
and B hashes in the registry. It independently checks both canonical source
paths, file hashes, library ownership and sole owned-project consumer; a third
or foreign entry fails. The B job's storage receipt must identify B. This bounded
companion-source option requires B at `recordings/<B-sha>/synthetic-task05-b.h5`
and A at `recordings/<A-sha>/synthetic.h5`, with no arbitrary basename option.
It is used only by the v5 second-import step; default
baseline and first-import verification still require exactly one source.

Ordinary UI imports A, runs an empty-All search and saves that selection through
Export → Create pinned protocol. It verifies the saved selection's full immutable
recipe against A before creating the pin. The new Main recipe keeps the All
predicate; the separate protocol definition retains its acquisition-protocol
equality query. Scientific pin creation is distinct from its sidebar shortcut.
Two cross-page selections expose Select all (one selection does not show that
control). Complete selection requires both real 60/3 page receipts under stable
query/selection/binding authority. Select all is clicked exactly once per
live visit. While inspecting that completed selection, the harness uses
ArrowRight only on closed Main branches with the exact date, acquisition
protocol and cell source values. Clicking a cell header targets Whole cell
tags and clears Main's explicit selection. Ordinary page buttons remain
unchanged. The active Main owner, both finished renderer receipts and the
visible 63-epoch and two-cell selection metrics are checked around every
selected page and after expansion. Missing selection is a failure and never
triggers a second Select all. Compact key transitions accompany the selected
DOM witness. The refusal ledger can retain a closed stage and visit, bounded
page/selection counts and local source coordinates without raw DOM or stack
text. Visible hierarchy UUIDs and selected states
are collected across cell A's 60/1 pages and cell B's 2 rows. Because hierarchy
styling also marks the focused row, the documented ArrowDown inspector shortcut
moves focus without changing targets. The cell list's public current-row marker,
bound to its renderer page, proves the new focus. While the live Main Epochs
list is still active, the harness verifies the finished and decoded cell page,
then clicks the ordinary Collapse all button once. The single date and both
cell disclosures must remain mounted with no open branches, mounted page
nodes, epoch rows or list errors. The current selection must remain 63 epochs
and two cells. Only then may Split tree replace the list. The selected DOM
artifact and live receipt retain a bounded `list_collapse` witness with the
focus request identity, session, transition and counts. The former focus must
still be selected in the hierarchy. This proves the final
63-UUID selection, not absence of transient partial publication.

UI import B must leave Main at A63 and produce pending B63. Opening Workbench
prepares a candidate through its renderer queue fence. The underlying combined
recipe has A+B126; the visible incoming scope must contain exactly B63. Tree and
epoch-list reads bind the exact candidate root and scope revision, never live
Main or a different candidate. This scenario does not select an incoming subset,
so no selection token or presentation key is admitted as read authority. Live
membership Select all/Remove controls must not appear in the frozen browser.
Main/Workbench returns and cold reopen repeat the identity checks.

Before arming that window, Task05 finishes ordinary Main entry through Inspect
and Split tree. Sidebar `aria-current` alone does not establish readiness: the
retained Main descriptor, hierarchy restoration and epoch page can still start
reads while the next Playwright click waits for actionability. A bounded Main
readiness barrier requires the active visible Inspect panel, a settled enabled
hierarchy with the exact A anchor page, and completed renderer descriptor/tree/
list responses in the current admitted page and service session. Request-finished
and decoded-response completion are both required; outstanding Main reads block
arming. A controller readback supplies the comparison identity only.

Only during Main entry, after Inspect and Split tree and before navigating the
A leaf, the same bounded hierarchy helper used by reopened inspection may click
Show tree once. This requires one enabled control under the exact stale-root
alert, the active visible Inspect panel and current pin, no other alert, busy
state or preparation, and a completed same-page renderer POST for that pin's
unfiltered revision-bound root in this transition. The response must be HTTP
409 with code `stale_tree_revision` and the exact visible metadata or membership
message. The transition saves `*-main-stale.json` before the click and rechecks
the evidence. A fresh unpinned root and the latest A leaf must then succeed
under one new tree revision. The Main readiness receipt includes the stale,
root and leaf request identities and response hashes, session, transition and
click count. A second stale error, a preparation request, changed authority or
a missing fresh leaf blocks arming. Other navigation and the frozen window
never acquire this recovery action.

The cold reopened-main live visit uses this same bounded Main gate before
starting selection. Observation begins immediately before reopening the
project. The admitted page and service must both differ from Main return.
Only the new page and service may supply receipts, including any automatic
restoration before the pin click. The hash-bound receipt records both
sequence boundaries and identifies pre-pin reads. After any verified stale
root refresh, traverse the first A page then its tail, even if a saved tail
was already visible alongside the second cell. Require a new tail receipt
after the first page and the complete current renderer and DOM proof.
Cold live entry admits no cancelled reads or selection receipt substitution.
The later reopened-frozen gate remains separate. Before the cold Inspect
visit, wait for the active restored Workbench, visible Incoming browser
and current pin. Capture the new session's automatic HTTP evidence as
`reopened-automatic-bootstrap.json`. Require exactly one queue GET
(limit 20), one candidate context GET and one preparation POST, in that
order, after the reopen boundary. The context and preparation requests must
each use include_initial_page=true. Require finished transport and decoded
success for all three, recording IDs, terminal order and hashes. The exact
POST body and result must match the queue revision and pending 63/2 counts.

Validate both bootstrap projections against the current project, profile,
pin, binding and saved candidate. Require agreement on scientific authority,
including current scope and generation, B's ordered first 60 and both cell
counts. Independently verify the saved candidate recipe, all 126 A+B UUIDs
and both source hashes. The new session can have a different scope from the
old session. Prepare replay may omit fresh-v1 and retain a historical outer
context. Only the current response's bootstrap.context supplies that read
authority. Presentation tokens need not coincide. A prior-session response
can never qualify.

Task05 Main entry accounts for two narrowly defined cancellations before
arming. Both require the exact Playwright failure code `net::ERR_ABORTED`,
no response event or decoded body, and earlier request and terminal order
than the matching finished renderer read on this page and service session.

* At most one earlier counts-only A anchor POST with the same pin and splits,
  no filters, empty path, offset zero and limit 60 may precede the proven
  stale-root 409 and matching visible alert. The stale receipt keeps its
  failed transport state separately. It cannot witness the recovered tree.
* At most one auxiliary cell GET may be cancelled if a later identical URL
  returns the fully validated A cell page in this transition. Both requests
  must precede Show tree if recovery is needed. The Main readiness receipt
  lists the failed transport separately from the successful auxiliary read.

Neither case retries a request. Unconfirmed failures, response-bearing errors,
other failed Main descriptor, tree or list reads and post-refresh cancellations
block readiness. The latest successful global list, exact tree and descriptor
are still required. The frozen window has no cancellation exception.

The descriptor binds project, pin, saved revision, query revision and binding;
the ordinary renderer list must return A's exact last page at offset60, limit60,
total63 with the same query/binding. Its query permits only the Inspector's
ordinary offset/anchor and optional include_cells=true/cells_limit=200 fields;
Select-all selection_receipt, cell-specific and filtered reads cannot substitute.
The latest non-cell page remains mandatory. If the last non-cell request
is the just-verified Select all pair's second receipt after deselection,
the same live Main Inspector must navigate Previous epoch then Next epoch
(61 → 60 → 61 of 63) before arming. Each step requires a new ordinary
renderer offset page and new A hierarchy anchor response, exact ordered
membership, current binding and query, matching tree revision, visible
focused A leaf and visible hierarchy page. Record both steps' IDs and
response hashes with the prior selection IDs. The final pair must remain
latest at readiness. No selection receipt may stand in for either page.
No retry, selection or filter change is permitted during this navigation.

After verifying Previous epoch, allow at most five seconds within the existing
workflow deadline to observe Main trace settlement before Next epoch. Inspector
delays neighbor warming by 180 ms. Require a stable observed request sequence
for 400 ms after the last pending transport or body decode. Cache hits may
produce zero new requests. Require every new renderer trace on this page and
session to finish with HTTP 200 and a decoded recording A page member, stream,
source and exact 256 analytic samples. Retain observed trace request IDs,
epoch IDs and response hashes separately. Failed transports remain failures
even after HTTP 200 headers. Recheck visible position, selection owner, pin,
page and tree proofs, button state and sequence before clicking Next once.
This bounded observation cannot prove that a new request will never start.
The separate focused trace and visible cursor assertions remain required.

A later auxiliary cell page must
independently match its exact A cell UUID, offset, limit, total, epoch IDs,
query revision and binding, with completed transport and HTTP 200. Its request
ID and hash are recorded separately. The visible navigation must show Epoch 61
of 63 matching epochs with no cell-focus chip.
The live tree carries its actual tree revision and exact A leaf page; no invented
live-tree query/binding fields are assumed. Matching same-session receipts may
be reused only with unchanged current visible identity and no outstanding Main
reads; cold sessions require their own observed receipts. New Main requests
while saving the compact, hash-bound per-transition `*-main-ready.json` witness
prevent arming. The `main-ready` marker precedes the unchanged strict window and
Workbench click. No sleep, network-idle condition or live-route exception is added.

The frozen observation window begins before the Workbench click. A new
prepare/context response must carry the closed `workbench_initial_page`
bootstrap, with the exact project, protocol, candidate root, scope revision,
binding and original B first-60 membership plus both cell counts. The context's
candidate recipe hash must equal the independently read A+B recipe content hash.
The bootstrap is retained as request/session/hash evidence even when Inspector
consumes it without a second page fetch; a same-session return may reuse that
already validated witness. Opening and subsequent list responses are both
checked for exact B membership.

For reopened-frozen, prefer a new validated post-click prepare/context
response if present. A queue refresh needs a corresponding bootstrap.
Refuse ambiguous, changed, pending, failed or late authority. Otherwise
require unchanged same-page and same-session ownership, the active visible
Incoming browser, a new global B offset-60 page with both cells, all three
new cell pages and the prepared trace of B epoch 62. Check each page against
the automatic projection's exact revision, generation, binding and ordered
membership. Repeat the independent saved-recipe check. The receipt labels
the earlier HTTP witness explicitly. No claim is made about internal React
state. No pre-click request supplies post-click navigation coverage.

Actual request initiation in that window rejects global epoch detail/metadata,
live tree/list and foreign-protocol navigation immediately. Completed requests
must match the candidate authority or an explicitly classified endpoint role:
the current pin's workbench queue/preparation/context, saved tree-layout read,
catalog overview read, or a candidate-bound prepared trace. These classifications
describe source-defined endpoint contracts; they do not infer React component
ownership from URLs. Unknown scientific routes fail, including failed or
unclassified navigation; no broad background-request exception is granted.

The first frozen visit uses ordinary mouse clicks on both B cell branches.
A cell click expands its branch and targets Whole cell tags using the first
epoch returned by the candidate tree. The visible browser, date, cell UUID,
block UUID, branch path, counts, tree revision and renderer authority must
match B. Each click temporarily admits exactly one project-wide display
read, a bodyless queryless GET of `/api/epochs/<first-epoch-uuid>/annotations`
from the same renderer and service session, with no redirect. Only this
specific read of shared tags and the registered cell count has that role.
Its request must follow the exact candidate leaf request for the clicked
cell in that action. Both must finish with HTTP 200 and decode before
the next gesture. The leaf must carry the exact offset-zero B page,
binding, scope and revision. For these untouched synthetic cells the
annotation response must contain only the same epoch and cell UUIDs,
empty direct, inherited and effective tag arrays, empty epoch and cell
revision maps and the registered count of 61 or 2.

The visible Cell details panel must independently show the correct dated
cell, matching count, Tag cell control, exact whole-cell count and empty
Cell tags. The observer saves both compact display proofs separately and
rechecks them during the frozen audit. These reads never supply membership,
navigation, metadata, trace, selection or mutation authority. Unknown,
unarmed, duplicate, redirected, missing, failed and late reads fail closed.
The generic global navigation refusal remains in force.

The observer starts at the unique visible Recording hierarchy inside the
Incoming browser. At each level it matches exactly one direct branch button
by the source field and value in its title, then checks those title lines,
visibility and enabled state. It descends only through that button's parent
and its one visible direct child group. The expected epoch or retained tail
must belong to that exact group. Candidate request and membership checks
remain independent of the DOM selector.

On both subsequent frozen visits, Collapse all closes retained branches
when needed. ArrowRight must expand closed branches in the active Incoming
hierarchy without targeting Whole cell tags. No display exception applies
on these visits. The observer verifies closed-to-open transitions and retains
the branch request IDs and hashes. A retained tail page may use its ordinary
Previous Epochs page button. Baseline and unselected Main navigation retain
their click path.

After the B ordinal-60 trace on every frozen visit, the Epochs list opens
the other cell first. A plain row click moves focus and the temporary
highlight to epoch 62 of 63. The original cell can then be opened without
targeting Whole cell tags. The harness verifies finished candidate list
receipts for all three pages, exact membership and focus, and all 63 explicit
selection switches off. It never clicks an annotation editor or switch.

For the 61-epoch cell, first verify the ordinary offset-zero candidate
receipt and ordered first 60 members. Scroll the stable, visible and
enabled Inspect row 60 into view once. The renderer can automatically
mount the next page on intersection, focus or retained navigation.
The transient Load more epochs button is never clicked. Record whether
the current visit's offset-60 read started before the scroll. Require
finished transport, HTTP 200, the exact scoped cell query and one expected
epoch at offset 60, visible enabled Inspect rows 60 and 61 under the
same cell and exactly 61 mounted rows. No retry or controller fallback.

A retained hidden trace must never supply the canvas or cursor witness.
Task05 binds Main to the active visible Inspect panel and Incoming to the
unique visible Incoming browser in the active Workbench panel. The selected
tab, current pin, project, service session, page, binding and applicable
candidate revision and scope must remain current. Inside that panel's
visible inspector the harness clicks the exact ordinal-60 hierarchy leaf,
requires Epoch 61 of 63 and one visible Recorded response viewer, and checks
its nonempty base canvas. Loading, previous paint and error states cannot
qualify. The same viewer must retain the enabled exact-sample cursor at 17
and a single visible recorded readout with sample 17, time 0.0017 s and
response 60.06640625 pA. A second active viewer, stale owner or viewer
replacement during readback fails. No hidden label or page-wide canvas can
satisfy these checks.

Each trace witness binds epoch, stream and source hash as well as all 256 exact
analytic values and the visible sample-17 cursor. Frozen prepared traces use
their published display context. The helper independently decodes the existing
DTF1 single-window binary64 framing with strict header, padding, length, identity
and finite-sample checks; it never falls back to a controller read or JSON after
a malformed binary response. Request observation requires same-page initiation,
owned origin and session, distinguishes controller reads, and bounds metadata
and response bytes. Compact UUID/request/hash witnesses are retained; raw API
contexts containing local author display names are not written to evidence.

Task05 also retains a diagnostic-only request ledger before classification,
including refusals. It records exact admitted service session, a local identifier
for the already bound page, phase, monotonic observation order/time, method,
redacted URL/body structure and body digest. Main-entry transport records
link diagnostic and observer request IDs with terminal order, finished or failed
state, response presence and numeric HTTP status where available. Only the
exact cancellation code is retained. Other failure reasons are recorded as
unknown and raw error text is omitted. Semantic protocol/scope UUIDs remain;
unknown/token-like fields are hashed as whole values before type or nested-field inspection.
Only closed route literals and scientific UUID positions remain in URL paths;
unknown components and script paths are hashed for mapping against sealed assets. Headers, cookies, raw
response contexts and request credentials are never collected. Metadata is capped
at 2 MiB and 2,048 entries per category; bodies over 64 KiB are digest-only,
structures cap depth/entries, and initiator stacks cap at 16 frames.

A passive public CDP session on that same page enables Network events only and
detaches on closure. Attachment is idempotent per page/session, including pending
calls; a different session retires the prior observer and cannot reactivate it. Its browser request/frame/loader IDs, timestamp and bounded
initiator frames support diagnosis; missing instrumentation grants no authority.
Correlation requires one unique matching request in both directions with the
same session/page/method/URL digest/body digest. Missing POST bodies, duplicates
and cross-session/page observations cannot qualify a match. Local page IDs and
initiator stacks are observations, not proof of a React component's ownership.
Synchronous markers surround existing pin and Workbench actions, incoming-browser
visibility and context validation; they add no UI wait or asynchronous DOM probe.

When a frozen visit fails, the diagnostic ledger includes a closed stage
name and up to four available line/column coordinates from the two local
harness files. This diagnostic record omits raw stacks, error text, arguments,
URLs and absolute paths. Missing frames confer no authority. The original
workflow rejection still propagates.

On failure, `task05-refusal-ledger.json` is exclusively written and hash-bound
within the existing shared five-second diagnostic deadline, before sanitized DOM
capture. Write failure or timeout remains unavailable/unsealed and cannot block
ordinary Quit past that bound or erase the original failure. The same frozen
request guard still refuses unknown/live routes immediately and permanently;
neither this ledger nor apparent transition timing permits reclassification.
The existing zombie/isolation observation and cleanup assertions are unchanged.
Baseline and mask paths do not attach or persist this Task05 diagnostic observer.

No merge, finish-review, curation, fault injection or signal authority is added.
No stale/partial-response native fault is induced; negative controls remain
source evidence. New fixture/package/gate approvals, final integrated source and
production frontend provenance, runtime audits and native cleanup are required
before execution. Source implementation does not require that future package to
already exist. Run the affected native workflow before matched performance or
final qualification; two distinct owned native repetitions remain required.

Focused source checks are
`node --test desktop/tests/organization-source-boundary.test.cjs desktop/tests/organization-provenance.test.cjs`.
The merged observer composition is covered by
`desktop/tests/organization-source-boundary-integration.test.cjs`: v5 retains its
bounded binary decoder, baseline retains JSON observation, and only mask v3
acquires mask lifecycle/fence requirements.
They do not launch an app, generate a scientific fixture, or establish native
qualification. Retain failed native receipts and apply the existing orderly
shutdown/ownership/evidence/cleanup contract without weakening any assertion.

## Interrupted import recovery

Only a separately approved v8 gate may select
`--scenario interrupted-import-recovery-v1`. Require the exact two v7 receipts
and their mask and writer prerequisites, the pinned bb69c7ec package and fixture,
a fresh isolated home, independent Standards and Spec reviews of the source and
the exact invocation, explicit user authority and coordinating parent approval.
A prior run, this document and a passing source suite confer no authority.

Before 10 seconds of advisory lock ownership, verify one accepted synthetic job,
its waiting child connection, inherited lease and process ancestry. Seal the
monitor's Darwin audit token, consume the gate once, repeat the checks and
request SIGTERM once for that monitor alone. Check the importer descriptor's
device and inode and the exact process list for the lease before and after
monitor exit. This corroborates the denied lock probe without assigning kernel
lock ownership. Check the controller and open command pipe again immediately
before delivery and database retirement. No PID fallback or retry is allowed.
Require kernel exit notice, authenticated recovery state, monitor absence,
verified adoption by launchd, continued child wait and denied exclusive lease
before 18 seconds. Confirm lock release and connection closure before 20 seconds.

Require refusal of stale authorization and drain. Verify committed child progress,
child absence and exclusive lease acquisition before using the pinned production
database shutdown implementation. Verify clean shutdown and stale service removal.
Use ordinary Quit, then a new session and visible project reopening. Check the
interrupted follow-up and committed import together without acknowledging the job.
Verify one recording, two cells, all 63 epochs, tags, traces, selection and both
export readbacks. Require final ordinary Quit, immutability and independent exit
audit before disposal. Repeat on a distinct fresh project for matched evidence.

On ambiguous delivery, ownership, release, completion or shutdown, retain the
receipt and synthetic fixture. Never signal another process or force-close.
Review any necessary recovery separately. This covers the committed-child case
only. An interrupted job alone cannot establish scientific recovery.

### First exit after loss of the monitor

The first ordinary Quit in v8 specifically tests interrupted view persistence.
The renderer's import queue still awaits the dead monitor. The draft session
rejects a busy flush. Require an unchanged, project-scoped empty overview draft
from before submission, no other observed API writes during the fault, the
exact view-only warning and a services_closed record with drafts_saved false.
Any warning about accepted writes fails. This exit is explicitly unclean.
Record it separately after exit zero, full process and admission retirement,
empty backend registry and clean database checks. Do not remove the marker.
Require unchanged bytes just before relaunch, then a freshly owned replacement
registry without a quit marker, a new root process and recovered scientific
readbacks. Final ordinary Quit must remove its registry. This test cannot
qualify saving the latest view during monitor loss.

During graceful database retirement, an already verified database may close
its listener before the process exits. Require the exact shutdown publication,
absent child and monitor, revalidated helper and process identity and no new
endpoints. Retain the observed rows and require independent actual absence.

### First-session background tag checks

The renderer can POST a tag scan every three seconds. A scan can apply changes
to an exported dataset. During the import observation, admit only a request
from the exact project frame with an empty object and a completed idle response
showing no exports, receipts or tags. Resolve pending scans before requesting
interruption. A connection refusal after requesting interruption remains
provisional until successful helper retirement proves that service is gone.
Reject unknown routes, redirects, non-idle results and ambiguous transport.
Retain outcome counts without recording private request data.
