# Phased Implementation

Rhizome's remaining implementation follows the **data, parser, and verification dependency graph**: standing up live-Obsidian verification first (Stage 0), building shared `@core` scanner and index primitives once up front (Stage 1), syncing incremental user reference docs alongside template/codeblock upgrades (Stages 2–4), isolating CodeMirror 6 Live Preview atomic-caret math and unresolved-link UI hooks into focused adapters (Stages 4.5 & 5), and finishing with unattended stateful soak testing plus visual Diátaxis documentation (Stage 6).

> [!TIP] How to Pick Up the Next Work Chunk
>
> 1. Locate the first `[ ]` row in the **Master Progress Table** whose `Depends on` chunks are all marked `[x]`.
> 2. Read **only** that chunk's listed **Authoritative Specs** and **Target Modules** to keep context lean.
> 3. Implement the chunk, satisfy every check in its **Done Gate**, and flip `[ ]` -> `[x]` in **both** the Master Progress Table and the chunk heading in the same commit.

```mermaid
flowchart TD
  Base["Completed Baseline (4VL Search, @query DAG, Explain Plan, ◊ Inline, Classifier 1.1, Fence/Target Parser 2.1)"]
  S0["Stage 0: Live-Obsidian Test & Vault Foundation (0.1 -> 0.2 -> 0.3)"]
  S1["Stage 1: Unified Scanner & Inline Property Indexing (1.2 -> 1.3)"]
  S20["Chunk 2.0: User-Docs Sync Pipeline & Baseline Reference Docs"]
  S2["Stage 2: Codeblock Guards, Render Budgets, & | body (2.2 -> 2.3 -> 2.4)"]
  S3["Stage 3: Non-Interactive One-Time Tags & PositionMarkers (3.1 -> 3.2 -> 3.3)"]
  S4["Stage 4: Interactive Modals & Template Triggers (4.1 -> 4.2 -> 4.3 -> 4.4 -> 4.5)"]
  S5["Stage 5: Inline Property CM6 UX, Linter, & Sidebar (5.1 -> 5.2 -> 5.3 -> 5.4)<br/>(5.1–5.3 independent after Stage 1; 5.4 docs use 2.0)"]
  S6["Stage 6: Stateful Soak Engine & Final Diátaxis Visual Pass (6.1 -> 6.2)"]
  Post["Post-Core Track: | visualize & Text Segmentation (P.1)"]

  Base --> S0
  S0 --> S1
  S1 --> S20
  S1 --> S2
  S20 --> S2
  S2 --> S3
  S3 --> S4
  S1 --> S5
  S20 -.-> S5
  S4 --> S6
  S5 --> S6
  S6 -.-> Post
```

---

## Master Progress Table

| Status | Chunk         | Stage     | Summary                                                                                                                                                                      | Depends on          |
| :----: | :------------ | :-------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------ |
| `[x]`  | **Baseline**  | Shipped   | 4VL Search & Prose Indexer (`search()`), `@query` DAG & Spatial Filters, `rhizome-sample` & Extended Explain Plan, `◊` Inline Expressions, Baseline Runner & `rhizomeFolder` | —                   |
| `[x]`  | **Chunk 1.1** | Stage 1   | Standalone Classifier Algebra `classify()` + unit & `fast-check` property suite (`P17–P34`, model-printer oracle)                                                            | Baseline            |
| `[x]`  | **Chunk 2.1** | Stage 2   | Fence `active` / `closed` `TabMode` & `{% target <Expr> [, mode: <Expr>] %}` unified `<ArgList>` parser                                                                      | Baseline            |
| `[x]`  | **Chunk 0.1** | Stage 0   | `excludedFolders` indexing setting & live cache eviction/reconciliation                                                                                                      | Baseline            |
| `[x]`  | **Chunk 0.2** | Stage 0   | `scripts/obsidian-ctl.mjs`, `__DEV__` `devFlushAndSettle()`, & CLI skill/command alignment                                                                                   | `0.1`               |
| `[x]`  | **Chunk 0.3** | Stage 0   | Official `@cucumber/gherkin` + Vitest 4 Pickle bridge & baseline smoke `.feature` suite                                                                                      | `0.2`               |
| `[ ]`  | **Chunk 1.2** | Stage 1   | Single-pass Unified Scanner, standalone-line `PositionMarkers`, & Rhizome inline property parser (`.` / `!` / `~` / `bare` + Dataview fallback)                              | `1.1`, `0.3`        |
| `[ ]`  | **Chunk 1.3** | Stage 1   | §8 tag containment attribution/excision, `\#` unescaping, frontmatter `classify()`, & live Reading-mode **P2** BDD verification                                              | `1.2`               |
| `[ ]`  | **Chunk 2.0** | Stage 2   | Idiomatic `scripts/sync-user-docs.mjs` pipeline, `docs/user/` skeleton, & baseline Reference/Explanation pages                                                               | `1.3`               |
| `[ ]`  | **Chunk 2.2** | Stage 2   | `[data-rhizome-block]` nested guard, hover **Copy Markdown** button, & `TemplateDirectory` preview heading fix                                                               | `0.3`               |
| `[ ]`  | **Chunk 2.3** | Stage 2   | `InteractiveRenderBudget` vs. `LongFormRenderBudget` split & unshadowable `isReactive` on `TemplateTargetState`                                                              | `2.1`, `2.2`        |
| `[ ]`  | **Chunk 2.4** | Stage 2   | Async Pass 2 `\| body` filter (reusing Stage 1 Unified Scanner + reactive `rhizome`-fence stripping)                                                                         | `1.3`, `2.0`, `2.3` |
| `[ ]`  | **Chunk 3.1** | Stage 3   | `{% frontmatter <ArgList> %}` frontmatter-only cloning on `VaultQueryMatch` objects                                                                                          | `1.3`, `2.4`        |
| `[ ]`  | **Chunk 3.2** | Stage 3   | `{% target %}` edit modes (`if_missing`, `prepend`, `append`), standalone-line `PositionMarker` replacement, & existing-note `@this` binding                                 | `2.1`, `3.1`        |
| `[ ]`  | **Chunk 3.3** | Stage 3   | `{% cursor [<Expr>] %}`, `@active`, `@created`, & Stage 3 live BDD + Reference docs                                                                                          | `3.2`               |
| `[ ]`  | **Chunk 4.1** | Stage 4   | Pass 1 loop validation for `prompt`/`suggest`, modal clock pausing, & `@input` deep-path state (`untouched -> touched`)                                                      | `3.3`               |
| `[ ]`  | **Chunk 4.2** | Stage 4   | `PromptModal`, `SuggestModal`, & `CollectTemplateInputs` authoring command                                                                                                   | `4.1`               |
| `[ ]`  | **Chunk 4.3** | Stage 4   | `NewNoteFromTemplate` multi-block commits (`CreateBlock` + concatenated `InsertBlock`) & `TemplateMapping` settings                                                          | `4.2`               |
| `[ ]`  | **Chunk 4.4** | Stage 4   | `InsertTemplateAtSelections` (`@selections`/`@selection`/`@clipboard`, single-Undo CM6 `changeByRange`, YAML offset shift)                                                   | `4.3`               |
| `[ ]`  | **Chunk 4.5** | Stage 4   | `NewNoteFromUnresolvedLink` isolated adapter (Live Preview, Reading View, Mobile tap, `editor-menu`)                                                                         | `4.4`               |
| `[ ]`  | **Chunk 5.1** | Stage 5   | CM6 `inputHandler` typing aids (`%%.`, `%%!`, `%%~` + `Tab`) & `@codemirror/lint` inline-property/marker diagnostics                                                         | `1.3`               |
| `[ ]`  | **Chunk 5.2** | Stage 5   | CM6 `StateField` Live Preview decorations (`~`, `.`, `bare`, `.` `PositionMarkers`, & opt-in plain-comment collapse toggle)                                                  | `5.1`               |
| `[ ]`  | **Chunk 5.3** | Stage 5   | Collapsed `!` (`single` & `!` `PositionMarkers`) `atomicRanges`, single-caret-stop / bare-Backspace filters, & IME freeze                                                    | `5.2`               |
| `[ ]`  | **Chunk 5.4** | Stage 5   | Read-only Inline Properties Sidebar view (caret highlight, scroll-along, click-to-jump) & Stage 5 Reference docs                                                             | `5.3`, `2.0`        |
| `[ ]`  | **Chunk 6.1** | Stage 6   | Weighted Stateful Soak engine, Quarantine-and-Branch (`.soak-findings/`), & Five Oracles burn-in                                                                             | `4.5`, `5.4`        |
| `[ ]`  | **Chunk 6.2** | Stage 6   | Diátaxis `tutorials/` & `how-to/` guides, automated clipped `dev:screenshot` PNGs, Gifox captures, & Publish readiness                                                       | `6.1`               |
| `[ ]`  | **Chunk P.1** | Post-Core | Visualization filter (`\| visualize`), `VizLockStore`, & `Intl.Segmenter` filters (`\| paragraphs`, `\| sentences`, `\| words`)                                              | `6.2`               |

