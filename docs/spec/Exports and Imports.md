# Rhizome Cross-Codeblock Exports & Imports (`{% export %}`, `{% import %}`, `@import`): Specification

## Terminology

Obsidian terms such as note, frontmatter, callout, and vault are assumed to be understood. Syntax elements used in Rhizome are written as `inline code`. Defined domain terms are written in plain text using CamelCase. Throughout this specification, **codeblock** (`CodeblockId`, `codeblockIndex`, cross-codeblock exports) refers strictly to a fenced `rhizome` or `rhizome-sample` executable unit—never to an Obsidian Markdown block or `^block-id` anchor.

- **ExportPath** (`<ExportPath>` in specification and user-reference prose; parsed via the existing `TargetPath` rule in `src/core/templates/rhizome-arg-parser.ts` without renaming internal parser identifiers) is a static dotted/quoted-bracket namespace path (`project.finish`, `team.velocity`, `metrics["q1 pace"]`) under which a pure producer codeblock publishes a value across the vault. Runtime computed bracket keys (`as metrics[i]`) are rejected in `{% export %}` and `{% import %}` in Pass 1 so `ExportGraph` remains statically indexable; authors assemble dynamic dictionaries locally (`{% assign ... as dice[index] %}`) and publish the static container (`{% export dice as catalog.dice %}`), which consumers read via `@import.catalog.dice[12]` or `{% import catalog.dice %}`.
- **VarPath** (`<VarPath>` in specification and user-reference prose; also parsed via `TargetPath` in `src/core/templates/rhizome-arg-parser.ts`) is the local template variable path bound by `{% import %}` (static segments) or `{% assign %}` / `{% mock %}` (static root + optional dynamic `[<FilteredExpr>]` segments) inside a consuming codeblock.
- **ProducerCodeblock** is a top-level `rhizome` or `rhizome-sample` codeblock outside `TemplateDirectory` and `excludedFolders` (and on a note without `RhizomeDoNotIndex: true`) containing one or more top-level `{% export %}` tags.
- **ExportGraph** is the bidirectional in-memory dependency and ownership index hydrated from `BodyScanCache` (`body-scan-idb.ts`) tracking forward `<ExportPath>` ownership, collisions, reverse consumer subscriptions, and strongly connected dependency cycles.
- **ExportValueCache** is the demand-driven headless Pass-2 evaluation cache storing frozen exported values (including `UNCERTAIN_SCENARIO_COUNT`-scenario `Uncertain` distributions—`2,520` scenarios per [`Uncertainty.md`](./Uncertainty.md) §1—and `[[Note Path|exportPath]]` driver provenance) keyed by ProducerCodeblock identity.

---

## 1. Syntax, Namespace Resolution, & Purity Rules

### 1.1 Publishing Values (`{% export %}`)

```liquid
{% export <Expr> [as <ExportPath>], ... %}
```

