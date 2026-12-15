# Retained scientific coverage checks

`python3 -B tools/verify.py scientific` reads already completed evidence. It does
not run the app, access a project database, replay numerical calculations, update
expected outputs or grant PR/release approval. The existing PR adapter still
reports its native, performance and independent-review requirements separately.

The versioned policy is [desktop/scientific-scenarios.json](../../desktop/scientific-scenarios.json).
Its `organization-baseline-v1` profile requires two complete 16-step organization
runs against the same externally specified candidate, harness, bundle and fixture.
The runs must have distinct fixture roots, projects and process sessions, exact
trace/selection/group/export witnesses, independent readbacks, ordinary shutdown
and unchanged resources. Process records must contain real ownership field shapes;
launcher PID/creation identity, successful delivered Quit, endpoint listeners,
transport observations and shutdown records must agree. Tree page selections,
the actual group editor save and the rendered trace/raw sample window are checked
explicitly. These are retained-witness checks, not live ownership probes.
Neither one receipt supplied twice nor an isolated
successful step can satisfy the profile.

`scientific-qualification-v1` additionally reports four blocked scenarios: JSON
mask round-trip, inclusion-mask export membership, interrupted-import recovery,
and active-writer drain deferral. The v1 validator keeps those scenarios unsupported.
Orderly reopen does not qualify crash recovery; all-protocol export does not
qualify exclusion masks. A valid organization pair therefore returns exit 2 for
the full profile. These checks preserve the existing scientific expectations.

## Inputs and command

Use a clean committed validator checkout and an externally reviewed expectation
file, outside that checkout. Preserve original evidence bytes. All artifact paths
are unique canonical relative paths below the expectation file's directory;
symlinks and `..` paths are refused. Reads bind each directory and file to an
opened descriptor, refuse symlink replacement, and reject nonregular files
without waiting for a FIFO writer. Excessive JSON nesting produces a failed
validation receipt. Copy retained artifacts into that evidence
directory when necessary; the validator never follows project/H5 pointers found
inside a receipt or export. Each artifact is bounded to 16 MiB, with a 32 MiB
total bound. The current candidate runtime manifest is approximately 9 MB.

The expectation object has format `disco-scientific-expectation`, version `1`,
and exactly these fields:

| Fields | Required value |
|---|---|
| `candidate_commit`, `harness_commit` | Full independently selected commit identities. |
| `manifest_sha256`, `validator_sha256` | Reviewed bytes of the scenario manifest and `tools/desktop_source_ci.py`. |
| `bundle_inventory_sha256` | Reviewed original native bundle inventory identity. |
| `candidate_manifest`, `fixture_receipt`, `oracle`, `source_h5` | An artifact reference for each original input. |
| `source_artifacts` | A mapping from every source name in the scenario manifest to its retained reviewed bytes. |
| `prerequisites` | A mapping from every prerequisite name in the scenario manifest to its original gate-bound receipt. |
| `runs` | Exactly two objects, each with references named `receipt`, `gate`, `readback`, `reopened_readback`, `sqlite`, and `mat`. |

Every artifact reference is exactly `{"path":"relative/file","sha256":"<64 lowercase hexadecimal characters>"}`.
The expectation's identities and hashes must come from independent review of the
original candidate, harness and execution. Automatically copying identities from
an arbitrary candidate receipt defeats that trust boundary. Hash agreement alone
does not establish that a run happened, that its assertions are scientifically
adequate, or that its author is independent. The validator checks coverage and
byte bindings; task-specific independent review and trusted CI remain required.

```sh
python3 -B tools/verify.py scientific \
  --profile organization-baseline-v1 \
  --expected /owned/evidence/expected.json \
  --output /owned/new-coverage-check
```

Use `--profile scientific-qualification-v1` to inspect the full unresolved scope.
Outputs include the expectation/policy/receipt hashes, source identity, explicit
scenario statuses, `qualification: "none"`, and `independent_review: "not-performed"`.
Exit 0 means organization coverage validation passed; exit 2 means the full
profile remains blocked; exit 1 means validation failed. Failed evidence checks
write a failed receipt when a new safe output directory can be created. Existing
output directories are never overwritten.