---

## Completed Baseline (`[x]`)

- `[x]` **4VL Search & Prose Indexer:** Chevrotain filter parser/compiler, Kleene/Belnap 4VL evaluator, IndexedDB `BodyScanCache`, and radix-trie `ProseIndex` backing `search()` (`src/core/search/`, `src/adapters/body-scan-cache.ts`).
- `[x]` **`@query` DAG Waves & Spatial Filters:** Multi-query wave partitioning (`query-partitioner.ts`), `inside` / `encloses` spatial filters (`spatial-filters.ts`), and reactive `ActiveQueryRoster` invalidation (`src/adapters/active-query-roster.ts`).
- `[x]` **`rhizome-sample` Workbench & Extended Explain Plan:** Interactive authoring workbench, scope/concept explain callouts, and railroad grammar generation (`src/adapters/rhizome-sample-workbench.ts`, `src/core/templates/explain/`, `docs/railroad/`).
- `[x]` **`◊` Inline Expressions:** Host-resolved inline `` `◊ ...` `` rendering in Reading mode and CM6 Live Preview (`rhizome-inline-postprocessor.ts`, `rhizome-inline-live-preview.ts`, `rhizome-inline-suggest.ts`).
- `[x]` **Baseline Template Runner & Single `rhizomeFolder` Setting:** Declarative settings tab with single `rhizomeFolder` root (`/templates`, `/partials`, `/layouts`, `/logs`), `FolderLadder`, and baseline note-creation/insertion scaffolding (`src/settings.ts`, `src/adapters/template-runner.ts`).
- `[x]` **Chunk 1.1 — Classifier Algebra (`classify()`):** Standalone `classify()` parser/evaluator + unit and `fast-check` property tests (`P17–P34`, model-printer oracle) in `src/core/scanner/classifier.ts`, `classifier-dag.ts`, and `classifier-selector.ts`.
- `[x]` **Chunk 2.1 — Fence `TabMode` & `{% target %}` Unified Parser:** Fence `active` / `closed` `TabMode` parsing on `src/core/templates/template-blocks.ts` and unified `<ArgList>` `{% target <Expr> [, mode: <Expr>] %}` syntax in `src/core/templates/target-tag.ts`.

---

## Stage 0: Live-Obsidian Test & Vault Foundation

Establishes vault segmentation (`Rhizome/`, `Test/`, `Documentation/`), deterministic plugin quiescence, and the live-Obsidian BDD runner before landing scanner, editor, and modal features.

### `[x]` Chunk 0.1 — `excludedFolders` Indexing Setting & Live Eviction

- **Depends on:** Baseline
- **Authoritative Specs:** `docs/spec/Live Obsidian Testing and Soak Specification.md` (§2)
- **Target Modules:** `src/settings.ts`, `src/adapters/plugin-data-store.ts`, `src/adapters/body-scan-cache.ts`, `src/main.ts`, `tests/`
- **Scope:**
  - Add `excludedFolders: readonly string[]` (default `[]`) to `RhizomeSettings` and `mergeSettings`, normalizing vault-relative folder prefixes with the `rhizomeFolder` path-validation rules (rejecting empty, `.`, `..`, and `app.vault.configDir` paths).
  - Add the `excludedFolders` control inside the **Indexing** group of `RhizomeSettingTab.getSettingDefinitions()` strictly above `this.getDiagnosticsPageDefinition()`.
  - Feed `excludedFolders` through a shared folder-prefix matcher into **both** `RhizomePlugin.isIgnoredNote(file)` and `BodyScanCache`'s `isIgnoredPath(path)` predicate strictly as an index-exclusion boundary (`NormalizedDocumentCache`, `BodyScanCache` / `ProseIndex`, `BacklinkIndex`, and `InlineHostResolver`)—leaving `FolderLadder` and Explain Plan folder-exclusion hints unchanged.
  - Wire `RhizomeSettingTab.setControlValue('excludedFolders', ...)` to evict newly excluded paths from caches, reconcile newly included notes in `BodyScanCache`, notify `InlineHostResolver`, and reset `ActiveQueryRoster` live without a manual rebuild.
