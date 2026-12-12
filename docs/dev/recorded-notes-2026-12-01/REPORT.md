# Recorded notes and custom metadata

Recorded owner notes are preserved as timestamped source metadata. This change
adds exact text-value discovery fields for experiment, animal, preparation, cell,
epoch group, epoch block and epoch owners, retaining their UUID ancestry. Only
levels with recorded notes in registered recordings are offered. Original metadata,
scientific fingerprints and existing raw-note predicate meanings are unchanged.

The predicate editor exposes these fields under Recorded notes. Searching
custom note also finds named custom H5 properties, preserving the original names.
Selecting a note field opens recorded text choices. Has note uses exact array
membership rather than substring matching. An unchosen value is distinct from an
explicitly selected empty note. Frozen Workbench menus retain their candidate,
selection and binding fences. The existing 4 KiB encoded literal menu bound applies;
longer notes remain preserved in the source metadata.

A breaking projection contract rebuilds older disposable source projections on
project open. Existing sources must remain available for their normal identity
verification. This does not add note editing or change export schemas.

Unfinished conditions remain disabled without premature red validation banners.
Malformed values and unavailable fields still show errors, including when an
earlier condition is unfinished. Field, operator and value controls share their
grid-row height; two-line property labels remain readable.

Pre-release source checks covered exact matching, ancestry, duplicate/empty notes,
live and frozen value scopes and closing-authority rejection. Native Electron
review exercised field discovery, picking a recorded note, matching results,
cancel/reopen behavior, quiet unfinished conditions and aligned controls using
production React and isolated synthetic SQL fixtures. This is separate from
packaged release qualification. Original private audit material remains local.

Earlier local performance evidence included one count-all review flag under
concurrent CPU-heavy research; its rerun was interrupted and remains unqualified.
Release publication requires fresh exact-source regression, strict million-row
comparisons and complete packaged candidate qualification through the standard CI
gates. No older receipt qualifies this new release commit.

## Independent retained-lifecycle review (2026-12-05)

The release frontend suite identified six stale review receipts. Independent
source review compared the changed predicate presentation, builder, dialog,
value-input, editor and compiler helpers against main `53dc3315`. All supported
effect sites are unchanged, but indirect lifetime behavior was reviewed explicitly:
note selection can open the existing chooser immediately, frozen context changes
remount it, and remote values use candidate-owned fences rather than live scope.
The shared resource owner still cancels or suspends hidden reads; active-only
listeners, focus and portals retain their cleanup. Pure aliases/defaults and
incomplete-value validation acquire no request or scientific authority. Authored
drafts remain separate from explicit search submission.

The six retained-UI receipts now describe those behaviors and name the relevant
mounted controls: exact and empty-note selection, frozen request parameters, stale
generation rejection, catalog-refresh gating, project changes and mixed-row error
visibility. No application code or effect-site receipt changed in this follow-up.

Validation: the release-checkout inventory check passed for all 267 production
modules. Fifty-seven focused pure, mounted and retained-read tests passed using
the existing provisioned review worktree; every frontend source and test file
under `src` and both policy tools were verified byte-identical to this candidate.
This local run supplies focused behavior evidence, not an exact-release package
claim. Fresh release CI remains required after the receipt-only correction.