Tests in `python/tests/test_scientific_coverage.py` use expressly fabricated,
unexecuted receipts to prove rejection behavior. They are not native evidence.
No existing release selector, publication requirement or scientific runner is
changed by this coverage-only step.

## Frozen 0.2.17 candidate evidence

The [v2 manifest](../../desktop/scientific-scenarios-v2.json) pins two runs
each of baseline, masks, included-only export, writer drain, import waiting
and live selection with frozen browsing. Use `agent-native-feasibility-v2` for
these six. `scientific-qualification-v2` remains blocked by design because v2
cannot validate interruption. The separate [v3 manifest](../../desktop/scientific-scenarios-v3.json)
adds two interrupted-monitor runs for `scientific-qualification-v3`.
The v1 profiles and their limits stay unchanged.

Run from the clean validator checkout with an external expectation and a new
output directory. The same command accepts each profile above.

```sh
python3 -B tools/verify.py scientific --profile scientific-qualification-v3 \
  --expected "$EVIDENCE/expected.json" --output "$RESULT"
```

The expectation is a JSON object with format
`disco-scientific-scenario-expectation`, integer version, profile,
`manifest_sha256`, `validator_sha256`, `common` and `units`.
Hash the manifest bytes directly. The validator digest covers a map from
basename to SHA-256 for verify.py and the four scientific_scenario_*.py
validators. Map digests use Python json.dumps with sorted keys, ASCII escaping
and compact separators, encoded as UTF-8. All hashes use lowercase hex.

Common and individual run entries map logical names to objects with `path`
and `sha256`. Paths are canonical relative to the expectation directory.
The manifest pins each exact set by digesting the logical name to SHA-256 map,
so moving the archive preserves identity. Common names are inventory, pair,
first- and second- prefixed fixture-receipt.json, synthetic.h5 and oracle.json,
and the five package checks with .json suffixes (mapped_checks, source_closure,
assembled_closure, native_audit, relocated_imports). Common references C.1,
C.2, D1.1 and D1.2 preserve the original writer and barrier receipts used
to authorize later gates. The scored pairs have their own evidence.

Run names are receipt, gate,
parent-approval, spec-review, standards-review, scientific-review, controller-exit,
postexit-audit, cleanup-result and invocation. Use native/ plus the original
relative names of the remaining non-PNG evidence, excluding the shared inventory.
Include native/consumed.json for v3 interruption runs.

Supply every unit key from the selected manifest with its two reference maps.
A missing or partial pair blocks the profile. A missing unit may use
`{"missing":"reason"}`. Unrecognized, altered, failed or duplicated evidence
fails validation. Each file is bounded at 16 MiB. Up to 512 artifacts plus the
expectation may occupy 128 MiB total. The original v3 cohort contains 371
artifacts totaling 49,997,971 bytes before the expectation. Exit codes are 0
for the specified coverage, 2 for blocked and 1 for invalid input.

[Coverage](../../tools/scientific_scenario_coverage.py) binds the package,
fixtures, reviews and selection witnesses. [Lifecycle](../../tools/scientific_scenario_runs.py)
checks process records. [Readbacks](../../tools/scientific_scenario_readbacks.py)
checks masks and exports. [Recovery](../../tools/scientific_scenario_recovery.py)
checks the writer and import evidence. Full exports require the original
native/full.sqlite and native/full.mat bytes alongside checker results and
hashes. Included-only exports also require both original files. The
validator performs no numerical replay. The interrupted case requires an
explicit first-exit warning, previous view retention, successful reopen,
committed data with follow-up reconciliation pending and a clean final Quit.

During shutdown a historical database process can identify its parent
monitor after listener retirement. A version probe cannot stand in for
that process. A singleton refresh requires one recorded exit notification
with a 100 ms timeout, or 180 ms for barrier and recovery runs with a
15 ms settle interval. These are observation settings, not latency targets.

A passing report cannot establish latest-view saving during a fault, performance,
authorship independence or release readiness. Future cohorts require new
independent evidence selection and review of every changed digest.