1. **Unified `<ArgList>` grammar & parenthesization:** Accepts `1+` positional `<Expr> [as <ExportPath>]` arguments and `0` named options (`asc`/`desc` direction modifiers are rejected in Pass 1). Matches standard `<ArgList>` `readValue()` parenthesization (`docs/spec/Template Syntax.md` §2, rather than unparenthesized `readFilteredValue()`): multi-stage `|` filter pipelines and binary/unary operator expressions wrap in `(...)` (`{% export (query.scenes | sum: .words) as manuscript.words %}`).
2. **Universal `as` Omission Rule:** When `as <ExportPath>` is omitted on a simple identifier or property path (`{% export finishDate %}`, `{% export .velocity %}`), `<ExportPath>` defaults to the path's leaf segment (`finishDate`, `velocity`). Literals, binary expressions, and parenthesized filter pipelines (`{% export (query.chapters | sum: .estimate) as manuscript.remaining %}`) require an explicit `as <ExportPath>`. Reserved root names (`this`, `query`, and `@*`-prefixed segments) and prototype-pollution segment keys (`__proto__`, `constructor`, `prototype` at any segment depth) are rejected in Pass 1 (`TEMPLATE_SYNTAX_ERROR`); the `rhizome.*` root namespace is reserved for Rhizome subsystem configuration and validated statically per §1.3.
3. **Strict top-level & pure-producer guards (Pass-1 `TEMPLATE_SYNTAX_ERROR`):**
   - **Top-level codeblock placement only:** `{% export %}` is permitted only at the root template depth of a fenced `rhizome` or `rhizome-sample` codeblock (including top-level lines of a root `{% rhizome %}` script block). Placing `{% export %}` inside `{% if %}`, `{% elsif %}`, `{% else %}`, `{% for %}`, `{% capture %}`, `{% block %}`, `{% callout %}`, `{% heading %}`, or inside a `{% layout %}` or `{% render %}` file fails Pass 1 (`'`{% export %}` must appear at the top level of a codeblock so vault exports remain statically discoverable.'`).
   - **Mutual exclusion with one-time & interactive tags:** Combining `{% export %}` in the same codeblock (including its transitive `{% layout %}` / `{% render %}` tree) with `{% target %}`, `{% frontmatter %}`, `{% prompt %}`, `{% suggest %}`, or `{% cursor %}` fails Pass 1 (`'Exporting codeblocks must be pure and non-interactive; move one-time template tags (`{% target %}`, `{% frontmatter %}`, `{% prompt %}`, `{% suggest %}`) into a separate codeblock.'`). (`{% mock %}` is already restricted in Pass 1 to `partialsFolder` and `layoutsFolder`, which are excluded from `ExportGraph` and disallow `{% export %}`.)
   - **No inline exports:** Inline `` `◊ ...` `` expressions are strictly read-only and never declare exports (`@export` fails Pass 1).
4. **Zero emitted text:** `{% export %}` evaluates each `<Expr>` at its declaration step in Pass 2, writes the frozen result to the codeblock's export map, and emits `""` (`0` characters) to the Markdown output stream.

### 1.2 Consuming Values (`{% import %}` & Read-Only `@import`)

Rhizome provides two complementary read-only consumption forms backed by the same `ExportGraph` and `ExportValueCache`:

1. **Scoped codeblock binding (`{% import %}`):**
   ```liquid
   {% import <ExportPath> [as <VarPath>], ... %}
   ```
   - Accepts `1+` positional `<ExportPath> [as <VarPath>]` arguments and `0` named options (`Literals`, operators, and pipelines in the `<ExportPath>` slot fail Pass 1).
   - When `as <VarPath>` is omitted, binds the leaf segment of `<ExportPath>` in the current scope (`{% import project.finish %}` binds `finish`; `{% import project %}` binds `project`). `<VarPath>` cannot be `this`, `query`, or start with `@`, and Pass 1 rejects `__proto__`, `constructor`, and `prototype` segments anywhere in `<ExportPath>`, `<VarPath>`, or `@import.<ExportPath>` (`TEMPLATE_SYNTAX_ERROR` / `SYNTAX_ERROR`).
   - **Leaf vs. namespace subtree resolution:**
     - If `<ExportPath>` matches an exported leaf (`project.finish`), binds that exported value (scalar, array, plain record, `TemporalDrop`, `DurationDrop`, or `Uncertain*` Drop).
     - If `<ExportPath>` matches a strict namespace prefix owning one or more descendant leaves (`project.finish`, `project.pace`, `project.budget.total`), synthesizes a deeply frozen `null`-prototype nested record (`Object.freeze(Object.create(null))` at every object level, e.g., `{ finish, pace, budget: { total } }`) aggregating all healthy leaves beneath `<ExportPath>`.
     - If `<ExportPath>` has zero owners in the vault, binds `null` (`VACUOUS` in 4VL predicates) and records a non-blocking `Template Walkthrough -> Things to Check` notice in `rhizome-sample` naming the unresolved `<ExportPath>`.
