# Disco agent-native migration: cloud handoff

Local work was paused at the user's request on 2026-12-12. This handoff is preparation, not a running cloud task. No native app or test controller remains active. The next agent should resume only in the cloud task the user starts from this handoff.

## Start here

Repository: https://github.com/maxwellsdm1867/Rieke-OS

Read this document, `github-pr-state.json`, the existing repository AGENTS.md files, and the task designs in this directory. Fetch the remote branches and verify live GitHub state before writes. The historical local primary checkout was not the current source baseline; do not reproduce that mistake by relying on old AGENTS version examples.

The user explicitly changed the delivery policy: **merge independently reviewed PRs as their required checks pass, in dependency order**, rather than accumulating drafts. Preserve expected-head checks and refresh the prospective merge tree when a parent/base changes. Do not silently waive failures. This does not authorize release publication, installing an app, changing repository protections, or changing scientific/numerical behavior. The latest local instruction was to stop and prepare this handoff; no more local merges occurred after that instruction.

## What is actually complete

- PR **139 merged** into `main`, merge commit `dcbbcade98c04ddd0e1f0ef838d39989067b75db`, reviewed head `7e610fb4b1d317d2c1555581cdfd19a76e0d183b`. It reconciles main with released Disco0.2.17 and includes the reviewed fixture/diagnostic backport. Its exact-head integration49012459619 passed. The earlier interrupted-import cause remains unproved; original evidence was not overwritten.
- Native organization runs **11 and12 both passed all16 steps** against packaged candidate `892a0b2f9dc5576ffc7c526bad18ec90819eabde`, harness `cf7ac6dbd3269ee9003df88ec3ab2111e469a4da`, and the same sealed donor-free fixture. Two distinct homes/projects, four distinct sessions and four ordinary Quits were verified. Import,63 epochs,16,128 analytic samples, cross-page selection, trace/cursor, tags, both SQLite/MAT exports, independent readback, cold reopen, cleanup and immutability passed.
- Independent validator `85afe9765d10659eaa8c066da6ce14aa429b4818` accepted `organization-baseline-v1`. Its audit SHA256 is `1482402ce92f60bca6253fed0ef8eb340f9cf61d9dac194871239c672a2408ee`.
- `scientific-qualification-v1` remains **BLOCKED** on exactly four cases: JSON mask round-trip, included-only export, causally active writer drain, interrupted-import recovery. Baseline completion does not confer performance, installed-app or release qualification. The prerequisite for carefully scoped structural refactoring is satisfied.
- Source and hosted verification results are recorded separately. PR147's final integration49014522976 passed all selected jobs, including installation. Local coordinator runs of an existing timeout control twice retained cleanup-unconfirmed failures (SIGTERM succeeded; subsequent signal-0 probe returned EPERM). A separate reviewer passed all63 affected tests; preserve both facts. Never weaken cleanup proof to hide them.

## Existing PR stack

All rows below had independent Standards/Spec reviews and passing selected hosted CI at the recorded heads. Recheck live head/base/merge identity and current checks before merging; a previously green head alone does not qualify a newly changed integration tree. Only139 was merged locally.

| PR | Branch / head | Recorded base | Purpose |
|---|---|---|---|
|140|`codex/agent-native-test-isolation` / `cad288f55e6737d32b6e7f5d894dd29f16c57b6a`|stack-ci|Preference isolation in tests|
|141|`codex/agent-native-stack-ci` / `472451cb186e7e0f730488865b11bbbf73df10ae`|reconcile-disco-0.2.17|Enable stacked PR integration|
|142|`codex/agent-native-verifier` / `f1c4250c2d6306b9a1d955a2e970d03ed15b1f74`|stack-ci|Unified verifier + `.agents/skills/verify-pr/SKILL.md`|
|143|`codex/agent-native-ci-diagnostics` / `9d4db1f2f6c3a6a6a1d42cc6b580742714a8d1f4`|stack-ci|Pinned fixture preflight and native failure diagnostics|
|144|`codex/agent-native-cycle-guard` / `ccc0597c012c50e4927191a19949b51ce894741c`|verifier|Cross-owner dependency-cycle guard|
|145|`codex/agent-native-scientific-scenarios` / `85afe9765d10659eaa8c066da6ce14aa429b4818`|verifier|Explicit retained scientific coverage|
|146|`codex/agent-native-ci-plan` / `dbd612365b8d22ef30e912550122047fba257a5f`|verifier|Strict saved-plan validation|
|147|`codex/agent-native-ci-wiring` / `cd0a2148d57dd59acc38af5f24044b67ced2494f`|ci-plan|Same-plan CI consumers + verdict|

