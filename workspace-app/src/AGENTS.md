# Frontend module navigation

Start in the module folder for the responsibility you are changing:

- [Presentation sessions](presentation/AGENTS.md): route snapshots, destination
  fallbacks, checkpoints and deletion pruning; public session factory and tests
  live together. App composes navigation, persistence and scientific owners.

- [Tree selection](tree-selection/AGENTS.md): ordered first-epoch and bounded
  range reads; callers retain gestures, cancellation ownership and publication.
- [Group save/recovery](group-save/AGENTS.md): exact retry identity, compact
  recovery and deferred preview release; preview, UI and undo remain callers.

- [Renderer view drafts](renderer-drafts/AGENTS.md): queued persistence, load recovery
  and React lifetime binding; native storage and shared lifecycle remain separate.

- [Protocol tree layout](protocol-tree-layout/AGENTS.md): versioned layout saves
  and the real React load/save lifetime; scientific grouping remains separate.

- [Workspace navigation](workspace-navigation/AGENTS.md): route/history identity and
  React navigation lifetime; restored views do not restore scientific consent.

- [Search activation](search-activation/AGENTS.md): bounded global-search reuse,
  App-shell activation and action-time freshness; typed metadata matching remains
  a named public entry.
- [Requested summaries](requested-summaries/AGENTS.md): requested-field policy,
  controller, React lifetime and submit/poll/cancel adapter; backend computation
  and scientific membership remain separate.
- [Attested tree ancestors](tree-ancestors/AGENTS.md): bounded nonterminal reuse,
  fresh witness leases, provider lifetime and column orchestration.
- [Typed query presentation](typed-query/AGENTS.md): typed predicate and split
  editors, registry identity and ordered joint recipes.
- [Incoming workbench](incoming-workbench/AGENTS.md): queue and frozen review
  presentation; command choreography and ephemeral consent retain separate entries.
- [Trace windows](traces/AGENTS.md): bounded recorded samples, inclusive time and
  missing-sample segmentation; resource/cache lifetime remains shared.

The remaining presentation owners are grouped by responsibility:

- Browsing and inspection: [epoch browser](epoch-browser/AGENTS.md),
  [tree browser](tree-browser/AGENTS.md), [cell QC](cell-qc/AGENTS.md) and
  [protocol overview](protocol-overview/AGENTS.md).
- Metadata and controls: [metadata explorer](metadata-explorer/AGENTS.md),
  [metadata refresh](metadata-refresh/AGENTS.md),
  [summary controls](summary-jobs/AGENTS.md) and
  [annotations](annotations/AGENTS.md).
- Project workflows: [project workspace](project-workspace/AGENTS.md),
  [recording import](recording-import/AGENTS.md), [exports](exports/AGENTS.md),
  [file picker](file-picker/AGENTS.md) and [undo](undo/AGENTS.md).
- Local preferences and application presentation:
  [project preferences](project-preferences/AGENTS.md),
  [appearance](appearance/AGENTS.md) and [app updates](app-updates/AGENTS.md).

These folders retain named public entries and existing authority boundaries. See
also the [architecture map](../../ARCHITECTURE.md).