2. **Direct expression namespace (`@import.<ExportPath>`):**
   ```liquid
   {{ @import.project.finish }}
   ```
   `` `◊ @import.project.finish <= 2027-03-15` ``
   - Available as a read-only `@`-prefixed root namespace across fenced `rhizome` / `rhizome-sample` codeblocks (including `{% query %}` Tier-1/Tier-2 constant-style folding when referenced in query comparisons, `{% layout %}`, and `{% render %}` partials) **and** standalone inline `` `◊ ...` `` expressions.
   - Supports arbitrary depth access (`@import.project.finish`, `@import.metrics["q1 pace"]`) and namespace prefix inspection (`@import.project | json`), returning `null` (`VACUOUS` in 4VL predicates) when absent and `'INVALID'` (`null` in value output) when blocked by an ownership clash or dependency cycle (§3).

### 1.3 Reserved `rhizome.*` System Export Namespace (`B.2 ▷ B.1` Implicit Consumption)

1. **Reserved system root (`rhizome.*`):**
   - The `rhizome.*` root namespace (`rhizome.calendar.*`, `rhizome.tasks.*`, `rhizome.typography.*`, `rhizome.docx.*`, and future `rhizome.<domain>.*` subtrees) is reserved exclusively for Rhizome subsystem configuration so user domain exports (`calendar.*`, `tasks.*`, `typography.*`, `docx.*`, `project.*`, `metrics.*`) remain permanently collision-free.
2. **Static Pass-1 & CM6 `@codemirror/lint` schema validation:**
   - Pass 1 and `@codemirror/lint` statically validate any `{% export ... as rhizome.<rest> %}`, `{% import rhizome.<rest> %}`, or `@import.rhizome.<rest>` path against Rhizome's system schema:
     - Exporting a scalar directly to `as rhizome`, `as rhizome.calendar`, `as rhizome.tasks`, `as rhizome.typography`, or `as rhizome.docx`, referencing an unknown `rhizome.<domain>` root, or mistyping a reserved configuration key (`rhizome.calender.workdays`, `rhizome.calendar.hemispere`, `rhizome.typography.elipsis`, `rhizome.docx.papersize`, `rhizome.docx.endmark`) fails Pass 1 (`TEMPLATE_SYNTAX_ERROR` / `SYNTAX_ERROR`) with a 1-click `Diagnostic.actions` fix-it on single-edit-distance typos (`docs/spec/Editor Ergonomics and Autocomplete.md` §4.2).
     - Beneath `rhizome.calendar`, reserved configuration leaves (`workdays`, `hemisphere`, `seasons`, `observedHolidays`) and non-working `holidays.<name>` coexist with open-ended user date/interval anchor categories `rhizome.calendar.<category>.<name>` (`birthdays`, `anniversaries`, `memorials`, `workshops`, `conferences`, `sprints`, etc.; see `docs/spec/Task Management.md` §4.4).
     - Beneath `rhizome.typography`, the closed `6`-key house-style schema (`quotes`, `ellipsis`, `dashes`, `nbsp`, `hairspace`, `markdown`) configures CMoS and worldbuilding defaults for `| typography` (see [`Formatting and Typography.md`](./Formatting%20and%20Typography.md) §4.1).
     - Beneath `rhizome.docx` (Post-Core Track `D`), the closed `2`-key stationery schema (`paperSize`: `"letter"` | `"a4"` | `"legal"` | `"a5"`, default `"letter"`; `endMark`: `string | false | null`, default `"END"`) configures `.docx` page geometry and trailing manuscript end marks (see [`Docx Export.md`](./Docx%20Export.md) §2.1).
