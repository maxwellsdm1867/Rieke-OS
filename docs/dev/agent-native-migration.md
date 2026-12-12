# Agent-native migration execution

## Scope and fixed baseline

The approved migration preserves scientific and numerical behavior and stops at
independently verified draft pull requests. It does not merge, publish, install,
change repository protections, or refresh scientific expected outputs implicitly.

Behavioral reference: published Disco 0.2.17,
`892a0b2f9dc5576ffc7c526bad18ec90819eabde`. The initial observed main is
`ae110a16be30489da28cc189be6a6d8270130b98`; it advertises that release but does
not contain its application changes. Development uses an isolated release-based
worktree. Main reconciliation is a separate draft, not an assumption that main
has already changed.

## Execution and review rules

The coordinating agent maintains this checklist and owns integration. Implementers
own disjoint paths/branches; independent standards and requirements reviewers do
not implement the change they review. Every task records its parent commit,
changed interface, verification command, raw evidence, negative control, and
acceptance result. Completion requires actual execution, not a proposed command.

Reuse existing fixtures, architecture guard, runners, receipts and release gates.
The initial verification command orchestrates them without weakening selectors,
thresholds or scientific checks. Candidate-controlled result JSON is not an
independent verdict. Required scenarios and baseline identities must be validated
by a reviewed verifier, with missing/failed/blocked/skipped states kept distinct.

Structural work waits for a reproduced native scientific baseline. Preserve the
native-first UI verification order, then matched serial performance checks.
Never test with the installed app's Python or user scientific projects. Allocate
owned profiles, projects, output paths and processes; retain compact failed and
successful evidence and clean disposable artifacts after orderly shutdown.

## Task checklist

