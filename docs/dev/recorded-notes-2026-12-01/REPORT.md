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
