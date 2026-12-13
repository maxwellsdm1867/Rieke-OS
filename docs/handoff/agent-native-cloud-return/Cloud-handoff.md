# Rieke-OS · Cloud checkpoint on 2026-12-12

Start from [GitHub](https://github.com/maxwellsdm1867/Rieke-OS). Fetch main, the current PR refs and codex/agent-native-cloud-handoff. First read docs/handoff/agent-native-2026-12-12/README.md at 645de1c83a44cf5e376e396e0f60d2645416c897, its linked state, designs and verified evidence, then the applicable AGENTS files. Refresh live status before any writes. The primary cloud checkout deliberately remains on the historical handoff.

## Delivery

PR 139 was already merged. Verified merges, in order, were 149 fd871e21 (organization delivery), 141 cd0cd5e9 (stack CI), 140 c37b1885 (test isolation), 142 6320b1fb (verifier), 144 d67c018d (cycle guard), 145 63aeacbf (scientific profiles) and 146 e54fd8f7 (validation plan). Automatic review rejected a redundant merge of 143. It was closed as superseded with zero file changes. PR 66 is unrelated.

Main at this checkpoint is e54fd8f7b7b026417ddaf901070fc5f6bf2d8996. The following four PRs have independent implementation and review work. Only 147 has hosted proof against this main. The right column records the reviewed cumulative source trees for comparison after integration. It cannot authorize a merge.

| PR | Reviewed head | Cumulative tree |
| --- | --- | --- |
| [147](https://github.com/maxwellsdm1867/Rieke-OS/pull/147) | d04861d48e8fe3dc69a6e546d6b3ab50d7dfe907 | 5af457a3f17e026a06252bdf6e457609f6c07944 |
| [148](https://github.com/maxwellsdm1867/Rieke-OS/pull/148) | a163194f5146228bfd7dea9b2c3afe94e94e4353 | 9d767c4679bcfbcc0fc39623a5219e8ce98fcb25 |
| [150](https://github.com/maxwellsdm1867/Rieke-OS/pull/150) | 8f4f86d25ffe1ae016e0d2fa456004c8d0552379 | b3e9a05728a2ab4d62f3e9fa9df63cf851c9859b |
| [151](https://github.com/maxwellsdm1867/Rieke-OS/pull/151) | 61d936ab3b31a510532443960357d8546235348b | 232738e620e83203991516531b8f7693ec26f1d0 |

1. Automatic approval review rejected merging 147 into main because it could not confirm the rerun. Await explicit user approval. [Attempt 2](https://github.com/maxwellsdm1867/Rieke-OS/actions/runs/49033382642/attempts/2) passed all 15 jobs including the macOS browser tests. Verify head, base, integration tree, current checks and all three plan receipts again before expected-head merge. The timeout fix reaps the leader before checking process-group absence. EPERM still leaves cleanup unconfirmed. Attempt 1 saw an extra annotations read. Delayed Linux probes reproduced a background read but the hosted cause remains uncertain.
2. After each parent lands, retarget the next PR to main, incorporate the new base, compare the tree and independently review any differences. Preserve the union of plan inputs, verifier entry points, and architecture allowances. Require fresh hosted checks and exact proof for each integration. Merge individually and verify resulting parents and tree. Preserve failures and rerun the full workflow if warranted.
3. PR 148 fixes ambiguous or expired artifact candidates, float cache keys and NUL ZIP names in the unfinished CI checkpoint. 136 tests passed. Direct redirected CLI downloads were blocked in cloud. GitHub connector archives were verified separately. Remote CI orchestration and review provider work remain open.
4. PR 150 adds the v3 mask scenario and independent JSON checker. PR 151 checks a four-file JavaScript scope using isolated TypeScript 5.9.3 tooling. Application lockfiles stayed unchanged. Inspector callers remain outside this scope. Tasks 07 and 08 are design only.

## Test boundaries

- The production React and Python Linux smoke on dc96d97c5c533ca53b4f20c823e045c18dc3979b passed 15 actions on 1,000 epochs. One sample is diagnostic. This predates PR 151. The reference Mac launcher is 0.2.14 selecting Disco runtime 0.2.17. No laptop access or replacement installation occurred.
- The cumulative preview 7939cf7a364e081cfa64d272e856c5107451e767 passed 318 focused tests on Python 3.11.13 and Node 22.12.0. Earlier preview 95034dfd had 2,815 central Python tests with 45 skips and no test errors, but the strict verifier reported an active process group. A separate Linux retry confirmed eventual exit. Frontend verification hit 600 seconds. All 1,682 tests passed separately in 679.6 seconds. These runs do not qualify the stack. Earlier incomplete-checkout failures are included.
- Retained organization runs 11 and 12 passed all 16 steps each. Replay reproduced both original profile receipts byte for byte. Reuse the original archive from the handoff only after verifying SHA256SUMS. Paths in historical evidence remain historical. See retained-replay/README.md.
- Scientific qualification remains blocked on mask JSON round-trip, included-only export, interrupted-import recovery and active-writer drain. Hosted install, startup and Apple Silicon lifecycle successes do not cover those scenarios.

## Qualified Mac follow-up

Use a separately authorized qualified macOS runner. Check the exact source, harness, packaged runtime, sealed synthetic fixture and isolated destinations. Obtain fresh parent approval for the exact v3 gate before any mask execution. Keep the v1/v2 organization baseline unchanged. Follow task02ba-proposal.md for independent readback, ordinary Quit, cleanup and immutable evidence. Keep B/C/D and coverage adaptation separate. Native browse, selection, frozen checks and matched performance comparisons remain pending. Preserve recordings and Git metadata. No releases or protection changes.

Verify this evidence package with sha256sum -c SHA256SUMS or shasum -a 256 -c SHA256SUMS from its extracted root. It contains selected receipts and diagnostic excerpts. The original archive and source remain in GitHub.
