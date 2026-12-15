# Retained tooling navigation

This directory owns development checks, build/release controls and qualification
evidence. Keep its existing entrypoint paths. The meaningful subfolders are
[metadata qualification](metadata_qualification/README.md) and
[UI checks](ui_checks/). Root-level tools retain their explicit command names;
there is no shared application service or new package interface here. This guide
adds navigation, not permission to run a build, benchmark, browser or native job.

For application ownership, use the [architecture map](../ARCHITECTURE.md),
[adopted contracts](../docs/architecture/0.1.8-first-port-slices.md) and
[existing ledger](../docs/architecture/core-module-ledger.json). Check the tool's
source and its linked tests before changing arguments, result formats, errors,
process lifetime or artifact identity. Preserve raw failure evidence. Do not turn
an unavailable prerequisite, partial run, skipped case or timeout into success.

## Architecture and benchmark commands

| Start here | Interface and ownership |
| --- | --- |
| [architecture_guard.py](architecture_guard.py) | `check`, `plan`, `test`; consumes the [adopted catalog](../docs/architecture/adopted-port-checks.json). `check` validates references/import rules; `plan` selects mapped contracts using explicit ancestor `--base`/`--head` or diagnostic `--all`; `test` actually runs mapped suites. JSON status, source hashes and nonzero failures are part of the interface. |
| [architecture_module_policy.py](architecture_module_policy.py) | `validate(root, catalog)`, `inputs(root, catalog)`, `check(root, catalog, node)` support the guard's frontend ownership rules. This is a syntactic review aid, not a security sandbox or scientific authority proof. |
| [benchmark.py](benchmark.py) | `run --output`, `gate RECEIPT --commit --app-version [--release]`, `compare BASELINE CANDIDATE --output`. Owns the fixed suite, receipt validation and comparable-source/environment gate; failed workers write incomplete evidence. |
| [benchmark_everyday.py](benchmark_everyday.py) | `iteration --baseline-source --source-root --output`, `run --source-root --output`, `compare BASELINE CANDIDATE --output`; actual million-record synthetic query stress, serial matched sources and explicit admission seams. Required with core after every app update; follow the canonical guide. |
| [benchmark_workflow.py](benchmark_workflow.py) | `run --source-root --output [--protocol-epochs N] [--runtime production|development]`, `compare BASELINE CANDIDATE --output`; fifteen fixed browser action variants, three ordinary samples and exact correctness checks. Production React bundles use the exact owned shell and existing Vite API proxy; action medians and trace endpoints gate comparison. Explicit development runs are diagnostic-only; `--profile` requires `--runtime development` so React Profiler remains real. Build/source hashes are per-source provenance; production gate comparisons require fresh matched runs. Default active protocol is one million; CI uses 20,000 within an actual million-row project. Exact protocol sizes must match. `--suite app` is the separate diagnostic full-App decoupling track (real `src/main.jsx`, request counts/bytes, trailing reads; its own registry entry). Follow the canonical guide and retain unmeasured scenario limits. |
| [benchmark_prepared_geometry.py](benchmark_prepared_geometry.py) | `pair --baseline-source --source-root --output`, `compare BASELINE CANDIDATE --output`; paired three-sample-per-source canonical prepared geometry lane (standalone `run` is diagnostic), real 1M-sample gzip64 H5, sealed index and production React with SQL doubles. Host-compiled native ABI 4 is mandatory. Exact geometry and cursor oracles, owned cleanup, immutable comparable sources and the registry workflow tolerance are required. Desktop deployment policy and fifteen legacy actions are unchanged. |
| [benchmark_routes.py](benchmark_routes.py) | `run --source-root --output [--profile NAME]`, `pair --baseline-source --source-root --output`, `compare BASELINE CANDIDATE --output`; million-epoch backend route track (production Flask routes, real sealed metadata index, SQL doubles, no H5/traces/browser). Each case records one cold and three warm samples plus a separate cProfile counting pass (attestations, generation reads, SQLite statements, deep copies, witness/marshal calls, bytes). Profiles 1M/1M, 1M/20k and 100k/100k show flat versus growing work. Diagnostic only; not part of the required CI families. |
| [benchmark_ci.py](benchmark_ci.py) | `resolve`, `run --family backend|browser`, `aggregate`; resolves immutable source roles, schedules distinct SHAs serially within each family, preserves byte-identical role aliases and requires complete passing family evidence. It orchestrates existing benchmarks without changing their receipts, cases or thresholds. |
| [benchmark_native.py](benchmark_native.py) | `--evidence-root` with attachment arguments or `--verify`; binds immutable native research evidence and preserves the measured commit. An attachment does not grant release qualification. |
| [verify.py](verify.py) | `doctor`, `plan`, `run` and `compare` orchestrate existing owners. [`validate-plan`](#unified-verification-and-saved-plans) checks saved PR plans without executing checks. [`scientific --profile --expected --output`](../docs/dev/scientific-coverage.md) validates retained coverage without launching native work, qualifying a release or clearing pending PR requirements. |
| [integration_scope.py](integration_scope.py) | Keeps the native/install/pages selector and authorizes caller/event/run identities for [shared CI plans](#ci-shared-plan-binding). It performs no remote evidence validation or scientific execution. |

Mapped Python and frontend test workers have a 600-second limit; desktop workers
retain 180 seconds. A timeout fails with partial output and the selected command
in its receipt. These worker deadlines are independent of benchmark timing gates.

The plan additionally reports `documentation_only` for a nonempty committed diff
containing only Markdown. CI keeps catalog/reference validation and skips behavior
and million-row jobs in that case; mapping remains visible in the plan. Unknown,
code, configuration and harness changes retain the conservative checks. Manual
publication qualification uses `workspace-ci` with `full_checks=true` and the
million workflow on the exact source SHA; a scoped PR plan cannot substitute.
Backend and browser families run on separate hosts but keep their own baseline and
candidate measurements together. The final aggregate and both family jobs must
succeed. Superseded automatic PR runs may be cancelled; explicit qualification
runs remain independent. Same-SHA reuse is confined to one family/run and preserves
raw receipt bytes; cached timing verdicts never qualify another source.

The guard uses Python, local Git history, the existing Node import parser and
frontend dependencies for JavaScript checks. `RIEKE_TEST_DOM_MODULE` must be unset
for frontend guard/test execution. Missing catalog paths, unknown fields, invalid
ancestry, forbidden dependencies and failed mapped tests must remain failures.
Source-hash validation and a passing import guard do not establish behavior.

Reviewed Python AST hashes use `canonical_reviewed_ast`: the existing Python
3.14 catalog encoding, independent of the checking interpreter's `ast.dump`
defaults. It omits empty list fields and declared optional None fields while
preserving literal empty-list nodes, literal None, nonempty fields and order.
Both reviewed-use and dynamic-loader sites use this encoding; source-byte,
selector, provenance and owner-byte checks remain unchanged. Do not regenerate
catalog AST hashes merely because the checker runs on another Python version.

Existing source-checked command example, from the repository root:

```sh
python3 -B tools/architecture_guard.py check --language metadata
```

This selects catalog/reference validation; it is not the complete language/import
or behavioral check. For change selection, use `plan --base` with the actual
reviewed ancestor, inspect its mapped work, and only then use `test` within the
authorized scope. Do not use `--all` as an incidental substitute for that review.

The [guard tests](../python/tests/test_architecture_guard.py) include
`ArchitectureGuardTests.test_plan_requires_explicit_valid_ancestor_and_maps_renames_and_deleted_paths`,
`test_mapped_command_runs_behavior_and_propagates_failure` and
`test_dirty_unknown_zero_and_nonancestor_bases_never_produce_empty_green_plan`.
Frontend parser/private-import cases live in
[architectureImports.test.js](../workspace-app/src/architectureImports.test.js) and
[architectureModulePolicy.test.js](../workspace-app/src/architectureModulePolicy.test.js).

Read the canonical [benchmark guide](../docs/dev/benchmarks.md) and
[registry](../benchmarks/registry.json) for the pinned Python/Node/dependency profile,
fixture identity, serial worker limits, commands and unsupported release cases.
After every app update/implementation iteration, run the fixed core correctness
suite and the guide's matched everyday-million iteration against both the pinned
regression baseline and previous iteration. Preserve clean immutable baselines,
raw results and failures; missing/failed/incomparable evidence is not green.
The stress lane does not establish native/UI/recovery or release qualification.
Do not create another registry or infer per-tool performance from relocation.
[BenchmarkTests](../python/tests/test_benchmark.py) checks missing/failed samples,
stale/dirty/tampered sources, incompatible environments and incomplete worker
receipts. [NativeTests](../python/tests/test_benchmark_native.py) checks attachment
tampering and prohibits transferring evidence by moving production into docs.
The [preload test](../python/tests/test_benchmark_preload.py) covers the existing
frontend test environment contract. These are evidence-validation tests, not
instructions to execute benchmarks or native attachments now.

## Unified verification and saved plans

Before frontend source verification, run `npm ci --prefix workspace-app` and
`npm ci --prefix tools/epoch-types --ignore-scripts` at the repository root.
`verify.py doctor` checks that the local compiler file is present at its canonical
path. The [epoch source test](../workspace-app/src/epoch-browser/AGENTS.md#checked-source-variants)
checks the compiler pin, package integrity declaration and loaded entry bytes.
The compiler remains outside the application and benchmark dependency trees.

`verify.py plan --base <ancestor> --profile pr` describes the existing architecture,
integration and release selectors, source/tree identities, policy hashes, command
descriptions and pending requirements. Its `disco-verification` version-1 output
is the saved plan consumed by `validate-plan`; there is no separate CI plan schema.
The older core `plan.json` written by `run` lacks command descriptions and pending
requirements and is not an accepted saved-plan input.

From a clean committed checkout, retain the plan outside the source tree:

```sh
python3 -B tools/verify.py plan --base <full-ancestor-sha> --profile pr > /owned/plan.json
python3 -B tools/verify.py validate-plan --base <full-ancestor-sha> \
  --plan /owned/plan.json --sha256 <independently-supplied-plan-sha256>
```

The caller selects the immutable ancestor and expected digest independently.
Validation requires the current checkout HEAD and tree, clean Git state, identical
verification inputs, all selectors, the exact ordered checks and pending list,
and `profile: "pr"`. Unknown/missing fields and type substitutions fail. It
recomputes through the existing owners; it never runs the artifact's commands,
imports its code, resolves its harness paths or accesses a scientific project.

Only runner-location differences are permitted: the recorded canonical absolute
`harness.root`, the command/cwd paths derived from that root by the existing
command builder, and one consistent canonical absolute Python executable path.
The executable basename must be `python`, `python2`, `python3`, or a dotted version
such as `python3.11`. This permits location changes; it does not validate the
interpreter's version or environment. All other command tokens remain exact.
The current checkout's own `--root` restriction remains in force.

`validate-plan --github-output <runner-owned-file>` optionally appends the five
architecture selection booleans, native/install/pages booleans, canonical base,
plan digest and `plan_validated=true` only after successful validation. That output
must be outside the source checkout. It never exports artifact command strings.

Plan files must be canonical regular files without symlinks, at most 4 MiB.
The reader binds every ancestor using a no-follow directory descriptor and opens
the regular leaf relative to that descriptor. Replacing a not-yet-opened component
with a link is rejected; replacing an already opened parent cannot redirect its
child read. Cyclic links return the same JSON failure contract as other bad paths.
The reader rejects missing/empty files, special files, duplicate JSON fields,
nonfinite numbers, malformed JSON and digest disagreement. Exit 0 means only
that plan validation passed; failures return exit 1 with a JSON error. Success
retains `qualification: "none"`, `independent_review: "not-performed"`, all pending
requirements and `checks_executed: false`. No source/native/performance or PR
requirement is discharged. Hash agreement does not establish review authority.

Public CLI controls in [test_verify.py](../python/tests/test_verify.py) cover real
Git histories, normal/stacked/documentation selections, clone/interpreter
relocation, tampered commands and policies, stale/dirty source, malformed inputs
and non-execution. Migration task 04a is this local validation seam. Task 04b wires
the existing CI jobs to it as described below. Authenticated remote evidence and
independent current-head review remain separate task 04c work.

## CI shared-plan binding

For fresh integration runs, `integration.yml` authorizes the event and produces
one full PR plan. The artifact `disco-verification-plan-<run-id>-<attempt>` retains
`plan.json` and its validation receipt. Source and performance reusable workflows
require explicit base, plan SHA-256, originating run ID and attempt inputs. They
download that exact artifact and validate its bytes before publishing selection
outputs. The parent verdict requires both workflows to report the same validated
digest. Existing architecture-plan/performance-scope artifacts are still produced
by the architecture owner against the same canonical base; benchmark source roles,
pinned baselines, timing policy, native lanes and publication gates stay with their
existing owners. Artifact command descriptions are never executed.

`integration_scope.py --consumer integration.yml|workspace-ci.yml|everyday-million.yml`
uses the GitHub caller workflow reference and event, not missing input values, to
choose the path. The integration caller always requires bindings for its consumers.
Only direct supported source/performance workflow events use their standalone
path; an unknown caller fails. A manual integration dispatch still requires the
exact staged release-page ref, sole expected parent and nonempty README/CHANGELOG
changes. Direct standalone `full_checks` and qualification/diagnostic performance
dispatch behavior remain unchanged.

Fresh integration requires a full event-selected ancestor SHA. Missing, zero,
unavailable or nonancestor bases fail; there is no automatic `--all` fallback for
a bound PR plan. Standalone full-check entry points retain their existing fallback.
For PRs, checkout HEAD is the tested synthetic merge commit, whose two parents
must equal the event base and PR head. Those three identities remain distinct.
This is event binding, not a live server check that the PR still has that head.

The plan must originate in the current workflow run and attempt. GitHub partial
reruns retain outputs of successful upstream jobs; if those outputs name an older
plan attempt, this integration requires **Re-run all jobs** to regenerate the plan.
The error states that action explicitly. Future attempts and other runs fail as
well. This conservative restriction is intentional; no automatic rerun loop or
cross-attempt trust rule is added. Existing exact-tree post-merge reuse remains a
separate path: it consumes the prior verified PR proof and produces no new plan.

Documentation-only integration still validates the shared plan and metadata.
Source/performance workflow results remain required while their existing behavior
workers skip; README/CHANGELOG changes still select the pages job. A failed scope,
missing validation output or skipped required workflow cannot become green.

`test_verify.py` executes the actual YAML planning blocks on owned Git histories,
including staged dispatch and standalone full-check controls, without running the
described source/native/performance commands. `test_integration_scope.py` covers
caller binding, merge/event identity, stale/future attempts, malformed inputs,
workflow wiring and the verdict; `test_integration_reuse.py` retains the existing
exact-tree proof controls. These local tests do not establish hosted CI execution
or independent approval. No repository protection is changed, and no pending PR
requirement in `verify.py` is cleared by shared-plan validation.

## Bounded CI evidence transport

`desktop_source_ci.py` retains the existing publication/reuse transport owner.
`api(path)` runs only an explicit GitHub.com GET, with a 30-second deadline,
4 MiB response limit and 64 KiB error-output limit. It refuses duplicate JSON
fields and nonfinite numbers without exposing stderr or credentials. Archive
GETs have a 120-second deadline; the existing 16 MiB archive, 256 MiB exact
million-diagnostic archive and 8 MiB member bounds remain. A timeout fails and
reaps the owned `gh` process; unconfirmed cleanup remains a failure. Both pipe
reads and process exit are bounded, including a process that closes its pipes
before exiting. This transport does not run candidate code or artifact commands.

`api_pages(path, field)` accepts an unpaged endpoint and `artifacts`, `jobs` or
`workflow_runs`. It requires the GitHub `total_count`/array shape, reads complete
100-row pages within one 60-second deadline and at most ten pages, and rejects
missing/duplicate IDs, changed totals, truncation and oversized collections.
It cannot turn a partial collection into a successful result.

`artifact_bytes(repository, run, name, member)` is the additive raw-member seam.
It requires a complete expected run ID/attempt, repository IDs/name and head SHA;
uses complete artifact pagination; verifies the artifact's originating run,
repository/head identities and mandatory archive digest; and returns `(bytes,
artifact_metadata)` without extracting files or decoding the member JSON.
The returned bytes still need the existing strict saved-plan decoder and source
comparison. An attempt-suffixed artifact name is required but does not prove the
producer job's attempt or current PR identity. Those checks belong to the next
adapter, not this transport. No reviewed code may treat returned bytes as approval.

Existing `artifact(..., with_digest=...)` retains its parsed return shape,
optional digest compatibility, original member-byte digest and scoped archive
cache. Existing publication/reuse selection and qualification rules are unchanged;
they receive bounded GETs but do not implicitly adopt the new exact-run raw seam.
No new remote verification mode, reviewer authority or repository enforcement is
introduced by this transport step. Independent-current-head, native, scientific
and performance requirements remain pending in `verify.py`.

The [source-CI tests](../python/tests/test_desktop_source_ci.py) exercise real
owned fake-`gh` processes, exact command arguments and API/ZIP shapes, open/closed
pipe timeouts, transport bounds, pagination faults, artifact provenance and original
member bytes. Existing publication/reuse regression controls remain separate from
hosted qualification; these tests make no network requests or release mutations.

## Desktop build, profile, release and diagnostics

The root names remain stable because workflows and other tools call them directly.

| Responsibility | Existing entrypoints |
| --- | --- |
| Source selection and staging | [desktop_release_plan.py](desktop_release_plan.py), [desktop_application_profile.py](desktop_application_profile.py), [build_release.py](build_release.py), [desktop_build_runtime.py](desktop_build_runtime.py) |
| Runtime inventory, audit and compatibility | [desktop_runtime_manifest.py](desktop_runtime_manifest.py), [desktop_runtime_audit.py](desktop_runtime_audit.py), [desktop_native_compatibility.py](desktop_native_compatibility.py) |
| Artifact evidence and publication controls | [desktop_release.py](desktop_release.py), [desktop_test_release.py](desktop_test_release.py), [desktop_source_ci.py](desktop_source_ci.py), [desktop_artifact_e2e.py](desktop_artifact_e2e.py) |
| Published release navigation | [desktop_release_pages.py](desktop_release_pages.py); default read-only preview, explicit `--apply` synchronizes managed README/changelog/release-body sections from verified published metadata. See [the release-page contract](../docs/dev/releasing-rieke-os.md#automatic-public-release-pages) and [focused tests](../python/tests/test_desktop_release_pages.py). Never moves tags, edits assets or grants qualification. |
| Runtime/native/scientific/startup probes | [desktop_runtime_smoke.py](desktop_runtime_smoke.py), [desktop_backend_smoke.py](desktop_backend_smoke.py), [desktop_no_docker_smoke.py](desktop_no_docker_smoke.py), [desktop_scientific_e2e.py](desktop_scientific_e2e.py), [desktop_startup_failures.py](desktop_startup_failures.py) |
| Owned lazy-startup diagnostics | [diagnose_lazy_run.cjs](diagnose_lazy_run.cjs), [diagnose_lazy_failure.cjs](diagnose_lazy_failure.cjs), [diagnose_lazy_sampler.cjs](diagnose_lazy_sampler.cjs), [analyze_lazy_diagnostic.py](analyze_lazy_diagnostic.py) |

`desktop_release_plan.plan` and its CLI inspect committed changes; `--repo`,
`--base`, `--head`, `--extended`, optional `--published-tags`, and required
`--output` control selection. Preserve explicit invalid/nonancestor refusal and
changed/deleted/renamed path handling. It produces a plan, not build qualification.
[ReleasePlanCLITests](../python/tests/test_desktop_release_plan.py) directly invokes
this CLI against disposable Git histories, including
`test_documentation_and_tests_only_do_not_build_an_application` and
`test_explicit_missing_and_nonancestor_bases_fail_closed`.

[desktop_application_profile.py](desktop_application_profile.py) exposes
`load_profile(path)`, `validate_source_closure(root, profile)`,
`copy_python_application(root, application, profile_path)` and
`audit_application(application, expected_profile)`. The
[application profile](../desktop/application-profile.json) is the explicit runtime
allowlist. Loading/closure validation rejects malformed, missing, redirected or
excluded modules; copy stages that allowlist; audit compares the actual file set.
Do not invoke copy while intending only to inspect. Its CLI `--root` checks tracked
release-source exclusions, not the entire staged runtime. The shipping profile
uses v2 explicit regular-package paths, including the public recovery package;
the helper retains support for v1 flat profiles. Follow the canonical [application boundary](../desktop/README.md#application-boundary)
for package rules, source-only examples and qualification limits. Actual package
relocation still requires reviewed closure/discovery changes and separate
qualification, not a silent relaxation of the allowlist.

`desktop_build_runtime.py --refresh-application` requires the full build receipt's
`runtime_build_inputs` to match the current dependency specifications, lock files
and runtime build/patch implementation before preflight or copying starts. Legacy
receipts and changed inputs require a full build into a fresh runtime output.
Full builds refuse incompatible retained Python/MySQL trees as well.
The complete builder is hashed conservatively, so a builder-only edit can also
require rebuilding. Application source updates alone can still use refresh.
This input check does not establish artifact integrity or runtime qualification.

[DesktopPackagingTests](../python/tests/test_desktop_runtime_packaging.py) contains
these existing focused source/temporary-file checks:

- `test_current_application_closure_includes_typed_requested_summary_backend`
- `test_data_export_application_allowlist_excludes_gui_and_legacy_cli`
- `test_allowlist_rejects_excluded_imports_missing_sources_and_links`
- `test_inventory_rejects_external_and_broken_links_and_hashes_bytes`

For example, with the existing source-test Python environment available, this
names one existing case without selecting native E2E:

```sh
PYTHONPATH=python python3 -B -m unittest python.tests.test_desktop_runtime_packaging.DesktopPackagingTests.test_allowlist_rejects_excluded_imports_missing_sources_and_links
```

This command is navigation guidance, not a receipt that the case ran here. Other
build/assembly/probe tools need their own exact-candidate environment and scope.
Read the [macOS compatibility matrix](../docs/dev/macos-compatibility.md) before
assembling or auditing native runtime evidence. Pinned parser/scientific wheels,
lock files, OS/architecture and relocated imports remain material dependencies.
A manifest inventory is not runtime qualification. Lightweight startup checks and
full artifact audits have different jobs; see
[VerificationBoundaryTests](../python/tests/test_desktop_verification_boundary.py),
[runtime audit tests](../python/tests/test_desktop_runtime_audit.py),
[native compatibility tests](../python/tests/test_desktop_native_compatibility.py)
and [scientific wheel tests](../python/tests/test_desktop_scientific_wheels.py).

Promotion/testing-release behavior is covered by
[release tests](../python/tests/test_desktop_release.py),
[testing-release tests](../python/tests/test_desktop_test_release.py) and
[artifact fault tests](../python/tests/test_desktop_artifact_faults.py).
Keep artifact hashes, candidate commit, channel, clean-source checks and evidence
requirements intact. `desktop_source_ci.require_source_ci` reads the latest
exact-source GitHub regression/million runs, full regression plan, comparison
receipts and complete native candidate jobs. Missing/stale/pending/failed/skipped
evidence blocks both stable promotion and unsigned `desktop_test_release --publish`
before publication. Testing publication also matches the candidate's small metadata
artifact, checks tag identity and uploaded digests, and rechecks CI before exposing
the draft. See the [canonical publication instructions](../docs/dev/releasing-rieke-os.md#unsigned-github-testing-publication)
and [source-CI refusal tests](../python/tests/test_desktop_source_ci.py). Owner-level
raw GitHub release access is not disabled by these tools. A CLI may sign, install dependencies, launch owned processes,
write databases, call GitHub or promote releases; the existence of a parser does
not make its invocation read-only. The lazy diagnostic runners additionally bind
specific local bundle/fixture/Playwright paths. Do not launch them as generic smoke
checks or substitute a live user project. The
[sampler test](diagnose_lazy_sampler.test.cjs) exercises its isolated lifecycle.

## Owned writer-drain control

[organization_fault_controls.py](organization_fault_controls.py) is an inert,
separately gated native test control, not a general process or HTTP tool. Its only
operation holds the new synthetic project's recording-registry flock and admits
one exact owned-root strict drain. The [acceptance contract](../desktop/e2e/ORGANIZATION-ACCEPTANCE.md#optional-causally-active-writer-drain)
owns the v4 authority, source-interpreter pins, private pipe protocol, timing,
identity, failure and cleanup rules. Do not run it against an app from its filename
or parser alone. Version-3 mask approval does not authorize it. Its
[source controls](../python/tests/test_organization_fault_controls.py) use only
owned temporary files/processes and fixed loopback HTTP doubles; they do not
establish native/scientific qualification.

## Owned import-barrier feasibility control

The separate [import-barrier helper](organization_import_barrier.py) and
[controller](../desktop/e2e/organization-import-barrier.cjs) implement only the
v7 no-signal feasibility lane described in the
[acceptance contract](../desktop/e2e/ORGANIZATION-ACCEPTANCE.md#optional-no-signal-import-barrier-feasibility).
They do not inherit writer-drain, root-control or signal authority. Exact parent
approval is required for native execution; source controls use SQL/process doubles.
The source environment and every driver file must be gate-pinned. Missing optional
authentication support fails closed with no dependency installation or fallback.

## Interrupted import recovery control

The [recovery helper](organization_interrupted_recovery.py) and its
[retirement checks](organization_recovery_retirement.py) belong to the isolated
v8 scenario in the [acceptance contract](../desktop/e2e/ORGANIZATION-ACCEPTANCE.md).
Use the mapped inert controls in
[test_organization_interrupted_recovery.py](../python/tests/test_organization_interrupted_recovery.py)
and [test_organization_recovery_retirement.py](../python/tests/test_organization_recovery_retirement.py).
The controller binds the original project, monitor and importer to one fresh
synthetic run. The v7 wait evidence supports admission only. Require independent
reviews, explicit monitor-only authority and a fresh parent-approved gate before
any native fault. Never repeat an ambiguous request or target a different process.

Preserve the live fixture on uncertain ownership, release or exit. The retirement
module has no standalone command. Its isolated source interpreter verifies the
sealed runtime files before loading the production database shutdown code.
The direct-import guard cannot verify these loaded bytes, kernel identities or
timing. Keep the explicit runtime checks and retain the real failure evidence.
A committed import still requires proof of persisted interrupted-job history,
reconciliation status and scientific readback after ordinary reopening.

## Metadata qualification tooling

Start with the existing [README](metadata_qualification/README.md),
[qualification plan](metadata_qualification/qualification-plan.json),
[report](metadata_qualification/REPORT.md) and
[native checkpoint and open gates](metadata_qualification/NATIVE-E2E-CHECKPOINT.md).
They distinguish independent small-fixture truth, transactional doubles, native
rendered observations, capped arms and serial million-scale evidence. Historical
completion descriptions are not authorization to resume a paused fixture.

| Responsibility | Existing implementation |
| --- | --- |
| Independent small truth and adapter checks | [truth.py](metadata_qualification/truth.py), [native.py](metadata_qualification/native.py), [core_adapter.py](metadata_qualification/core_adapter.py), [checks.py](metadata_qualification/checks.py), [core_faults.py](metadata_qualification/core_faults.py), [run.py](metadata_qualification/run.py), [package initializer](metadata_qualification/__init__.py) |
| Service/publication checks | [service_checks.py](metadata_qualification/service_checks.py), [integrated_service.py](metadata_qualification/integrated_service.py) |
| Storage, bounded timing and replay gate | [storage.py](metadata_qualification/storage.py), [timing.py](metadata_qualification/timing.py), [replay_gate.py](metadata_qualification/replay_gate.py) |
| Serial million pipeline | [million_build.py](metadata_qualification/million_build.py), [million_batch.py](metadata_qualification/million_batch.py), [million_worker.py](metadata_qualification/million_worker.py), [million_controls.py](metadata_qualification/million_controls.py), [million_provenance.py](metadata_qualification/million_provenance.py), [million_storage.py](metadata_qualification/million_storage.py), [million_report.py](metadata_qualification/million_report.py) |
| Native/renderer checkpoint tools | [native_e2e_server.py](metadata_qualification/native_e2e_server.py), [native_proxy_check.py](metadata_qualification/native_proxy_check.py), [native_replay_pilot.py](metadata_qualification/native_replay_pilot.py), [render_receipts.cjs](metadata_qualification/render_receipts.cjs) |

`checks.qualify(adapter, truth)` reads the adapter's `fields` data attribute and calls
`membership`, `preview` and `detail`; `run.py` owns `adapter.close()` in its `finally`
block. The README defines their scope, cursor and truth obligations. Service checks use an isolated Flask client and explicit deterministic
worker/fault callbacks. Pending/cancelled/stale/failed results must not publish as
ready or fabricate zero summaries. `replay_gate.inventory()` is stat-only and does
not verify a seal. Verification and million commands have separate serial/fixture
requirements. Preserve their refusal paths and owned-input containment. Do not
read/hash/rebuild paused private corpus files merely to update this guidance.

The [qualification tests](metadata_qualification/test_qualification.py) include
`NativeTruthTests.test_checks_detect_corrupt_dto_facet_and_cursor`,
`ServiceSeamCheckerTests.test_summary_states_reject_zero_imputation_stale_identity_and_unready_result`
and `StorageTests.test_heavy_replay_gate_closed_and_stat_inventory_never_claims_seal`.
[Annotation tests](metadata_qualification/test_annotations.py) use transactional
doubles; [native summary I/O tests](metadata_qualification/test_native_summary_io.py)
and [rendered receipt tests](metadata_qualification/render_receipts.test.cjs)
retain their distinct evidence scopes. None converts a broad discovery invocation
into approval for native/million qualification.

## Fixture browser checks

[scoped_predicate.mjs](ui_checks/scoped_predicate.mjs) checks the real scoped editor
against intercepted API replies using Vite/React and Playwright/Chrome. Its inputs
include `SCOPED_QA_OUTPUT` and `SCOPED_QA_PORT`; installed Playwright and browser
paths are currently machine-specific. [trace_readouts.mjs](ui_checks/trace_readouts.mjs)
uses `PLAYWRIGHT_MODULE`, `TRACE_QA_OUTPUT`, `TRACE_QA_BASELINE`, `TRACE_QA_PORT` and
`TRACE_QA_BROWSER`; it reads the named Git baseline and intercepts trace replies.
Both start a server/browser and write evidence. Neither is a live backend or
native trace qualification. Missing dependencies/history, occupied ports, browser
failures or assertions must remain failures, not partial passing receipts.

Related existing behavior tests are [protocolViewFilter.test.js](../workspace-app/src/typed-query/protocolViewFilter.test.js),
[scopedPredicateFilter.test.js](../workspace-app/src/scopedPredicateFilter.test.js),
[scopedPredicateLifecycle.test.js](../workspace-app/src/scopedPredicateLifecycle.test.js),
[traceGeometry.test.js](../workspace-app/src/traces/traceGeometry.test.js) and
[traceReadContext.test.js](../workspace-app/src/traceReadContext.test.js).
These cover product behavior; they do not prove these browser scripts ran. Respect
the trace script's serialized numeric/E2E/UI window before a scoped run.

## Evidence identity and changes

The synthetic export oracle `organization_e2e_readback.py` retains its default
full63 mode. Its sole included-subset mode is
`--scenario inclusion-mask-export-v1 --expectation <bound-json>`: fixed exclusions
59/61, 61 retained epochs and 15,616 analytic sample checks per format. The
[organization acceptance contract](../desktop/e2e/ORGANIZATION-ACCEPTANCE.md#included-only-export-scenario-b)
owns the v6 gate, two complete A prerequisites, sealed expectation/support files,
first/reopened artifact identities and limits. Source controls in
`python/tests/test_organization_inclusion_readback.py` author independent owned
SQLite/MAT/H5 shapes; they never call production export writers or qualify native
UI behavior.

Use the single [benchmark registry](../benchmarks/registry.json) and
[benchmark guide](../docs/dev/benchmarks.md). Preserve historical source commits,
fixture seals, raw samples/logs, suite/schema/runtime/OS/hardware identities and
failed/incomplete statuses. The qualification
[baseline references](metadata_qualification/baseline-references.json) index
historical evidence; do not relabel it as a candidate pass or edit a receipt to
supply a missing measurement. Native navigation/tag/ingest and export/trace/MAT
limits remain governed by the canonical registry and qualification plan.

For a change, identify the actual tool/function/CLI owner and relevant existing
assertions first. Preserve the interface and collect only authorized bounded
checks; source-link or parser inspection proves documentation accuracy, not
execution readiness. Record remaining native/paused gates explicitly. Retained
tooling already has coherent ownership; no wrappers, second framework, file moves
or new measurements follow from this navigation guide.