From `workspace-app`, prepare the [source checker](epoch-browser/AGENTS.md#checked-source-variants)
with `npm ci --prefix ../tools/epoch-types --ignore-scripts`.
Run `npm test` from `workspace-app` for recursive `.test.js` discovery with the
React preload, or use a module's explicit command. Do not import test support into
production. The [catalog](../../docs/architecture/adopted-port-checks.json) guards
public entry/import rules; run `python3 -B tools/architecture_guard.py check
--language javascript` from the repository root. Tests and the guard require
`RIEKE_TEST_DOM_MODULE` to be unset. No native qualification follows from these
frontend checks.

## Query building sends no previews

No preview counts or statistics while a query is being built; results show on run;
one after-query summary job follows. The only request allowed while editing is
tag-name autocomplete (`/annotation-tags?q=`). See
[typed-query](typed-query/AGENTS.md) and [metadata explorer](metadata-explorer/AGENTS.md).

## Selection and highlight styling

Selection, active navigation and highlights use background fill, label emphasis
and existing checkmarks or switches. Do not add or recolor a border, outline,
inset shadow or side stripe just to show selection. An existing uniform neutral
container border may remain; changing state must not change its width or padding.
Do not decorate rounded cards, warnings or nested query groups with a thick edge.
Use their text, icons, background and indentation to convey meaning.

Editable text fields, searches, textareas and editable regions show their native
caret. The field, its placeholder and any surrounding search or value wrapper
keep their resting colors and geometry during editing. Keyboard navigation gives
a fill to nontext controls and choices, including adjacent action buttons. Pointer
presses on momentary buttons return to the normal hover or resting state on release.
Forced-color mode uses the system Highlight color so keyboard focus remains visible
when the platform suppresses backgrounds. Keep control geometry stable on focus.
Structural pane separators, tree connector lines, native control indicators and
transient drag insertion markers are not decorative selection stripes.
Apply this rule across the UI, including dialogs, pickers, QC, imports, exports,
appearance, search and project management—not only the epoch trees.

Selected items must retain a visible background highlight in every palette. Check
Light, Dark and Fred, including selected-plus-highlighted and hover states. Use
semantic text colors with sufficient contrast on the actual fill; stronger fills
may need `--ink-secondary` instead of muted text. System resolves to Light/Dark.

## Retained workspace presentation

`retainedWorkspaceViews.js` owns the live route/subpanel lifetime, per-route session callbacks, visibility context, protected dirty/busy entries, and scoped modal visibility. Eight destinations is a soft cap: dirty entries and accepted writes prevent silent eviction. Hidden view effects suspend, except while an operation is pending; hidden wrappers remain inert. Read hooks independently require active retained visibility during that exception, while accepted command/write owners continue. Hidden reloads wait for activation; committed visibility fences imperative overview reloads. `useUnmountGuard` preserves hidden draft guards through the outer owner. Historical visits remain distinct, while explicit plain destination reuse preserves the live instance. Scientific witness reads and custom request owners never enter the display-read reuse path. `retainedWorkspaceViews.test.js` covers callbacks, cap behavior, hidden writes/guards/modals and read policy. `traces/retainedReadLifecycle.test.js` checks an unrelated annotation scan, deferred reload, initial-offer retirement, cursor cancellation and an abandoned reveal.

Retained destination callbacks that navigate must use the owner’s `whenCurrent` gate. Its activity/route token is invalidated on departure, including departure followed by history return. Accepted operation completion still calls data invalidation; only navigation is suppressed for a stale origin. Source merge has its own equivalent owner-token contract.

Retained eviction protects both explicit dirty/busy state and nonempty unmount guards. `RetainedPortal` carries owner visibility into shared header targets using hidden/inert presentation while keeping accepted operation owners mounted. Activity reconnect must reestablish resource authority/listeners without resetting unchanged semantic presentation state. Regression controls live in `retainedControls.test.js`; Protocol tab completions use a tab token in addition to route fencing.

Use `useSemanticReset(identity, resetPresentation)` only for synchronous presentation transitions under explicit domain identity or user intent. Never suppress a request, subscription, cleanup, storage write, or scientific consent renewal with this helper. Global input handlers, focus, modal top-layer state and portals must check active retained visibility because pending writes can keep hidden effects mounted.

`retainedLifecyclePolicy.test.js` checks the complete App dependency closure against [reviewed lifetime receipts](../../docs/architecture/retained-ui-lifetimes.json). A changed fingerprint requires review of ownership and behavioral evidence, not mechanical regeneration. Run `node retainedLifecyclePolicy.mjs --census` from `workspace-app` to inspect current supported effect sites. Keep callbacks and dependency helpers in scope; a hook-call-only review misses indirect behavior changes. See the [independent audit](../../docs/dev/retained-lifecycle-independent-audit-2026-10-13.md) and [implementation contract](../../docs/dev/ui-cache-implementation-2026-10-13.md).
