# Agent-native migration execution

## Scope and fixed baseline

Preserve scientific and numerical behavior, original evidence and cleanup
requirements. The December 12 delivery decision supersedes the draft-only plan.
Merge independently reviewed PRs in dependency order after checking the current
base, expected head, prospective merge tree and selected CI results. Refresh
integration evidence whenever the base changes. Do not bypass failures, change
repository protections, publish releases or regenerate scientific expectations.

The behavioral reference is Disco 0.2.17 at
`892a0b2f9dc5576ffc7c526bad18ec90819eabde`. PR #139 reconciled the released
source with main at `dcbbcade98c04ddd0e1f0ef838d39989067b75db` and retained the
fixture repairs and startup diagnostics. The earlier import interruption has
no proven cause.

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

Runs 11 and 12 satisfy the organization prerequisite for structural work. Keep the
native-first UI verification order, then matched serial performance checks.
Never test with the installed app's Python or user scientific projects. Allocate
owned profiles, projects, output paths and processes; retain compact failed and
successful evidence and clean disposable artifacts after orderly shutdown.

## Task checklist

| ID | Work and acceptance | Dependencies | State |
|---|---|---|---|
| 00 | Reconcile released source with main; compare exact application blobs and preserve later docs. | none | merged #139 |
| 01 | Inventory existing donor-free fixture/oracles and reproduce the production-runtime baseline twice; exact membership, metadata, traces, exports and recovery. | release source | passed on original harness, delivery #149 |
| 02 | Require explicit scientific scenario results; missing fixture/scenario cannot produce passing qualification. | 01 | profiles #145, mask controls #150, full profile blocked |
| 03 | Thin unified doctor/plan/run/compare command using existing owners, source provenance and fail-closed receipts. | existing policy; baseline before qualified behavior claims | verifier #142, qualification pending |
| 04 | CI consumes the same plan and validates independent, current-head evidence; keep enforcement decisions separate. | 03 | plan #146, wiring #147, transport #148, review provider unresolved |
| 05 | Type one live/frozen scope boundary with deliberate invalid-type controls and unchanged wire behavior. | 01,03 | source checks #151, native pending |
| 06 | Ratchet dependencies using existing guard; forbidden imports fail, exceptions stay explicit. | 03 | guard #144 |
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

- Check the live PR and its tested merge identity before delivery. Prior green
  checks on a different base cannot establish the current integration result.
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

## Evidence

The [frozen handoff](https://github.com/maxwellsdm1867/Rieke-OS/tree/645de1c83a44cf5e376e396e0f60d2645416c897/docs/handoff/agent-native-2026-12-12)
retains the original gates, receipts, downloads, audits and ten earlier failures.
Verify `SHA256SUMS` before reading. Keep historical paths intact and record any
relocation in a separate derived input.

Both organization runs passed all 16 steps with the reference candidate and
harness `cf7ac6dbd3269ee9003df88ec3ab2111e469a4da`. Validator
`85afe9765d10659eaa8c066da6ce14aa429b4818` accepted
`organization-baseline-v1`. The independent audit SHA-256 is
`1482402ce92f60bca6253fed0ef8eb340f9cf61d9dac194871239c672a2408ee`.
These receipts do not transfer to a new harness or qualify an installation,
performance comparison or release.

`scientific-qualification-v1` remains blocked on JSON mask round-trip,
included-only export, causally active writer drain and interrupted-import
recovery. The mask scenario requires a fresh approved v3 gate on a qualified
Mac. Hosted startup and Quit checks cannot substitute for these scenarios.
