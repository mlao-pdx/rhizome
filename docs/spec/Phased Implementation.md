# Phased Implementation

Rhizome's remaining implementation follows the **data, parser, and verification dependency graph**: standing up live-Obsidian verification first (Stage 0), building shared `@core` scanner and index primitives once up front (Stage 1), syncing incremental user reference docs alongside template/codeblock upgrades (Stages 2–4), isolating CodeMirror 6 Live Preview atomic-caret math and unresolved-link UI hooks into focused adapters (Stages 4.5 & 5), layering calibrated Hubbard uncertainty, visualizations, and cross-codeblock exports/imports cleanly atop the settled runtime (Stage 5.5), and finishing with unattended stateful soak testing plus visual Diátaxis documentation (Stage 6).

> [!TIP] How to Pick Up the Next Work Chunk
>
> 1. Locate the first `[ ]` row in the **Master Progress Table** whose `Depends on` chunks are all marked `[x]`.
> 2. Read **only** that chunk's listed **Authoritative Specs** and **Target Modules** to keep context lean.
> 3. Implement the chunk, satisfy every check in its **Done Gate**, and flip `[ ]` -> `[x]` in **both** the Master Progress Table and the chunk heading in the same commit.

```mermaid
flowchart TD
  Base["Completed Baseline (4VL Search, @query DAG, Explain Plan, ◊ Inline, Classifier 1.1, Fence/Target Parser 2.1)"]
  S0["Stage 0: Live-Obsidian Test & Vault Foundation (0.1 -> 0.2 -> 0.3 -> 0.4)"]
  S1["Stage 1: Unified Scanner, Inline Property Indexing, Baseline UX BDD, & Auto-Type Coercion (1.2 -> 1.3 -> 1.4 -> 1.5)"]
  S20["Chunk 2.0: User-Docs Sync Pipeline & Baseline Reference Docs"]
  S2["Stage 2: Codeblock Guards, LiquidJS 10.31 Upgrade, Expression & Duration Parity, End-User Docs Overhaul, Shaping Primitives, Render Budgets, | icon, | content, & Explain Walkthrough (2.2 -> 2.2a -> 2.2b -> 2.2c -> 2.0b -> 2.2d -> 2.2e -> 2.2f -> 2.3 -> 2.3a -> 2.4 -> 2.5)"]
  S3["Stage 3: Non-Interactive One-Time Tags & PositionMarkers (3.1 -> 3.2 -> 3.3)"]
  S4["Stage 4: Interactive Modals & Template Triggers (4.1 -> 4.2 -> 4.3 -> 4.4 -> 4.5)"]
  S5["Stage 5: Inline Property CM6 UX, Linter, & Sidebar (5.1 -> 5.2 -> 5.3 -> 5.4)<br/>(5.1–5.3 independent after 1.4; 5.4 docs use 2.0b)"]
  S55["Stage 5.5: Hubbard Uncertainty Engine, Visualizations, & Cross-Codeblock Exports (5.5a -> 5.5b -> 5.5c)"]
  S6["Stage 6: Stateful Soak Engine & Final Diátaxis Visual Pass (6.1 -> 6.2)"]
  Post["Post-Core Track: | visualize & VizLockStore (P.1)"]

  Base --> S0
  S0 --> S1
  S1 --> S20
  S1 --> S2
  S20 --> S2
  S2 --> S3
  S3 --> S4
  S1 --> S5
  S20 -.-> S5
  S4 --> S55
  S5 --> S55
  S55 --> S6
  S6 -.-> Post
```

---

## Master Progress Table

| Status | Chunk          | Stage     | Summary                                                                                                                                                                                                     | Depends on                          |
| :----: | :------------- | :-------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------- |
| `[x]`  | **Baseline**   | Shipped   | 4VL Search & Prose Indexer (`search()`), `@query` DAG & Spatial Filters, `rhizome-sample` & Extended Explain Plan, `◊` Inline Expressions, Baseline Runner & `rhizomeFolder`                                | —                                   |
| `[x]`  | **Chunk 1.1**  | Stage 1   | Standalone Classifier Algebra `classify()` + unit & `fast-check` property suite (`P17–P34`, model-printer oracle)                                                                                           | Baseline                            |
| `[x]`  | **Chunk 2.1**  | Stage 2   | Fence `active` / `closed` `TabMode` & `{% target <Expr> [, mode: <Expr>] %}` unified `<ArgList>` parser                                                                                                     | Baseline                            |
| `[x]`  | **Chunk 0.1**  | Stage 0   | `excludedFolders` indexing setting & live cache eviction/reconciliation                                                                                                                                     | Baseline                            |
| `[x]`  | **Chunk 0.2**  | Stage 0   | `scripts/obsidian-ctl.mjs`, `__DEV__` `devFlushAndSettle()`, & CLI skill/command alignment                                                                                                                  | `0.1`                               |
| `[x]`  | **Chunk 0.3**  | Stage 0   | Official `@cucumber/gherkin` + Vitest 4 Pickle bridge & baseline smoke `.feature` suite                                                                                                                     | `0.2`                               |
| `[x]`  | **Chunk 0.4**  | Stage 0   | Rung 1 Electron CDP input probe & CM6/lint/modal/workbench/Settings BDD inspection helpers                                                                                                                  | `0.3`                               |
| `[x]`  | **Chunk 1.2**  | Stage 1   | Single-pass Unified Scanner, standalone-line `PositionMarkers`, & Rhizome inline property parser (`.` / `!` / `~` / `bare` + Dataview fallback)                                                             | `1.1`, `0.3`                        |
| `[x]`  | **Chunk 1.3**  | Stage 1   | §8 tag containment attribution/excision, `\#` unescaping, frontmatter `classify()`, & live Reading-mode **P2** BDD verification                                                                             | `1.2`                               |
| `[x]`  | **Chunk 1.4**  | Stage 1   | Shipped Baseline UX functional BDD suites (inline expressions, codeblocks/queries, sample workbench, settings/diagnostics, baseline templates)                                                              | `0.4`, `1.3`                        |
| `[x]`  | **Chunk 1.5**  | Stage 1   | Obsidian-aligned automatic property type assessment (frontmatter + inline, one-way frontmatter -> inline propagation) & harmonized 4VL coercion                                                             | `1.4`                               |
| `[x]`  | **Chunk 2.0**  | Stage 2   | Idiomatic `scripts/sync-user-docs.mjs` pipeline, `docs/user/` skeleton, & baseline Reference/Explanation pages                                                                                              | `1.3`, `1.5`                        |
| `[x]`  | **Chunk 2.2**  | Stage 2   | `[data-rhizome-block]` nested guard, hover **Copy Markdown** button, & `TemplateDirectory` preview heading fix                                                                                              | `1.4`                               |
| `[x]`  | **Chunk 2.2a** | Stage 2   | Exact `liquidjs@10.31.0` upgrade, zero-generator sync kernel/token fast path, & depth-balanced nested `{% comment %}` / `{%- endraw-%}` scanner alignment                                                   | `2.2`                               |
| `[x]`  | **Chunk 2.2b** | Stage 2   | Bidirectional Query/Template boolean, scalar-arithmetic (`* / % + -`), & temporal parity (`YYYY-Q`/`YYYY-W`, 9-unit shifts, same-note field comparisons, directional `==`, unquoted template ISO datetimes) | `1.5`, `2.0`, `2.2a`                |
| `[x]`  | **Chunk 2.2c** | Stage 2   | Bare `this`/`query` keywords, fence `from "<path>"` host pinning, & tag cleanup (`unless`, block `comment`, `render` `for:`)                                                                                | `2.1`, `2.2b`                       |
| `[x]`  | **Chunk 2.0b** | Stage 2   | End-user documentation overhaul: `user-documentation` skill, Principles #9/#18, sentence-case `docs/user/` + `Glossary.md` rewrite (no railroad SVGs), user-facing `README.md`, `docs/dev/`, & Issue forms  | `2.0`, `2.2c`                       |
| `[x]`  | **Chunk 2.2d** | Stage 2   | Filter surface cleanup (retire 16 filters, 1-arg predicates), `\| flatten`, `\| group` rollups, & `\| cumulative`                                                                                           | `2.0b`, `2.2c`                      |
| `[x]`  | **Chunk 2.2e** | Stage 2   | Grain-resolving `Date - Date`, dimensional duration algebra (`Duration / Duration -> number`), timespan reducers, & `\| duration`                                                                           | `2.2c`, `2.2d`                      |
| `[x]`  | **Chunk 2.2f** | Stage 2   | Authoring & report primitives: `\| pivot`, `\| window` (`@prev`/`@next`), `\| number`, `\| embed`, `\| list` tasks, `{% callout %}`, & `\| paragraphs`/`\| sentences`/`\| words`                            | `2.2e`                              |
| `[x]`  | **Chunk 2.3**  | Stage 2   | `InteractiveRenderBudget` vs. `LongFormRenderBudget` split, unshadowable `isReactive` on `TemplateTargetState`, & live render-budget callout/modal BDD                                                      | `2.1`, `2.2a`                       |
| `[x]`  | **Chunk 2.3a** | Stage 2   | Theme-aware `\| icon` filter (`IconPort`, `0.5cap` geometry, one-time `◊` emission) & Lucide/color `EditorSuggest`                                                                                          | `2.2f`, `2.3`                       |
| `[x]`  | **Chunk 2.4**  | Stage 2   | Async Pass 2 `\| content` filter (`<SectionExpr> [as <TargetPath>]`, depth-5 `.md` transclusions, unified `exclude:` + `/regex/`, one-time `from` fence pinning, & inline `◊` evaluation)                   | `1.3`, `2.0`, `2.2f`, `2.3`, `2.3a` |
| `[x]`  | **Chunk 2.5**  | Stage 2   | Plain-language `rhizome-sample` Explain Walkthrough redesign (`Template Walkthrough`, `Query <name>`, nested `Concepts Reference`, & `[!danger]+` empty/blank preview callouts)                             | `1.5`, `2.2f`, `2.3a`, `2.4`        |
| `[ ]`  | **Chunk 3.1**  | Stage 3   | `{% frontmatter <ArgList> %}` frontmatter-only cloning on `VaultQueryMatch` objects & live BDD verification                                                                                                 | `1.5`, `2.5`                        |
| `[ ]`  | **Chunk 3.2**  | Stage 3   | `{% target %}` edit modes (`if_missing`, `prepend`, `append`) + `marker:` slot scoping, standalone-line `PositionMarker` replacement, existing-note `this` binding, & live BDD                              | `2.1`, `3.1`                        |
| `[ ]`  | **Chunk 3.3**  | Stage 3   | `{% cursor [<Expr>] %}` (including `{% callout %}` offset shifts), `@active`, `@created`, Stage 3 cross-feature live BDD, & Reference docs                                                                  | `3.2`                               |
| `[ ]`  | **Chunk 4.1**  | Stage 4   | Pass 1 loop validation for `prompt`/`suggest`, modal clock pausing, & `@input` deep-path state (`untouched -> touched`, including `multiple: true` array membership skipping)                               | `3.3`                               |
| `[ ]`  | **Chunk 4.2**  | Stage 4   | `PromptModal`, single/multi-select `SuggestModal` (`multiple: true`), & `CollectTemplateInputs` authoring command                                                                                           | `4.1`                               |
| `[ ]`  | **Chunk 4.3**  | Stage 4   | `NewNoteFromTemplate` multi-block commits (`CreateBlock` + concatenated `InsertBlock`) & `TemplateMapping` settings                                                                                         | `4.2`                               |
| `[ ]`  | **Chunk 4.4**  | Stage 4   | `InsertTemplateAtSelections` (`@selections`/`@selection`/`@clipboard`, single-Undo CM6 `changeByRange`, YAML offset shift)                                                                                  | `4.3`                               |
| `[ ]`  | **Chunk 4.5**  | Stage 4   | `NewNoteFromUnresolvedLink` isolated adapter (Live Preview, Reading View, Mobile tap, `editor-menu`)                                                                                                        | `4.4`                               |
| `[ ]`  | **Chunk 5.1**  | Stage 5   | CM6 `inputHandler` typing aids (`%%.`, `%%!`, `%%~` + `Tab`) & `@codemirror/lint` inline-property/marker diagnostics                                                                                        | `1.4`                               |
| `[ ]`  | **Chunk 5.2**  | Stage 5   | CM6 `StateField` Live Preview decorations (`~`, `.`, `bare`, `.` `PositionMarkers`, & opt-in plain-comment collapse toggle)                                                                                 | `5.1`                               |
| `[ ]`  | **Chunk 5.3**  | Stage 5   | Collapsed `!` (`single` & `!` `PositionMarkers`) `atomicRanges`, single-caret-stop / bare-Backspace filters, & IME freeze                                                                                   | `5.2`                               |
| `[ ]`  | **Chunk 5.4**  | Stage 5   | Read-only Inline Properties Sidebar view (caret highlight, scroll-along, click-to-jump) & Stage 5 Reference docs                                                                                            | `5.3`, `2.0b`                       |
| `[ ]`  | **Chunk 5.5a** | Stage 5.5 | Hubbard `~...~` uncertainty core (`pert90`, `N = 2,000` QMC), `48`-byte `UncertainSpec`, `NumericIntervalDrop`, postfix `%`, lifted reducers, `\| estimate`, `\| choose:`, & `>= 50%` 4VL collapse          | `4.5`, `5.4`                        |
| `[ ]`  | **Chunk 5.5b** | Stage 5.5 | Theme-only sparklines & micro-bars, `\| plot` density/CDF chart, `\| drivers` Spearman Tornado/Decision-Flip card, `\| dist`/`\| cmp` Base64 hydration, & scenario-muxed `RhizomeIfTag` (`[!uncertain]`)    | `5.5a`                              |
| `[ ]`  | **Chunk 5.5c** | Stage 5.5 | Cross-codeblock `{% export %}` / `{% import %}` / `@import`, IndexedDB `ExportGraph` (clash/cycle CM6 linting & $O(1)$ renames), headless `ExportValueCache`, & Stage 5.5 Reference/README docs             | `5.5b`                              |
| `[ ]`  | **Chunk 6.1**  | Stage 6   | Weighted Stateful Soak engine, Quarantine-and-Branch (`.soak-findings/`), & Five Oracles burn-in                                                                                                            | `4.5`, `5.4`, `5.5c`                |
| `[ ]`  | **Chunk 6.2**  | Stage 6   | Diátaxis `tutorials/` & `how-to/` guides, automated clipped `dev:screenshot` PNGs, Gifox captures, & Publish readiness                                                                                      | `6.1`                               |
| `[ ]`  | **Chunk P.1**  | Post-Core | Visualization filter (`\| visualize`) & `VizLockStore`                                                                                                                                                      | `6.2`                               |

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

### `[x]` Chunk 0.4 — Rung 1 CDP Input Probe & CM6/Modal/UI Assertion Helpers

