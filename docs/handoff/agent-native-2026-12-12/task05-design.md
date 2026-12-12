# Task05: live/frozen source boundary — reviewed design proposal

Status: DESIGN ONLY, awaiting root review. Inspected application source is clean 892a0b2f9dc5576ffc7c526bad18ec90819eabde in agent-native-baseline/Rieke-OS. The verifier mapping below was inspected separately at agent-native-ci-wiring/Rieke-OS, cd0a2148 (PR147); it is not part of the application baseline. No application edits, dependency installs, compiler runs, native launches, or performance checks were performed for this proposal.

Root reports two native organization baselines passed (runs11/12) and independently audited. Four full scientific cases remain blocked. Those are existing prerequisite receipts, not evidence produced by this design.

## Proposed first adoption and explicit limit

Check the complete four-file pure-JavaScript import closure:

1. workspace-app/src/epoch-browser/epochBrowserSource.js
2. workspace-app/src/epoch-browser/frozenReadContext.js
3. workspace-app/src/epoch-browser/curationReceipts.js
4. workspace-app/src/annotations/annotationReceipts.js

The first two are the adopted request boundary. The latter two are necessary checked dependencies, not newly adopted command interfaces. Neither imports another module. There is no React dependency in this closure. Add JSDoc to the implementations themselves; retain their named exports and existing import paths. No replacement declaration file, forwarding facade, generated surrogate implementation, `any`/`Object` catch-all, or unchecked import shadow may stand in for those files.

This checks actual production calls: loadProtocolSelection → epochPageRequest and epochPageRevision; epochPageRequest → frozenReadPath; frozenReadPath → frozenReadQuery; epochPageRevision → curationReceipts.canonical; frozenTreePresentationScope → annotationFilterNeedsRefresh. Compile-time consumer fixtures separately exercise all exported source variants against these actual implementations.

**It does not check the external Inspector call.** Inspector.jsx:485 is the only production external caller of loadProtocolSelection. Its function selectMembershipRows creates the live source literal after the current lifecycle/authority guards. Checking that entire React owner and its imports is a materially broader migration. The small useEpochBrowserPage hook also imports React, workspaceRequest and retainedWorkspaceViews; it is not a four-file extension. If an externally checked UI caller is a Task05 acceptance requirement, root must reject this narrower adoption or approve the larger closure. Do not call a copied Inspector expression, extracted AST fragment or synthetic test a checked UI caller.

## Type contract without changing wire behavior

Keep `kind: 'protocol' | 'predicate'` and distinguish the protocol variants by readContext:

- LiveProtocolSource: kind protocol; protocolId string; query optional URLSearchParams-compatible string; readContext absent/null; queryRevision optional string/null; bindingVersion optional number; pageSize optional number. Browsing currently permits absent expected revision and does not require a binding version.
- LiveProtocolSelectionSource: live protocol source with required queryRevision string and bindingVersion number. loadProtocolSelection accepts this narrower type only. Safe-integer/nonempty and current-generation checks remain runtime requirements.
- FrozenProtocolSource: kind protocol; protocolId string; required FrozenCandidateReadContext; query/queryRevision/pageSize as currently accepted. bindingVersion is not selection authority for this source.
- PredicateSource: kind predicate; predicate a recursive JSON value; splits the existing comma-separated string; treeRevision optional string/null where the current revision reader permits observation without a comparison; optional pageSize. Forbid protocolId/readContext/queryRevision/bindingVersion properties with optional never where needed to close structural cross-variant holes.
- EpochBrowserSource = LiveProtocolSource | FrozenProtocolSource | PredicateSource. epochPageRequest accepts that union. epochPageRevision accepts the corresponding receipt-comparison projection, preserving its existing support for a protocol or predicate descriptor with no request-only fields (e.g. no protocolId/predicate/splits). Narrow through kind and readContext; never cast a frozen source to live to appease the compiler.
- FrozenCandidateReadContext: required root and candidate_scope_revision strings, optional selection_token string/null; actor, cohort_key and selection_view_key retain their current optional/null display semantics. frozenReadQuery/Path accept this object or absent/null for the existing live route. Root-format and nonempty checks remain exactly as implemented.

Annotate PageOptions, request options, page/row results and selection transport explicitly. No global assertion that arbitrary server JSON is trustworthy follows: existing malformed, stale, duplicate, partial-page, annotation-generation and cancellation checks remain required. The static response shape describes the transport contract; runtime validators continue to defend it.

Presentation key controls have two different strengths. Passing frozenPresentationScope's string result as the entire read-context object must fail compilation. However, plain string fields cannot nominally distinguish a presentation string assigned to candidate_scope_revision. This first design does **not** claim that stronger property. It would require distinct branded authority and presentation types, plus a reviewed authority-issuance/decoding seam in actual production ingress. Do not introduce brand assertions at consumers, claim a string alias is opaque, or add an unused validator merely to make a negative fixture pass. Root may require that stronger seam as a separate design extension.

## Concrete compiler and checked program

Propose exact devDependency `typescript: "5.9.3"` in workspace-app/package.json and the existing npm package-lock, obtained through the standard pinned npm environment after approval. This is a deliberate stable-version pin, not a claim that it is the latest. Verify lock integrity, installed compiler version and resolved compiler path before the check; refuse absent/mismatched compiler. No npx fallback/download, global compiler, or installed Disco runtime.