3. **Declaration-vs.-evaluation contract & sole implicit-import exception:**
   - Across all user exports, `{% export %}` is purely an upfront vault-wide name declaration indexed in local IndexedDB (`ExportGraph`), and evaluation occurs only when a consumer explicitly writes `{% import %}` or `@import.*`.
   - **Sole documented exception:** Reserved `rhizome.*` exports (`rhizome.calendar.*`, `rhizome.tasks.*`, `rhizome.typography.*`, `rhizome.docx.*`) are implicitly read on demand by Rhizome's corresponding subsystem routines via `ExportGraph` and `ExportValueCache` (`B.2`), recording `'rhizome.<domain>'` in `ExportGraph` reverse subscriptions so editing `Calendar.md` or `Style Sheet.md` reactively refreshes dependent views. Local codeblock variables or `{% import ... as calendar %}` / `{% import ... as typography %}` / `{% import ... as docx %}` bindings (`B.3`) have **zero** implicit effect on Rhizome subsystem routines.
4. **Per-key `B.1` fallback ("Judge, don't sentence"):**
   - Each reserved `rhizome.*` configuration key is validated independently at read time; if an individual key has an invalid value type or evaluates to the `'INVALID'` clash/cycle sentinel, Rhizome logs a diagnostic warning via `LoggerPort` and falls back to the hardcoded built-in default (`B.1`) for that key alone while keeping sibling valid keys active.

---

## 2. Scanner Extraction, IndexedDB Persistence, & Rename Lifecycle

### 2.1 `BodyScanCache` Extraction & Index Exclusion Boundaries

