# Task 04c split: current CI evidence first, review authority separately

Revised design only, 2026-12-12, following root review. Inspected baseline: task 04b `cd0a2148d57dd59acc38af5f24044b67ced2494f`. No implementation, native/performance execution, workflow dispatch, approval submission, protection change or merge. The prior proposal requiring human GitHub approval and a custom review-body binding is withdrawn; neither is a product requirement.

## 04c1: small read-only current-CI adapter

Add `verify.py remote-ci` to authenticate existing shared-plan CI evidence for the exact current PR revision. Reuse `desktop_source_ci.py` for transport/artifacts and `integration_reuse.py` for identity. Keep the `disco-verification` report, existing selectors and execution owners. No second receipt engine or general attestation service.

Proposed inputs: repository, PR number, expected head/base SHAs, owned output path, and an independently supplied trusted baseline SHA. The invocation runs from that reviewed verifier checkout; a candidate-supplied SHA or JSON cannot select its own validator. This is inspection only and sends no messages or approvals.

### Concrete trusted-source prerequisite

The root agent can satisfy this within the already authorized independent-review workflow:

1. Finish the 04c1 implementation in an isolated checkout; obtain independent Standards and Spec review on its exact clean commit **V** and required focused checks.
2. Root records the accepted full V SHA and policy-file hashes outside the candidate checkout in its retained task evidence, and selects that immutable checkout for invocation. This records an authorized local trust choice; it does not claim an authenticated external review provider.
3. Invoke only V's interpreter/validator/imported helpers from that clean checkout. Verify V and the fixed policy-file list before use. Inspect candidate commits as data in a separate owned Git tree; never import candidate modules, run their validator, execute artifact commands, install candidate packages or load candidate Git hooks/filters.

Use one deliberately pinned reviewed policy baseline, initially V itself. Candidate policy must match a fixed, reviewed list: the existing verification `INPUTS`, package command definitions, and the directly used planner/transport helper files that are not already covered. Enumerate that finite list during implementation review; do not build a dynamic dependency/attestation registry. Policy changes—including edits to this list—block the adapter with a clear mismatch. They require a newly independently reviewed baseline through the same existing workflow. Ordinary application changes remain inspectable.

Keep local `plan` and `validate-plan` root restrictions. Factor their nonexecuting plan-description/comparison operation for trusted owners to inspect candidate data. Pass the trusted catalog/policy to the existing architecture, integration and release selectors. Do not call the candidate's copy or duplicate selector logic. Candidate source/check descriptions remain data; no described command runs.

### Exact-current evidence sequence

1. Through the existing signed-in read-only GitHub transport, read the PR and current base ref. Pin repository IDs, PR number, head **H**, base **B** and target branch. Require supplied H/B to match. Initially support the existing same-repository PR path; unknown/fork/merge-queue cases block until their identity rules are reviewed.
2. Resolve the current PR merge ref to **M**, read its commit, require parents `[B,H]`, and retain tested tree **T**. Keep H, M and T distinct. Missing/conflicted merge refs block.
3. Select the latest applicable `integration.yml` PR run for that PR/H without filtering for success first. Require exact workflow/repository/event identity, completed success and its latest attempt **A**. An optional explicit run ID constrains the latest-run choice; it cannot select an older green run. Corroborate the existing source/performance reusable-workflow references against current M.
4. Read complete bounded attempt-specific jobs. Require unique successful scope/source/performance validation and verdict jobs, plus the existing selection's required jobs. Only explicitly unselected jobs may skip. Use exact reviewed job/step names, confirmed against real 04b API responses; do not infer from a matching suffix or only the workflow's overall green status.
5. Consume the existing `disco-verification-plan-R-A` (`plan.json`, `plan-validation.json`), `source-plan-validation-R-A`, `performance-plan-validation-R-A`, and `integration-pr-proof-R-A`. Require exact names, run/repository metadata, nonexpired unique artifact IDs, declared/actual sizes, archive digest and original member digest. Read bounded members without extraction. All three validation receipts must bind the same original plan bytes and recomputed candidate source/base/policy/check/pending fields; the PR proof must bind H/B/M/T/R/A.
6. Re-read PR/base/merge, latest run+attempt and artifact metadata before returning. Changed/superseded bindings fail. Preserve 04b's “rerun all jobs” refusal for stale-attempt plans. This is a current observation, not an atomic merge token; later actions must recheck under existing GitHub rules.

Require authenticated reads from the expected host. Missing credentials/permissions, rate limits, malformed data, pagination or byte/time bounds, missing digest, ambiguity and incomplete evidence block. Do not interpret inaccessible protection settings as “no rules.” No protection or check-enforcement change belongs to 04c1.