Proposed workspace-app/tsconfig.epoch-source.json:

```json
{
  "compilerOptions": {
    "allowJs": true,
    "checkJs": true,
    "noEmit": true,
    "strict": true,
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "types": [],
    "skipLibCheck": false,
    "forceConsistentCasingInFileNames": true
  },
  "files": [
    "src/epoch-browser/epochBrowserSource.js",
    "src/epoch-browser/frozenReadContext.js",
    "src/epoch-browser/curationReceipts.js",
    "src/annotations/annotationReceipts.js",
    "src/epoch-browser/type-fixtures/valid.ts"
  ]
}
```

`files` declares roots, not an import firewall. The driver must enumerate program source files and require exactly these project implementation files plus the selected fixture; compiler standard libraries are separately recognized. A newly imported project file fails the closure assertion pending review. Keep test runner/negative fixtures outside the production entry and build graph. Do not relax strict/checkJs, insert ts-nocheck/ts-ignore, enable skipLibCheck, mask diagnostics, or silently add imported owners. Capture diagnostic fanout after approval; unexpected expansion returns for design review instead of manufacturing a green check.

## Compiler controls and actual execution

Use one Node test at src/epoch-browser/epochBrowserTypes.test.js, loading the pinned TypeScript package locally. `npm run typecheck:epoch-source` invokes that exact node --test file. The ordinary recursive frontend test runner and architecture catalog also discover/run the same test; avoid creating another standalone verification framework.

The test creates a real TypeScript Program from the config and actual repository files. The valid fixture imports those implementations and exercises live browse, live complete selection, frozen pages/path/revision, predicate pages/revision, optional/null live context and frozen display continuity fields. Require zero options/global/syntactic/semantic diagnostics and the exact checked closure.

Compile each invalid fixture independently with the same actual implementation roots. Each fixture contains one marked bad expression and otherwise valid imports/input. Require a semantic diagnostic at that fixture and marked expression span, with the expected diagnostic code/category established for the pinned compiler. Reject unrelated syntax, module-resolution, compiler-installation or implementation diagnostics. No expected-error comments suppress the evidence. A fixture that stops being checked or unexpectedly compiles is a test failure.

Required invalid cases: frozen source to loadProtocolSelection; predicate source to loadProtocolSelection; live selection missing queryRevision; live selection missing bindingVersion; string bindingVersion; frozen context missing root; frozen context missing candidate_scope_revision; entire presentation string used as read context; unknown source kind; invalid declared source property such as predicate readContext. Include mutation controls that weaken the live-only parameter to the union or remove a required frozen field in an owned in-memory compiler host: the corresponding negative test must then detect the lost refusal. Do not mutate the checkout for those controls.

## Existing verification integration

At PR147 cd0a2148, tools/verify.py::command_steps already invokes npm test for source changes and architecture_guard.py test for mapped frontend-only changes. Register epochBrowserTypes.test.js in the existing adopted-port-checks.json mapping for all four owners, the type config, fixture directory, package manifest/lock and test driver. Extend the existing epoch-browser contract/adoption record with the limited static claim and unchecked external callers. The guard's shared paths already include tsconfig/package/lock changes; confirm exact explicit-base plans still execute the typed test on both source and mapped branches.

tools/verify.py::INPUTS already seals workspace-app/package-lock.json. Add the config and direct type-check policy/driver input as appropriate to the same fingerprint contract, with verifier tests proving the planned check cannot disappear on config-only, lock-only, fixture-only or owner-only changes. .github/workflows/workspace-ci.yml consumes the same validated plan; its frontend npm test/mapped frontend branch must actually run this registered test after npm ci. No detached CI-only command, second workflow or documentation-only classification. Keep clean-source identity, runtime/version, closure and diagnostics in the ordinary verifier output. This remains source-check evidence with qualification none.

## Runtime parity and order after approval

Prefer annotations only. Existing numeric URLSearchParams.set calls conflict with strict string parameter types. If narrow String(...) conversions are required, list each as a runtime-body edit and compare exact returned path/options against the unchanged baseline for defaults, zero/nonzero offsets, anchors, cell IDs, cell windows, frozen scope/selection query, duplicate/escaped query values and predicate bodies. Do not silently coerce fields earlier or alter truthiness branches.

Retain epochBrowserSource.test.js, curationReceipts.test.js and existing frozen/selection lifecycle checks. Additional type controls target new compile-time guarantees; runtime controls continue malformed and stale refusal. Catalog and retained-lifetime fingerprints require actual contract review, not mechanical regeneration.

After reviewed implementation and focused source checks, follow the repository's native-first policy for affected browse/complete-selection/frozen workflow before matched core/everyday-million or final release qualification. Bind later receipts to the exact final clean source and keep two earlier baselines unchanged. No type-check pass supplies missing scientific/native cases or promotes a release.

## Reference checks

TypeScript's official release record confirms 5.9.3: https://github.com/microsoft/TypeScript/releases/tag/v5.9.3 . Official checkJs and files behavior: https://www.typescriptlang.org/tsconfig/checkJs.html and https://www.typescriptlang.org/tsconfig/files.html . These were consulted for design; the compiler has not been installed or executed.
