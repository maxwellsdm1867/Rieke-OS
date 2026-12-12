---
name: verify-pr
description: Plan and execute Disco source verification for a clean PR checkout, preserve receipts, and report outstanding native, performance and independent-review requirements.
---

Run from the checkout being reviewed. Read `tools/AGENTS.md` for the existing
verification owners and `docs/dev/agent-native-migration.md` for migration status.
Use a provisioned test Python and the repository's pinned Node/dependencies;
never the installed app's interpreter. Select the actual reviewed ancestor as
`BASE`, and a new absolute output directory outside the checkout as `OUTPUT`.

```sh
python3 -B tools/verify.py doctor
python3 -B tools/verify.py plan --base "$BASE" --head HEAD --profile pr
python3 -B tools/verify.py run --base "$BASE" --head HEAD --profile pr --output "$OUTPUT"
```

Inspect the plan before execution. The command orchestrates existing source
checks and isolates their preferences. A blocked check preserves its non-passing
result while later independent source checks run; an actual failure stops subsequent
checks. It does not launch the native app or run
million-row benchmarks. `doctor` checks availability, not dependency-lock fidelity.
A clean, committed checkout is required; do not discard unrelated work to obtain it.

The current `pr` adapter deliberately returns `blocked` after successful source
checks because native/performance adapters and independent current-head review
are not implemented. Preserve and report each pending requirement. Complete it
through its existing owner when authorized, with separate source-bound evidence;
do not edit the receipt to turn it green. The `source` profile is useful for a
source-only run; `diagnostic` checks metadata only. Neither qualifies a PR or release.

For existing matched benchmark receipts, delegate to the original comparator:

```sh
python3 -B tools/verify.py compare --kind core --baseline "$BASELINE_RECEIPT" --candidate "$CANDIDATE_RECEIPT" --output "$OUTPUT"
```

`--kind` also accepts `everyday` and `workflow`. This compares existing results;
it does not create a scientific baseline. Nonzero, missing, incomplete, skipped,
TODO and expected-failure outcomes cannot become passing evidence. Preserve raw
failed runs and use a new output directory for a retry.

Report base/head, profile, executed checks, receipt path, qualification and pending
requirements. An implementer's receipt is not independent approval. Restacking or
source changes require fresh affected evidence. Follow the repository's native-first
UI policy and owned-artifact cleanup policy for separately executed native work.
Keep compact receipts/logs; clean owned disposable state after its processes exit.