- **Depends on:** `0.3`
- **Authoritative Specs:** `docs/spec/Live Obsidian Testing and Soak Specification.md` (§3.2, §4.3)
- **Target Modules:** `scripts/obsidian-ctl.mjs` (if host/Electron CDP bridge wiring is needed), `tests/obsidian/probes/`, `tests/obsidian/bdd-harness.ts`, `tests/obsidian/steps/*.steps.ts`, `tests/unit/`
- **Scope:**
  - Implement window-scoped Rung 1 input dispatch (`tests/obsidian/probes/bdd-cdp-input.ts`) using Electron `webContents.debugger` (`Input.dispatchKeyEvent`, `Input.dispatchMouseEvent`, `Input.synthesizeScrollGesture`) without stealing OS focus, followed by deterministic `devFlushAndSettle()`; keep any required Node/Electron host bridge logic inside `scripts/obsidian-ctl.mjs` so `tests/obsidian/probes/*.ts` never introduce static `electron` or `node:*` imports.
  - Extend `tests/obsidian/probes/` (`bdd-editor-settings.ts`, `bdd-assertions.ts`, and focused `<300`-line probe helpers) to set/inspect CM6 cursor & multi-range selections, active `@codemirror/lint` diagnostics, Live Preview `InlineRhizomeWidget` replacement vs. raw-source state, `.modal-container` modals (`TemplatePickerModal`, `TemplateErrorModal`, `DiagnosticsLoggingModal`, Settings modal / `RhizomeSettingTab`), `.suggestion-container` `EditorSuggest` popups (`RhizomeInlineSuggest`), structured `rhizome-sample` workbench regions/pills/explain callouts, and codeblock error/quarantine retry controls.
  - Extend `bdd-lifecycle.ts` `afterEach` cleanup to dismiss any open modals, `EditorSuggest` popups, or Settings tabs before asserting vault/cache hygiene, while keeping thin step definitions partitioned across the four canonical step modules (`vault.steps.ts`, `editor.steps.ts`, `settings.steps.ts`, and `assertions.steps.ts`).
- **Done Gate:** `npm test`, `npm run typecheck`, `npm run lint`, `npm run build && npm run audit:bundle` (zero `main.js` reachability), and `npm run test:obsidian` pass with Rung 1 focus-free keystroke/hover round-trip and modal cleanup verification.

---

## Stage 1: Unified Scanner, Inline Property Indexing, Baseline UX BDD, & Auto-Type Coercion (`@core/scanner`, `@core/search`, `tests/obsidian`)

Built ahead of Stages 2–5 because three downstream subsystems (`| content`, standalone-line `PositionMarkers` `%%[.!]? ◊prepend ... %%` / `%%[.!]? ◊append ... %%`, and `{% frontmatter sourceNote %}`) depend on the scanner, all already-shipped Baseline UX surfaces need live regression gates before Stages 2–5 modify codeblocks, templates, or CM6 extensions, and reference docs / templates depend on unified automatic property type assessment across frontmatter and inline properties. Once Stage 1 lands, inline properties are immediately indexed, automatically type-coerced, queryable, and hidden natively by Obsidian in Reading mode and PDF export even before Stage 5's Live Preview decorations exist.

### `[x]` Chunk 1.2 — Unified Scanner, `PositionMarkers`, & Rhizome Inline Properties

- **Depends on:** `1.1`, `0.3`
- **Authoritative Specs:** `docs/spec/Inline Property, Scanner, and Index Specification.md` (§1–§7), `docs/spec/Conformance Test Suite & Key Invariants.md` (`P1–P4`, cases `A–S`)
- **Target Modules:** `src/core/scanner/`
- **Scope:**
  - Implement the single-pass **Unified Scanner** over UTF-16 code unit offsets (`Frontmatter`, `FencedCode`, `IndentedCode`, `BlockComment` plain vs. container blank-line bounds, `InlineCode`, `InlineComment`, odd-backslash `%` escapes in `Normal` state, textual `%%` closers, and scanner observations for block comments, strays, and `>= 3` percent runs).
  - Implement standalone-line `PositionMarker` recognition (`plain`, `.`, and `!` sigils + `◊prepend` / `◊append` + optional trailing explanation on `0..3`-space non-indented lines, plus lint observation metadata for `invalid-position-marker` and `mid-line-position-marker`).
  - Implement the Rhizome inline property parser (`single` `.` / `!`, `pair` `~`, and `bare` unordered non-task list lines) alongside legacy Dataview `[k:: v]` / `(k:: v)` fallback on remaining plain-text segments.
- **Done Gate:** Conformance cases `A–S` and `fast-check` invariants `P1` (lossless segmentation) and `P3` (leftmost non-nesting) pass in `npm test` and `npm run test:properties`.

### `[x]` Chunk 1.3 — §8 Tag Containment Excision, `\#` Unescaping, & Live P2 BDD Verification

- **Depends on:** `1.2`
- **Authoritative Specs:** `docs/spec/Inline Property, Scanner, and Index Specification.md` (§8), `docs/spec/Conformance Test Suite & Key Invariants.md` (`P2`, `P5`, cases `T`), `docs/spec/Live Obsidian Testing and Soak Specification.md` (§4)
- **Target Modules:** `src/core/search/metadata-normalizer.ts`, `src/core/scanner/body-scanner.ts`, `src/adapters/normalized-document-cache.ts`, `tests/obsidian/features/`
- **Scope:**
  - Wire §8 `MetadataCache` tag containment attribution, tag + preceding-whitespace excision, odd-backslash `\#` unescaping, and null normalization (`""`, `null`, `Null`, `NULL` -> `null`) into `metadata-normalizer.ts`.
  - Add `contexts` and `tags` to `NormalizedPropertyLocation` and run `classify()` on YAML frontmatter keys.
  - Add live-Obsidian `.feature` scenarios verifying inline property querying and end-to-end **P2** (zero leaked comment/sigil syntax across `.`, `!`, `~` headers/closers, and `PositionMarkers` in Obsidian 1.14 Reading mode).
- **Done Gate:** Conformance cases `T`, property `P5`, `npm test`, `npm run test:properties`, and `npm run test:obsidian` Reading-mode **P2** scenarios pass.

### `[x]` Chunk 1.4 — Shipped Baseline UX Functional BDD Suite

