# Rhizome Vault Tree Order (`file.nnOrder` & `VaultTreeOrderIndex`): Specification

## Terminology

Obsidian terms such as note, folder, frontmatter, callout, and vault are assumed to be understood. Syntax elements and code symbols used in Rhizome are written as `inline code`. Defined domain terms are written in plain text using CamelCase.

- **QueryEligibleNote** is any `.md` vault note outside `TemplateDirectory` (`templatesFolder`, `partialsFolder`, `layoutsFolder`), outside `RhizomeSettings.excludedFolders`, outside `app.vault.configDir`, and without frontmatter opt-out `◊Rhizome: {"001": "Do not index or query."}`—matching `VaultIndexCoordinator.isIndexExcluded(path) === false`.
- **ProjectedFileInfo** is the deeply frozen `9`-field closed-world `file` metadata object (`NormalizedFileInfo` plus `readonly nnOrder: number | null`) attached to `VaultQueryMatch.file` by `projectVaultQueryMatch(doc, backlinks, nnOrder)` while leaving `NormalizedDocument.file` (`NormalizedFileInfo`, `8` intrinsic per-file fields folded into `coreDigest`) unchanged.
- **TreeOrderPort** (`src/ports/tree-order-port.ts`) is the hexagonal `@ports` interface exposing `isActive()`, `computeOrder(): TreeOrderSnapshot`, `subscribe(listener)`, and `dispose()` without coupling `src/core/**` or `src/ports/**` to `obsidian` or third-party plugin internals.
- **TreeOrderSnapshot** is the immutable value snapshot (`{ active, providerId, ranks }`) emitted by `TreeOrderPort.computeOrder()`, carrying contiguous `1..K` ranks when Notebook Navigator is active (`active: true, providerId: 'notebook-navigator'`) or an empty rank map when inactive (`active: false, providerId: null`).
- **EffectiveSortName** is the resolved sort label used by Notebook Navigator's title and subfolder comparators: a note's frontmatter display name from `frontmatterNameField` (when `useFrontmatterMetadata === true`) falling back to `file.basename`, or an unordered subfolder's Folder Note frontmatter display name (when `enableFolderNotes === true` and `useFrontmatterMetadata === true`) falling back to `folder.name`.
- **VaultTreeOrderIndex** (`src/adapters/vault-tree-order-index.ts`) is the in-memory sidecar index maintained by `VaultIndexCoordinator` alongside `NormalizedDocumentCache`, `BacklinkIndex`, `ExportGraph`, and `TaskBlockIndex`, mapping every `QueryEligibleNote` path to its contiguous `1..K` tree rank when Notebook Navigator is active (`null` when inactive) and maintaining a microtask-coalesced `xxhash64` `orderDigest`.

---

## 1. Language Surface & 4VL Semantics (`file.nnOrder`)

### 1.1 Closed-World Field & Grammar Surface

`file.nnOrder` is a first-class nullable closed-world scalar metadata field (`ObsidianPropertyType`: `'number'`, named explicitly to reflect Notebook Navigator custom tree order) available identically across `{% query %}`, Liquid template pipelines (`{{ ... }}`, `{% if %}`, `| sort:`, `| where:`, `| reject:`, `| has:`, `| window`, `| pick:`, `| table`, `| list`, `| group`, `| cumulative`, `| pivot`, `| json`), and standalone `` `◊ ...` `` inline expressions:

1. **Schema & grammar registration:**
   - Added to `FILE_SCALAR_FIELD_NAMES` / `FILE_SCALAR_FIELD_TYPES` (`nnOrder: 'number'`) in `src/core/search/collection-schema.ts`, `VIRTUAL_FILE_KEYS_LIST` in `src/core/search/types.ts`, and `KNOWN_FILE_SUBFIELDS` in `src/core/templates/template-expr-operand-info.ts`.
   - Parsed by `DottedPath` under `Subject` in `src/core/search/parser.ts` and lowered in `subject-lowering.ts` / `scalar-ref-lowering.ts`.
   - No shorthand alias exists for `file.nnOrder` (`file.ext`, `file.ctime`, and `file.mtime` remain the sole `file.*` template shorthands); pre-release `file.order` fails Pass 1 (`ERROR_UNKNOWN_FIELD` / `TEMPLATE_SYNTAX_ERROR`) with fix-it hint `Use 'file.nnOrder' instead of 'file.order'.`.
2. **`ProjectedFileInfo` (`9` enumerable fields on `VaultQueryMatch.file`):**
   - `projectVaultQueryMatch(doc, backlinks, nnOrder)` attaches a frozen `ProjectedFileInfo` carrying the `8` intrinsic `NormalizedFileInfo` fields (`path`, `parent`, `name`, `basename`, `extension`, `created`, `modified`, `size`) plus enumerable `nnOrder: number | null`.
   - Default column discovery in `| table` and full serialization in `| json` over `VaultQueryMatch.file` include `nnOrder` automatically alongside the `8` intrinsic fields, while `{% frontmatter sourceNote %}` continues to copy only frontmatter-sourced user properties (`tags`, `aliases`, `cssclasses`, and user YAML keys), never `file.*`.