- **Done Gate:** `npm test`, `npm run typecheck`, `npm run lint`, and `npm run build` pass with unit tests covering normalization, `isIgnoredNote` + `BodyScanCache` path scoping, and live eviction/reconciliation.

### `[x]` Chunk 0.2 — `obsidian-ctl.mjs`, `devFlushAndSettle()`, & CLI Skill Update

- **Depends on:** `0.1`
- **Authoritative Specs:** `docs/spec/Live Obsidian Testing and Soak Specification.md` (§3)
- **Target Modules:** `scripts/obsidian-ctl.mjs`, `esbuild.config.mjs`, `src/main.ts`, `tests/obsidian/probes/`, `.kilo/skill/obsidian-cli/SKILL.md`, `.kilo/command/verify-in-obsidian.md`
- **Scope:**
  - Build `scripts/obsidian-ctl.mjs` invoking `obsidian` via `child_process.execFile('obsidian', ['vault=obsidian-narradin', ...])`, bundling typed probes (`tests/obsidian/probes/*.ts`) in memory via `esbuild` with structured JSON envelopes and `Test/` mutation path guards.
  - Add `vault=obsidian-narradin` to `reloadPlugin` in `esbuild.config.mjs` and align `.kilo/skill/obsidian-cli/SKILL.md` and `.kilo/command/verify-in-obsidian.md` with the `obsidian-ctl.mjs` / Idiomatic Mutation Ladder workflow.
  - Implement `__DEV__`-guarded `devFlushAndSettle()` on `RhizomePlugin` awaiting `waitForVaultReady()`, pending `REACTIVE_QUERY_DEBOUNCE_MS` / template-reset timers, in-flight IndexedDB writes, and active codeblock/inline render cycles; verify `main.js` production builds tree-shake `devFlushAndSettle()` completely.
- **Done Gate:** `npm run build && npm run audit:bundle` confirms zero production bundle leakage, and `node scripts/obsidian-ctl.mjs` probes successfully round-trip against `obsidian-narradin`.

### `[x]` Chunk 0.3 — Official Gherkin + Vitest 4 Bridge & Baseline Smoke Features

- **Depends on:** `0.2`
- **Authoritative Specs:** `docs/spec/Live Obsidian Testing and Soak Specification.md` (§2.3, §4)
- **Target Modules:** `package.json`, `vitest.obsidian.config.ts`, `tests/obsidian/gherkin-bridge.ts`, `tests/obsidian/steps/*.steps.ts`, `tests/obsidian/features/smoke.feature`
- **Scope:**
  - Install `@cucumber/gherkin`, `@cucumber/messages`, and `@cucumber/cucumber-expressions` in `devDependencies` (`^` carets) and verify MIT license and zero `main.js` reachability (`npm run check:licenses && npm run audit:bundle`).
  - Implement the ~80-line Pickle bridge (`tests/obsidian/gherkin-bridge.ts`) compiling `.feature` files (`Rule:`, `Background:`, `Scenario Outline:` + `Examples:` DocString/DataTable interpolation, `@tags`) into serial Vitest 4 tests (`vitest.obsidian.config.ts` with `fileParallelism: false`, `maxConcurrency: 1`) with boot-time unambiguous step validation.
  - Wire suite-level `plugin.settings` + `Rhizome/` digest snapshotting, `"Documentation"` exclusion, `afterEach` gates (`obsidian dev:errors` empty, `Test/` trashed via `FileManager.trashFile()`, `documentCache.digest()` check), and baseline smoke `.feature` scenarios exercising shipped `rhizome` blocks and `◊` inline expressions.
- **Done Gate:** `npm run check:licenses`, `npm run audit:bundle`, `npm test`, and `npm run test:obsidian` pass cleanly with `obsidian-narradin` restored to its exact pre-run state.

---

## Stage 1: Unified Scanner & Inline Property Indexing (`@core/scanner`, `@core/search`)

Built ahead of Stages 2–5 because three downstream subsystems (`| body`, standalone-line `PositionMarkers` `%%[.!]? ◊prepend ... %%` / `%%[.!]? ◊append ... %%`, and `{% frontmatter sourceNote %}`) depend on it. Once Stage 1 lands, inline properties are immediately indexed, queryable, and hidden natively by Obsidian in Reading mode and PDF export even before Stage 5's Live Preview decorations exist.

### `[ ]` Chunk 1.2 — Unified Scanner, `PositionMarkers`, & Rhizome Inline Properties

- **Depends on:** `1.1`, `0.3`
- **Authoritative Specs:** `docs/spec/Inline Property, Scanner, and Index Specification.md` (§1–§7), `docs/spec/Conformance Test Suite & Key Invariants.md` (`P1–P4`, cases `A–S`)
- **Target Modules:** `src/core/scanner/`
- **Scope:**
  - Implement the single-pass **Unified Scanner** over UTF-16 code unit offsets (`Frontmatter`, `FencedCode`, `IndentedCode`, `BlockComment` plain vs. container blank-line bounds, `InlineCode`, `InlineComment`, odd-backslash `%` escapes in `Normal` state, textual `%%` closers, and scanner observations for block comments, strays, and `>= 3` percent runs).
  - Implement standalone-line `PositionMarker` recognition (`plain`, `.`, and `!` sigils + `◊prepend` / `◊append` + optional trailing explanation on `0..3`-space non-indented lines, plus lint observation metadata for `invalid-position-marker` and `mid-line-position-marker`).
  - Implement the Rhizome inline property parser (`single` `.` / `!`, `pair` `~`, and `bare` unordered non-task list lines) alongside legacy Dataview `[k:: v]` / `(k:: v)` fallback on remaining plain-text segments.
