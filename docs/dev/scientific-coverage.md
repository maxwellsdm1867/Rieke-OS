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
and active-writer drain deferral. No adapter for those scenarios exists here.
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