| ID | Work and acceptance | Dependencies | State |
|---|---|---|---|
| 00 | Reconcile released source with main in a draft; compare exact application blobs and preserve later docs. | none | draft [#139](https://github.com/maxwellsdm1867/Rieke-OS/pull/139); source and performance passed; native import interruption remains unresolved |
| 01 | Inventory existing donor-free fixture/oracles and reproduce the production-runtime baseline twice; exact membership, metadata, traces, exports and recovery. | release source | donor-free fixture/parser/oracle reproduced twice; native run 5 passed launch but stopped before project data became ready; readiness/Quit corrections under review; no scientific baseline pass |
| 02a | Validate explicit organization and full-scientific coverage profiles; missing fixture/scenario cannot produce passing qualification. | 03; actual baseline required for positive native claims | implementation in isolated `codex/agent-native-scientific-scenarios`; no native qualification claim |
| 02b | Exercise mask round-trips, inclusion export, interrupted import and causally active writer deferral before full scientific qualification. | 01,02a | pending; organization baseline alone cannot satisfy these cases |
| 03 | Thin unified doctor/plan/run/compare command using existing owners, source provenance and fail-closed receipts. | existing policy; baseline before qualified behavior claims | draft [#142](https://github.com/maxwellsdm1867/Rieke-OS/pull/142); independent review and source/performance CI passed; native qualification gaps remain explicit |
| 04 | CI consumes the same plan and validates independent, current-head evidence; prepare separately reviewed protection changes. | 03 | pending |
| 05 | Type one live/frozen scope boundary with deliberate invalid-type controls and unchanged wire behavior. | 01,03 | pending |
| 06 | Reject new cross-owner cyclic edges through the existing resolver, including composition files; retained exceptions stay explicit and stale exceptions fail. | 03 | draft [#144](https://github.com/maxwellsdm1867/Rieke-OS/pull/144); independent Standards/Spec passed; 114 architecture + 37 verifier checks; hosted CI pending |
| 07 | Unify duplicate local HTTP admission with identical allowed/refused request behavior. | 01,03 | pending |
| 08 | Share UUID/source admission policy while preserving separate connection and lease lifetimes. | 01,03 | pending |
| 09 | Adopt an immutable metadata read snapshot at one boundary; reject mixed generations and mutation. | 01,05,06 | pending |
| 10 | Replace Workbench shallow service copying with a narrow frozen read projection. | 09 | pending |
| 11 | Explicit mutation outcomes for Finish and receipt recovery; preserve HTTP, commit and retry semantics. | 01,03,05 | pending |
| 12 | Bounded receipt/retry model with real-code mapping, stated assumptions and a failing broken variant. | 11 | pending |
| 13 | Improve selected brittle tests and measure branch/fault coverage on adopted owners. | 03 | pending |
| 14 | Deliver repository-local verification skills, execute end-to-end, then remove replaced prose. | 03,04,12 | pending |
| 15 | Hash-lock benchmark dependencies while keeping performance and production scientific profiles distinct. | 01,03 | pending |

## Adversarial planning corrections

- Do not wait for or perform an automatic main merge. Stack against immutable
  parents and prepare reconciliation independently.
- Reuse `organization_e2e_fixture.py` and `organization_e2e_readback.py` before
  inventing another scientific fixture or oracle. Their native harness still
  requires qualification; source existence does not establish usability.
- `desktop_scientific_e2e.py` contains dataset-specific expectations. Review and
  adapt those explicitly before claiming compatibility with the 63-epoch fixture.
- A short synthetic import may finish before a busy-writer probe. Require causal
  synchronization at an owned test seam rather than fixed sleeps.
- Distinguish reproducible semantic contents from H5 binary/container bytes.
- Source-witness and lifecycle receipt changes require independent review, not
  automatic hash regeneration.

## Implemented prerequisites

- [#140](https://github.com/maxwellsdm1867/Rieke-OS/pull/140) isolates annotation
  group tests from saved user preferences. Independent review and selected CI passed.
- [#141](https://github.com/maxwellsdm1867/Rieke-OS/pull/141) runs the existing
  integration verdict for stacked PRs. Source, performance, native startup/quit
  and installation CI passed on its exact head.
- [#143](https://github.com/maxwellsdm1867/Rieke-OS/pull/143) adds pinned-parser
  fixture preflight and bounded native import diagnostics. Independent review,
  18 Node and 12 Python checks passed. Hosted ownership checking caught a dynamic
  test loader; an ordinary-import correction passed review and the local Python
  architecture check, with hosted revalidation pending.
- The native harness corrections are isolated from the released application:
  owned managed-runtime admission, renderer selection, shutdown observation,
  navigation, export download binding, managed-library readback and bounded
  failure diagnostics. Each implementation receives separate standards and
  requirements review before native execution.

## Evidence and remaining boundary

The retained local receipts are under
`/Users/maxwellsdm/Documents/Codex/disco-agent-native-20261211/evidence`.
`orchestration-status.json` identifies branches, commits, reviewed changes,
failed native runs and disposable artifacts. The fixed candidate remains
`892a0b2f9dc5576ffc7c526bad18ec90819eabde`.

Mapped candidate checks passed: 1,200 Python, 1,109 frontend and 244 desktop
checks using isolated preferences. The 63-epoch synthetic fixture has 16,128
analytic response values and was independently regenerated and parsed twice.
These are source/fixture results, not a native scientific baseline. Five native
attempts stopped on harness ownership, renderer, navigation, startup budget or
project-readiness contracts; their failure receipts remain retained. The final
startup harness passed 390 mapped desktop checks. Run 5 reached the visible
project while its data was still opening, so native database ownership must wait
for the existing exact-project data-ready response. Separate readback confirmed
ordinary shutdown; a Quit-time instrumentation error remains under correction. Application structural refactors remain gated
on two complete native scientific runs.

The unified verifier at `f1c4250c2d6306b9a1d955a2e970d03ed15b1f74` passed its
independent reviews and hosted integration run `48869222830`. Its local PR run
correctly reports 36 skipped native tests and five pending qualification
requirements as blocked; hosted selected-check success does not replace them.
Doctor, plan and the repository-local verification skill were executed against
the final source. No automatic merge, release, installation or change to the
user's scientific projects has occurred.