- **Done Gate:** Conformance cases `A–S` and `fast-check` invariants `P1` (lossless segmentation) and `P3` (leftmost non-nesting) pass in `npm test` and `npm run test:properties`.

### `[ ]` Chunk 1.3 — §8 Tag Containment Excision, `\#` Unescaping, & Live P2 BDD Verification

- **Depends on:** `1.2`
- **Authoritative Specs:** `docs/spec/Inline Property, Scanner, and Index Specification.md` (§8), `docs/spec/Conformance Test Suite & Key Invariants.md` (`P2`, `P5`, cases `T`), `docs/spec/Live Obsidian Testing and Soak Specification.md` (§4)
- **Target Modules:** `src/core/search/metadata-normalizer.ts`, `src/core/scanner/body-scanner.ts`, `src/adapters/normalized-document-cache.ts`, `tests/obsidian/features/`
- **Scope:**
  - Wire §8 `MetadataCache` tag containment attribution, tag + preceding-whitespace excision, odd-backslash `\#` unescaping, and null normalization (`""`, `null`, `Null`, `NULL` -> `null`) into `metadata-normalizer.ts`.
  - Add `contexts` and `tags` to `NormalizedPropertyLocation` and run `classify()` on YAML frontmatter keys.
  - Add live-Obsidian `.feature` scenarios verifying inline property querying and end-to-end **P2** (zero leaked comment/sigil syntax across `.`, `!`, `~` headers/closers, and `PositionMarkers` in Obsidian 1.14 Reading mode).
- **Done Gate:** Conformance cases `T`, property `P5`, `npm test`, `npm run test:properties`, and `npm run test:obsidian` Reading-mode **P2** scenarios pass.

---

## Stage 2: User Docs Sync Pipeline & Codeblock / `| body` Upgrades (`@core/templates`, `rhizome-codeblock.ts`)

Establishes the idiomatic `docs/user/` -> `Documentation/` sync pipeline once query and inline-property syntax is frozen, and lands low-risk codeblock, render-budget, and `| body` upgrades needed by Stage 3.

### `[ ]` Chunk 2.0 — Idiomatic User-Docs Sync Script & Baseline Reference/Explanation Docs

- **Depends on:** `1.3`
- **Authoritative Specs:** `docs/spec/User Documentation Pipeline Specification.md` (§1–§3), `docs/spec/Filter Syntax.md`, `docs/spec/Inline Property, Scanner, and Index Specification.md`
- **Target Modules:** `scripts/sync-user-docs.mjs`, `package.json`, `docs/user/`
- **Scope:**
  - Implement `scripts/sync-user-docs.mjs` routing exclusively through `scripts/obsidian-ctl.mjs` (`FileManager.processFrontMatter` for YAML + `.obsidian/types.json` preservation, `Editor` / `Vault.process` for un-mangled Markdown bodies, `FileManager.renameFile` / `trashFile` for moves/deletions, `Vault.createBinary` / `modifyBinary` for `docs/railroad/assets/*.svg` and images, provenance comment stamps, and `--check` drift detection).
  - Scaffold the Diátaxis `docs/user/` tree (`index.md`, `tutorials/`, `how-to/`, `reference/`, `explanation/`, `examples/`, `assets/`) with `◊Rhizome: {"001": "Do not index or query."}` isolation on pure prose pages.
  - Author initial `docs/user/reference/` and `docs/user/explanation/` pages covering frozen Filter Syntax (with railroad SVGs), 4VL semantics, Classifier Algebra, and Inline Properties.
- **Done Gate:** Syncing `docs/user/` into `obsidian-narradin/Documentation/` and running `node scripts/sync-user-docs.mjs --check` succeeds with zero `obsidian dev:errors` and clean isolation from `Test/`.

### `[ ]` Chunk 2.2 — Nested Block Guard, Hover Copy Markdown Button, & Preview Heading Fix