1. **Fenced codeblock & inline span extraction:**
   - During `BodyScanCache` note scanning (reusing the Unified Scanner's `FencedCode` and `InlineCode` ranges without altering `src/core/scanner/body-scanner.ts` inline-property rules), Rhizome inspects top-level `rhizome` and `rhizome-sample` fenced codeblocks (`codeblockIndex = 0, 1, ...`) plus standalone `` `◊ ...` `` `InlineCode` spans:
     - From each `rhizome` / `rhizome-sample` codeblock: extracts static `<ExportPath>` declarations (`{ exportPath, line, col }`), static `<ExportPath>` imports from `{% import %}` and `@import.<ExportPath>` (`{ importPath, line, col }`), optional fence `fromPath`, and boolean flags `usesThis` / `usesThisFile` / `usesFileNnOrder` / `usesProse` / `usesMentions` + static `{% query %}` summaries.
     - From standalone `` `◊ ...` `` spans: extracts static `@import.<ExportPath>` references so `InlineHostResolver` subscribes the host note to upstream export changes.
2. **Index-exclusion parity (`TemplateDirectory`, `excludedFolders`, & `RhizomeDoNotIndex`):**
   - Notes inside `TemplateDirectory` (`templatesFolder`, `partialsFolder`, `layoutsFolder`), notes matching `RhizomeSettings.excludedFolders`, and notes carrying frontmatter `RhizomeDoNotIndex: true` are **excluded** from `ExportGraph` producer registration (preventing starter templates, quarantined soak branches, and documentation examples from polluting live vault exports or triggering false clash errors).
   - When authoring or previewing a note inside `templatesFolder` (or `rhizome-sample`), `{% import %}` and `@import.*` remain fully readable against the live vault `ExportGraph`.

### 2.2 `SCANNER_SCHEMA_VERSION` IndexedDB Persistence (`body-scan-idb.ts`)

- Increments `SCANNER_SCHEMA_VERSION` (`4` $\to$ `5` in `Chunk 5.0`, `5` $\to$ `6` in `Chunk 5.5c`, `6` $\to$ `7` in `Chunk 5.5d1` when parenthesized `<ArgList>` export scanning lands, `7` $\to$ `8` in `Chunk 5.5e` when `CodeblockExportSummary.usesFileNnOrder` lands, and `8` $\to$ `9` in `Chunk 5.5f` when `PersistedProseRecord` adds `sentenceWords` / `paragraphSentenceCounts` and `CodeblockExportSummary` adds `usesProse` / `usesMentions`; see [`Tree Order.md`](./Tree%20Order.md) §4.3 and [`Prose Hierarchy and Mentions.md`](./Prose%20Hierarchy%20and%20Mentions.md) §4.1) in `src/adapters/body-scan-idb.ts`, persisting the compact per-note `CodeblockExportSummary[]` and `inlineImportPaths: readonly string[]` payload in IndexedDB alongside existing body-scan records.
- On cold plugin startup, `ExportGraph` hydrates in memory directly from IndexedDB records in a single linear pass with zero extra `Vault.cachedRead()` disk reads.

### 2.3 $O(1)$ File Rename & Folder Move Lifecycle

When `vault.on('rename', (file, oldPath))` fires for a Markdown note:

1. **`ExportGraph.rename(oldPath, newPath)` ($O(1)$ re-keying):**
   - Updates `notePath` keys in the forward producer ownership map and reverse consumer map in $O(k)$ over that single note's declared/imported paths (`O(1)` with respect to vault size).
   - Updates `[[Note Path|displayName]]` provenance metadata in `ExportValueCache` without invalidating or re-running the renamed producer's cached values **unless** `producer.usesThisFile === true` or `producer.usesFileNnOrder === true` (e.g., the producer exported `this.file.path`, `this.file.basename`, or `file.nnOrder`—see [`Tree Order.md`](./Tree%20Order.md) §4.3), because producer QMC shuffles use the path-independent `("export", canonicalSortedExportPaths, ownerName, exprOrdinal, hitCount)` seed tuple (`docs/spec/Uncertainty.md` §3.3).
   - If the rename crosses into or out of `TemplateDirectory` or `excludedFolders`, evicts or indexes the note accordingly and fans out invalidation to affected consumers.
2. **Deletion & rebuild parity:**
   - `metadataCache.on('deleted')` evicts the note's producers and consumer subscriptions from `ExportGraph` and `ExportValueCache`, fanning out invalidations to any consumers that imported its paths.
   - `plugin.rebuildIndex()` reconstructs `ExportGraph` cleanly from scratch (`exportGraph.digest()` matches incremental state byte-for-byte; see `docs/spec/Live Obsidian Testing and Soak Specification.md` §5.3 Oracle 3).

---

## 3. Bidirectional `ExportGraph`, Clash Linting, & Cycle Detection

### 3.1 Zero-Overwrite Ownership & Live CM6 Buffer Clash Linting

1. **Two collision classes (symmetric, order-independent):**
   - **Exact leaf clash:** Two or more producer sites declare the exact same canonical `<ExportPath>` (e.g., `Note A.md` and `Note B.md` both export `project.finish`, two codeblocks in `Note A.md` both export `project.finish`, or a single `{% export %}` lists duplicate `as project.finish` targets).
   - **Scalar/namespace prefix clash:** One producer site exports `<P>` (`{% export 42 as project %}`) while another producer site exports `<P>.<rest>` (`{% export @today as project.finish %}`), colliding a leaf value with an object namespace.
2. **Live CodeMirror 6 buffer self-exclusion & index-ignored note clash suppression:**
   - While editing `activeNotePath` in Source mode or Live Preview before `BodyScanCache` flushes to disk/IndexedDB, `@codemirror/lint` calls `exportGraph.validateNoteDeclarations(activeNotePath, liveBufferDeclarations)`, which masks `activeNotePath`'s persisted index entries and checks `liveBufferDeclarations` against (a) itself (intra-note duplicate/prefix clashes) and (b) all other notes in `ExportGraph`. Typing inside the legitimate owner note **never** triggers a false clash against its own saved state.
   - **Index-ignored note suppression:** When `activeNotePath` is an index-excluded note (`TemplateDirectory`—`templatesFolder`, `partialsFolder`, `layoutsFolder`—`RhizomeSettings.excludedFolders`, or a note carrying frontmatter `RhizomeDoNotIndex: true`), `@codemirror/lint` runs intra-note duplicate/prefix validation, Pass-1 purity checks, and §1.3 `rhizome.*` schema typo lints on `liveBufferDeclarations`, while **suppressing cross-note `ExportGraph` clash errors** against active vault notes so dormant starter templates (such as a `Calendar.md` setup template in `templatesFolder`) and documentation examples never trigger false clash diagnostics.
3. **Clickable peer links & runtime `'INVALID'` conflict sentinel:**
   - Every clash diagnostic in `@codemirror/lint` hover tooltips and in `rhizome-sample` (`Template Walkthrough -> Things to Check` on both the producer and any consumer) formats conflicting definitions as clickable internal links with 1-based line numbers:
     `Export 'project.finish' clashes with [[Roadmap/Q1 Plan]] (line 14). Rename one export path so each export has a single owner.`
   - At runtime ("judge, don't sentence"), an unresolved clashing `<ExportPath>` **never** picks an arbitrary winner by scan order; reading it via `{% import %}` or `@import.<ExportPath>` yields the conflict sentinel (`4VL INVALID` in queries and predicates; `null` in scalar/template output accompanied by a Pass-2 warning `TemplateDiagnostic`). In a namespace subtree import (`{% import project %}`), healthy sibling keys (`project.pace`) remain intact while clashing keys (`project.finish`) bind the conflict sentinel.

### 3.2 Cycle Detection (Direct, Mutual, & Namespace-Prefix Cycles)

1. **Dependency resolution across prefixes:**
   - A consumer site importing `<ImportPath>` depends on every producer codeblock whose `<ExportPath>` equals `<ImportPath>`, starts with `<ImportPath>.` (subtree import), or is a strict prefix of `<ImportPath>` (prefix clash).
2. **Strongly connected cycle detection:**
   - `ExportGraph` detects every cycle length $\ge 1$:
     - **Self-cycle (length `1`):** A codeblock exports `project.finish` and reads `@import.project.finish` or `{% import project %}` (parent-prefix self-cycle).
     - **Multi-codeblock cycle (length `>= 2`):** Same-note cross-codeblock or cross-note cycles (`Note A` exports `a.cost` importing `b.rate` $\to$ `Note B` exports `b.rate` importing `a` or `a.cost`).
   - Cyclic edges never recurse infinitely: `ExportValueCache` tracks an active evaluation stack (`evaluatingCodeblocks: Set<CodeblockKey>`) as a defense-in-depth guard alongside `ExportGraph`'s static SCC set, binding cyclic imports to `'INVALID'` / `null` and surfacing the deterministic cycle chain (`[[Note A]] (line 4) -> [[Note B]] (line 9) -> [[Note A]] (line 4)`) in CM6 lint and `rhizome-sample`.

### 3.3 Reactive Invalidation Fan-Out

1. **Upstream trigger -> transitive consumer refresh:**
   - Each ProducerCodeblock registers its own upstream data dependencies (`this` / `fromPath` host metadata, `usesFileNnOrder` tree-order dependence, and any `{% query %}` predicates) with `ExportGraph` / `ActiveQueryRoster`.
   - Whenever a vault edit, frontmatter change, rename, deletion, or `VaultTreeOrderIndex` digest change (for `usesFileNnOrder` producers) invalidates a ProducerCodeblock, `ExportGraph` walks reverse consumer edges breadth-first (`visited: Set<CodeblockKey>`), evicting stale `ExportValueCache` entries along the path and queuing debounced refreshes (`REACTIVE_QUERY_DEBOUNCE_MS`) on:
     - Mounted downstream `rhizome` and `rhizome-sample` codeblocks via `ActiveQueryRoster`, and
     - Open workspace notes hosting downstream `` `◊ @import.*` `` inline expressions via `InlineHostResolver`.
2. **Subscription hygiene:** Unmounting a workspace leaf unregisters its consumer view mounts from `ActiveQueryRoster` while keeping lightweight static `ExportGraph` topology aligned strictly with `BodyScanCache` (verified by Soak Oracle 4 in `docs/spec/Live Obsidian Testing and Soak Specification.md` §5.3).

---

## 4. Headless Producer Execution (`ExportValueCache`) & Vault-Safety Disclosure

### 4.1 Demand-Driven Silent-Emitter Evaluation

1. **Lazy pull evaluation:**
   - Producer notes do **not** need to be open in any workspace tab for their exports to be read.
   - When Pass 1.5 / Pass 2 of a consumer (or `InlineHostResolver` pre-warming `@import.*` paths before synchronous inline `` `◊` `` evaluation) requests an `<ExportPath>` whose ProducerCodeblock is not yet cached in `ExportValueCache`:
     1. `ExportValueCache` resolves the ProducerCodeblock's topological upstream producer dependencies first (in wave order, bounded by `MAX_EXPORT_DEPTH = 32`).
     2. Parses (reusing the shared Pass-1 AST cache), runs static/lazy `{% query %}` blocks against `NormalizedDocumentCache`, and executes Pass 2 of the ProducerCodeblock against a zero-allocation `SilentEmitter` (`isReactive: true` for deterministic value evaluation; zero DOM nodes mounted) under `InteractiveRenderBudget` (or inheriting `LongFormRenderBudget` during `NewNoteFromTemplate`).
     3. Freezes and caches the resulting `{ valuesByExportPath, diagnostics }` entry in `ExportValueCache` until invalidated by an upstream vault mutation.
   - Conversely, when an open workspace pane renders a ProducerCodeblock visually, its Pass-2 execution populates `ExportValueCache` in the same pass so open producer panes and downstream consumers never evaluate the producer twice.

### 4.2 `UNCERTAIN_SCENARIO_COUNT` Correlation & Cross-Note `| drivers` Provenance

1. **Bit-for-bit visual vs. headless parity:**
   - Because ProducerCodeblocks seed `~...~` QMC permutations from `("export", canonicalSortedExportPaths, ownerName, exprOrdinal, hitCount)` (`docs/spec/Uncertainty.md` §3.3), evaluating a ProducerCodeblock headlessly in `ExportValueCache` produces the **exact same** `Float64Array(UNCERTAIN_SCENARIO_COUNT)` (`2,520`-scenario) vectors as rendering that ProducerCodeblock open on screen.
2. **Diamond shared-driver correlation:**
   - Exported `Uncertain` Drops retain their exact `UNCERTAIN_SCENARIO_COUNT`-element scenario vector and leaf provenance tags in `ExportValueCache`. If `Assumptions.md` exports `{% export ~0.7, 1.0, 1.5~ as team.pace %}`, and both `Backend.md` and `Frontend.md` compute durations using `@import.team.pace`, then `Master Plan.md` summing `@import.backend.days + @import.frontend.days` evaluates scenario `i` against the **same** `team.pace[i]` realization across both workstreams—preserving diamond correlation automatically.
3. **Cross-note `[[Note Path|exportPath]]` `| drivers` links:**
   - When a ProducerCodeblock exports an uncertain value, `ExportValueCache` ensures leaf provenance entries carry the defining `notePath` and `exportPath` (`[[Assumptions|team.pace]]`), so running `{{ totalDays | drivers }}` in any downstream note renders clickable Obsidian `[[Note Path|displayName]]` WikiLinks jumping straight to the upstream note that drives the uncertainty.

### 4.3 Mandatory Vault-Safety & IndexedDB Read Disclosure

User-facing documentation (`README.md`, `docs/user/reference/`, `docs/user/explanation/`) and `rhizome-sample`'s `Concepts Reference` card for cross-codeblock exports **must** state clearly:

1. `{% export %}`, `{% import %}`, and `@import` **never create, edit, or modify vault files**.
2. `ExportGraph` indexes static export and import declarations in local IndexedDB (`BodyScanCache`) alongside Rhizome's offline note index.
3. Importing a value evaluates the upstream note's exporting codeblock **read-only in memory** on demand (subject to `excludedFolders` and `TemplateDirectory` boundaries; reserved `rhizome.*` system exports are the sole implicitly consumed namespace per §1.3).

---

## 5. Decision Record

### `I001` — Cross-Codeblock Value Sharing, Ownership, & Correlation Preservation

```mermaid
flowchart TD
  I001{{"(Rev 1.0)<br/>Issue: How should codeblocks and inline expressions share<br/>computed scalars, records, and correlated Uncertain values<br/>across notes without mutating vault files?"}}

  I001 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Implicit vault-wide mutable variables<br/>with last-writer-wins execution order"])
  I001 ip002@==> P002(["REJECTED<br/>(Rev 1.0)<br/>Frontmatter includes: [...] list or<br/>settings-registered global prelude files"])
  I001 ip003@==> P003(["ACCEPTED<br/>(Rev 1.0)<br/>Explicit top-level {% export %} + {% import %} / @import<br/>backed by BodyScanCache ExportGraph and ExportValueCache"])

  P002 win001@-- "wins over" --> P001
  P003 win002@-- "wins over" --> P002

  P001 pro001@-- "+" --> P004["(Rev 1.0 - benefit)<br/>Zero new tags; reuses ordinary<br/>{% assign %} syntax"]
  P001 con001@-. "-" .-> P005["(Rev 1.0 - cost)<br/>Non-deterministic results depend on<br/>which tabs the user opened and in what order"]
  P001 con002@-. "-" .-> P006["(Rev 1.0 - cost)<br/>Accidental variable name collisions<br/>silently corrupt unrelated notes"]

  P002 pro002@-- "+" --> P007["(Rev 1.0 - benefit)<br/>Explicit file paths avoid vault-wide<br/>namespace collisions"]
  P002 con003@-. "-" .-> P008["(Rev 1.0 - cost)<br/>Breaks silently on note renames/moves or<br/>proliferates settings toggles (Principle #9)"]
  P002 con004@-. "-" .-> P009["(Rev 1.0 - cost)<br/>Re-evaluating included partials per consumer<br/>decorrelates shared Uncertain drivers"]

  P003 pro003@-- "+" --> P010["(Rev 1.0 - benefit)<br/>Static top-level purity and zero-overwrite ownership<br/>flag clashes and cycles deterministically"]
  P003 pro004@-- "+" --> P011["(Rev 1.0 - benefit)<br/>O(1) rename re-keying and path-independent<br/>export seeds survive file and folder moves"]
  P003 pro005@-- "+" --> P012["(Rev 1.0 - benefit)<br/>Headless ExportValueCache preserves UNCERTAIN_SCENARIO_COUNT<br/>diamond correlation and [[Note|var]] drivers"]
  P003 con005@-. "-" .-> P013["(Rev 1.0 - cost)<br/>Requires SCANNER_SCHEMA_VERSION bump, SCC cycle<br/>checks, and CM6 live-buffer self-exclusion"]

  P010 thus001@---> C001("(Rev 1.0)<br/>{% export %} is top-level pure only; clashes and cycles evaluate to INVALID with [[Note]] (line N) links")
  P011 thus002@---> C002("(Rev 1.0)<br/>Producer QMC seeds key on canonicalExportPaths rather than notePath so renames cause zero drift")
  P012 thus003@---> C003("(Rev 1.0)<br/>Docs disclose that ExportGraph uses local IDB and import evaluates upstream notes in memory")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I001 issue
  class P001,P002 rejected
  class P003 accepted
  class P004,P005,P006,P007,P008,P009,P010,P011,P012,P013 argument
  class C001,C002,C003 consequence
  class pro001,pro002,pro003,pro004,pro005 linkPro
  class con001,con002,con003,con004,con005 linkCon

  ip003@{ animate: true }
  pro003@{ animate: true }
  pro004@{ animate: true }
  pro005@{ animate: true }
  con005@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
  thus003@{ animate: true }
```