PR139 received nine patches from143 by exact backport, so ancestry differs despite equal diagnostic files. Preserve those additions when aligning branches. Do not replace main with an old whole tree. Prefer merge commits for the stack; review conflicts, then qualify the resulting exact tree. Do not touch unrelated old PR66.

## Durable source checkpoints

These two branches were pushed specifically for the cloud handoff:

- **Tested foundation:** `codex/agent-native-foundation`, commit `cf7ac6dbd3269ee9003df88ec3ab2111e469a4da`. It contains the final actual native harness and original migration checklist. The checklist's older progress paragraphs are historical; this handoff and frozen receipts supersede their run5/no-pass status. Native evidence remains attributed to this commit and candidate892, not automatically to any recomposed PR head.
- **UNREVIEWED WIP:** `codex/agent-native-ci-evidence`, commit `513b39a21354ff496ebdaa1308165f0a1deeb5ae`, parent `cd0a2148...`. This is a stop-time checkpoint, not an approved change. Five files changed: transport owner, its tests, tooling contract and adoption/catalog. It adds bounded pagination/raw artifact bytes/deadlines for Task04c1 step1. Author's109 focused tests and24 compatibility checks passed; final independent Standards/Spec and exact-head guard/hosted qualification are unfinished. `unfinished-ci-evidence.patch` preserves the same delta. Do not apply it on top of its own checkpoint twice.

The mask-roundtrip worktree was still clean atcf7ac6db: **design only, no implementation**. The library-readback split worktree was clean at9d4db1f2: **no split changes made**. Task05 was design only; no TypeScript package was installed. Preserve this distinction.

## Immediate continuation

1. Finish safely aligning/merging the reviewed stack, starting with141 after refreshing main and its prospective merge identity. Mark ready as appropriate; do not bypass checks or infer current base from old PR metadata.
2. Independently review the WIP transport checkpoint. Scope is **04c1 step1 only**; preserve publication/reuse behavior. See `task04c-design.md` and `task04c-policy-closure.md`. No mandatory human-only review policy or custom approval text was approved. Agent-review authentication/enforcement remains separate04c2; `independent-current-head-review` stays pending until a real trusted provider exists.
3. Deliver the tested foundation coherently on an updated base. Readback can be a small first change (`tools/organization_e2e_readback.py`, its library tests, necessary catalog/contract hunks). The native launcher/ownership/acceptance/tests are coupled and should not be split into falsely independent runtime claims. Fixture repairs are already present via143/139; preserve existing startup diagnostic tests/catalog entries. A whole catalog copy would drop them. Optionally update the migration checkpoint in a documentation-only commit.
4. Implement **Task02bA only** from approved `task02ba-proposal.md`: explicit v3 gate + mask scenario, independent JSON checker and tests. Final independent Standards/Spec review and a fresh parent-approved native gate precede any native execution. Baseline16-step behavior must remain unchanged. B/C/D and the coverage adapter are later units.
5. Refine/implement Task05 after reviewing its two explicit limits in `task05-design.md`: the four-file checkJs closure does not check the external Inspector caller, and plain string fields do not give nominal authority. Do not hide those limits with `any` or disconnected declarations. Compiler pin is a proposal, not an installed tool.

## Remaining migration checklist