- **Depends on:** `0.3`
- **Authoritative Specs:** `docs/spec/One-time Templates.md` (`RhizomeCodeBlock`, `{% heading %}`, `ReactiveInsertBlock`)
- **Target Modules:** `src/adapters/rhizome-codeblock.ts`, `src/adapters/codeblock-lifecycle.ts`, `styles.css`, `tests/obsidian/features/`
- **Scope:**
  - Add the 2-line `[data-rhizome-block]` DOM ancestor guard in `rhizome-codeblock.ts` so nested `rhizome` / `rhizome-sample` fences inside rendered output stay inert code blocks without executing.
  - Add the hover-revealed **Copy Markdown** button on healthy committed `ReactiveInsertBlock` renders (offset beside Obsidian's edit-block button in Live Preview, shown on hover in Reading View, hidden during standby/error/quarantine states) copying the committed rendered Markdown string to the clipboard.
  - Remove the `headingLevel: 0` override on reactive `TemplateDirectory` previews in `codeblock-lifecycle.ts` so surrounding note headings shift `{% heading %}` previews consistently.
- **Done Gate:** `npm test` and live BDD `.feature` scenarios verifying nested-block inertness, Copy Markdown payload accuracy, and reactive preview heading shifts pass.

### `[ ]` Chunk 2.3 — `InteractiveRenderBudget` vs. `LongFormRenderBudget` & `isReactive`

- **Depends on:** `2.1`, `2.2`
- **Authoritative Specs:** `docs/spec/One-time Templates.md` (_Render Budgets and Triggers_)
- **Target Modules:** `src/core/templates/render-limits.ts`, `src/core/templates/template-target-state.ts`, `src/adapters/codeblock-lifecycle.ts`, `src/adapters/template-runner.ts`
- **Scope:**
  - Split `render-limits.ts` into `InteractiveRenderBudget` (applied to `ReactiveInsertBlocks`, `CollectTemplateInputs`, `InsertTemplateAtSelections`, and `NewNoteFromUnresolvedLink`) and `LongFormRenderBudget` (elevated desktop vs. mobile ceilings applied to `NewNoteFromTemplate` `CreateBlocks` and promoted `InsertBlocks`).
  - Record unshadowable `isReactive` state on `TemplateTargetState` so downstream tags and filters distinguish reactive codeblock renders from one-time `TemplateTriggers` without relying on shadowable scope variables.
- **Done Gate:** Unit tests verify budget selection across trigger kinds, desktop vs. mobile `LongFormRenderBudget` scaling, and unshadowable `isReactive` propagation.

### `[ ]` Chunk 2.4 — Async Pass 2 `| body` Filter

- **Depends on:** `1.3`, `2.0`, `2.3`
- **Authoritative Specs:** `docs/spec/One-time Templates.md` (`| body`), `docs/spec/Template Syntax.md`
- **Target Modules:** `src/core/templates/`, `src/adapters/`, `docs/user/reference/`
- **Scope:**
  - Implement the asynchronous Pass 2 **`| body` filter** (`{{ note_or_path | body [: exclude: [...], language: [...], codeblock: [...], comments: [...], heading: [...], transclusions: [...]] }}`), disallowing it inside synchronous collection-filter item expressions (`where` / `sort` / `group`) and synchronous inline `` `◊` `` spans.
  - Reuse Stage 1's Unified Scanner for mandatory frontmatter removal, fenced/indented code, and `%%...%%` Obsidian comments; strip `rhizome` and `rhizome-sample` fences automatically when `TemplateTargetState.isReactive` is true; emit the `language:` + `codeblock:` conflict warning (last specified option wins); and collapse runs of 3+ blank lines left by stripped blocks down to `\n\n`.
  - Document `| body` in `docs/user/reference/`.
- **Done Gate:** Unit tests, live BDD reactive-cycle/exclusion `.feature` scenarios, and `sync-user-docs.mjs --check` pass.

---

## Stage 3: Non-Interactive One-Time Tags & `PositionMarkers` (`@core/templates`)

Pure Pass 1 / Pass 2 template mechanics—100% testable deterministically before introducing interactive modals.

### `[ ]` Chunk 3.1 — `{% frontmatter %}` on `VaultQueryMatch` (Frontmatter-Only Cloning)

- **Depends on:** `1.3`, `2.4`
- **Authoritative Specs:** `docs/spec/One-time Templates.md` (`{% frontmatter <ArgList> %}`), `docs/spec/Inline Property, Scanner, and Index Specification.md` (§1)
- **Target Modules:** `src/core/templates/frontmatter-tag.ts`, `tests/`
- **Scope:**
  - Expand `{% frontmatter <ArgList> %}` when given a `VaultQueryMatch` note object (`{% frontmatter sourceNote %}`) to copy **strictly** `source === 'frontmatter'` metadata (`locations.properties` / `propertyLocations`, `locations.tags` / `tagLocations`, `locations.aliases` / `aliasLocations`, plus `cssclasses`, excluding `◊Rhizome`) while preserving full merged-map copying when `sourceNote.properties` is passed explicitly.
- **Done Gate:** Unit tests verify `{% frontmatter sourceNote %}` paired with `{{ sourceNote | body }}` clones YAML metadata without duplicating inline `%%.k:: v%%` / `[k:: v]` properties or prose `#tags` into frontmatter.

### `[ ]` Chunk 3.2 — `{% target %}` Edit Modes (`if_missing`, `prepend`, `append`) & `PositionMarker` Replacement

- **Depends on:** `2.1`, `3.1`
- **Authoritative Specs:** `docs/spec/One-time Templates.md` (`PositionMarkers`, `{% target %}`, `ThisNote`, `CreateBlock`)
- **Target Modules:** `src/core/templates/target-tag.ts`, `src/core/templates/template-target-state.ts`, `src/adapters/template-runner.ts`
- **Scope:**
  - Upgrade `{% target <Expr> [, mode: <Expr>] %}` with `mode: "if_missing" | "prepend" | "append" | ["prepend", "append"]` (enforcing mutual exclusion between `"if_missing"` and `"prepend"` / `"append"`, and treating bypassed/skipped `CreateBlocks` as no-ops rather than falling back to `InsertBlocks`).
  - Implement standalone-line `PositionMarker` matching and replacement via Stage 1's Unified Scanner: matching only `0..3`-space (`U+0020`) standalone lines outside excluded ranges (`Frontmatter`, `FencedCode`, `IndentedCode`, `InlineCode`, `BlockComment`), preserving each matched marker's exact raw leading spaces, visibility sigil (`.` / `!`), and explanation text (`<markerLine>\n<rendered>` for `◊prepend`; `<rendered>\n<markerLine>` for `◊append`), falling back to implicit top-of-body / EOF positions when absent, and avoiding duplicate default edge markers when a newly created note's rendered body already contains explicit `PositionMarkers` for an active mode.
  - Initialize `@this` (`ThisNote`) from the existing `TargetNote`'s normalized metadata (on disk or staged earlier in the pass) when `prepend` / `append` targets an existing note, updating dynamically as `{% frontmatter %}` executes.
- **Done Gate:** Unit tests cover collision renaming vs. `if_missing` vs. `prepend`/`append`/`["prepend", "append"]`, `0..3`-space / fence / block-comment marker exclusions, explicit-marker deduplication on creation, and existing-note `@this` binding.

### `[ ]` Chunk 3.3 — `{% cursor %}`, `@active`, `@created`, & Stage 3 BDD + Reference Docs

- **Depends on:** `3.2`
- **Authoritative Specs:** `docs/spec/One-time Templates.md` (`ActiveNote`, `{{ @created }}`, `{% cursor %}`)
- **Target Modules:** `src/core/templates/`, `src/adapters/template-runner.ts`, `tests/obsidian/features/`, `docs/user/reference/`
- **Scope:**
  - Implement `{% cursor %}` and `{% cursor <Expr> %}` emitting `""` or rendered `<Expr>` text while recording body-relative UTF-16 anchor/head selection offsets on `TemplateTargetState` (tracked across concatenated `InsertBlocks`; no-op in `ReactiveInsertBlocks` with explain-plan diagnostic).
  - Expose `{{ @active }}` (normalized metadata of `ActiveNote`, or `null`) and read-only `{{ @created }}` (virtual normalized note objects with final resolved `file.path` and `file.basename` for prior non-skipped `CreateBlocks` in the current pass).
  - Add live-Obsidian `.feature` tests for `{% target %}` edit modes, `PositionMarkers`, `@created` cross-note linking, and CM6 `{% cursor %}` placement; update `docs/user/reference/`.
- **Done Gate:** `npm test`, `npm run test:obsidian`, and `sync-user-docs.mjs --check` pass.

---

## Stage 4: Interactive Input Engine & Trigger Orchestration (`@core/templates`, `src/ui`, `src/adapters`)

Introduces async user input behind clean port callbacks first (Chunks 4.1–4.2), then wires one-time triggers from simplest vault commit to trickiest Obsidian UI hook (Chunks 4.3 -> 4.5).

### `[ ]` Chunk 4.1 — Pass 1 Loop Validation, Modal Clock Pausing, & `@input` Deep-Path State

- **Depends on:** `3.3`
- **Authoritative Specs:** `docs/spec/One-time Templates.md` (`{{ @input }}`, `{% prompt %}`, `{% suggest %}`)
- **Target Modules:** `src/core/templates/template-engine.ts`, `src/core/templates/render-limits.ts`, `src/core/templates/template-target-state.ts`
- **Scope:**
  - Extend `walkTemplateTreePass1` (`template-engine.ts`) to reject `{% prompt %}` and `{% suggest %}` inside direct and indirect (`{% render %}` / `{% layout %}`) loops, and add modal wait-time pausing/resuming to `ctx.renderLimit` (`render-limits.ts`) so user think-time never trips render timeouts.
  - Implement unshadowable `{{ @input }}` deep-path state on `TemplateTargetState`: `untouched -> touched` tracking (distinct from `null`, `""`, `false`, `0`), scalar/object subtree overwrite clearing of invalidated ancestor/descendant touched markers, type-compatibility skipping + coercible pre-filling for `{% prompt %}` (`text` satisfies `multiline`), and candidate-membership skipping (`file.path` for notes, strict equality for scalars/temporals) for `{% suggest %}`.
- **Done Gate:** Unit and property tests cover Pass 1 loop rejection (including across partials), clock pause accounting, and `@input` touched/overwrite/skip transitions.

### `[ ]` Chunk 4.2 — `PromptModal`, `SuggestModal`, & `CollectTemplateInputs` Command

- **Depends on:** `4.1`
- **Authoritative Specs:** `docs/spec/One-time Templates.md` (`{% prompt %}`, `{% suggest %}`, `CollectTemplateInputs`)
- **Target Modules:** `src/ui/`, `src/core/templates/`, `src/main.ts`, `tests/obsidian/features/`
- **Scope:**
  - Build Obsidian `PromptModal` (`text`, `multiline`, `number`, `checkbox`, `date`, `datetime`, humanized labels from `<TargetPath>`, skipping already-compatible touched fields, `Escape` cancelling the entire `TemplateTrigger`) and `SuggestModal` (sequential `FuzzySuggestModal` displaying note basename/path while binding full note objects, wrapping scalars in single-element arrays, `Escape` cancelling) using unified `<ArgList>` syntax (`{% prompt text: "Untitled" as title, multiline: "" as summary %}` and `{% suggest @query.projects as project %}`).
  - Wire the **`CollectTemplateInputs`** authoring command (`checkCallback` active whenever `ActiveNote` is in `TemplateDirectory` regardless of Source vs. Reading tab focus, `view.save()` buffer flush, full top-to-bottom in-memory pass under `InteractiveRenderBudget` with zero disk writes, ephemeral snapshot keyed by `ActiveNote.path` storing `@input` + simulated `@created`, prior-snapshot modal default seeding with fresh untouched state, reactive pane refresh preserving tab focus, and cleanup when all leaves for that Template close).
- **Done Gate:** `npm test` and live CDP modal `.feature` scenarios (multi-field submit, `Escape` cancellation with zero side effects, and `CollectTemplateInputs` reactive preview seeding) pass.

### `[ ]` Chunk 4.3 — `NewNoteFromTemplate` Multi-Block Commits & `TemplateMapping` Settings

- **Depends on:** `4.2`
- **Authoritative Specs:** `docs/spec/One-time Templates.md` (`TabMode`, `CreateBlock`, `InsertBlock`, `TemplateMapping`, `NewNoteFromTemplate`)
- **Target Modules:** `src/adapters/template-runner.ts`, `src/settings.ts`, `src/main.ts`, `tests/obsidian/features/`, `docs/user/reference/`
- **Scope:**
  - Upgrade `NewNoteFromTemplate` to execute `CreateBlocks` independently in document order and concatenate `InsertBlocks` with `\n\n` (sharing heading state, merging staged `{% frontmatter %}`, resolving `TabMode` precedence across blocks, and tracking `{% cursor %}` offsets) under `LongFormRenderBudget`.
  - Commit `prepend` / `append` edits atomically via `Vault.process()`, apply frontmatter via `FileManager.processFrontMatter()`, and place `{% cursor %}` selection(s) after frontmatter mutation completes.
  - Add `TemplateMapping` configuration in `src/settings.ts` (above the **Diagnostics** sub-page bar) plus the companion _Create new note from chosen template_ command that always opens `TemplatePicker` even in mapped folders; update `docs/user/reference/`.
- **Done Gate:** `npm test`, live BDD `.feature` scenarios (`CreateBlock` + `InsertBlock`, `TabMode`, `TemplateMapping` vs. explicit picker, `{% cursor %}`), and `sync-user-docs.mjs --check` pass.

### `[ ]` Chunk 4.4 — `InsertTemplateAtSelections` (Single-Undo CM6 `changeByRange` & YAML Offset Shift)

- **Depends on:** `4.3`
- **Authoritative Specs:** `docs/spec/One-time Templates.md` (`Selection`, `Selections`, `@selections`, `@selection`, `@clipboard`, `InsertTemplateAtSelections`)
- **Target Modules:** `src/adapters/template-runner.ts`, `src/ui/template-picker-modal.ts`, `tests/obsidian/features/`, `docs/user/reference/`
- **Scope:**
  - Expose `{{ @selections }}`, per-iteration `{{ @selection }}`, and lazy `{{ @clipboard }}` (read from system clipboard only when referenced by `ActiveTemplate`).
  - Implement `TemplatePicker` eligibility filtering for `InsertTemplateAtSelections` (never applying `TemplateMapping`), the ascending-sorted per-`Selection` evaluation loop under `InteractiveRenderBudget` (inheriting surrounding heading depth at each `Selection`), single-Undo CodeMirror 6 `changeByRange` replacement, and `ActiveNote` `processFrontMatter` merge with post-YAML byte/UTF-16 length-delta selection adjustment so placed `{% cursor %}` selections remain exact; update `docs/user/reference/`.
- **Done Gate:** `npm test` and live CDP multi-cursor `.feature` scenarios (verifying per-selection replacement, frontmatter length-delta cursor accuracy, and single `Mod+Z` Undo) pass.

### `[ ]` Chunk 4.5 — `NewNoteFromUnresolvedLink` Adapter (Live Preview, Reading, Mobile, Context Menu)

- **Depends on:** `4.4`
- **Authoritative Specs:** `docs/spec/One-time Templates.md` (`NewNoteFromUnresolvedLink`)
- **Target Modules:** `src/adapters/` (self-contained unresolved-link adapter), `src/main.ts`, `tests/obsidian/features/`, `docs/user/reference/`
- **Scope:**
  - Isolate unresolved wiki-link and Markdown-link activation interception across Live Preview, Reading View, Mobile tap, and the `editor-menu` / command trigger into a self-contained adapter module registered cleanly via `this.register*` helpers.
  - Evaluate eligible single-note `ActiveTemplates` (honoring `TemplateMapping` or `TemplatePicker`) under `InteractiveRenderBudget` to create the missing `.md` note so the activated link resolves cleanly; update `docs/user/reference/`.
- **Done Gate:** `npm test`, desktop + `obsidian dev:mobile` live BDD `.feature` scenarios across Live Preview, Reading View, and context menu, and `sync-user-docs.mjs --check` pass.

---

## Stage 5: Inline Property Live Preview UX, Linter, & Sidebar (`src/adapters/codemirror`, `src/ui`)

Chunks 5.1–5.3 are independent of Stages 2–4 once Stage 1 is complete (with Chunk 5.4's reference-doc sync using Chunk 2.0); scheduled after Stage 4 on the linear critical path so core indexing and template features ship unblocked before CM6 atomic-caret polish.

### `[ ]` Chunk 5.1 — CM6 Typing Aids (`%%.`, `%%!`, `%%~` + `Tab`) & Linter Diagnostics

- **Depends on:** `1.3`
- **Authoritative Specs:** `docs/spec/Rendering, Editor, and Sidebar Specification.md` (§2.3, §2.4), `docs/spec/Conformance Test Suite & Key Invariants.md`
- **Target Modules:** `src/adapters/codemirror/`, `tests/obsidian/features/`
- **Scope:**
  - Implement CM6 `EditorView.inputHandler` typing aids in Source mode and Live Preview outside excluded ranges: `%%.` -> `%%.^%%`, `%%!` -> `%%!^%%`, and `%%~` -> `%%~^::%%%%%%` plus `Tab` jump from inside the `~` classifier into the content slot (`%%~k::%%^%%%%`).
  - Implement `@codemirror/lint` diagnostics (no gutter, suppressed on whichever attempt the caret currently touches): unclosed plain-line `%%` line-count `warning` (plus table/mismatched-block warnings), unclosed container-line `%%` `info`, failed sigiled property `info` diagnostics (`"no :: found"`, `text-after-header`, `no-closer` / `bad-closer`, `invalid-classifier`, `control-character`, `%%%` / `\%%` closer hazard), and `PositionMarker` `info` diagnostics (`invalid-position-marker` and `mid-line-position-marker`).
- **Done Gate:** `npm test` and live CDP typing-aid / linter `.feature` scenarios pass.

### `[ ]` Chunk 5.2 — Live Preview Decorations (`~`, `.`, `bare`, `PositionMarkers`, & Plain-Comment Collapse Toggle)

- **Depends on:** `5.1`
- **Authoritative Specs:** `docs/spec/Rendering, Editor, and Sidebar Specification.md` (§1, §2.1, §2.2, §3)
- **Target Modules:** `src/adapters/codemirror/`, `src/settings.ts`, `styles.css`, `tests/obsidian/features/`
- **Scope:**
  - Implement CM6 `StateField` Live Preview decorations: `~` independent header/closer `Decoration.replace` + non-dimmed dotted-underline `Decoration.mark`; `.` interpunct widget (`·`) with `aria-label` + hover preview tooltip (`key`, `contexts`, `value`) for properties and distinct marker badge + hover tooltip (`◊prepend` / `◊append` + explanation) for `.` `PositionMarkers`; `bare` dotted-underline `Decoration.mark` (on content or `::` when empty); and same-transaction touch-to-reveal when a caret or selection touches hidden `~` or `.` ranges.
  - Add settings toggles (above the **Diagnostics** sub-page bar) for Live Preview inline property rendering (on by default), Diagnostics (on by default), and the opt-in single-line Plain-Comment Collapse toggle + command (off by default, never collapsing multi-line block comments, keeping plain `PositionMarkers` visually distinct).
- **Done Gate:** `npm test` and live CDP hover/touch-to-reveal/toggle `.feature` scenarios pass.

### `[ ]` Chunk 5.3 — Collapsed `!` Atomic Caret Stops, Backspace Filter, & IME Freeze

- **Depends on:** `5.2`
- **Authoritative Specs:** `docs/spec/Rendering, Editor, and Sidebar Specification.md` (§2.1, §2.2)
- **Target Modules:** `src/adapters/codemirror/`, `tests/obsidian/features/`
- **Scope:**
  - Implement collapsed `!` (`single` properties and `!` `PositionMarkers`, preserving standalone line breaks) with `Decoration.replace`, `EditorView.atomicRanges`, and caret/deletion transaction filters: single caret stop across collapsed `!` (and adjacent collapsed `!` spans), single-character Left/Right arrow traversal, typing landing outside on the arrival side, bare-caret Backspace/Delete deleting the visible character beyond the hidden span, reveal-on-selection-overlap / programmatic jump / live creation at caret, and visibility freeze across active IME composition (`compositionstart` .. `compositionend`).
- **Done Gate:** `npm test` and live CDP arrow-key, Backspace/Delete, range-selection, and IME composition `.feature` scenarios pass.

### `[ ]` Chunk 5.4 — Read-Only Inline Properties Sidebar View & Stage 5 Reference Docs

- **Depends on:** `5.3`, `2.0`
- **Authoritative Specs:** `docs/spec/Rendering, Editor, and Sidebar Specification.md` (§3)
- **Target Modules:** `src/ui/`, `src/main.ts`, `styles.css`, `tests/obsidian/features/`, `docs/user/reference/`
- **Scope:**
  - Build the read-only Inline Properties Sidebar view listing the active Markdown view's live parsed inline data properties (`Line`, `Key`, `Contexts`, `Value` from raw parser values so unsaved edits update immediately without waiting on disk cache; omitting structural `PositionMarkers`), highlighting and scrolling along with the primary caret line in Source/Live Preview, and jumping the caret after the opener (or after `::` for `bare`) when a row is clicked.
  - Update `docs/user/reference/` and `docs/user/explanation/` for Live Preview modes, linter diagnostics, settings toggles, and the Sidebar view.
- **Done Gate:** `npm test`, live BDD sidebar caret-sync/click-to-jump `.feature` scenarios, and `sync-user-docs.mjs --check` pass.

---

## Stage 6: Stateful Soak Engine & Final Diátaxis Visual Pass

Validates all shipped Stages 0–5 subsystems together under long-horizon adversarial load and completes UI-coupled tutorials, how-to guides, screenshots, and screencasts once UI chrome is final.

### `[ ]` Chunk 6.1 — Weighted Soak State Machine, Quarantine-and-Branch, & 5 Oracles

- **Depends on:** `4.5`, `5.4`
- **Authoritative Specs:** `docs/spec/Live Obsidian Testing and Soak Specification.md` (§5, §6)
- **Target Modules:** `tests/obsidian/soak/`, `scripts/`, `package.json`, `.gitignore`
- **Scope:**
  - Implement `npm run test:soak -- --duration <span|ms> [--seed <int>]` driving the weighted Markov user simulation (~95% authoring, navigation, inline properties, modal template flows, renames/frontmatter; ~5% template edits and un-settled `REACTIVE_QUERY_DEBOUNCE_MS` race bursts) via window-scoped CDP inside `Test/branch-k/`.
  - Implement **Quarantine-and-Branch** (`.gitignore` verification, `.soak-findings/<timestamp>-branch-k/` artifact capture with seed, JSON step log, last-`N`-steps Gherkin `.feature` draft, `dev:screenshot`, `dev:errors`, `‼️...‼️`-redacted diagnostic log tail, automatic `"Test/branch-k"` addition to `excludedFolders`, modal/leaf sweep, continuation on `Test/branch-(k+1)/`, and a **20 GB free-disk hard stop** protecting host system sanity) plus the **Five Oracles** (runtime health, Reading-mode **P2** zero-leak, periodic `documentCache.digest()` differential `rebuildIndex()` check, `activeQueryRoster.size` leak check, and `.modal-container` hygiene).
  - Execute burn-in soak runs, promote any discovered regressions into `tests/obsidian/features/`, and fix underlying root causes.
- **Done Gate:** Unattended soak burn-in completes across multiple branches with zero unfixed oracle failures and clean post-run vault restoration.

### `[ ]` Chunk 6.2 — Diátaxis Tutorials, How-To Guides, Clipped Screenshots, & Gifox Captures

- **Depends on:** `6.1`
- **Authoritative Specs:** `docs/spec/User Documentation Pipeline Specification.md` (§1–§5)
- **Target Modules:** `docs/user/tutorials/`, `docs/user/how-to/`, `docs/user/assets/`, `scripts/sync-user-docs.mjs`
- **Scope:**
  - Complete `docs/user/tutorials/` and `docs/user/how-to/` walkthroughs against `Documentation/Examples/`.
  - Finalize screenshot-pairing markers, capture deterministic element-clipped PNGs via `obsidian dev:screenshot` after `devFlushAndSettle()`, record interactive editor/modal Gifox `.gif` screencasts, sync `Documentation/` via `scripts/sync-user-docs.mjs`, and verify Obsidian Publish readiness (`Documentation/`-only boundary, `excludedFolders: ["Test"]`, zero broken links or leaked internal syntax).
  - Split contributor architecture and testing sections out of root `README.md` into `CONTRIBUTING.md`, and author a concise user-facing root `README.md` (with relative links, screenshots, and the preserved `<!-- release-summary:start -->` / `<!-- release-summary:end -->` release-summary slot) for `community.obsidian.md` Catalogue submission readiness.
- **Done Gate:** `node scripts/sync-user-docs.mjs --check`, `npm run preversion`, and `npm run test:obsidian` all pass cleanly.

---

## Post-Core Track: Visualization & Text Segmentation

Because `manifest.json` targets `minAppVersion: "1.15.1"` plugin-wide, `docs/spec/Visualize.md` requires zero version-dependent runtime checks—Obsidian's built-in Pele Mermaid 12.1 renderer, live `--mermaid-*` CSS variable theming, responsive pan/zoom, and native `internal-link` diagram class resolution are guaranteed across every supported desktop and mobile installation. Scheduled after Stage 6 (`6.2`) so core indexing, one-time templates, CM6 inline properties, and soak verification land first (`@core` Pass 2 work requires `2.4`; end-to-end one-time trigger BDD coverage requires `4.5`).

### `[ ]` Chunk P.1 — Visualization Filter (`| visualize`) & Locale Text-Segmentation Helpers

- **Depends on:** `6.2`
- **Authoritative Specs:** `docs/spec/Visualize.md`
- **Target Modules:** `src/core/templates/`, `src/adapters/`, `src/settings.ts`, `docs/user/`
- **Scope:**
  - Implement synchronous Pass 2 `| visualize` (`graph`, `sankey`, `gantt`, `timeline`, `mindmap`, `bars`, `line`, `quadrant`, `pie`), deterministic `types.json`-backed `VizFlavor` scoring, Pele source/edge limit guards (`<= 50,000` chars, `<= 2,500` / `5,000` edges), isolated `VizSlot` child `MarkdownRenderChild` containers, and `VizLockStore` (`data.json` bounded LRU flavor locks).
  - Implement synchronous `Intl.Segmenter`-backed locale filters (`| paragraphs`, `| sentences`, `| words`) using `@language`.
  - Add unit tests, `fast-check` differential property tests against `pele.parse()` / `pele.render()` (`pele` in `devDependencies` only, `0` runtime bytes in `main.js`), and live-Obsidian `1.15.1+` BDD tests plus `docs/user/reference/` and `how-to/` visualization guides.
- **Done Gate:** Full unit, `pele`-backed property, and live Obsidian `1.15.1+` BDD suites pass with zero hardcoded hex color overrides or `PeleError`s in emitted Mermaid blocks.