### Minimal implementation sequence

1. **Transport seam, existing owner:** extend `desktop_source_ci.py` only as needed for bounded complete pagination, API/download deadlines and exact artifact provenance. Expose original member bytes to the existing strict saved-plan decoder so duplicate keys/nonfinite JSON fail and digests never use reserialized JSON. Preserve existing publication behavior with regression controls.
2. **Identity seam, existing owner:** factor the current merge/latest-run checks from `integration_reuse.py` for live PR inspection. Preserve its post-merge reuse behavior. Add actual current-attempt job and shared-plan artifact binding using the existing reader.
3. **Orchestration, existing entrypoint:** add `verify.py remote-ci` and the trusted nonexecuting plan-comparison seam. Emit scoped `remote_ci_status` plus immutable evidence references and remaining obligations. Update `tools/AGENTS.md` and the existing adoption record/catalog.
4. **Review and qualify:** independent Standards/Spec review of the exact clean commit, then a read-only CLI run on an existing eligible PR/run. The root can separately select that reviewed commit as V; no new approval service is needed. Do not mutate PR 147 or rerun CI merely to force a positive result.

### Tests and acceptance

Run focused CLI tests with owned Git histories and ZIPs and a fake read-only GitHub transport. Cover a complete current positive path; source and docs-only selections; old H/changed B/M/T; wrong parents/repository/PR; newer queued or failed run after an old green run; stale/future/partial attempts; missing/skipped/duplicate required jobs or steps; wrong/expired/duplicate artifacts; digest/size/member/strict-JSON faults; full pagination and bounded truncation; supersession during final recheck. Candidate-controlled validators/commands must have execution sentinels that remain untouched, and policy mismatch must fail before any candidate code could run.

Preserve existing publication and exact-tree reuse tests. Retain scoped redacted API snapshots and original artifact/member digests for a real read-only roundtrip. Positive 04c1 completion means authenticated current CI evidence was consumed by the separately pinned reviewed validator; it does not mean the entire PR is qualified.

Always retain `independent-current-head-review` as pending. Keep `core-correctness`, `matched-million-comparison`, `native-mysql-lifecycle-transfer`, `native-scientific-baseline` and selected native/install obligations pending until separately reviewed existing-owner adapters validate the required evidence. A successful job can corroborate those tracks but cannot alone discharge their scientific requirements. Overall PR readiness stays blocked while obligations remain; `remote_ci_status:passed` is scoped and `qualification:none` remains. Source CI, native scientific evidence, installed runtime and publication retain distinct attribution.

## 04c2: independent-agent review provider and enforcement remain unresolved

The user wants independent agents. Existing independent agent reviews remain the development workflow and may justify the root's local choice of reviewed verifier V. A local JSON saying “passed” does not by itself authenticate an independently executed review to an external CI consumer.

To make such reviews externally consumable would require a concrete provider boundary: an issuer identity the consumer trusts independently of the candidate; authenticated agent-run identity; distinct implementer/reviewer provenance; exact reviewed head/base/policy and scope; immutable review-result digest; and a way to reject revoked or superseded results. That could be supplied by an existing authenticated agent service or suitably authorized GitHub App/check issuer, if one is actually available and approved. A candidate workflow uploading its own review JSON, or the same implementing credential submitting an “independent” result, is insufficient.

No provider, human-only policy, custom review text, new approval count, or branch-protection requirement is selected here. Do not request approvals on the user's behalf. Keep `independent-current-head-review` pending and expose the missing provider/issuer policy clearly. A later design can bind an existing provider once its authenticated identity and independence guarantees are known. Publication of a required status or modification of repository enforcement would be separate work with explicit authorization; 04c1 leaves existing enforcement unchanged.

## Evidence and limits

Source owners and the retained 04b plan were inspected locally. The GitHub field/pagination basis is the official [workflow-runs](https://docs.github.com/en/rest/actions/workflow-runs), [jobs](https://docs.github.com/en/rest/actions/workflow-jobs), and [artifacts](https://docs.github.com/en/rest/actions/artifacts) documentation. Authentication establishes the origin of API evidence, not the correctness of arbitrary candidate tests or external action code. Existing Actions trust assumptions remain; this slice does not claim a new supply-chain sandbox.

Only the initial trusted V/policy selection and real hosted API shapes are prerequisites for 04c1 qualification. Root's existing authorized independent review can supply the former. Independent-review provider identity and enforcement authority are deferred to 04c2 and do not become invented prerequisites for implementing or testing 04c1.