3. **Orthogonal manuscript & neighbor composition:**
   - **Manuscript compilation:** `{{ query.scenes | sort: file.nnOrder | content: exclude: ["title", "comments", "properties"] }}` compiles matched scene/chapter notes in exact Notebook Navigator tree order with zero special-case `| content` or `| sort` flags.
   - **Sequence neighbor navigation:** `{% assign (query.scenes | sort: file.nnOrder | window) as nav %}` pins output-invisible `@prev` and `@next` scene neighbors (`null` at sequence boundaries) in exact tree order—and inside a chapter or scene note, `file.nnOrder < this.file.nnOrder` / `file.nnOrder > this.file.nnOrder` queries predecessor and successor notes directly.

### 1.2 Value Domain: `1..K` Contiguous Bijection vs. `null` (`VACUOUS`)

1. **Query-eligible vault notes when Notebook Navigator is active (`1..K`):**
   - Across the `K` `QueryEligibleNote`s currently indexed in the vault (`K >= 0`) while Notebook Navigator is enabled and initialized, `file.nnOrder` forms a strict `1..K` bijection (`number`, integer `1 <= nnOrder <= K`, zero gaps, zero duplicates).
   - Every note inside `query.<name>` is a `QueryEligibleNote` and carries a crisp integer `file.nnOrder` in `1..K` (`2VL` `{TRUE, FALSE}` in query and filter comparisons; `file.nnOrder is null` / `is missing` is `FALSE` and `file.nnOrder is present` / `is valid` is `TRUE`).
   - Every indexed host note (`this` in a reactive block or `` `◊ ...` `` span on a `QueryEligibleNote`, `@active` when the active note is a `QueryEligibleNote`, `from "<path>"` when `<path>` resolves to an existing `QueryEligibleNote`, existing-note `InsertBlock`s in `InsertTemplateAtSelections`, and existing-note `{% target ..., mode: "prepend" | "append" %}` `CreateBlock`s whose target note is a `QueryEligibleNote`) resolves `this.file.nnOrder` / `@active.file.nnOrder` to its live `1..K` integer rank.
   - Inside `| content` (and recursive `.md` transclusions up to depth `5`), synchronous embedded `` `◊ this.file.nnOrder` `` expressions evaluate against each source `QueryEligibleNote`'s live `1..K` rank before emission.
2. **Inactive Notebook Navigator, excluded notes, & uncommitted virtual notes (`null` / `VACUOUS`):**
   - `file.nnOrder` resolves to `null` (never `0` or `-1`) whenever Notebook Navigator is inactive or the note is not an indexed `QueryEligibleNote`:
     - **Notebook Navigator disabled or unloaded (`treeOrderActive === false`):** Every note's `file.nnOrder` resolves to `null`, even if notes still carry `sort_index` frontmatter or `.obsidian/plugins/notebook-navigator/data.json` remains on disk.
     - **Index-excluded existing notes:** Notes inside `TemplateDirectory` (`templatesFolder`, `partialsFolder`, `layoutsFolder`), `RhizomeSettings.excludedFolders`, or carrying frontmatter `◊Rhizome: {"001": ...}` resolve `this.file.nnOrder` and `@active.file.nnOrder` to `null`.
     - **Uncommitted staged notes (`newNote` `CreateBlock`s & `@created`):** Virtual `ThisNote` snapshots synthesized before disk creation (`existingDoc === null`) and staged virtual entries appended to `{{ @created }}` resolve `file.nnOrder` to `null`.
     - **Missing `from "<path>"` targets:** Continue to resolve `this` to `NULL_MATCH_PROTO` (`this.file === null`, `this.file.nnOrder` evaluates to `null`).
   - **4VL comparison safety on `null`:** Whenever `file.nnOrder` or `this.file.nnOrder` is `null`, unmarked relational comparisons (`<`, `<=`, `>`, `>=`, `==`, `!=`, `in`) evaluate to `4VL VACUOUS`—so `not (file.nnOrder < 10)` also remains `VACUOUS` (retained by `| reject:` and excluded by `{% query %}` / `| where:`), while nullable `?<` / `?<=` / `?==` evaluate to `TRUE`. Epistemic checks remain crisp `2VL` (`is null` / `is missing` $\to$ `TRUE`; `is present` / `is valid` / `is invalid` $\to$ `FALSE`). In `| sort: file.nnOrder`, `null` sorts last (`NULLS LAST`).

---

## 2. Depth-First Traversal & Notebook Navigator v3.5.x Sort Parity

### 2.1 Per-Folder Depth-First Traversal

When `isActive() === true`, `NotebookNavigatorOrderAdapter.computeOrder()` traverses `app.vault.getRoot()` depth-first (skipping `app.vault.configDir` and filtering eligible `.md` files via `!isIgnoredFile(file)`) so every folder subtree occupies a contiguous integer interval `[a, b]` within `1..K`:

1. **Step 1 — Folder Note hoisting (`#1` in `F`):**
   - On any non-root folder `F` (`F.path !== ""` and `F.path !== "/"`), when `enableFolderNotes === true` and `folderNoteType` permits Markdown (`'markdown'`, `'md'`, `'ask'`, or unset), resolve `F`'s Markdown folder note (§2.2). If that direct child `.md` file exists in `F` and is not ignored by `isIgnoredFile`, emit it first (`rank === a`, strictly ahead of all other direct notes and subfolders in `F`).
2. **Step 2 — Direct notes in `F` (sorted by `F`'s effective folder sort option):**
   - Collect all remaining non-ignored direct `.md` files in `F` and sort them using `F`'s effective folder sort option (§2.3), resolved from `folderSortOverrides?.[F.path]` (supporting both string options like `'title-asc'` and v3.5 `{ option, propertyKey? }` objects) falling back to `defaultFolderSort` (default `'modified-desc'`).
3. **Step 3 — Explicitly ordered direct subfolders of `F` (DFS):**
   - Look up `orderedEntries = folderChildOrder?.[parentKey]` (`parentKey = "/"` at vault root, `F.path` otherwise; legacy `rootFolderOrder` fallback at `"/"`). Match entries in listed array order against direct `TFolder` children of `F` by child folder `path` or direct child folder `name` (deduplicating repeats and ignoring stale entries), recursing DFS into each matched subfolder.
4. **Step 4 — Unlisted direct subfolders of `F` (DFS):**
   - Sort remaining non-config direct `TFolder` children of `F` by `dir = folderTreeSortOverrides?.[parentKey] ?? childSortOrderOverrides?.[parentKey] ?? folderSortOrder ?? 'alpha-asc'` (`'alpha-asc'` or `'alpha-desc'`) using natural collation (`Intl.Collator(undefined, { numeric: true, sensitivity: 'base', usage: 'sort' })`) over `EffectiveSortName` (§2.4) + length tie-break (`a.length - b.length`) + direction sign + `folder.path.localeCompare`, and recurse DFS into each subfolder.

### 2.2 Folder Note Identification (`enableFolderNotes` & `folderNoteNamePattern`)

When `enableFolderNotes === true` on a non-root folder `F`:

1. **Markdown-only eligibility:** Only `.md` files participate in `QueryEligibleNote` ranking. When `folderNoteType` is set to a non-Markdown type (`'canvas'`, `'base'`, etc., anything other than `'markdown'`, `'md'`, `'ask'`, or unset), Markdown folder-note hoisting is skipped.
2. **Expected basename resolution:** Read `folderNoteNamePattern` (falling back to legacy `folderNoteName` when non-empty, else default `'{{folder}}'`), strip any trailing `.md`, and replace `/\{\{\s*folder\s*\}\}/giu` (and `/\{\s*folder\s*\}/giu`) with `F.name`. Match the direct child `.md` file `${F.path}/${expectedBasename}.md`.

### 2.3 Note Sort Comparators (`folderSortOverrides` & `defaultFolderSort`)

1. **`'property-asc' | 'property-desc'` with `manualSortPropertyKey` (default `'sort_index'`):**
   - Resolve the effective property key from `override.propertyKey || defaultFolderSortPropertyKey || propertySortKey || manualSortPropertyKey || 'sort_index'`.
   - When the resolved key matches `manualSortPropertyKey` (default `'sort_index'`) case-insensitively, force ascending manual rank semantics: coerce positive safe integers (`typeof v === 'number'` with `Number.isSafeInteger(v) && v > 0`, or comma-stripped `/^\d+$/` string $> 0$) first (`rankA - rankB`), place unranked notes (`null`, `0`, negatives, decimals, non-numeric strings) after ranked notes, and break ties via `propertySortSecondary` (`'title' | 'filename' | 'created' | 'modified'`, default `'title'`) then `file.path.localeCompare`.
2. **`'property-asc' | 'property-desc'` with a general frontmatter property:**
   - Extract scalar frontmatter values (case-insensitive key match; first non-empty element for arrays). Place missing/blank (`null`) notes last after present values regardless of direction; compare present values across booleans, finite numbers, ISO date/datetime strings, `[[target|alias]]` display text, and natural string collation, apply `asc`/`desc` sign, and break ties via `propertySortSecondary` + `file.path.localeCompare`.
3. **`'title-asc' | 'title-desc'`:**
   - Compare `EffectiveSortName` (§2.4) using natural collator + `a.length - b.length` (negated for `'title-desc'`), breaking exact ties with `file.path.localeCompare`.
4. **`'filename-asc' | 'filename-desc'`:**
   - Compare `file.basename` using natural collator + `a.length - b.length` (negated for `'filename-desc'`), breaking exact ties with `file.path.localeCompare`.
5. **`'modified-desc' | 'modified-asc'` and `'created-desc' | 'created-asc'`:**
   - Read timestamp ms from `frontmatterModifiedField` / `frontmatterCreatedField` (comma-separated candidates) when `useFrontmatterMetadata === true` and valid, else `file.stat.mtime` / `file.stat.ctime`; compare ascending or descending, breaking ties by natural title then `file.path.localeCompare`.

### 2.4 Frontmatter Display Name Resolution (`useFrontmatterMetadata`)

When `useFrontmatterMetadata === true` and `frontmatterNameField` is non-empty:

1. Split `frontmatterNameField` on `,`, trimming candidate keys, and find the first case-insensitive raw YAML frontmatter match whose value is a non-empty trimmed string (or an array containing a non-empty trimmed string); fall back to `file.basename` if none matches.
2. When `enableFolderNotes === true && useFrontmatterMetadata === true`, an unlisted subfolder `S` resolves its folder sort label from `S`'s Markdown folder note display name (if present), falling back to `S.name`.

---

## 3. Hexagonal `TreeOrderPort` & Clean-Room `NotebookNavigatorOrderAdapter`

### 3.1 Port Contract (`src/ports/tree-order-port.ts`)

`src/ports/tree-order-port.ts` defines the pure runtime-agnostic contract (zero `obsidian` imports):

```ts
export interface TreeOrderSnapshot {
	readonly active: boolean;
	readonly providerId: 'notebook-navigator' | null;
	readonly ranks: ReadonlyMap<string, number>;
}

export type TreeOrderChangeListener = () => void;

export interface TreeOrderPort {
	isActive(): boolean;
	computeOrder(): TreeOrderSnapshot;
	subscribe(listener: TreeOrderChangeListener): () => void;
	dispose(): void;
}
```

### 3.2 Clean-Room Licensing Boundary (`MIT` vs. `GPL-3.0-or-later`)

Notebook Navigator (`johansan/notebook-navigator`) is licensed under **`GPL-3.0-or-later`**, whereas Rhizome is licensed under **`MIT`** (`package.json`):

1. **Strict clean-room rule:** Rhizome source files, test helpers, and specifications **must never** copy, vendor, or derive code or TypeScript declaration files (`notebook-navigator.d.ts`) from Notebook Navigator.
2. **Interoperability boundary:** `src/adapters/notebook-navigator-order-adapter.ts` is authored 100% from scratch in Rhizome using narrow structural `unknown` property narrowing and defensive runtime type guards over the host Obsidian `app.plugins` object at runtime, bundling `0` third-party bytes into `main.js`.

---

## 4. Notebook Navigator v3.5.x Settings Contract & Sidecar `VaultTreeOrderIndex`

### 4.1 Runtime Discovery & v3.5.x Settings Keys (`nn.settings`)

1. **Activation gate (`isActive()`):** Returns `true` iff `app.plugins?.enabledPlugins` is a `Set` containing `'notebook-navigator'`, `nn = app.plugins?.plugins?.['notebook-navigator']` is a non-null object (`nn.hasStartedWithSettings !== false`), and `nn.settings` is a non-null plain object—working even when Notebook Navigator's sidebar leaf is closed (`getLeavesOfType('notebook-navigator').length === 0`).
2. **v3.5.x + legacy settings keys read defensively (read-only, own-property guarded):**
   - Subfolder order: `folderChildOrder` (`Record<string, string[]>`, `"/"` for root, `folder.path` for nested; legacy `rootFolderOrder` fallback at `"/"`), `folderSortOrder` (`'alpha-asc' | 'alpha-desc'`, default `'alpha-asc'`), `folderTreeSortOverrides` (legacy fallback: `childSortOrderOverrides`).
   - Note sort options: `defaultFolderSort` (default `'modified-desc'`), `folderSortOverrides` (`Record<string, string | { option: string; propertyKey?: string }>`), `manualSortPropertyKey` (default `'sort_index'`), `defaultFolderSortPropertyKey` / `propertySortKey`, `propertySortSecondary` (`'title' | 'filename' | 'created' | 'modified'`, default `'title'`).
   - Folder notes: `enableFolderNotes` (`boolean`), `folderNoteType` (`'markdown' | 'canvas' | 'base' | 'ask'`), `folderNoteNamePattern` (default `'{{folder}}'`; legacy fallback: `folderNoteName`).
   - Frontmatter metadata: `useFrontmatterMetadata` (`boolean`), `frontmatterNameField`, `frontmatterCreatedField`, `frontmatterModifiedField`.
3. **Listener registration & clean unload:**
   - Registers `'rhizome-tree-order'` via `nn.registerSettingsUpdateListener?.('rhizome-tree-order', ...)` (re-binding automatically if Notebook Navigator is disabled and re-enabled as a new plugin instance), watches `${app.vault.configDir}/plugins/notebook-navigator/data.json` via `vault.on('raw', ...)`, and reconciles on `workspace.onLayoutReady`.
   - `dispose()` calls `nn.unregisterSettingsUpdateListener?.('rhizome-tree-order')` inside `try/catch` so unloading Rhizome leaves zero dangling callbacks.

### 4.2 Sidecar `VaultTreeOrderIndex` & Selective `usesTreeOrder` Invalidation

1. **Zero `NormalizedDocumentCache` churn:**
   - `NormalizedFileInfo` remains `8` intrinsic fields (`coreDigest` untouched). `VaultTreeOrderIndex` coalesces recomputations onto a single microtask and computes an `xxhash64` `orderDigest` over `(active, providerId, ordered paths & ranks)`.
   - When `orderDigest` is unchanged (e.g., prose body edits that do not alter tree order), `VaultTreeOrderIndex` is a silent no-op (`0` nudges). When `orderDigest` changes, `NormalizedDocumentCache` incurs `0` document re-normalizations while `projectedMatchCache` refreshes `VaultQueryMatch` projections whose `file.nnOrder` changed.
2. **Targeted consumer & `@export` invalidation:**
   - `ActiveQueryRoster` tracks `treeOrderDigest` in `GroupObservedRevisions`, hashes `match.file.nnOrder` in `computeMatchDigestFromCore`, and re-evaluates only subscriptions with `usesTreeOrder === true` when only `treeOrderDigest` changed.
   - `ScannedExportedCodeblock` (`SCANNER_SCHEMA_VERSION = 8` in `src/adapters/body-scan-idb.ts`) records `usesTreeOrder: boolean` so `ExportValueCache.invalidateByTreeOrderChange(exportGraph)` dirties only `@export` producers (and transitive `@import` consumers) referencing `nnOrder`.
   - `InlineHostResolver` refreshes only inline `` `◊ ...` `` spans with `usesTreeOrder === true`.

---

## 5. `rhizome-sample` Explain Integration

1. **`How Notes Match` (`explain-scalar-expr.ts`):** Describes `file.nnOrder` as ``built-in `number` field — custom note order from Notebook Navigator (`null` when Notebook Navigator is disabled)`` and triggers `'tree-order'`.
2. **Filter & Step Walkthrough (`filter-descriptions.ts` / `template-steps-walker.ts`):** Triggers `'tree-order'` whenever template expressions or `| sort:` / `| pick:` / `| where:` / `| reject:` reference `nnOrder`.
3. **Inactive Provider Notice (`Things to Check`):** When `treeOrderActive === false` and a query or template step references `nnOrder`, emits a non-blocking warning (`custom note order inactive` in the callout header) on `Query <name>` and/or `Template Walkthrough`:
   - **Lead:** ``**Custom Note Order Inactive (`file.nnOrder`)**: The Notebook Navigator plugin is not enabled, so `file.nnOrder` evaluates to `null` on every note.``
   - **Fix:** ``**Fix**: Enable **Notebook Navigator** in **Settings → Community plugins** so `file.nnOrder` numbers notes (`1` to `N`) in your custom folder and note order.``
4. **`Concepts Reference` (`'tree-order'` $\to$ ``Custom Note Order (`file.nnOrder`)``):** Collapsible card explaining how `file.nnOrder` numbers notes (`1` to `N`) across Notebook Navigator's custom folder order, folder notes, and per-folder sort settings, why `| sort: file.nnOrder | content` compiles manuscripts in outline order, and why `file.nnOrder` is `null` when Notebook Navigator is disabled or a note is not yet saved on disk.

---

## 6. Conformance Properties & Live-Obsidian BDD Verification Strategy

### 6.1 Unit & `fast-check` Property Invariants (`tests/properties/tree-order.properties.test.ts`)

1. **Bijection & Density (`active: true` vs. `active: false`):** Across generated folder/file trees and NN v3.5.x settings, `computeOrder()` maps non-ignored `.md` files bijectively onto `{1, ..., K}` when active and returns empty `ranks` (`null` lookup for every path) when inactive.
2. **Subtree Interval Contiguity & Folder Note Hoisting:** Every folder `F`'s eligible `.md` descendants form a contiguous integer interval `[a, b]` in `nnOrder`, and when `enableFolderNotes === true` with an eligible Markdown folder note in `F`, that folder note's rank equals `a`.
3. **Determinism (Permutation Invariance):** Shuffling child arrival order inside `TFolder.children` produces an identical `ranks` map and `orderDigest`.
4. **Query Engine $\equiv$ Reference Oracle Equivalence:** Across generated queries combining `file.nnOrder`, `this.file.nnOrder`, `query.prev.file.nnOrder`, nullable `?<=`, `not (...)`, and epistemic `is null` / `is missing` / `is present` under both active and inactive tree order, `evaluateVault` matches `oracleEvaluateVault` on every document.

### 6.2 Live-Obsidian BDD Verification (`tests/obsidian/features/tree-order.feature`)

Live-Obsidian `.feature` scenarios drive the **real installed Notebook Navigator v3.5.x** plugin in `obsidian-narradin` (snapshotting and restoring NN's enabled state, `nn.settings`, and `data.json` cleanly in `afterEach`):

1. Manuscript assembly (`{{ query.scenes | sort: file.nnOrder | content }}`) across custom `folderChildOrder`, hoisted Folder Notes, and `{ option: 'property-asc', propertyKey: 'sort_index' }` overrides, plus live reactive re-render on `nn.saveSettingsAndUpdate()`.
2. Cross-note `this.file.nnOrder`, inline `` `◊ this.file.nnOrder` ``, and `@export` / `@import` reactive propagation when `sort_index` changes.
3. Disabling Notebook Navigator via `app.plugins.disablePlugin('notebook-navigator')` in `rhizome-sample` (`file.nnOrder` -> `null`, `Custom Note Order Inactive (file.nnOrder)` in `Things to Check`, `Custom Note Order` in `Concepts Reference`) and live recovery on `enablePlugin('notebook-navigator')`.

---

## 7. Decision Records

### `I001` — Language Surface, `file.nnOrder` Naming, & Index Architecture for Vault Tree Order

```mermaid
flowchart TD
  I001{{"(Rev 1.0)<br/>Issue: Where and under what name should vault folder and note<br/>binder order live in Rhizome's data model, language grammar,<br/>and caching architecture?"}}

  I001 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Sort-only magic keyword (| sort: tree)<br/>or synthetic .custom_order user property"])
  I001 ip002@==> P002(["REJECTED<br/>(Rev 1.0)<br/>Store file.order inside NormalizedDocument.file<br/>in NormalizedDocumentCache (coreDigest)"])
  I001 ip003@==> P003(["REJECTED<br/>(Rev 1.0)<br/>Closed-world file.order backed by sidecar<br/>VaultTreeOrderIndex + usesFileOrder gating"])
  I001 ip004@==> P014(["ACCEPTED<br/>(Rev 1.1)<br/>Closed-world file.nnOrder backed by sidecar<br/>VaultTreeOrderIndex + usesFileNnOrder gating"])

  P002 win001@-- "wins over" --> P001
  P003 win002@-- "wins over" --> P002
  P014 win003@-- "wins over" --> P003

  P001 pro001@-- "+" --> P004["(Rev 1.0 - benefit)<br/>Avoids extending NormalizedFileInfo or<br/>Chevrotain Subject file.* grammar"]
  P001 con001@-. "-" .-> P005["(Rev 1.0 - cost)<br/>Sort-only keyword cannot express file.order < this.file.order,<br/>inline ◊ chapter numbers, or | pick projections"]
  P001 con002@-. "-" .-> P006["(Rev 1.0 - cost)<br/>Synthetic .custom_order pollutes open-world properties<br/>and collides with user YAML keys"]

  P002 pro002@-- "+" --> P007["(Rev 1.0 - benefit)<br/>Exposes composable numeric file.order across<br/>queries, pipelines, and inline ◊ expressions"]
  P002 con003@-. "-" .-> P008["(Rev 1.0 - cost)<br/>Adding one note at the top of a 5,000-note vault shifts<br/>all 5,000 coreDigests and re-freezes every document"]
  P002 con004@-. "-" .-> P009["(Rev 1.0 - cost)<br/>Triggers full-vault reactive re-renders even when<br/>zero open blocks reference file.order"]

  P003 pro003@-- "+" --> P007
  P003 pro004@-- "+" --> P010["(Rev 1.0 - benefit)<br/>Sidecar path-to-rank map mirrors BacklinkIndex<br/>with zero NormalizedDocumentCache churn"]
  P003 pro005@-- "+" --> P011["(Rev 1.0 - benefit)<br/>Static Pass-1 usesFileOrder gating skips refreshes<br/>on queries, exports, and ◊ spans that ignore order"]
  P003 pro006@-- "+" --> P012["(Rev 1.0 - benefit)<br/>Unindexed and virtual newNote hosts get null (VACUOUS)<br/>avoiding false zero-rank preview matches"]
  P003 con005@-. "-" .-> P013["(Rev 1.0 - cost)<br/>Distinguishes 8-field NormalizedFileInfo from 9-field<br/>ProjectedFileInfo and threads getFileOrder"]
  P003 con006@-. "-" .-> P015["(Rev 1.1 - cost)<br/>Generic file.order looks like universal Obsidian file order<br/>while silently ignoring sort_index when NN is inactive"]

  P014 pro007@-- "+" --> P016["(Rev 1.1 - benefit)<br/>Explicit file.nnOrder self-documents Notebook Navigator<br/>custom order semantics (+ natural 1..N fallback)"]
  P014 pro008@-- "+" --> P010
  P014 pro009@-- "+" --> P017["(Rev 1.1 - benefit)<br/>Static Pass-1 usesFileNnOrder gating skips refreshes<br/>on queries, exports, and ◊ spans that ignore nnOrder"]
  P014 pro010@-- "+" --> P012
  P014 con007@-. "-" .-> P018["(Rev 1.1 - cost)<br/>Distinguishes 8-field NormalizedFileInfo from 9-field<br/>ProjectedFileInfo and threads getFileNnOrder"]

  P010 thus001@---> C001("(Rev 1.0)<br/>NormalizedFileInfo stays 8 intrinsic fields; projectVaultQueryMatch attaches 9-field ProjectedFileInfo")
  P017 thus004@---> C004("(Rev 1.1)<br/>ActiveQueryRoster, InlineHostResolver, and ProducerCodeblock track usesTreeOrder for selective invalidation")
  P016 thus006@---> C006("(Rev 1.2)<br/>file.nnOrder maps QueryEligibleNotes to 1..K when NN is active (null when inactive or excluded/virtual); Pass 1 hints file.order -> file.nnOrder")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I001 issue
  class P001,P002,P003 rejected
  class P014 accepted
  class P004,P005,P006,P007,P008,P009,P010,P011,P012,P013,P015,P016,P017,P018 argument
  class C001,C004,C006 consequence
  class pro001,pro002,pro003,pro004,pro005,pro006,pro007,pro008,pro009,pro010 linkPro
  class con001,con002,con003,con004,con005,con006,con007 linkCon

  ip004@{ animate: true }
  pro007@{ animate: true }
  pro008@{ animate: true }
  pro009@{ animate: true }
  pro010@{ animate: true }
  con007@{ animate: true }
  thus001@{ animate: true }
  thus004@{ animate: true }
  thus006@{ animate: true }
```

> _Note:_ `C002` / `thus002` and `C003` / `thus003` (`Rev 1.0` `file.order` / `usesFileOrder` naming) were retired at `Rev 1.1`, and `C005` / `thus005` (`Rev 1.1` natural `1..N` fallback phrasing) is retired at `Rev 1.2` in favor of `C006` / `thus006`; retired IDs are never reused.

### `I002` — Per-Folder Traversal & Notebook Navigator v3.5.x Sort Option Parity

```mermaid
flowchart TD
  I002{{"(Rev 1.0)<br/>Issue: How should Folder Notes, frontmatter-ranked notes,<br/>unranked notes, subfolders, and UI sort overrides<br/>combine into a single binder order?"}}

  I002 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Gate sort_index on active folderSortOverrides<br/>and place unranked direct notes after subfolders"])
  I002 ip002@==> P002(["REJECTED<br/>(Rev 1.0)<br/>5-step per-folder DFS (Folder Note -> Ranked -> Unranked<br/>-> Ordered Subfolders -> Unordered Subfolders) always honoring rank"])
  I002 ip003@==> P011(["ACCEPTED<br/>(Rev 1.2)<br/>Honor real NN v3.5.x effective folder sort (folderSortOverrides<br/>string or object / defaultFolderSort) + Folder Note #1 + folderChildOrder DFS"])

  P002 win001@-- "wins over" --> P001
  P011 win002@-- "wins over" --> P002

  P001 pro001@-- "+" --> P003["(Rev 1.0 - benefit)<br/>Mirrors transient UI recency sorts when a user<br/>switches a folder pane to modified-desc"]
  P001 con001@-. "-" .-> P004["(Rev 1.0 - cost)<br/>Switching a folder to modified-desc while drafting<br/>scrambles compiled manuscript chapter order"]
  P001 con002@-. "-" .-> P005["(Rev 1.0 - cost)<br/>Every prose save mutates file.modified and churns<br/>file.order across active editing sessions"]
  P001 con003@-. "-" .-> P006["(Rev 1.0 - cost)<br/>Trailing unranked notes in Act 1 sink below<br/>all chapters and scenes inside Act 1 subfolders"]

  P002 pro002@-- "+" --> P007["(Rev 1.0 - benefit)<br/>Preserves author's lingering frontmatter sort_index<br/>even while browsing recently edited scenes in NN"]
  P002 pro003@-- "+" --> P008["(Rev 1.0 - benefit)<br/>Folder Note #1 + Ranked + Unranked direct notes stay<br/>together as a folder's opening matter before subfolders"]
  P002 pro004@-- "+" --> P009["(Rev 1.0 - benefit)<br/>Accepting negative, zero, and decimal YAML numbers<br/>supports quick manual insertions without renumbering"]
  P002 con004@-. "-" .-> P010["(Rev 1.0 - cost)<br/>Ignores transient UI-only pinnedNotes and<br/>date-based folderSortOverrides"]
  P002 con005@-. "-" .-> P012["(Rev 1.2 - cost)<br/>Diverges from actual Notebook Navigator v3.5.x sidebar<br/>order when folders use title, filename, property, or timestamp sort"]

  P011 pro005@-- "+" --> P008
  P011 pro006@-- "+" --> P013["(Rev 1.2 - benefit)<br/>Exact 1:1 parity with real Notebook Navigator v3.5.x<br/>across string and { option, propertyKey } folderSortOverrides"]
  P011 con006@-. "-" .-> P014["(Rev 1.2 - cost)<br/>Implements full title, filename, timestamp, manual rank,<br/>and typed property comparators in clean-room adapter"]

  P008 thus002@---> C002("(Rev 1.0)<br/>Every folder subtree occupies a contiguous [a, a+k-1] slice with Folder Note at a")
  P013 thus003@---> C003("(Rev 1.2)<br/>NotebookNavigatorOrderAdapter honors folderSortOverrides, defaultFolderSort, manualSortPropertyKey, and folderChildOrder")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I002 issue
  class P001,P002 rejected
  class P011 accepted
  class P003,P004,P005,P006,P007,P008,P009,P010,P012,P013,P014 argument
  class C002,C003 consequence
  class pro001,pro002,pro003,pro004,pro005,pro006 linkPro
  class con001,con002,con003,con004,con005,con006 linkCon

  ip003@{ animate: true }
  pro005@{ animate: true }
  pro006@{ animate: true }
  con006@{ animate: true }
  thus002@{ animate: true }
  thus003@{ animate: true }
```

> _Note:_ `C001` / `thus001` (`Rev 1.0` ignoring `defaultFolderSort` / `folderSortOverrides`) is retired at `Rev 1.2` in favor of `C003` / `thus003`.

### `I003` — Clean-Room Runtime `TreeOrderPort` & Disabled-NN `null` (`VACUOUS`) Policy

```mermaid
flowchart TD
  I003{{"(Rev 1.0)<br/>Issue: How should MIT-licensed Rhizome integrate with<br/>GPL-3.0 Notebook Navigator and behave when<br/>Notebook Navigator is disabled or absent?"}}

  I003 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Read .obsidian/plugins/notebook-navigator/data.json<br/>from disk or honor sort_index when NN is off"])
  I003 ip002@==> P002(["REJECTED<br/>(Rev 1.0)<br/>Return file.order = null across all notes<br/>with no sample diagnostic notice"])
  I003 ip003@==> P003(["REJECTED<br/>(Rev 1.0)<br/>Clean-room TreeOrderPort over live nn.settings +<br/>natural 1..N fallback with conditional sort_index warning"])
  I003 ip004@==> P013(["ACCEPTED<br/>(Rev 1.2)<br/>Clean-room TreeOrderPort; file.nnOrder is null (VACUOUS)<br/>when NN is disabled + Custom Note Order Inactive sample notice"])

  P002 win001@-- "wins over" --> P001
  P003 win002@-- "wins over" --> P002
  P013 win003@-- "wins over" --> P003

  P001 pro001@-- "+" --> P004["(Rev 1.0 - benefit)<br/>Works without inspecting app.plugins<br/>runtime objects in memory"]
  P001 con001@-. "-" .-> P005["(Rev 1.0 - cost)<br/>Misses local-only syncModes settings (folderSortOrder)<br/>deleted from data.json and stored in localStorage"]
  P001 con002@-. "-" .-> P006["(Rev 1.0 - cost)<br/>Honoring unmaintained sort_index when NN is off<br/>silently misorders folders reorganized in core Files"]

  P002 pro002@-- "+" --> P007["(Rev 1.0 - benefit)<br/>Never guesses order when custom<br/>navigation plugin is absent"]
  P002 con003@-. "-" .-> P008["(Rev 1.0 - cost)<br/>Breaks shared manuscript templates (| sort: file.order)<br/>for users who organize with numbered filenames"]

  P003 pro003@-- "+" --> P009["(Rev 1.0 - benefit)<br/>Live nn.settings + registerSettingsUpdateListener +<br/>reconcile reflect local-only and drag updates instantly"]
  P003 pro004@-- "+" --> P010["(Rev 1.0 - benefit)<br/>Clean-room structural port/adapter keeps MIT bundle<br/>free of GPL-3.0 declarations or copied code"]
  P003 pro005@-- "+" --> P011["(Rev 1.0 - benefit)<br/>Natural 1..N fallback works out of the box while warning<br/>in Things to Check & LoggerPort if stale sort_index exists"]
  P003 con004@-. "-" .-> P012["(Rev 1.0 - cost)<br/>Couples single adapter to undocumented nn.settings<br/>until nn.api exposes sort metadata"]
  P003 con005@-. "-" .-> P014["(Rev 1.2 - cost)<br/>Silent alphabetical 1..N fallback under the name file.nnOrder<br/>misleads authors into thinking Notebook Navigator order is active"]

  P013 pro006@-- "+" --> P007
  P013 pro007@-- "+" --> P009
  P013 pro008@-- "+" --> P010
  P013 pro009@-- "+" --> P015["(Rev 1.2 - benefit)<br/>Honest 4VL null/VACUOUS semantics plus actionable<br/>Custom Note Order Inactive notice in rhizome-sample"]
  P013 con006@-. "-" .-> P012

  P009 thus001@---> C001("(Rev 1.0)<br/>NotebookNavigatorOrderAdapter reads live nn.settings and unregisters 'rhizome-tree-order' on unload")
  P010 thus002@---> C002("(Rev 1.0)<br/>Zero copied types or helpers from johansan/notebook-navigator anywhere in Rhizome")
  P015 thus005@---> C005("(Rev 1.2)<br/>When NN is disabled, file.nnOrder evaluates to null (VACUOUS) and rhizome-sample emits Custom Note Order Inactive")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I003 issue
  class P001,P002,P003 rejected
  class P013 accepted
  class P004,P005,P006,P007,P008,P009,P010,P011,P012,P014,P015 argument
  class C001,C002,C005 consequence
  class pro001,pro002,pro003,pro004,pro005,pro006,pro007,pro008,pro009 linkPro
  class con001,con002,con003,con004,con005,con006 linkCon

  ip004@{ animate: true }
  pro006@{ animate: true }
  pro007@{ animate: true }
  pro008@{ animate: true }
  pro009@{ animate: true }
  con006@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
  thus005@{ animate: true }
```

> _Note:_ `C003` / `thus003` (`Rev 1.0` `usesFileOrder` naming) was retired at `Rev 1.1`, and `C004` / `thus004` (`Rev 1.1` natural fallback policy) is retired at `Rev 1.2` in favor of `C005` / `thus005`.
