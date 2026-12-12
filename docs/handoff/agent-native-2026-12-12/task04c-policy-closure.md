# Proposed fixed trusted policy inputs for 04c1

Proposal only; this transport commit does not enact a trust baseline or add remote-ci orchestration. Independent-current-head-review remains pending. No review-provider or enforcement policy is selected.

After independent Standards and Spec review, root may record an accepted immutable verifier commit V and its hashes outside candidate writes in the existing task evidence. Invoke V from its clean checkout. The upcoming adapter must compare candidate policy bytes against that deliberately pinned baseline and block unsupported policy changes; neither a candidate argument nor its own JSON can authorize a different validator.

For the later implementation review, begin with the existing literal `tools/verify.py:INPUTS` list, which already includes the verifier/planners, integration/reuse transport, catalog, workflows and runtime/lock identity. Add only this concrete missing set as its actual use is audited:

- `desktop/package.json`, `workspace-app/package.json`: command definitions referenced by the admitted workflows.
- `.github/workflows/desktop-startup-quit.yml`, `.github/workflows/verify.yml`: called job definitions when validating those selected job identities.
- Any directly imported local helper of the trusted plan-description/identity code that is not already in INPUTS, enumerated explicitly during that adapter's review. Candidate modules must never be imported to discover this list.

The transport itself uses only its admitted owner code, Python stdlib, the explicitly GitHub.com/GET `gh` invocation, and the existing signed-in credential. Runtime/PATH executable provenance belongs in the trusted launcher choice. This is not a transitive attestation service and does not newly authenticate arbitrary candidate tests, external Actions code, or scientific/performance results. Until the subsequent comparison/identity seam is implemented and reviewed, artifact bytes and API records remain data rather than current-PR qualification.