- **Depends on:** `0.4`, `1.3`
- **Authoritative Specs:** `docs/spec/Live Obsidian Testing and Soak Specification.md` (§2.3, §4), `docs/spec/Extended Explain Plan.md`, `docs/spec/One-time Templates.md`
- **Target Modules:** `tests/obsidian/features/`, `tests/obsidian/probes/`, `tests/obsidian/steps/*.steps.ts`
- **Scope:**
  - `inline-expressions.feature`: Live Preview cursor-enter raw reveal & cursor-leave widget restore; `rhizome:insert-inline-expression` at empty cursor and around selected text; `RhizomeInlineSuggest` (`` `lo `` / `` `loz `` popup trigger in prose, suppression inside YAML/fenced code/`%%...%%` comments, keyboard accept, `Escape` dismissal); `.rhizome-inline-empty` badge, `.rhizome-inline-error` indicator, and `@codemirror/lint` inline expression diagnostics.
  - `codeblocks-and-queries.feature`: `rhizome` reactive codeblock rendering in **Live Preview**; multi-wave `@query` DAGs, `search()` prose updates, backlink/outlink updates, `inside` / `encloses` spatial filters, and live `FileManager.renameFile` + `FileManager.trashFile` reactivity; syntax/runtime error callout recovery, invalid opening-fence lint diagnostics (` ```rhizome invalid `), and crash-sentinel quarantine callout + retry recovery.
  - `sample-workbench.feature`: `rhizome-sample` two-region workbench rendering in Reading & Live Preview (`Sample preview` header/summary, target/tab-mode pills, preview body/empty notice) and Extended Explain Plan callouts (query waves, coercion diagnostics, concepts reference), verifying that clicking an explain callout header in Live Preview toggles the callout without collapsing the fenced block into raw source.
  - `settings-and-diagnostics.feature`: Opening `RhizomeSettingTab` in Obsidian Settings, adding/removing `excludedFolders` via the UI control (including invalid-path rejection for `..` and `.obsidian`), `rhizomeFolder` validation, clicking **Rebuild index**, navigating the trailing **Diagnostics** sub-page (`loggingEnabled`, `logLevel`, **Clear logs**), and `DiagnosticsLoggingModal` ("Turn off logging" vs. "Continue logging").
  - `templates-baseline.feature`: Forward-compatible live UX scenarios (preserving behavior across Stages 3–4 without testing omitted-target `InsertBlock` promotion or multi-cursor ranges ahead of `4.3`/`4.4`) for `rhizome:create-note-from-template` (`TemplatePickerModal` selection & `Escape` cancel, explicit `{% target "Test/..." %}` creation, `active` / `background` / `closed` `tabMode`, and `TemplateErrorModal` zero-write preflight abort) and `rhizome:insert-from-template` (single-cursor insertion, surrounding heading-level shift, inline `[!danger]` error callout fallback, and single `Mod+Z` Undo).
- **Done Gate:** `npm test`, `npm run lint`, and `npm run test:obsidian` pass across all `.feature` suites (keeping each `.feature` and probe helper `<300` lines) with zero `obsidian dev:errors` and byte-identical pre/post-run settings and `Rhizome/` digests.

### `[x]` Chunk 1.5 — Automatic Property Type Assessment & Harmonized Coercion

- **Depends on:** `1.4`
- **Authoritative Specs:** `docs/spec/Filter Syntax.md` (§1, §3, §4), `docs/spec/Inline Property, Scanner, and Index Specification.md` (§7–§8), `docs/spec/Extended Explain Plan.md`, `docs/principles.md`, `docs/language-principles.md`
- **Target Modules:** `src/core/search/property-assessment.ts`, `src/core/search/target-coercion.ts`, `src/core/search/query-coercion-diagnostics.ts`, `src/core/search/property-coercion.ts`, `src/core/search/metadata-normalizer.ts`, `src/core/search/validator.ts`, `src/core/search/execution-plan.ts`, `src/core/search/evaluator.ts`, `src/core/search/oracle.ts`, `src/core/templates/liquid-4vl-predicates.ts`, `src/core/templates/explain/query-explain-callout.ts`, `src/adapters/frontmatter-type-tracker.ts`, `src/adapters/normalized-document-cache.ts`, `src/adapters/inline-host-resolver.ts`, `src/adapters/vault-query-runner.ts`, `src/adapters/rhizome-sample-workbench.ts`, `docs/spec/Filter Syntax.md`, `docs/spec/Inline Property, Scanner, and Index Specification.md`, `tests/unit/`, `tests/obsidian/features/property-type-coercion.feature`
- **Scope:**
  - Implement a **three-rung property type resolution & assessment model** without mutating `.obsidian/types.json` or Obsidian's `MetadataTypeManager`:
    1. **Explicit `.obsidian/types.json` assignment (strict):** Authoritative across both YAML frontmatter and inline occurrences (`single`, `pair`, `bare`, `dataview`, including `classify()`-derived base keys); retains strict Pass-1 `ERROR_TYPE_MISMATCH` diagnostics when comparing an explicitly typed property against an incompatible RHS literal.
    2. **One-way Frontmatter -> Inline type propagation:** When a key has no explicit `.obsidian/types.json` entry, any Obsidian automatic type established by frontmatter (via Obsidian's frontmatter property assessment / indexed frontmatter occurrences matching that case-insensitive key) propagates to inline properties sharing that key—whereas inline properties **never** drive or override frontmatter property types.
    3. **Per-occurrence automatic assessment (unassigned keys):** For YAML frontmatter occurrences, honor YAML's parsed scalar/array types (`number`, `boolean` -> `checkbox`, string arrays -> `multitext`) plus ISO `date` / `datetime` strings while keeping explicitly YAML-quoted numeric/boolean strings (`"4.8"`, `"true"`, `"007"`) as `text`. For inline occurrences not constrained by Rungs 1–2, infer finite JSON-style numbers (excluding leading-zero digit strings such as `007`), `true` / `false` (`checkbox`), and ISO `date` / `datetime` strings, falling back to `text`.
  - Project coerced JS scalars (`number` `4.8`, `boolean` `true`, etc.) symmetrically onto `note.properties.<key>` and `note.locations.properties` across both frontmatter and inline properties so Liquid output (`{{ note.properties.rating }}`), `| sort:`, `| agg:`, `| table`, `| list`, and `| json` behave identically regardless of property source.
  - Harmonize target-coerced 4VL comparisons across `{% query %}` and Liquid (`| where:`, `| reject:`, `{% if %}`, `◊` inline expressions): allow comparisons on unassigned properties against typed RHS literals and `@this.*` / `@query.*` references (e.g., `.rating > 4.3`, `.due <= @today`, `.done == true`) without Pass-1 `ERROR_TYPE_MISMATCH`—returning `VACUOUS` when absent (including when zero vault notes define the property yet), coercing compatible occurrences toward the target type (`4.8 > 4.3` -> `TRUE`), and evaluating non-coercible outliers (e.g., `"TBD"` against `> 4.3`) to `4VL INVALID` with Explain Plan coercion warnings. Preserve incremental `NormalizedDocumentCache` reconciliation when frontmatter-driven key types are unchanged and re-normalize affected keys cleanly when frontmatter introduces or changes an unassigned key's type; codify the rules in `docs/spec/Filter Syntax.md` and `docs/spec/Inline Property, Scanner, and Index Specification.md` (§7–§8).
  - Add unit tests, `fast-check` property tests (evaluator-vs-oracle parity and `{% query %}` <-> `| where:` 4VL partition equivalence across unassigned numeric/boolean/temporal/mixed/empty-vault cases, YAML-quoted vs. unquoted scalars, leading-zero strings, and one-way frontmatter -> inline propagation), and live-Obsidian `.feature` scenarios verifying unassigned frontmatter (`rating: 4.8`) and inline (`%%.rating:: 4.8%%`) comparisons against `4.3` across `rhizome` codeblocks, `rhizome-sample` Explain Plan coercion callouts, and `◊` inline expressions, plus frontmatter -> inline propagation and reverse non-propagation.
- **Done Gate:** `npm test`, `npm run test:properties`, `npm run typecheck`, `npm run lint`, `npm run build && npm run audit:bundle`, and `npm run test:obsidian` pass with full evaluator/oracle and Query/Liquid 4VL parity across explicit `types.json`, frontmatter-driven, and standalone automatic property types.

---

## Stage 2: User Docs Sync Pipeline, Expression & Shaping Upgrades, `| icon`, `| content`, & Explain Walkthrough (`@core/search`, `@core/templates`, `rhizome-codeblock.ts`, `rhizome-sample-workbench.ts`)

Establishes the idiomatic `docs/user/` -> `Documentation/` sync pipeline once query and inline-property syntax is frozen, lands codeblock guards, expression/duration parity, report-shaping primitives, render budgets, theme-aware `| icon`, and `| content`, and unifies the plain-language `rhizome-sample` Explain Walkthrough ahead of Stages 3–4.

### `[x]` Chunk 2.0 — Idiomatic User-Docs Sync Script & Baseline Reference/Explanation Docs

- **Depends on:** `1.3`, `1.5`
- **Authoritative Specs:** `docs/spec/User Documentation Pipeline Specification.md` (§1–§3), `docs/spec/Filter Syntax.md`, `docs/spec/Inline Property, Scanner, and Index Specification.md`
- **Target Modules:** `scripts/sync-user-docs.mjs`, `package.json`, `docs/user/`
- **Scope:**
  - Implement `scripts/sync-user-docs.mjs` routing exclusively through `scripts/obsidian-ctl.mjs` (`FileManager.processFrontMatter` for YAML + `.obsidian/types.json` preservation, `Editor` / `Vault.process` for un-mangled Markdown bodies, `FileManager.renameFile` / `trashFile` for moves/deletions, `Vault.createBinary` / `modifyBinary` for `docs/railroad/assets/*.svg` and images, provenance comment stamps, and `--check` drift detection).
  - Scaffold the Diátaxis `docs/user/` tree (`index.md`, `tutorials/`, `how-to/`, `reference/`, `explanation/`, `examples/`, `assets/`) with `◊Rhizome: {"001": "Do not index or query."}` isolation on pure prose pages.
  - Author initial `docs/user/reference/` and `docs/user/explanation/` pages covering frozen Filter Syntax (with railroad SVGs), 4VL semantics, automatic property type assessment & coercion, Classifier Algebra, and Inline Properties.
- **Done Gate:** Syncing `docs/user/` into `obsidian-narradin/Documentation/` and running `node scripts/sync-user-docs.mjs --check` succeeds with zero `obsidian dev:errors` and clean isolation from `Test/`.

### `[x]` Chunk 2.2 — Nested Block Guard, Hover Copy Markdown Button, & Preview Heading Fix

- **Depends on:** `1.4`
- **Authoritative Specs:** `docs/spec/One-time Templates.md` (`RhizomeCodeBlock`, `{% heading %}`, `ReactiveInsertBlock`)
- **Target Modules:** `src/adapters/rhizome-codeblock.ts`, `src/adapters/codeblock-lifecycle.ts`, `styles.css`, `tests/obsidian/features/`
- **Scope:**
  - Add the 2-line `[data-rhizome-block]` DOM ancestor guard in `rhizome-codeblock.ts` so nested `rhizome` / `rhizome-sample` fences inside rendered output stay inert code blocks without executing.
  - Add the hover-revealed **Copy Markdown** button on healthy committed `ReactiveInsertBlock` renders (offset beside Obsidian's edit-block button in Live Preview, shown on hover in Reading View, hidden during standby/error/quarantine states) copying the committed rendered Markdown string to the clipboard.
  - Remove the `headingLevel: 0` override on reactive `TemplateDirectory` previews in `codeblock-lifecycle.ts` so surrounding note headings shift `{% heading %}` previews consistently.
  - Add live BDD `.feature` scenarios using Chunk `0.4`'s Rung 1 hover dispatch to verify hover-revealed **Copy Markdown** visibility in Reading View & Live Preview (and hidden state during standby/error/quarantine), clipboard payload accuracy, `[data-rhizome-block]` nested-block inertness, and `TemplateDirectory` preview heading shifts.
- **Done Gate:** `npm test` and `npm run test:obsidian` pass across all nested-block, Rung 1 hover Copy Markdown, and reactive preview heading-shift `.feature` scenarios.

### `[x]` Chunk 2.2a — Exact `liquidjs@10.31.0` Upgrade, Sync Kernel Fast Path, & Nested Comment/Raw Scanner Parity

- **Depends on:** `2.2`
- **Authoritative Specs:** `docs/spec/Template Syntax.md` (§4–§6), `docs/language-principles.md` (§3), `AGENTS.md` (_Supply-chain security_)
- **Target Modules:** `package.json`, `package-lock.json`, `THIRD-PARTY-NOTICES.md`, `src/core/templates/rhizome-kernel-patches.ts`, `src/core/templates/liquid-4vl-tokens.ts`, `src/core/templates/rhizome-operators.ts`, `src/core/templates/rhizome-array-literal.ts`, `src/core/templates/inline-expression.ts`, `src/core/templates/render-limits.ts`, `src/core/search/tokens.ts`, `src/core/templates/query-tag.ts`, `src/core/templates/rhizome-tag.ts`, `src/core/templates/template-engine.ts`, `src/core/templates/template-analyzer.ts`, `docs/railroad/README.md`, `tests/unit/`
- **Scope:**
  - **Pinned `liquidjs@10.31.0` dependency & supply-chain audit:** Upgrade `liquidjs` via `npm install --save-exact liquidjs@10.31.0` (exact `x.y.z` pin in `package.json`, no `.npmrc` `save-exact=true`), update `THIRD-PARTY-NOTICES.md` (`liquidjs 10.31.0` and its CLI-only `commander` transitive notice), and confirm `esbuild` still bundles only zero-dependency `dist/liquid.browser.mjs` into `main.js` (`@loop.parentloop` via `RhizomeLoopDrop` remains a verified no-op alongside upstream `#991`).
  - **Zero-generator synchronous kernel & custom-token fast-path alignment (`#1021`, `#986`, `#987`):**
    - Convert `patchedExpressionEvaluate` (`src/core/templates/rhizome-kernel-patches.ts`) from `function*` to a plain function returning `origExprEvaluate.call(this, ctx, lenient)` directly after `if (ctx) ensureRhizomeContextReady(ctx)`, preserving `10.31.0`'s non-generator synchronous evaluation fast path.
    - Convert `patchedFilterRender` (`src/core/templates/rhizome-kernel-patches.ts`) from an unconditional `function*` wrapper to a synchronous-first dispatcher: invoke `RHIZOME_LAZY_FILTER_SYMBOL` handlers directly without generator allocation; evaluate `RHIZOME_STRUCTURED_EAGER_FILTER_SYMBOL` positional/named arguments synchronously via `evalToken` + `toValue` when plain values are returned (falling back to a generator resume helper only when an argument yields a `Promise` or iterator, and returning handler results/`Promise`s directly for Chunk `2.4` `| content` compatibility); and delegate `KEPT_LIQUID_BUILTIN_FILTERS` directly to `originalFilterRender.call(this, value, context)`.
    - Update custom `Expression` subclasses and binary operators to match `10.31.0`'s synchronous fast path: convert `ConstantExpr` (`liquid-4vl-tokens.ts`), `ConstantDropExpression`, and `IsoDateLiteralExpression` (`rhizome-operators.ts`) from `*evaluate` generators to plain synchronous `override evaluate` methods (removing obsolete `require-yield` disables); convert the `*`, `/`, `%`, `+`, and `-` handlers in `buildRhizomeOperators` (`rhizome-operators.ts`) from unconditional `function*` generators to synchronous-first functions (resolving plain operands via `toValue` directly and falling back to generator/`Promise` resumption only if an operand yields an iterator or `Promise`); and make `ArrayLiteralExpression.evaluate` (`rhizome-array-literal.ts`) return a plain array synchronously unless an element evaluates to a `Promise` or iterator.
    - Expose `readonly content` on context-independent custom value/sub-tokens while retaining `TokenKind.FilteredValue`: set `SentinelPropertySubToken.content = sentinelKey` (`liquid-4vl-tokens.ts`) so leading-dot (`.prop`, `."Space Key"`) and classifier (`.(Classifier)`, `note.(Classifier)`) accesses populate `10.31.0`'s parse-time `PropertyAccessToken.literalPath` instead of falling back to `evalComputedPropertyAccessToken` generators (without masquerading as `TokenKind.Word` in `rhizome-arg-parser.ts` `resolveStaticTargetSegments` or `analyzeSync`); set `EpistemicSpecToken.content = spec`, `RegexLiteralValueToken.content = regex`, and `DurationLiteralToken.content = drop` (`DurationOffsetDrop instanceof Drop` remains excluded from `literalPath`) so `evalToken` resolves them in $O(1)$ without entering `evalFilteredValueToken`; keep context-dependent `IsoDateLiteralToken` without `.content`.
    - Update `InlineValueTemplate.render` (`src/core/templates/inline-expression.ts`) to avoid unconditional `yield` round-trips when `this.value.value(ctx, false)` and `toValue(...)` resolve synchronously, throwing a deterministic synchronous error if a `Promise` reaches `evaluateInlineRhizomeExpression`'s `renderSync` path rather than writing `"[object Promise]"`; verify `render-limits.ts` (`checkFilterRenderLimit` and `getOrCreateOutputBudget`'s `ctx.renderLimit` `WeakMap` keying) against `10.31.0`'s `TimeLimiter.check(now?)` (`#987`).
  - **Depth-balanced nested `{% comment %}` (`#1017`) & tight `{%- endraw-%}` (`#999`) scanner parity:**
    - Implement a single shared depth-balanced Liquid block-comment matcher (`matchLiquidBlockComment`) in `src/core/search/tokens.ts` matching `10.31.0`'s `CommentTag` nesting rules (`depth++` on `comment`, `--depth === 0` on `endcomment`, plus centralized unclosed-comment fallback semantics) and wire `LiquidBlockComment` in `SearchLexer` as a Chevrotain custom pattern matcher (`line_breaks: true`), regenerating `docs/railroad/README.md` via `npm run docs:railroad` (`*(custom matcher)*`).
    - Tighten tag-closer patterns in `src/core/templates/query-tag.ts` (`QUERY_OPEN_TAG_RE`, `ENDQUERY_TAG_RE`, `COMMENT_OPEN_TAG_RE`, `ENDCOMMENT_TAG_RE`, `RHIZOME_SCRIPT_TAG_RE`, `UNIFIED_OUTER_SCAN_RE`, and `UNIFIED_INNER_TAG_RE`) and `src/core/templates/template-engine.ts` (`stripLiquidRawAndComments`) from `(?:\s+[\s\S]*?-?%\}|%\}|\s+-%\})` to `(?:\s+[\s\S]*?-?%\}|-?%\})` so whitespace-trimmed tags without internal spaces (`{% endraw-%}`, `{%-endraw-%}`, `{% comment-%}`, `{% endcomment-%}`, `{% query-%}`, `{% endquery-%}`, `{% rhizome-%}`) match LiquidJS `10.31.0`.
    - Route all remaining `{% %}`-delimited block-comment scans—`query-tag.ts` (`scanQueryBlockSpans`), `template-engine.ts` (replacing the inline flat lazy comment branch in `stripLiquidRawAndComments`), and `template-analyzer.ts` (both template-region comment tokens and `analyzeQueryBody` comment spans)—through the shared depth-balanced matcher in `src/core/search/tokens.ts` rather than hand-rolling per-site depth counters, and track delimiter-free `comment` / `endcomment` depth inside `scanRhizomeScriptQuerySpansInRange` (`src/core/templates/rhizome-tag.ts`) so nested comments wrapping `{% query %}`, `query ... endquery` inside `{% rhizome %}`, `{{ @this }}`, `{% for %}`, or `.locations` behave identically across Pass 1, editor highlighting, query redaction, and Pass 2 while falling back cleanly when an inner or outer `{% comment %}` is unclosed (never swallowing `{% endquery %}` or suppressing `TEMPLATE_SYNTAX_ERROR`).
  - **Regression & `10.31.0` parity tests (`tests/unit/`):** Add unit and property tests covering: (a) synchronous plain-value return (`!isIterator(result)`) from `Expression.evaluate` (including `*`, `/`, `%`, `+`, `-`, and `@today + 7d` duration arithmetic), `Filter.render` (lazy, structured-eager, and built-in), `PropertyAccessToken.literalPath` on `.prop` and `.(Classifier)`, custom literal tokens, and `ArrayLiteralExpression`, plus async-filter `Promise` propagation in Pass 2 and deterministic sync rejection in `evalExprWithItemSync` / `evaluateInlineRhizomeExpression`; (b) nested `{% comment %}...{% comment %}...{% endcomment %}...{% endcomment %}` parity across outer templates, `{% query %}` bodies (`SearchLexer` + `redactQuerySyntax`), `{% rhizome %}` script blocks (including commented-out `query ... endquery`), `stripLiquidRawAndComments`, and `template-analyzer.ts`, alongside existing unclosed-comment recovery cases; (c) tight `{%- endraw %}` / `{% endraw-%}` / `{%-endraw-%}` tags; and (d) `10.31.0` `| size` on plain objects and `| split: ""` (astral Unicode code points) / `| split: " "` (ASCII whitespace runs).
- **Done Gate:** `npm test`, `npm run test:properties`, `npm run typecheck`, `npm run lint`, `npm run docs:railroad` (zero uncommitted drift), `npm run check:licenses`, `npm run build && npm run audit:bundle`, and `npm run test:obsidian` all pass with zero regressions and zero `obsidian dev:errors`.

### `[x]` Chunk 2.2b — Query & Template Boolean, Arithmetic, & Temporal Expression Parity

- **Depends on:** `1.5`, `2.0`, `2.2a`
- **Authoritative Specs:** `docs/spec/Filter Syntax.md` (§2, §3, §6), `docs/spec/Template Syntax.md` (§2, §3), `docs/spec/Extended Explain Plan.md`, `docs/language-principles.md` (§1, §3, §8)
- **Target Modules:** `src/core/search/temporal.ts`, `src/core/search/tokens.ts`, `src/core/search/parser.ts`, `src/core/search/ast-lowering.ts`, `src/core/search/types.ts`, `src/core/search/ast-utils.ts`, `src/core/search/graph-dag.ts`, `src/core/search/validator.ts`, `src/core/search/linter.ts`, `src/core/search/execution-plan.ts`, `src/core/search/evaluator.ts`, `src/core/search/oracle.ts`, `src/core/search/target-coercion.ts`, `src/core/search/query-coercion-diagnostics.ts`, `src/core/search/explain-plan.ts`, `src/core/search/explain-helpers.ts`, `src/core/templates/rhizome-operators.ts`, `src/core/templates/rhizome-context-scope.ts`, `src/core/templates/temporal-drop.ts`, `src/core/templates/temporal-range-tokenizer.ts`, `src/core/templates/liquid-4vl-predicates.ts`, `src/core/templates/collection-filters.ts`, `src/core/templates/template-analyzer.ts`, `src/adapters/logger-format.ts` (`redactQuerySyntax`), `src/adapters/codemirror/rhizome-code-blocks.ts`, `docs/railroad/`, `docs/user/reference/Filter Syntax.md`, `docs/user/reference/Property Types and Coercion.md`, `tests/unit/`, `tests/obsidian/features/`
- **Scope:**
  - Shared `shiftDateInterval` + `YYYY-Q[1-4]` / `YYYY-W(01..53)` (validating 52- vs. 53-week ISO years) + 9-unit compact/spaced shifts (`y`, `q`, `mo`, `w`, `d`, `h`, `min`/`m`, `s`, `ms`) in `src/core/search/temporal.ts`, reused by `TemporalDrop` so calendar/clock shifting has one implementation.
  - Contextual Chevrotain lexing (`Slash` vs. post-operator `RegexLiteral`; whitespace-delimited binary `Minus` + Pass-1 diagnostic on unspaced `.x -5` / `.due -7d`; `DurationLiteral`; compact 9-unit offsets) and 6-level precedence grammar in `parser.ts` / `ast-lowering.ts` (including same-note/same-item `Subject` comparisons and LHS literals), preserving uncorrelated `-> { ... }` graph targets and Principle-#5 bare-literal rejection; regenerate `docs/railroad/` via `npm run docs:railroad`.
  - Pass-1 `validator.ts` static type checking across scalar/temporal expressions (initial `Date - Date` `ERROR_INVALID_OPERATOR_FOR_TYPE` guard superseded in Chunk `2.2e`), 3-tier `execution-plan.ts` / `evaluator.ts` compilation (compile-time constant/`@this` folding, pass-scoped `@query` folding, unboxed primitive per-note evaluation with pass-scoped calendar-shift `Map` memo and $O(|L| + |R|)$ ordering extrema), and lockstep `oracle.ts` + `redactQuerySyntax` updates.
  - Template parity updates: unquoted full ISO datetimes (`YYYY-MM-DDTHH:mm[:ss[.sss]][Z|±HH[:]mm]`), quarters, weeks, and compact 9-unit offsets in `IsoDateLiteralToken` and `@` anchors; directional `LHS ⊆ RHS` `==` across `TemporalDrop` / `compareScalarValues4VL` / 2-arg `where` (`reject`/`find`/`has`, retiring `symmetricTemporalEq: true`); initial `Date - Date` returning `null` (superseded in Chunk `2.2e`); and multi-occurrence `OpenWorldPropertyCarrier` element-wise 4VL arithmetic/shift parity in predicate mode (keeping non-predicate array arithmetic returning `null`).
  - Unit tests, `fast-check` differential parity suites (`evaluator` vs. `oracle` vs. Liquid `| where:` / `| reject:` across arithmetic, `/ 0`, 9-unit DST shifts, `YYYY-Q`/`YYYY-W`, directional `==`, and same-note/same-task field comparisons), 20k-note benchmark/regression assertion, live-Obsidian BDD `.feature` scenarios, and synced `docs/user/reference/` updates.
- **Done Gate:** `npm test`, `npm run test:properties`, `npm run typecheck`, `npm run lint`, `npm run docs:railroad` (zero uncommitted drift), `npm run build && npm run audit:bundle`, `npm run test:obsidian`, and `node scripts/sync-user-docs.mjs --check` all pass cleanly.

### `[x]` Chunk 2.2c — Bare `this`/`query` Keywords, Fence `from "<path>"` Host Pinning, & Tag Cleanup

- **Depends on:** `2.1`, `2.2b`
- **Authoritative Specs:** `docs/spec/Template Syntax.md` (§1.4, §4, §5, §7), `docs/spec/Filter Syntax.md` (§2, §3.5, §4), `docs/spec/One-time Templates.md` (`ThisNote`, `HostPin`, `RhizomeCodeBlock`)
- **Target Modules:** `src/core/search/tokens.ts`, `src/core/search/parser.ts`, `src/core/search/ast-lowering.ts`, `src/core/search/ast-utils.ts`, `src/core/search/validator.ts`, `src/core/search/scalar-expr-validator.ts`, `src/core/search/graph-dag.ts`, `src/core/search/execution-plan.ts`, `src/core/search/explain-plan.ts`, `src/core/templates/template-blocks.ts`, `src/core/templates/template-context.ts`, `src/core/templates/template-target-state.ts`, `src/core/templates/rhizome-context-scope.ts`, `src/core/templates/rhizome-core-tags.ts`, `src/core/templates/frontmatter-tag.ts`, `src/core/templates/query-tag.ts`, `src/core/templates/rhizome-tag.ts`, `src/core/templates/query-partitioner.ts`, `src/core/templates/template-engine.ts`, `src/core/templates/template-analyzer.ts`, `src/core/templates/inline-analyzer.ts`, `src/core/templates/inline-expression.ts`, `src/core/templates/explain/`, `src/adapters/active-query-roster.ts`, `src/adapters/codeblock-lifecycle.ts`, `src/adapters/codeblock-render-cache.ts`, `src/adapters/render-sentinel-store.ts`, `src/adapters/rhizome-codeblock.ts`, `src/adapters/rhizome-sample-workbench.ts`, `src/adapters/logger-format.ts`, `src/adapters/codemirror/rhizome-code-blocks.ts`, `src/adapters/codemirror/rhizome-lint.ts`, `docs/railroad/`, `docs/user/reference/`, `tests/unit/`, `tests/obsidian/features/`
- **Scope:**
  - Replace `@this` and `@query` with reserved read-only keywords `this` and `query` across Query (`SearchLexer`, `parser.ts`, Tier-1/Tier-2 folding, `redactQuerySyntax`, railroad SVGs) and Template (`template-context.ts`, `rhizome-context-scope.ts` `RESERVED_UNQUOTED_KEYWORDS` + unshadowable `Context.prototype.findScope`, `query-partitioner.ts`, `template-analyzer.ts`, inline `◊` expressions), keeping `.this` / `.query` and `properties.this` / `properties.query` accessible for user properties and emitting actionable Pass-1 fix-it hints on `@this` / `@query`.
  - Extend `parseOpeningFenceLine` (`template-blocks.ts`), `codeblock-lifecycle.ts`, `ActiveQueryRoster` (`HOST_QUERY_KEY`), `CodeBlockRenderCache`, `RenderSentinelStore`, `rhizome-sample` target-bar `From: <path>` pills, and CM6 lint with `from "<vault-path>"` host pinning (`.md` auto-append, rejecting empty, `.`, `..`, and `app.vault.configDir` paths, defaulting to hosting note when omitted, graceful empty `NULL_MATCH_PROTO` fallback when missing on disk, and Pass-1 mutual exclusion with `{% target %}`).
  - Retire `{% unless %}`, `{% comment %}...{% endcomment %}` (and inner `comment ... endcomment` in `{% rhizome %}`, removing `LiquidBlockComment` / `matchLiquidBlockComment`), and `for:` / `as` on `{% render %}` (retiring `derivePartialDefaultVarName`) with actionable Pass-1 hints; keep `{% echo %}` (outside and inside `{% rhizome %}`), `{% layout %}`, and `{% block %}` (adding a Pass-1 warning when reading `@input.*` outside `{% block %}` under an interactive layout).
  - Migrate existing unit, property, and live-Obsidian `.feature` suites (`smoke.feature`, `codeblocks-and-queries.feature`, `inline-expressions.feature`, `sample-workbench.feature`, `property-type-coercion.feature`) and `docs/user/` pages from `@this`/`@query` to `this`/`query`, regenerate `docs/railroad/`, and add live BDD coverage for `rhizome from "<path>"` (including missing-note tolerance and `{% target %}` mutual exclusion).
- **Done Gate:** `npm test`, `npm run test:properties`, `npm run typecheck`, `npm run lint`, `npm run docs:railroad`, `npm run build && npm run audit:bundle`, `npm run test:obsidian`, and `node scripts/sync-user-docs.mjs --check` pass.

### `[x]` Chunk 2.0b — End-User Documentation Standard, Sentence-Case `docs/user/` Rewrite, & User-Facing `README.md`

- **Depends on:** `2.0`, `2.2c`
- **Authoritative Specs:** `docs/spec/User Documentation Pipeline Specification.md` (§1–§5), `.kilo/skill/user-documentation/SKILL.md`, `docs/principles.md`, `docs/language-principles.md`
- **Target Modules:** `.kilo/skill/user-documentation/SKILL.md`, `AGENTS.md`, `docs/principles.md`, `docs/language-principles.md`, `docs/spec/User Documentation Pipeline Specification.md`, `scripts/sync-user-docs.mjs`, `scripts/sync-user-docs.d.mts`, `tests/obsidian/probes/user-docs-sync*.ts`, `tests/unit/sync-user-docs.test.ts`, `docs/dev/architecture-and-testing.md`, `README.md`, `.github/ISSUE_TEMPLATE/`, `docs/user/`
- **Scope:**
  - Author `.kilo/skill/user-documentation/SKILL.md` as the single source of truth for Diátaxis boundaries, plain-language anti-jargon rules, sentence-case naming, Markdown dialect split (`docs/user/**` vs. `README.md`), and migration/screenshot conventions; wire `AGENTS.md`, add Principle #9 (_Language over configuration_) to `docs/principles.md`, and refresh `docs/language-principles.md` (including Principle #18 and the Six-Question Test).
  - Update `scripts/sync-user-docs.mjs` and `user-docs-sync` vault probes/tests to map `docs/user/how-to/` -> `Documentation/How-to/` (handling case-only folder and file renames safely on case-insensitive filesystems) and drop `docs/railroad/assets/*.svg` from `Documentation/assets/` (`docs/railroad/` remains dev/spec-only).
  - Relocate developer architecture, Vitest/`fast-check`, and ESLint docs out of `README.md` into `docs/dev/architecture-and-testing.md` (no root `CONTRIBUTING.md`), author a user-facing `README.md` (preserving `<!-- release-summary:* -->`, 60-second quickstart, Publish placeholder links, local/offline & vault-safety disclosures, and explicit no-PR / opinionated feature-request guidance), and add `.github/ISSUE_TEMPLATE/` (`config.yml`, `bug_report.yml`, `feature_request.yml`).
  - Rename and rewrite existing `docs/user/` prose pages into sentence case and end-user voice (`index.md`, `reference/Glossary.md`, `reference/Filter syntax.md`, `reference/Template syntax.md`, `reference/Property types and coercion.md`, `reference/Classifier syntax.md`, `reference/Inline properties.md`, `explanation/How missing and invalid properties behave.md`, `explanation/Why inline properties use comments.md`), removing internal TypeScript/AST identifiers and railroad SVGs.
- **Done Gate:** `npm run format:check`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build && npm run audit:bundle`, and (when Obsidian is open with `obsidian-narradin`) `npm run docs:sync && npm run docs:check` pass cleanly.

### `[x]` Chunk 2.2d — Filter Surface Cleanup, `| flatten`, `| group` Rollups, & `| cumulative`

- **Depends on:** `2.0b`, `2.2c`
- **Authoritative Specs:** `docs/spec/Template Syntax.md` (§6, §7), `docs/spec/Visualize.md` (§1, §2), `docs/language-principles.md` (§11)
- **Target Modules:** `src/core/templates/index.ts`, `src/core/templates/rhizome-kernel-patches.ts`, `src/core/templates/payload-filters.ts`, `src/core/templates/collection-filters.ts`, `src/core/templates/spatial-filters.ts`, `src/core/templates/group-filter.ts`, `src/core/templates/cumulative-filter.ts` (replacing `aggregate-filter.ts`), `src/core/templates/math-filters.ts`, `src/core/templates/path-wikilink-filters.ts`, `src/core/templates/text-uri-filters.ts`, `src/core/templates/table-filter.ts`, `src/core/templates/heading-filter.ts`, `src/core/templates/list-filter.ts`, `src/core/templates/rhizome-context-scope.ts`, `docs/user/reference/`, `tests/unit/`, `tests/obsidian/features/`
- **Scope:**
  - Unregister and remove `push`, `pop`, `shift`, `unshift`, `sample`, `percent`, `int`, `extension`, `segments`, `subpath`, `prune`, `merge`, `find`, `compact`, `locations`, and 14-metric `agg` (with Pass-1 fix-it hints on retired Rhizome-specific filters `agg`, `merge`, `prune`, `locations`, `find`, `compact`, `percent`, `int`); simplify `where`/`reject`/`has` to 1-arg predicates (with Pass-1 hint on 2-arg calls to use `==`), `uri` to `"component"`/`"full"`, `slug` to zero options, and `heading` to scalar + `GroupByBucket` rendering (keeping `> H6` `list` fallback, `level:`, `markers:`, and positional leaf-item projection while removing plain-record `renderRecordEntriesAsHeading` and `as <TargetPath>`).
  - Implement `| flatten [: <depth>]` (`1`-level default preserving inner multi-value property arrays on items, or positive integer `<depth>`, skipping `null`/`undefined`) and array `.locations` mapping in `rhizome-context-scope.ts` (`patchedReadProperty`) for parity with `.tasks` / `.headings`.
  - Implement scalar reducers `| avg`, `| min`, and `| max` (numbers + `TemporalDrop`s, returning `null` when empty or mixed incompatible types), repeatable named rollups (`sum:`, `count:`, `avg:`, `min:`, `max:`) across all hierarchy levels on `| group` (`0 <= count <= size` 4VL `TRUE` counting, Universal `as` Omission Rule, Pass-1 guard on duplicate paths and reserved `name`/`items`/`size`/`groups`, updating `isGroupByBucket` symbol/structural recognition for `list`, `heading`, `table`—omitting structural `items`/`groups` arrays from unprojected default table columns—and `visualize`), and item-enriching `| cumulative` (`sum:`, `count:`, `avg:`, `min:`, `max:` with `0` positional args, `shallowClonePlainRecord` preserving `NULL_MATCH_PROTO`/`.locations`/4VL carriers/`SpanRef`s, and `VaultQueryMatch` structural key protection).
  - Add unit, `fast-check` property, and live-Obsidian BDD tests covering `flatten`, scalar `avg`/`min`/`max`, multi-level `group` rollups into `table` and `heading` (`> H6`), and `cumulative` running totals; sync `docs/user/reference/`.
- **Done Gate:** `npm test`, `npm run test:properties`, `npm run typecheck`, `npm run lint`, `npm run build && npm run audit:bundle`, `npm run test:obsidian`, and `node scripts/sync-user-docs.mjs --check` pass.

### `[x]` Chunk 2.2e — Grain-Resolving `Date - Date`, Dimensional Duration Algebra, & `| duration`

- **Depends on:** `2.2c`, `2.2d`
- **Authoritative Specs:** `docs/spec/Filter Syntax.md` (§2, §3.4, §3.5, §6 `I001`), `docs/spec/Template Syntax.md` (§3, §6, §7 `I002`)
- **Target Modules:** `src/core/search/temporal.ts`, `src/core/search/temporal-shift.ts`, `src/core/search/validator.ts`, `src/core/search/scalar-expr-validator.ts`, `src/core/search/execution-plan.ts`, `src/core/search/scalar-expr-plan.ts`, `src/core/search/evaluator.ts`, `src/core/search/scalar-expr-eval.ts`, `src/core/search/oracle.ts`, `src/core/search/oracle-scalar-expr.ts`, `src/core/templates/temporal-drop.ts`, `src/core/templates/rhizome-operators.ts`, `src/core/templates/liquid-4vl-predicates.ts`, `src/core/templates/liquid-4vl-arithmetic.ts`, `src/core/templates/math-filters.ts`, `src/core/templates/group-filter.ts`, `src/core/templates/cumulative-filter.ts`, `src/core/templates/duration-filter.ts`, `src/core/templates/index.ts`, `docs/user/reference/`, `tests/unit/`, `tests/obsidian/features/`
- **Scope:**
  - Enable grain-resolving `Temporal - Temporal` identically across `{% query %}` (Tier 1–3 unboxed `{ startMs, endMs, days, grain }` evaluation with zero heap allocations) and Template (`DurationDrop`), superseding Chunk `2.2b`'s `Date - Date` rejection: push coarser calendar intervals down to their opening calendar date and resolve calendar-only pairs at **`day` grain** (`PlainDate` integer calendar days, immune to `23h`/`25h` DST jumps); when at least one operand has clock grain (`minute`, `second`, `ms`), push any coarser calendar operand down to local `00:00:00` in active `timeZone` / `@tz` and resolve at the **finer clock grain** in exact UTC milliseconds; retain `[B, A]` anchor provenance on direct `A - B` spans so variable-unit comparisons (`(.due - .start) >= 1mo`, `1q`, `1y`) shift the anchor (`due >= start + 1mo`).
  - Implement dimensional duration arithmetic across Query and Template (`Duration ± Duration -> Duration`, `Duration * Number`, `Number * Duration`, `Duration / Number -> Duration`, and unit cancellation `Duration / Duration -> number` such as `(this.properties.storyDate - .born) / 1y` or `(.completed - .started) / 1d`, with `/ 0d` propagating `VACUOUS` / `null`) and extend `sum`, `avg`, `min`, `max`, `| group` rollups, and `| cumulative` across `DurationDrop` timespans (`day` grain when all inputs are `day` spans, promoting to `ms` if any input has clock grain, returning `null` on mixed number + duration sequences).
  - Implement the `@language`-localized `| duration [: <PatternExpr>, style: "compact" | "short" | "long" | "digital"]` formatting filter (`/` or `,`-separated 9-unit decomposition `"y"`, `"y/mo"`, `"w/d"`, `"d/h/min"` using exact `Temporal.PlainDate` calendar math on anchored `Date - Date` spans).
  - Add unit tests, `fast-check` differential Query-vs-Oracle-vs-Liquid parity tests (including DST spring-forward/fall-back boundaries, leap-year birthdays, variable-month `(due - start) >= 1mo` equivalence, and `Duration / Duration` ratios), live-Obsidian BDD `.feature` scenarios, and synced `docs/user/reference/` updates.
- **Done Gate:** `npm test`, `npm run test:properties`, `npm run typecheck`, `npm run lint`, `npm run build && npm run audit:bundle`, `npm run test:obsidian`, and `node scripts/sync-user-docs.mjs --check` pass.

### `[x]` Chunk 2.2f — Report & Authoring Primitives (`| pivot`, `| window`, `| number`, `| embed`, `| list` Tasks, `{% callout %}`, & `Intl.Segmenter`)

- **Depends on:** `2.2e`
- **Authoritative Specs:** `docs/spec/Template Syntax.md` (§1, §4.2, §5, §6, §7 `I002`, `I005`), `docs/spec/One-time Templates.md` (`{% callout %}`), `docs/spec/Visualize.md` (§2)
- **Target Modules:** `src/core/templates/pivot-filter.ts`, `src/core/templates/window-filter.ts`, `src/core/templates/callout-tag.ts`, `src/core/templates/segmenter-filters.ts`, `src/core/templates/math-filters.ts`, `src/core/templates/path-wikilink-filters.ts`, `src/core/templates/list-filter.ts`, `src/core/templates/projection-evaluator.ts`, `src/core/templates/rhizome-context-scope.ts`, `src/core/templates/rhizome-kernel-patches.ts`, `src/core/templates/rhizome-core-tags.ts`, `src/core/templates/template-analyzer.ts`, `src/core/templates/inline-analyzer.ts`, `src/core/templates/index.ts`, `docs/user/reference/`, `tests/unit/`, `tests/obsidian/features/`
- **Scope:**
  - Implement `| pivot: <RowExpr> [as <TargetPath>], <ColExpr> [, <Reducer>: <ValExpr>, empty: <Expr>]` (`<Reducer>` $\in$ `{sum, count, avg, min, max, value}` reusing `group-filter.ts`'s number + `DurationDrop` reducer semantics, multi-value `<ColExpr>` array fan-out, `Intl.Collator(@language, { sensitivity: 'base', numeric: true })` / chronological `TemporalDrop` column ordering, and plain `Record<string, unknown>[]` output composable with `| table` and `| json`).
  - Implement zero-arg `| window` (`WeakMap`-backed `{ prev, next }` neighbor pinning propagated across `shallowClonePlainRecord` with **zero** own enumerable properties added to items so `| table`, `| list`, `| json`, and `{% frontmatter %}` never leak neighbor fields), read-only `@prev` / `@next` transient item-scope bindings in `evalExprWithItemSync` (surviving intermediate `| where:` filters), and `@loop.prev` / `@loop.next` on `RhizomeLoopDrop`.
  - Implement `| number [: <DecimalsExpr>, style: "decimal" | "percent" | "compact", currency: <Expr>, sign: "auto" | "always"]` via `Intl.NumberFormat(@language, ...)` (updating retired `percent`'s Pass-1 migration hint to cite `number: style: "percent"`), and implement zero-dependency synchronous `Intl.Segmenter(@language)` filters (`| paragraphs`, `| sentences`, `| words`) ahead of Chunk `2.4` so `| content` prose word-count pipelines work immediately in Stage 2.
  - Implement `| embed [: subpath: <Expr>, size: <Expr>, page: <Expr>, alt: <Expr>]` (clean `![[path]]` / `![[path#subpath]]` without basename aliases on notes/links/`.origin` items, `![[img|size]]` / `![[img|alt|size]]` on media/Canvas, `![[doc.pdf#page=N]]` / `#page=N&height=H` on PDFs, and `![alt|size](https://...)` on external URLs, retiring `embed: true` on `| wikilink` with a Pass-1 migration hint), extend `| list` with native `NormalizedTask` checkbox formatting (`- [<symbol>] <text>` or `- [<symbol>] <ProjectedText>`) plus `"- [ ]"` / `"- [x]"` in `markers:`, and implement the `{% callout [<TypeExpr> [, <TitleExpr>]] [, fold: "open" | "closed"] %} ... {% endcallout %}` block tag (`> ` line prefix, bare `>` blank-line prefix, and arbitrary nesting).
  - Add unit, `fast-check` property (including `| window` `Object.keys` zero-leak invariant across `table`/`list`/`json`), and live-Obsidian BDD `.feature` scenarios; sync `docs/user/reference/`.
- **Done Gate:** `npm test`, `npm run test:properties`, `npm run typecheck`, `npm run lint`, `npm run build && npm run audit:bundle`, `npm run test:obsidian`, and `node scripts/sync-user-docs.mjs --check` pass.

### `[x]` Chunk 2.3 — `InteractiveRenderBudget` vs. `LongFormRenderBudget` & `isReactive`

- **Depends on:** `2.1`, `2.2a`
- **Authoritative Specs:** `docs/spec/One-time Templates.md` (_Render Budgets and Triggers_)
- **Target Modules:** `src/core/templates/render-limits.ts`, `src/core/templates/template-target-state.ts`, `src/adapters/codeblock-lifecycle.ts`, `src/adapters/template-runner.ts`, `tests/obsidian/features/`
- **Scope:**
  - Split `render-limits.ts` into `InteractiveRenderBudget` (applied to `ReactiveInsertBlocks`, `CollectTemplateInputs`, `InsertTemplateAtSelections`, and `NewNoteFromUnresolvedLink`) and `LongFormRenderBudget` (elevated desktop vs. mobile ceilings applied to `NewNoteFromTemplate` `CreateBlocks` and promoted `InsertBlocks`).
  - Record unshadowable `isReactive` state on `TemplateTargetState` so downstream tags and filters distinguish reactive codeblock renders from one-time `TemplateTriggers` without relying on shadowable scope variables.
  - Add live BDD `.feature` scenarios verifying that: (a) a `ReactiveInsertBlock` tripping `InteractiveRenderBudget` renders an inline `[!danger]` budget callout cleanly without hanging the view, and (b) a `NewNoteFromTemplate` template tripping `LongFormRenderBudget` aborts with zero vault writes and opens `TemplateErrorModal` (including desktop vs. `obsidian dev:mobile` scaling).
- **Done Gate:** `npm test` (unit tests verifying budget selection across trigger kinds, desktop vs. mobile `LongFormRenderBudget` scaling, and unshadowable `isReactive` propagation) and `npm run test:obsidian` pass cleanly.

### `[x]` Chunk 2.3a — Theme-Aware `| icon` Filter, `IconPort`, & `EditorSuggest` Autocomplete

- **Depends on:** `2.2f`, `2.3`
- **Authoritative Specs:** `docs/spec/Icon.md`, `docs/spec/Template Syntax.md` (§6, §7 `I006`), `docs/spec/One-time Templates.md`
- **Target Modules:** `src/ports/icon-port.ts` (or `@core/templates/types.ts`), `src/core/templates/icon-filter.ts`, `src/core/templates/segmenter-filters.ts`, `src/core/templates/payload-filters.ts`, `src/core/templates/inline-expression.ts`, `src/core/templates/index.ts`, `src/adapters/obsidian-icon-adapter.ts`, `src/adapters/rhizome-inline-suggest.ts` (or dedicated `<300`-line `src/adapters/rhizome-icon-suggest.ts`), `src/adapters/codeblock-lifecycle.ts`, `src/adapters/inline-host-resolver.ts`, `src/adapters/template-runner.ts`, `src/main.ts`, `styles.css`, `docs/user/reference/`, `tests/unit/`, `tests/obsidian/features/`
- **Scope:**
  - Implement pure synchronous `IconPort` (`resolveIconSvg(name): string | null` on `TemplateRuntimeContext`, backed by Obsidian's `getIcon()` in `src/adapters/obsidian-icon-adapter.ts`) plus `| icon`'s Pass-1 validator and synchronous Pass-2 implementation: reactive single-line, `\n`-free, `|`-free `<span class="rhizome-icon ...">` SVG markup with `.rhizome-icon-<token>` modifier classes and `0.5cap` square sizing (`isReactive === true`) vs. minimal canonical `` `◊ "<name>" | icon...` `` code-span emission (`isReactive === false`), `string[]` vectorization via `mapScalarOrArray`, silent `""` null propagation, `"circle-help"` & default (`1` / `currentColor`) Pass-2 fallbacks with non-blocking `TemplateDiagnostic`s on chaotic dynamic values, and `0`-word stripping of `.rhizome-icon` spans in `| words`.
  - Add `.rhizome-icon` (`0.5cap` `inline-flex` square with `vertical-align: middle` progressive fallback), `.rhizome-icon-color-swatch`, and the `15` `.rhizome-icon-<token>` (`var(--text-*)` and `var(--color-*)`) modifier rules in `styles.css`.
  - Implement idiomatic `EditorSuggest` (`RhizomeIconSuggest`) covering prose `` `ic `` / `` `icon `` triggers, expression-start `icon` triggers inside `` `◊ ...` `` and `rhizome[-sample]` template regions, in-place `"..." | icon` string literals (including `\| icon` in GFM table inline spans), and `color:` completion (**`Theme text`** first, **`Theme color`** second, `"dimmed"` $\to$ `muted` alias, and live CSS-variable swatch dots) using lazy `getIconIds()`, `setIcon()`, `prepareFuzzySearch()`, and `renderResults()` (`0` icon-catalog bytes bundled into `main.js`).
  - Add unit tests, `fast-check` property tests (single-line / pipe-free HTML invariant, one-time $\to$ reactive evaluation round-trip idempotence, float-clean `size` serialization, Pass-1 vs. Pass-2 diagnostic parity), live-Obsidian Rung 1 CDP `.feature` scenarios (rendering in prose, headings, callouts, and `| table`, one-time template `` `◊ ... | icon` `` insertion, and `EditorSuggest` icon + color completion), and synced `docs/user/reference/` updates.
- **Done Gate:** `npm test`, `npm run test:properties`, `npm run typecheck`, `npm run lint`, `npm run build && npm run audit:bundle`, `npm run test:obsidian`, and `node scripts/sync-user-docs.mjs --check` pass cleanly.

### `[x]` Chunk 2.4 — Async Pass 2 `| content` Filter & Recursive `.md` Transclusions

- **Depends on:** `1.3`, `2.0`, `2.2f`, `2.3`, `2.3a`
- **Authoritative Specs:** `docs/spec/One-time Templates.md` (`| content`, `| icon`, `HostPin`), `docs/spec/Template Syntax.md` (§1.4, §2, §6, §7 `I003`, `I004`), `docs/spec/Icon.md` (§3.3)
- **Target Modules:** `src/core/templates/content-filter.ts`, `src/core/templates/rhizome-kernel-patches.ts`, `src/core/templates/liquid-4vl-tokens.ts`, `src/core/templates/rhizome-array-literal.ts`, `src/core/templates/rhizome-arg-parser.ts`, `src/core/templates/projection-evaluator.ts`, `src/core/templates/inline-expression.ts`, `src/core/templates/inline-analyzer.ts`, `src/core/templates/template-analyzer.ts`, `src/core/templates/index.ts`, `src/adapters/`, `tests/unit/`, `tests/obsidian/features/`, `docs/user/reference/`
- **Scope:**
  - Enable expression-start `RegexLiteral` (`/pattern/imsu`) inside `ArrayLiteral` elements and `<ArgList>` option values (`liquid-4vl-tokens.ts`, `rhizome-array-literal.ts`) without colliding with post-operand binary `/`, and register a Pass-1 migration hint on retired `| body` directing to `| content`.
  - Implement the asynchronous Pass 2 **`| content` filter** (`{{ note_or_array | content [: <SectionExpr> [as <TargetPath>], ...] [, exclude: <RuleOrArray>, transclude: <BoolExpr>] }}`), disallowing `| content` inside synchronous collection-filter item expressions (`where` / `sort` / `group` / `map` / `pick` / `table` / `cumulative` / `pivot`) and synchronous inline `` `◊` `` spans:
    - Support whole-note body extraction (`0` positional args or `"*"`), level-agnostic `"Heading"` / `"#Heading"` section subtree extraction (`H1`–`H6`, rejecting `"##+"` strings with an actionable hint), `"^block-id"` / `"#^block-id"` block extraction, and single-read vectorized `as <TargetPath>` enrichment onto `shallowClonePlainRecord` clones of `VaultQueryMatch` / `VaultQueryMatch[]` (enforcing closed-world `VaultQueryMatch` root-key guards in Pass 1).
    - Implement recursive `.md` transclusion inlining (`transclude: true` default when `"embeds"` is not excluded, up to depth `5` with `(resolvedPath, canonicalSubpath)` ancestor cycle breaking; `transclude: false` opt-out), deriving each child call's positive inclusion strictly from the transclusion link's own subpath while inheriting the caller's `exclude:` rules unchanged and leaving non-Markdown embeds intact.
    - Implement the deterministic 6-stage Unified Scanner pipeline across the unified 17-rule `exclude:` catalog (`"title"` opening-heading removal forgiving leading blank lines and stripped metadata, level-agnostic `"#<Heading>"` subtree removal, `"^<block-id>"`, `"blockids"`, `"comments"` preserving `~` prose, `"properties"` including `bare` `- k:: v` and Dataview `[k:: v]`/`(k:: v)`, `"codeblocks"` and `"```<lang>"`, `"callouts"` and `"[!<type>]"`, `"embeds"`, `"links"` unwrapping, `"tags"`, `"tasks"`, `"footnotes"`, `"tables"`, and sequential declaration-ordered `/regex/` across remaining non-code prose segments), active `{% heading %}` re-leveling, and `3+` blank-line collapse to `\n\n`.
  - Handle embedded Rhizome constructs across root and transcluded `.md` notes: strip `rhizome` and `rhizome-sample` fences when `TemplateTargetState.isReactive === true`; preserve non-excluded fences when `isReactive === false` while rewriting `from`-less opening fences to include `from "<source.file.path>"` (preserving `active` / `closed` `TabMode`); and in both modes evaluate synchronous `` `◊ ...` `` inline expressions outside excluded code, comment, and `{% raw %}` spans against each respective source note as `this` while propagating `TemplateTargetState.isReactive` (so embedded `` `◊ ... | icon` `` spans render `.rhizome-icon` SVGs reactively and preserve canonical `this`-free `` `◊ "<name>" | icon...` `` code spans idempotently in one-time runs).
  - Add unit and live BDD `.feature` scenarios covering single-note & `as <TargetPath>` enrichment (piped into `| words | size`, `| cumulative`, and `| table`), depth-5 cycle-safe `.md` transclusions inheriting `exclude:` only, `"title"` vs. `"#Heading"` vs. ordered `/regex/` exclusions, reactive fence stripping, one-time `from "<source.file.path>"` pinning, per-source `` `◊ ...` `` evaluation (including `| icon` one-time vs. reactive idempotence), and sync-closure rejection; document `| content` in `docs/user/reference/`.
- **Done Gate:** `npm test`, `npm run typecheck`, `npm run lint`, `npm run build && npm run audit:bundle`, `npm run test:obsidian`, and `node scripts/sync-user-docs.mjs --check` pass.

### `[x]` Chunk 2.5 — Plain-Language Explain Walkthrough Redesign

- **Depends on:** `1.5`, `2.2f`, `2.3a`, `2.4`
- **Authoritative Specs:** `docs/spec/Extended Explain Plan.md` (§1, §§5–9), `docs/spec/Classifier Algebra.md` (§5.2), `docs/spec/Filter Syntax.md` (§2, §3), `docs/spec/Template Syntax.md` (§1.4, §2, §3, §5, §6), `docs/spec/Icon.md` (§4.2), `docs/language-principles.md` (§15)
- **Target Modules:** `src/core/templates/explain/` (including focused `<300`-line `list-formatter.ts` + walkthrough modules), `src/core/search/explain-plan.ts`, `src/core/search/explain-concepts.ts`, `src/adapters/rhizome-sample-workbench.ts`, `styles.css`, `tests/unit/`, `tests/obsidian/probes/bdd-workbench-helpers.ts`, `tests/obsidian/steps/`, `tests/obsidian/features/sample-workbench.feature`, `tests/obsidian/features/smoke.feature`, `tests/obsidian/features/property-type-coercion.feature`, `docs/user/reference/`, `docs/user/explanation/`
- **Scope:**
  - Implement a shared `ExplainListItem` CommonMark marker-width list-tree formatter (`src/core/templates/explain/list-formatter.ts`) enforcing `childIndent = indent + ' '.repeat(marker.length)` (`3` spaces under `1.`–`9.`, `4` spaces under `10.`–`99.`, `5` spaces under `100.`+, `2` spaces under `- `) across wrapped code fences, nested `1.` / `-` child lists, `**Fix**:` lines, and nested `[!abstract]-` partial scope callouts, with `1.` numbering resets at every heading and nesting depth (no CSS `lower-alpha` overrides), empty-`>`-padded standalone `**Bold**` section headings, and `**Leader**: elaborating text` leaders.
  - Replace muted `.rhizome-sample-empty` text in `Sample preview` with expanded `[!danger]+` callouts distinguishing `0`-character output (`Empty sample output`), non-empty whitespace-only output (`Blank sample output (whitespace only)` with exact character and line counts), and syntax/runtime failures (`Sample preview unavailable`), checking `effectiveResult.markdown.trim().length === 0` independently alongside staged `Simulated Frontmatter (YAML)` in `isTemplatePreview`, and render the `From: <path>` pill in `.rhizome-sample-target-bar` when `from "<path>"` is set on the fence.
  - Reorder `.rhizome-sample-explain-stack` so failed `[!danger]+` callouts float to the top (expanded) and healthy/warning callouts render collapsed (`-`) in teaching-first order (`Template Walkthrough` -> `Query <name>` -> `Concepts Reference`), starting `Template Walkthrough` with a deterministic whole-template `**Summary**` paragraph (execution mode, pinned `from "<path>"` host when present, enclosing heading level, query/match counts, layout/partials, emitted Markdown shapes including `| icon`, sample/extrapolated size vs. `InteractiveRenderBudget` / `LongFormRenderBudget`, and warning count) followed by `**Steps**` using fenced `liquid` code chunks + `1.`-numbered sub-steps, header-only snippets on container tags (`{% for %}`, `{% if %}`, `{% case %}`, `{% heading %}`, `{% callout %}`, `{% capture %}`), plain-language phrasing for `Date - Date`, `Duration / Duration`, `| duration`, `| group` rollups, `| pivot`, `| cumulative`, `| window` (`@prev` / `@next`), `| flatten`, `| number`, `| embed`, `| icon`, `| list` tasks, `| paragraphs` / `| sentences` / `| words`, and `| content`, inside-out `{% layout %}` slot assembly, `<li>`-indented `[!abstract]-` `{% render %}` scope callouts, and `**Things to Check**` warnings for missing `from "<path>"` host notes on disk, Pass-2 `| icon` fallback warnings (`circle-help` / default `size:` / default `color:`), `| content` transclusion cycles / depth-5 cap truncations, and child `@input.*` reads outside `{% block %}` under interactive layouts.
  - Redesign `Query <name>` callouts with plain-language metadata (`Defined`, `Timing` referencing `query.<dep>` / `this`, optional ``Staged `this` Note``, `Results` using `notes` + `evenly spaced notes + linked notes`, and condensed `` - **Date & Time Reference**: `YYYY-MM-DD HH:mm:ss` in `<TimeZone>` ``), a single line-numbered `rhizome-query` `**Query Code**` fence, a plain-language `1.`-numbered `**How Notes Match**` tree (retiring `4VL` / `Open-World` / `Closed-World` / `VACUOUS` / `INVALID` / `(@+N)` jargon, phrasing `.(Frodo > Climax)` as reading `.Frodo` under context `Climax`, covering `Date - Date` duration spans, and explaining positional whole-word + ignored filler-word slot matching on `search(...)`), and `1.`-numbered `**Things to Check**` diagnostics; wrap triggered `Concepts Reference` topics in collapsed nested `> > [!info]-` callouts inside `> [!abstract]- Concepts Reference (<N> topics)` (using bare `this` / `query.<name>` terminology and including the `"the art of the deal"` word-slot vs. plural example on `prose-search`).
  - Add unit tests (including `10.`+ two-digit `childIndent` alignment, empty vs. whitespace-only `Sample preview` callouts, `From: <path>` pill & missing-`from` / transclusion-cycle / layout-`@input` warnings, `**Leader**:` / `>` blank-line padding invariants, and nested `> > [!info]-` concept callouts), update `bdd-workbench-helpers.ts` and live-Obsidian `.feature` scenarios across `sample-workbench.feature`, `smoke.feature`, and `property-type-coercion.feature` (verifying nested concept callout toggling in Live Preview without collapsing the codeblock into raw source), and sync updated terminology in `docs/user/` and `docs/language-principles.md` (§15).
- **Done Gate:** `npm test`, `npm run typecheck`, `npm run lint`, `npm run build && npm run audit:bundle`, `npm run test:obsidian`, and `node scripts/sync-user-docs.mjs --check` pass.

---

## Stage 3: Non-Interactive One-Time Tags & `PositionMarkers` (`@core/templates`)

Pure Pass 1 / Pass 2 template mechanics—100% testable deterministically in both headless unit tests and live `template-runner.ts` BDD scenarios as each tag lands before introducing interactive modals.

### `[ ]` Chunk 3.1 — `{% frontmatter %}` on `VaultQueryMatch` (Frontmatter-Only Cloning)

- **Depends on:** `1.5`, `2.5`
- **Authoritative Specs:** `docs/spec/One-time Templates.md` (`{% frontmatter <ArgList> %}`), `docs/spec/Inline Property, Scanner, and Index Specification.md` (§1)
- **Target Modules:** `src/core/templates/frontmatter-tag.ts`, `tests/unit/`, `tests/obsidian/features/`
- **Scope:**
  - Expand `{% frontmatter <ArgList> %}` when given a `VaultQueryMatch` note object (`{% frontmatter sourceNote %}`) to copy **strictly** `source === 'frontmatter'` metadata (`locations.properties` / `propertyLocations`, `locations.tags` / `tagLocations`, `locations.aliases` / `aliasLocations`, plus `cssclasses`, excluding `◊Rhizome`) while preserving full merged-map copying when `sourceNote.properties` is passed explicitly.
  - Add live BDD `.feature` verification running `Create new note from template` on `{% frontmatter sourceNote %}` + `{{ sourceNote | content: transclude: false }}` (and `{{ sourceNote | content }}`) to confirm only `source === 'frontmatter'` YAML metadata (excluding `◊Rhizome`) is written to the created note's frontmatter while inline `%%.k:: v%%` / `[k:: v]` properties and prose `#tags` are not duplicated into YAML (contrasted with `{% frontmatter sourceNote.properties %}`).
- **Done Gate:** `npm test` and `npm run test:obsidian` verify frontmatter-only vs. merged-property cloning end-to-end without inline property or prose `#tag` duplication.

### `[ ]` Chunk 3.2 — `{% target %}` Edit Modes (`if_missing`, `prepend`, `append`), `marker:` Scoping, & `PositionMarker` Replacement

- **Depends on:** `2.1`, `3.1`
- **Authoritative Specs:** `docs/spec/One-time Templates.md` (`PositionMarkers`, `{% target %}`, `ThisNote`, `CreateBlock`)
- **Target Modules:** `src/core/templates/target-tag.ts`, `src/core/templates/template-target-state.ts`, `src/adapters/template-runner.ts`, `tests/unit/`, `tests/obsidian/features/`
- **Scope:**
  - Upgrade `{% target <Expr> [, mode: <Expr>, marker: <StrOrArrExpr>] %}` with `mode: "if_missing" | "prepend" | "append" | ["prepend", "append"]` and optional `marker: <StrOrArrExpr>` slot scoping (enforcing mutual exclusion between `"if_missing"` and `"prepend"` / `"append"`, rejecting `marker:` in Pass 1 when `mode:` is omitted or statically `"create"` / `"if_missing"` and in Pass 2 before any vault writes when dynamic `mode:` resolves to `"create"` / `"if_missing"` or when any `marker:` label is empty, multiline, or contains `"%%"`, and treating bypassed/skipped `CreateBlocks` as no-ops rather than falling back to `InsertBlocks`).
  - Implement standalone-line `PositionMarker` matching and replacement via Stage 1's Unified Scanner: matching only `0..3`-space (`U+0020`) standalone lines outside excluded ranges (`Frontmatter`, `FencedCode`, `IndentedCode`, `InlineCode`, `BlockComment`), filtering to markers whose trimmed scanner `label` case-insensitively matches `marker:` when supplied, preserving each matched marker's exact raw leading spaces, visibility sigil (`.` / `!`), and explanation text (`<markerLine>\n<rendered>` for `◊prepend`; `<rendered>\n<markerLine>` for `◊append`), falling back once to implicit top-of-body / EOF positions when zero markers match (emitting a single newly created plain marker carrying the first normalized label `%% ◊prepend <primaryLabel> %%` / `%% ◊append <primaryLabel> %%` when `marker:` was specified), and avoiding duplicate default edge markers when a newly created note's rendered body already contains matching explicit `PositionMarkers` for an active mode.
  - Initialize `this` (`ThisNote`) from the existing `TargetNote`'s normalized metadata (on disk or staged earlier in the pass) when `prepend` / `append` targets an existing note, updating dynamically as `{% frontmatter %}` executes.
  - Add immediate live BDD `.feature` verification exercising `if_missing` (no-op skip without fallback), `prepend`, `append`, and `["prepend", "append"]` (both unscoped and `marker:`-scoped across multi-slot notes such as `%%! ◊append scenes %%` vs. `%%! ◊append log %%`) via `template-runner.ts`, standalone-line `PositionMarker` preservation (`0..3` spaces, `.`/`!` sigils, explanation text, fence/block-comment exclusion, explicit-marker deduplication on creation, and Reading-mode **P2** hiding), and existing-note `this` binding during `{% frontmatter %}` updates.
- **Done Gate:** `npm test` and `npm run test:obsidian` pass across all collision/edit-mode, `marker:` slot isolation, `PositionMarker` exclusion/deduplication/Reading-mode **P2**, and existing-note `this` scenarios.

### `[ ]` Chunk 3.3 — `{% cursor %}`, `@active`, `@created`, & Stage 3 BDD + Reference Docs

- **Depends on:** `3.2`
- **Authoritative Specs:** `docs/spec/One-time Templates.md` (`ActiveNote`, `{{ @created }}`, `{% cursor %}`, `{% callout %}`), `docs/spec/Extended Explain Plan.md` (§7)
- **Target Modules:** `src/core/templates/`, `src/adapters/template-runner.ts`, `tests/obsidian/features/`, `docs/user/reference/`
- **Scope:**
  - Implement `{% cursor %}` and `{% cursor <Expr> %}` emitting `""` or rendered `<Expr>` text while recording body-relative UTF-16 anchor/head selection offsets on `TemplateTargetState` (tracked across concatenated `InsertBlocks`, shifted accurately by `+2` per non-empty line and `+1` per blank line plus header length when nested inside `{% callout %}`, and acting as a no-op in `ReactiveInsertBlocks` with a `Template Walkthrough` diagnostic).
  - Expose `{{ @active }}` (normalized metadata of `ActiveNote`, or `null`) and read-only `{{ @created }}` (virtual normalized note objects with final resolved `file.path` and `file.basename` for prior non-skipped `CreateBlocks` in the current pass).
  - Add live-Obsidian `.feature` tests for `{{ @active }}`, `{{ @created }}` cross-note linking across multi-note creation, CM6 `{% cursor %}` / `{% cursor <Expr> %}` selection placement in opened tabs (including inside `{% callout %}` blocks), `{% cursor %}` no-op + `Template Walkthrough` diagnostic behavior inside `ReactiveInsertBlocks`, and Stage 3 cross-feature composition; update `docs/user/reference/`.
- **Done Gate:** `npm test`, `npm run test:obsidian`, and `node scripts/sync-user-docs.mjs --check` pass.

---

## Stage 4: Interactive Input Engine & Trigger Orchestration (`@core/templates`, `src/ui`, `src/adapters`)

Introduces async user input behind clean port callbacks first (Chunks 4.1–4.2), then wires one-time triggers from simplest vault commit to trickiest Obsidian UI hook (Chunks 4.3 -> 4.5).

### `[ ]` Chunk 4.1 — Pass 1 Loop Validation, Modal Clock Pausing, & `@input` Deep-Path State

- **Depends on:** `3.3`
- **Authoritative Specs:** `docs/spec/One-time Templates.md` (`{{ @input }}`, `{% prompt %}`, `{% suggest %}`)
- **Target Modules:** `src/core/templates/template-engine.ts`, `src/core/templates/render-limits.ts`, `src/core/templates/template-target-state.ts`, `tests/unit/`
- **Scope:**
  - Extend `walkTemplateTreePass1` (`template-engine.ts`) to reject `{% prompt %}` and `{% suggest %}` inside direct and indirect (`{% render %}` / `{% layout %}`) loops, and add modal wait-time pausing/resuming to `ctx.renderLimit` (`render-limits.ts`) so user think-time never trips render timeouts.
  - Implement unshadowable `{{ @input }}` deep-path state on `TemplateTargetState`: `untouched -> touched` tracking (distinct from `null`, `""`, `false`, `0`, `[]`), scalar/object/array subtree overwrite clearing of invalidated ancestor/descendant touched markers, type-compatibility skipping + coercible pre-filling for `{% prompt %}` (`text` satisfies `multiline`), and candidate-membership skipping (`file.path` for notes, strict equality for scalars/temporals—requiring single-element membership when `multiple` is omitted/`false` and every element to be a candidate member when `multiple: true`) for `{% suggest %}`.
  - Keep `4.1` pure `@core/templates` headless unit + property gated; live modal and loop-rejection UX scenarios execute immediately in Chunk `4.2` once `PromptModal` and `SuggestModal` mount.
- **Done Gate:** `npm test` and `npm run test:properties` cover Pass 1 loop rejection (including across partials), clock pause accounting, and `@input` single- and multi-select touched/overwrite/skip transitions.

### `[ ]` Chunk 4.2 — `PromptModal`, `SuggestModal` (`multiple: true`), & `CollectTemplateInputs` Command

- **Depends on:** `4.1`
- **Authoritative Specs:** `docs/spec/One-time Templates.md` (`{% prompt %}`, `{% suggest %}`, `CollectTemplateInputs`)
- **Target Modules:** `src/ui/`, `src/core/templates/`, `src/main.ts`, `tests/obsidian/features/`
- **Scope:**
  - Build Obsidian `PromptModal` (`text`, `multiline`, `number`, `checkbox`, `date`, `datetime`, humanized labels from `<TargetPath>`, skipping already-compatible touched fields, `Escape` cancelling the entire `TemplateTrigger`) and `SuggestModal` (single-select `FuzzySuggestModal` when `multiple` is omitted/`false`, and multi-select fuzzy picker storing a frozen `T[]` array when `multiple: true`, displaying note basename/path while binding full note object(s), wrapping scalar candidates in single-element arrays, `Escape` cancelling with zero writes) using unified `<ArgList>` syntax (`{% prompt text: "Untitled" as title, multiline: "" as summary %}` and `{% suggest query.characters as cast, multiple: true %}`).
  - Wire the **`CollectTemplateInputs`** authoring command (`checkCallback` active whenever `ActiveNote` is in `TemplateDirectory` regardless of Source vs. Reading tab focus, `view.save()` buffer flush, full top-to-bottom in-memory pass under `InteractiveRenderBudget` with zero disk writes, ephemeral snapshot keyed by `ActiveNote.path` storing `@input` + simulated `@created`, prior-snapshot modal default seeding with fresh untouched state, reactive pane refresh preserving tab focus, and cleanup when all leaves for that Template close).
  - Add live BDD `.feature` scenarios driven via Chunk `0.4`'s Rung 1 CDP probe covering multi-field `PromptModal` and single-/multi-select `SuggestModal` submission, `@input` touched-field skipping, Pass 1 loop-rejection error surfacing, `Escape` cancellation with zero side effects, and `CollectTemplateInputs` reactive preview seeding.
- **Done Gate:** `npm test` and `npm run test:obsidian` pass across all Rung 1 CDP modal and `CollectTemplateInputs` `.feature` scenarios.

### `[ ]` Chunk 4.3 — `NewNoteFromTemplate` Multi-Block Commits & `TemplateMapping` Settings

- **Depends on:** `4.2`
- **Authoritative Specs:** `docs/spec/One-time Templates.md` (`TabMode`, `CreateBlock`, `InsertBlock`, `TemplateMapping`, `NewNoteFromTemplate`)
- **Target Modules:** `src/adapters/template-runner.ts`, `src/settings.ts`, `src/main.ts`, `tests/obsidian/features/`, `docs/user/reference/`
- **Scope:**
  - Upgrade `NewNoteFromTemplate` to execute `CreateBlocks` independently in document order and concatenate `InsertBlocks` with `\n\n` (sharing heading state, merging staged `{% frontmatter %}`, resolving `TabMode` precedence across blocks, and tracking `{% cursor %}` offsets) under `LongFormRenderBudget`.
  - Commit `prepend` / `append` edits atomically via `Vault.process()`, apply frontmatter via `FileManager.processFrontMatter()`, and place `{% cursor %}` selection(s) after frontmatter mutation completes.
  - Add `TemplateMapping` configuration in `src/settings.ts` (above the **Diagnostics** sub-page bar) plus the companion _Create new note from chosen template_ command that always opens `TemplatePicker` even in mapped folders; add live BDD `.feature` scenarios using Chunk `0.4`'s Rung 1 CDP/Settings probe to verify `TemplateMapping` Settings UI edits, mapped-folder auto-selection vs. _Create new note from chosen template_, and multi-block `CreateBlock` + concatenated `InsertBlock` commits; update `docs/user/reference/`.
- **Done Gate:** `npm test`, `npm run test:obsidian` (`CreateBlock` + `InsertBlock`, `TabMode`, live Settings UI `TemplateMapping` vs. explicit picker, `{% cursor %}`), and `node scripts/sync-user-docs.mjs --check` pass.

### `[ ]` Chunk 4.4 — `InsertTemplateAtSelections` (Single-Undo CM6 `changeByRange` & YAML Offset Shift)

- **Depends on:** `4.3`
- **Authoritative Specs:** `docs/spec/One-time Templates.md` (`Selection`, `Selections`, `@selections`, `@selection`, `@clipboard`, `InsertTemplateAtSelections`)
- **Target Modules:** `src/adapters/template-runner.ts`, `src/ui/template-picker-modal.ts`, `tests/obsidian/features/`, `docs/user/reference/`
- **Scope:**
  - Expose `{{ @selections }}`, per-iteration `{{ @selection }}`, and lazy `{{ @clipboard }}` (read from system clipboard only when referenced by `ActiveTemplate`).
  - Implement `TemplatePicker` eligibility filtering for `InsertTemplateAtSelections` (never applying `TemplateMapping`), the ascending-sorted per-`Selection` evaluation loop under `InteractiveRenderBudget` (inheriting surrounding heading depth at each `Selection`), single-Undo CodeMirror 6 `changeByRange` replacement, and `ActiveNote` `processFrontMatter` merge with post-YAML byte/UTF-16 length-delta selection adjustment so placed `{% cursor %}` selections remain exact; verify via Chunk `0.4`'s Rung 1 CDP multi-cursor and `Mod+Z` probe helpers; update `docs/user/reference/`.
- **Done Gate:** `npm test`, `npm run test:obsidian` (Rung 1 CDP multi-cursor `.feature` scenarios verifying per-selection replacement, frontmatter length-delta cursor accuracy, and single `Mod+Z` Undo), and `node scripts/sync-user-docs.mjs --check` pass.

### `[ ]` Chunk 4.5 — `NewNoteFromUnresolvedLink` Adapter (Live Preview, Reading, Mobile, Context Menu)

- **Depends on:** `4.4`
- **Authoritative Specs:** `docs/spec/One-time Templates.md` (`NewNoteFromUnresolvedLink`)
- **Target Modules:** `src/adapters/` (self-contained unresolved-link adapter), `src/main.ts`, `tests/obsidian/features/`, `docs/user/reference/`
- **Scope:**
  - Isolate unresolved wiki-link and Markdown-link activation interception across Live Preview, Reading View, Mobile tap, and the `editor-menu` / command trigger into a self-contained adapter module registered cleanly via `this.register*` helpers.
  - Evaluate eligible single-note `ActiveTemplates` (honoring `TemplateMapping` or `TemplatePicker`) under `InteractiveRenderBudget` to create the missing `.md` note so the activated link resolves cleanly; verify click/tap/context-menu flows via Chunk `0.4`'s Rung 1 CDP mouse/key probe; update `docs/user/reference/`.
- **Done Gate:** `npm test`, desktop + `obsidian dev:mobile` `npm run test:obsidian` `.feature` scenarios across Live Preview, Reading View, and context menu, and `node scripts/sync-user-docs.mjs --check` pass.

---

## Stage 5: Inline Property Live Preview UX, Linter, & Sidebar (`src/adapters/codemirror`, `src/ui`)

Chunks 5.1–5.3 are independent of Stages 2–4 once Chunk `1.4` is complete—building directly on Chunk `0.4`'s Rung 1 CDP/CM6-lint probe and Chunk `1.4`'s baseline inline-expression/lint BDD suite (with Chunk 5.4's reference-doc sync using Chunk 2.0); scheduled after Stage 4 on the linear critical path so core indexing and template features ship unblocked before CM6 atomic-caret polish.

### `[ ]` Chunk 5.1 — CM6 Typing Aids (`%%.`, `%%!`, `%%~` + `Tab`) & Linter Diagnostics

- **Depends on:** `1.4`
- **Authoritative Specs:** `docs/spec/Rendering, Editor, and Sidebar Specification.md` (§2.3, §2.4), `docs/spec/Conformance Test Suite & Key Invariants.md`
- **Target Modules:** `src/adapters/codemirror/`, `tests/obsidian/features/`
- **Scope:**
  - Implement CM6 `EditorView.inputHandler` typing aids in Source mode and Live Preview outside excluded ranges: `%%.` -> `%%.^%%`, `%%!` -> `%%!^%%`, and `%%~` -> `%%~^::%%%%%%` plus `Tab` jump from inside the `~` classifier into the content slot (`%%~k::%%^%%%%`).
  - Implement `@codemirror/lint` diagnostics (no gutter, suppressed on whichever attempt the caret currently touches): unclosed plain-line `%%` line-count `warning` (plus table/mismatched-block warnings), unclosed container-line `%%` `info`, failed sigiled property `info` diagnostics (`"no :: found"`, `text-after-header`, `no-closer` / `bad-closer`, `invalid-classifier`, `control-character`, `%%%` / `\%%` closer hazard), and `PositionMarker` `info` diagnostics (`invalid-position-marker` and `mid-line-position-marker`).
- **Done Gate:** `npm test` and `npm run test:obsidian` (live Rung 1 CDP typing-aid and `@codemirror/lint` `.feature` scenarios) pass.

### `[ ]` Chunk 5.2 — Live Preview Decorations (`~`, `.`, `bare`, `PositionMarkers`, & Plain-Comment Collapse Toggle)

- **Depends on:** `5.1`
- **Authoritative Specs:** `docs/spec/Rendering, Editor, and Sidebar Specification.md` (§1, §2.1, §2.2, §3)
- **Target Modules:** `src/adapters/codemirror/`, `src/settings.ts`, `styles.css`, `tests/obsidian/features/`
- **Scope:**
  - Implement CM6 `StateField` Live Preview decorations: `~` independent header/closer `Decoration.replace` + non-dimmed dotted-underline `Decoration.mark`; `.` interpunct widget (`·`) with `aria-label` + hover preview tooltip (`key`, `contexts`, `value`) for properties and distinct marker badge + hover tooltip (`◊prepend` / `◊append` + explanation) for `.` `PositionMarkers`; `bare` dotted-underline `Decoration.mark` (on content or `::` when empty); and same-transaction touch-to-reveal when a caret or selection touches hidden `~` or `.` ranges.
  - Add settings toggles (above the **Diagnostics** sub-page bar) for Live Preview inline property rendering (on by default), Diagnostics (on by default), and the opt-in single-line Plain-Comment Collapse toggle + command (off by default, never collapsing multi-line block comments, keeping plain `PositionMarkers` visually distinct).
- **Done Gate:** `npm test` and `npm run test:obsidian` (live Rung 1 CDP hover, touch-to-reveal, and Settings toggle `.feature` scenarios) pass.

### `[ ]` Chunk 5.3 — Collapsed `!` Atomic Caret Stops, Backspace Filter, & IME Freeze

- **Depends on:** `5.2`
- **Authoritative Specs:** `docs/spec/Rendering, Editor, and Sidebar Specification.md` (§2.1, §2.2)
- **Target Modules:** `src/adapters/codemirror/`, `tests/obsidian/features/`
- **Scope:**
  - Implement collapsed `!` (`single` properties and `!` `PositionMarkers`, preserving standalone line breaks) with `Decoration.replace`, `EditorView.atomicRanges`, and caret/deletion transaction filters: single caret stop across collapsed `!` (and adjacent collapsed `!` spans), single-character Left/Right arrow traversal, typing landing outside on the arrival side, bare-caret Backspace/Delete deleting the visible character beyond the hidden span, reveal-on-selection-overlap / programmatic jump / live creation at caret, and visibility freeze across active IME composition (`compositionstart` .. `compositionend`).
- **Done Gate:** `npm test` and `npm run test:obsidian` (live Rung 1 CDP arrow-key, Backspace/Delete, range-selection, and IME composition `.feature` scenarios) pass.

### `[ ]` Chunk 5.4 — Read-Only Inline Properties Sidebar View & Stage 5 Reference Docs

- **Depends on:** `5.3`, `2.0b`
- **Authoritative Specs:** `docs/spec/Rendering, Editor, and Sidebar Specification.md` (§3)
- **Target Modules:** `src/ui/`, `src/main.ts`, `styles.css`, `tests/obsidian/features/`, `docs/user/reference/`
- **Scope:**
  - Build the read-only Inline Properties Sidebar view listing the active Markdown view's live parsed inline data properties (`Line`, `Key`, `Contexts`, `Value` from raw parser values so unsaved edits update immediately without waiting on disk cache; omitting structural `PositionMarkers`), highlighting and scrolling along with the primary caret line in Source/Live Preview, and jumping the caret after the opener (or after `::` for `bare`) when a row is clicked.
  - Update `docs/user/reference/` and `docs/user/explanation/` for Live Preview modes, linter diagnostics, settings toggles, and the Sidebar view.
- **Done Gate:** `npm test`, `npm run test:obsidian` (live sidebar caret-sync and click-to-jump `.feature` scenarios), and `node scripts/sync-user-docs.mjs --check` pass.

---

## Stage 5.5: Hubbard Uncertainty Engine, Visualizations, & Cross-Codeblock Exports

Layers calibrated Hubbard `~...~` estimation, `N = 2,000` stratified Quasi-Monte Carlo distributions, monotone theme-only visualizations (`| plot`, `| drivers`), and cross-codeblock `{% export %}` / `{% import %}` / `@import` value sharing cleanly atop the settled Stage 3–4 one-time template and Stage 5 CM6/linter architecture—immediately before Stage 6 soak burn-in and Diátaxis visual captures.

### `[ ]` Chunk 5.5a — Hubbard Uncertainty Core, `48`-Byte `UncertainSpec`, Lifted Expressions, & 4VL Collapse

- **Depends on:** `4.5`, `5.4`
- **Authoritative Specs:** `docs/spec/Uncertainty.md` (§1–§4.4), `docs/spec/Filter Syntax.md` (§2, §3.4, §3.5), `docs/spec/Template Syntax.md` (§2, §3, §5, §6), `docs/spec/Inline Property, Scanner, and Index Specification.md` (§7, §8), `docs/spec/Conformance Test Suite & Key Invariants.md` (`P6`, `U01–U04`)
- **Target Modules:** `src/core/uncertain/`, `src/core/search/`, `src/core/templates/`, `src/adapters/codemirror/`, `docs/railroad/`, `tests/`, `tests/obsidian/features/`
- **Scope:**
  - Implement `@core/uncertain`: `pert90` 40-step bisection, Vose cancellation-free Beta `(v, w)` parameters, Lentz modified continued-fraction Incomplete Beta $I_x(v, w)$ + Newton–bisection inverse, `N = 2,000` stratified QMC midpoint quantiles ($p_k = (k + 0.5)/2000$), rename- and whitespace-invariant `xxhash64` + SplitMix64 Fisher–Yates permutations (`("local"|"inline", ownerName, exprOrdinal, hitCount)` with `"assign:" + targetVarPath` scoping and per-occurrence `("prop", docPath, lowerPropertyKey, occurrenceIndex)`, deferring `"export"` seed keys and `@import.*` expression paths to Chunk `5.5c`), precomputed unit quantile tables (`UNIT_UNIFORM_QUANTILES`, `UNIT_SYMMETRIC_PERT_QUANTILES`), and the two-stage conservative-or-abstain `Uncertain × Uncertain` `WHERE` pre-filter (`[effLow, effHigh]` interval check $\to$ one-sided Cantelli bound short-circuiting **only** when the bound alone clears $\tau$ $\to$ `8`-slot `128 KB` stack-disciplined `Float64Array(2000)` scratch arena).
  - Assess static `~...~` occurrences (`~p%~`, `~[min|]low, high[|max]~`, `~[min|]low, likely, high[|max]~`, `allowRelative: false`) into compact `48`-byte `UncertainSpec`s strictly on unassigned/`text`/compatible-Rung-1 YAML frontmatter and `single` (`.` / `!`) inline occurrences (contributing underlying scalar families to `FrontmatterTypeTracker` so crisp + uncertain stays `'number'`, keeping `pair` `~` and `bare` prose carriers untouched, and enforcing zero `@core/uncertain` imports in `src/core/scanner/body-scanner.ts`).
  - Add Query & Template `~...~` lexing/parsing (unescaping `\|` in GFM table `` `◊` `` spans; exact Pass-1 error spans on `` `◊ ~~10,20~` ``, unclosed `` `◊ ~10,20` ``, and bare 1-item non-percent `~42~`), unspaced postfix `<NumberLiteral>%` proportions (`a % b` modulo unchanged), `NumericIntervalDrop` (`1..10` with integer `[Symbol.iterator]()`), Pass-1 & Pass-2 `{% for %}` uncertain rejection, total-function `lhs..rhs` triangle conditioning & `A / B` zero-slot resampling, Uncertain Drops (`.mean`, `.p5`, `.p50`, `.p80`, `.p95`, `.min`, `.max`, `.start`, `.end`, `.duration`, `.true`/`.match`/`.false`/`.early`/`.late`/`.both`), `32 KB` streaming reducers (`sum`, `avg`, `group`, `cumulative`, `pivot`, deterministic `sort` on `.p50`/`.mean`/`.p95`/`.p5`), `| estimate` (`n < 3 -> null`), `| choose:`, symmetric `>= 50%` bare 4VL collapse + `40%–60%` borderline `rhizome-sample` notice, and `npm run docs:railroad` regeneration.
- **Done Gate:** `npm test` (including `P6` `body-scanner.ts` call-graph isolation, `U01–U04` conformance cases, `pert90` calibration accuracy, and conservative Cantelli bounds), `npm run test:properties`, `npm run docs:railroad`, `npm run typecheck`, `npm run lint`, `npm run build`, `npm run audit:bundle`, and `npm run test:obsidian` pass.

### `[ ]` Chunk 5.5b — Uncertainty Visualizations (`| plot`, `| drivers`, Sparklines), `RhizomeIfTag`, & Hydration

- **Depends on:** `5.5a`
- **Authoritative Specs:** `docs/spec/Uncertainty.md` (§4.5, §5, §6), `docs/spec/One-time Templates.md`, `docs/spec/Extended Explain Plan.md` (§5–§8)
- **Target Modules:** `src/core/uncertain/`, `src/core/templates/`, `src/adapters/`, `styles.css`, `tests/`, `tests/obsidian/features/`, `docs/user/reference/`, `docs/user/explanation/`
- **Scope:**
  - Implement monotone theme-only inline rendering (`--text-success`, `--text-warning`, `--color-green-rgb`, `--color-orange-rgb`, zero emojis, zero `#hex`): `.rhizome-dist` (`[p5 .. p95]` + `70×14px` boundary-safe KDE sparkline with `>= 1%` wall lollipop spikes and `[P1, P99]` heavy-tail axis guard) and `.rhizome-cmp` (`<P>%` + monotone check/`×` `<svg stroke="currentColor">` + `50×12px` 4-bucket micro-bar), plus `0`-word stripping in `| words` and idempotent `| dist` / `| cmp` `44`-char Base64 sketch hydration in one-time templates and `| content`.
  - Implement `| plot` (reactive block SVG density curve + `P5`/`P50`/`P95` guides + child `MarkdownRenderChild` hover CDF crosshair vs. one-time 3-line frozen ` ```rhizome ` snapshot codeblock) and `| drivers` (single-pass Spearman `rho^2` share + conditional `when low`/`when high` & `when false`/`when true` swing, loop `hitCount` AST-site grouping as `"<name> (N independent items)"`, `Drivers for <subject>` header, clickable `[[Note Path|displayName]]` WikiLinks on every driver, input-polarity bar coloring on a low-to-high outcome axis, composable `DriverRow[]`, reactive Tornado / Decision-Flip card, and one-time GFM Markdown table).
  - Implement scenario-muxed `RhizomeIfTag` (`2,000`-bit mask partitioning, `0%`/`100%` short-circuiting, copy-on-write variable overlays muxed with flat union provenance, foldable `> [!uncertain|true]+` / `> [!uncertain|false]-` callouts with `--callout-icon: lucide-scale` and `{% cursor %}` UTF-16 offset shifting, and mid-line/table split pills), `rhizome-sample` collapsed sampling-skew `[!warning]-` callout & concept cards (`uncertain-ranges`, `uncertain-thresholds`, `uncertain-estimate`, `uncertain-drivers`), and incremental `docs/user/reference/` + `docs/user/explanation/How uncertain ranges and forecasts behave.md`.
- **Done Gate:** `npm test`, `npm run test:properties`, `npm run typecheck`, `npm run lint`, `npm run build`, `npm run test:obsidian` (live light/dark theme SVG rendering, hover CDF crosshair, `[!uncertain]` callout fold & `{% cursor %}` offset parity, one-time hydration, and `rhizome-sample` sampling-skew warning `.feature` suites), and `node scripts/sync-user-docs.mjs --check` pass.

### `[ ]` Chunk 5.5c — Cross-Codeblock `{% export %}` / `{% import %}` / `@import`, `ExportGraph`, & Stage 5.5 Docs

- **Depends on:** `5.5b`
- **Authoritative Specs:** `docs/spec/Exports and Imports.md` (§1–§5), `docs/spec/Uncertainty.md` (§3.3, §5.4), `docs/spec/Extended Explain Plan.md` (§7, §8), `docs/spec/User Documentation Pipeline Specification.md` (§1.1, §1.2, §4.2)
- **Target Modules:** `src/adapters/body-scan-idb.ts`, `src/adapters/body-scan-cache.ts`, `src/core/templates/`, `src/adapters/`, `src/adapters/codemirror/`, `src/main.ts`, `tests/`, `tests/obsidian/features/`, `docs/user/`, `README.md`
- **Scope:**
  - Implement top-level `{% export <Expr> [as <ExportPath>], ... %}` (Pass-1 pure-producer & top-level guards), `{% import <ExportPath> [as <VarPath>], ... %}` (leaf & frozen namespace subtree bindings), and read-only `@import.<ExportPath>` across codeblocks and inline `` `◊ ...` `` spans (keeping `TargetPath` in `rhizome-arg-parser.ts` unchanged while using `<VarPath>` and `<ExportPath>` in prose/docs).
  - Bump `SCANNER_SCHEMA_VERSION` (`4` $\to$ `5`) in `src/adapters/body-scan-idb.ts` and build bidirectional `ExportGraph` (`TemplateDirectory` / `excludedFolders` / `◊Rhizome` `"001"` exclusion, $O(1)$ `rename(oldPath, newPath)` re-keying, symmetric exact-leaf & scalar/namespace prefix clash detection with live CM6 buffer self-exclusion and clickable `[[Note]] (line N)` links, SCC cycle detection across direct and parent-prefix imports, and runtime `'INVALID'` conflict sentinel).
  - Implement demand-driven headless `ExportValueCache` (`SilentEmitter`, bit-for-bit parity with visual rendering via path-independent export seeds, `2,000`-scenario diamond correlation preservation, cross-note `[[Note Path|exportPath]]` `| drivers` WikiLinks, and transitive invalidation fan-out to `ActiveQueryRoster` and `InlineHostResolver`), `rhizome-sample` walkthrough + `cross-codeblock-exports` concept card, and Stage 5.5 `docs/user/reference/`, `docs/user/explanation/`, and `README.md` updates (universal top-half positioning + mandatory disclosure that `export`/`import` never modify vault files while `ExportGraph` uses local IndexedDB and `import` evaluates upstream notes read-only in memory).
- **Done Gate:** `npm test`, `npm run test:properties` (`fast-check` `ExportGraph` rename/clash/cycle/rebuild equivalence), `npm run typecheck`, `npm run lint`, `npm run build`, `npm run audit:bundle`, `npm run test:obsidian` (live cross-note `export`/`import`, CM6 live-buffer clash/cycle linting, rename stability, diamond correlation, and `| drivers` cross-note WikiLink navigation `.feature` suites), and `node scripts/sync-user-docs.mjs --check` pass.

---

## Stage 6: Stateful Soak Engine & Final Diátaxis Visual Pass

Validates all shipped Stages 0–5.5 subsystems together under long-horizon adversarial load and completes UI-coupled tutorials, how-to guides, screenshots, and screencasts once UI chrome is final.

### `[ ]` Chunk 6.1 — Weighted Soak State Machine, Quarantine-and-Branch, & 5 Oracles

- **Depends on:** `4.5`, `5.4`, `5.5c`
- **Authoritative Specs:** `docs/spec/Live Obsidian Testing and Soak Specification.md` (§5, §6)
- **Target Modules:** `tests/obsidian/soak/`, `tests/obsidian/features/`, `scripts/`, `package.json`, `.gitignore`
- **Scope:**
  - Implement `npm run test:soak -- --duration <span|ms> [--seed <int>]` driving the weighted Markov user simulation (~95% authoring, navigation, inline properties including `~...~` uncertain specs, cross-note `{% export %}` / `{% import %}` / `@import` edits, modal template flows, renames/frontmatter including producer-note renames; ~5% template edits, deliberate transient clash/cycle injection & recovery, and un-settled `REACTIVE_QUERY_DEBOUNCE_MS` race bursts) inside `Test/branch-k/`, reusing Chunk `0.4`'s window-scoped Rung 1 CDP input probe and Chunks `1.3`/`1.4`'s DOM, Reading-mode **P2**, and leak-oracle helpers.
  - Implement **Quarantine-and-Branch** (`.gitignore` verification, `.soak-findings/<timestamp>-branch-k/` artifact capture with seed, JSON step log, last-`N`-steps Gherkin `.feature` draft, `dev:screenshot`, `dev:errors`, `‼️...‼️`-redacted diagnostic log tail, automatic `"Test/branch-k"` addition to `excludedFolders`, modal/leaf sweep, continuation on `Test/branch-(k+1)/`, and a **20 GB free-disk hard stop** protecting host system sanity) plus the **Five Oracles** (runtime health, Reading-mode **P2** zero-leak, periodic `documentCache.digest()` + `exportGraph.digest()` differential `rebuildIndex()` check, `activeQueryRoster.size` + `exportGraph` consumer subscription leak check, and `.modal-container` hygiene).
  - Execute burn-in soak runs, promote any discovered regressions into `tests/obsidian/features/`, and fix underlying root causes.
- **Done Gate:** Unattended soak burn-in completes across multiple branches with zero unfixed oracle failures, `npm run test:obsidian` passes, and post-run vault state is cleanly restored.

### `[ ]` Chunk 6.2 — Diátaxis Tutorials, How-To Guides, Clipped Screenshots, & Gifox Captures

- **Depends on:** `6.1`
- **Authoritative Specs:** `docs/spec/User Documentation Pipeline Specification.md` (§1–§5), `docs/spec/Uncertainty.md` (§6), `.kilo/skill/user-documentation/SKILL.md`
- **Target Modules:** `docs/user/tutorials/`, `docs/user/how-to/`, `docs/user/assets/`, `README.md`, `scripts/sync-user-docs.mjs`
- **Scope:**
  - Author the progressive `docs/user/tutorials/` series (`Tutorials 1–5`) and `docs/user/how-to/` guides (native task recipes—including forecasting deadlines with uncertain ranges by teaching the 4-step positive `| estimate` routine _before_ the 3 troubleshooting gotchas via the writing-pace-to-deadline walkthrough, Hubbard 90% calibration, the Domino Check, the 5 `| drivers` patterns, and sharing assumptions across notes with `{% export %}` / `@import`—plus the _Coming from other plugins_ Dataview, Templater, and QuickAdd migration guides) against `Documentation/Examples/`.
  - Finalize `%% ◊doc-screenshot: <asset-name> %%` capture automation, capture deterministic element-clipped PNGs (including the side-by-side two-pane `README.md` hero screenshot plus light/dark sparklines, `| plot` density curves, and `| drivers` Tornado / Decision-Flip cards) via `obsidian dev:screenshot` after `devFlushAndSettle()`, record interactive editor/modal Gifox `.gif` screencasts, replace the `https://publish.obsidian.md/rhizome` placeholder URL in `README.md` once the Publish site is live, sync `Documentation/` via `scripts/sync-user-docs.mjs`, and verify Obsidian Publish & `community.obsidian.md` Catalogue submission readiness (`Documentation/`-only boundary, `excludedFolders: ["Test"]`, universal `README.md` top half + `export`/`import` local-IDB/in-memory disclosure, intact `<!-- release-summary:start -->` / `<!-- release-summary:end -->` slot, zero broken links or leaked internal syntax).
- **Done Gate:** `node scripts/sync-user-docs.mjs --check`, `npm run preversion`, and `npm run test:obsidian` all pass cleanly.

---

## Post-Core Track: Visualization (`| visualize`)

Because `manifest.json` targets `minAppVersion: "1.15.1"` plugin-wide, `docs/spec/Visualize.md` requires zero version-dependent runtime checks—Obsidian's built-in Pele Mermaid 12.1 renderer, live `--mermaid-*` CSS variable theming, responsive pan/zoom, and native `internal-link` diagram class resolution are guaranteed across every supported desktop and mobile installation. Scheduled after Stage 6 (`6.2`) so core indexing, one-time templates, CM6 inline properties, Stage 5.5 uncertainty/exports, and soak verification land first (`@core` Pass 2 work requires `2.4` and `5.5a`; end-to-end one-time trigger BDD coverage requires `4.5`).

### `[ ]` Chunk P.1 — Visualization Filter (`| visualize`) & `VizLockStore`

- **Depends on:** `6.2`
- **Authoritative Specs:** `docs/spec/Visualize.md`
- **Target Modules:** `src/core/templates/`, `src/adapters/`, `src/settings.ts`, `tests/obsidian/features/`, `docs/user/`
- **Scope:**
  - Implement synchronous Pass 2 `| visualize` (`graph`, `sankey`, `gantt`, `timeline`, `mindmap`, `bars`, `line`, `quadrant`, `pie`), deterministic `types.json`-backed `VizFlavor` scoring (including `GroupByBucket` rollup weights attached via `| group: ..., sum: .words` or `| content: "..." as prose` + `(prose | words | size)`, and unwrapping Stage 5.5 `UncertainNumber` / `UncertainDuration` weights via `.mean` plus `[.p5, .p95]` bounds in `gantt`), Pele source/edge limit guards (`<= 50,000` chars, `<= 2,500` / `5,000` edges), isolated `VizSlot` child `MarkdownRenderChild` containers, and `VizLockStore` (`data.json` bounded LRU flavor locks).
  - Add unit tests, `fast-check` differential property tests against `pele.parse()` / `pele.render()` (`pele` in `devDependencies` only, `0` runtime bytes in `main.js`), live-Obsidian `1.15.1+` BDD `.feature` scenarios covering rendered Mermaid SVGs inside `VizSlot`, native `internal-link` navigation, `VizLockStore` flavor persistence, and Pele size/edge guard callouts, plus `docs/user/reference/` and `how-to/` visualization guides.
- **Done Gate:** `npm test`, `pele`-backed `npm run test:properties`, `npm run test:obsidian` (`1.15.1+` visualization `.feature` suites), and `node scripts/sync-user-docs.mjs --check` pass with zero hardcoded hex color overrides or `PeleError`s in emitted Mermaid blocks.