| ID | Work | State |
|---|---|---|
|00|Reconcile released source/main|Merged139|
|01|Reproduce native organization baseline twice|Passed11/12; source delivery pending|
|02a|Explicit scientific coverage profiles|Reviewed PR145, adapter executed|
|02b|Masks, inclusion export, writer drain, interrupted import|A design approved; implementation not started; B-D pending|
|03|Unified doctor/plan/run/compare + local skill|Reviewed PR142; qualification gaps explicit|
|04|Shared CI plan and independent evidence|146/147 reviewed; transport WIP unreviewed; authority provider unresolved|
|05|Type one live/frozen boundary|Design only|
|06|Reject new owner cycles|Reviewed PR144|
|07|Unify duplicate local HTTP admission|Pending after baseline|
|08|Share UUID/source admission, preserve lease lifetimes|Pending|
|09|Immutable metadata read snapshot|Pending; depends05/06|
|10|Replace shallow Workbench service copying with frozen read projection|Pending; depends09|
|11|Explicit Finish/recovery mutation outcomes|Pending|
|12|Bounded receipt/retry model + broken control|Pending; depends11|
|13|Improve brittle tests, adopted-owner branch/fault coverage|Pending|
|14|Finish verification skills, forward-test, replace redundant prose|Partial03; remaining work pending|
|15|Hash-lock benchmark dependencies separately from scientific profile|Pending|

## Evidence and cloud limits

`native-baseline-pair.tar.gz` contains44 bounded evidence/input files (~15.6MB unpacked): original passed receipts/gates/readbacks, actual SQLite/MAT downloads, sealed synthetic H5/oracle, source copies, prerequisites, audit and manifests. No app bundle, native DB, credential/profile directory or real recording is included. Verify `SHA256SUMS` before reading. Original artifact bytes are unchanged. Paths inside original receipts/expected.json are historical macOS paths; do not rewrite them to pretend native execution occurred in the cloud. If a read-only adapter needs relocated references, create a separate derived expectation/reference file, preserve original hashes and document the relocation. Original full readback cannot reopen deleted project paths; use the retained evidence honestly, or run a new separately gated native scenario.

The previous10 failed native attempts are retained in `earlier-native-failures/`. The source/fixture repairs and final request-initiation review/control evidence are in `reviews/`. Do not turn failed receipts into successes.

Cloud can continue source edits, reviews, CLI controls, PR/CI work and Linux-compatible tests without the laptop. The macOS Electron/MySQL native scenarios require an actual macOS runner and separately provisioned exact candidate. A Linux cloud task must not report those cases passed or use the installed app's Python. Existing GitHub macOS startup/installation lanes are distinct from full organization/mask scientific qualification. Keep supported-source, CI, packaged-app, installed-runtime and native-UI evidence separate.

The local installed entry `~/Applications/Disco.app` remains launcher0.2.14 selecting runtime0.2.17, generation `00d39eb3ba5aa350d3c017f4d46b434a7931a82386862d5265bc9a38c6c7654a`; it was not replaced. Completed synthetic homes and old review scratch were removed. The existing Mac test kit, sealed fixture, toolchain, source worktrees and compact evidence are retained locally for a possible Mac-only follow-up, with no processes running. Cleanup must accompany future test completion; never delete Git metadata or a scientific recording as a workaround.

## Cloud start prompt

> Continue the Disco agent-native migration in `maxwellsdm1867/Rieke-OS`. Fetch `codex/agent-native-cloud-handoff` and read `docs/handoff/agent-native-2026-12-12/README.md` plus its task designs and state before editing. The user authorized independent subagents and merging reviewed passing PRs as work proceeds. PR139 is already merged; refresh every other PR/base/check before continuing. Preserve scientific behavior and original evidence. Review the unreviewed transport checkpoint before merging it. Continue cloud-capable work without accessing the laptop; keep macOS-only native checks explicitly pending unless run on a real qualified Mac runner. No releases, installation or repository-protection changes.

The available local tools could enumerate a runnable Default cloud environment, but could not start or transfer this conversation into it. Start a new chat using **Work in → Cloud → Default environment**, then supply the prompt above. Official instructions: https://learn.chatgpt.com/docs/cloud . Cloud execution itself has not been started by this handoff.
