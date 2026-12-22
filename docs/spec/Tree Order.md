# Rhizome Vault Tree Order (`file.nnOrder` & `VaultTreeOrderIndex`): Specification

## Terminology

Obsidian terms such as note, folder, frontmatter, callout, and vault are assumed to be understood. Syntax elements and code symbols used in Rhizome are written as `inline code`. Defined domain terms are written in plain text using CamelCase.

- **QueryEligibleNote** is any `.md` vault note outside `TemplateDirectory` (`templatesFolder`, `partialsFolder`, `layoutsFolder`), outside `RhizomeSettings.excludedFolders`, outside `app.vault.configDir`, and without frontmatter opt-out `◊Rhizome: {"001": "Do not index or query."}`—matching `VaultIndexCoordinator.isIndexExcluded(path) === false`.
- **ProjectedFileInfo** is the deeply frozen `9`-field closed-world `file` metadata object (`NormalizedFileInfo` plus `readonly nnOrder: number | null`) attached to `VaultQueryMatch.file` by `projectVaultQueryMatch(doc, backlinks, nnOrder)` while leaving `NormalizedDocument.file` (`NormalizedFileInfo`, `8` intrinsic per-file fields folded into `coreDigest`) unchanged.
- **TreeOrderPort** (`src/ports/tree-order-port.ts`) is the hexagonal `@ports` interface supplying an immutable `TreeOrderConfigSnapshot` (`nnActive`, folder ordering maps, Folder Note rules, frontmatter rank key, and frontmatter title rules), synchronous `ensureSynced()` drift reconciliation, and `onChange(listener)` push subscriptions without coupling `src/core/**` to `obsidian` or third-party plugin internals.
- **TreeOrderConfigSnapshot** is the pure value snapshot emitted by `TreeOrderPort.getSnapshot()`, representing either Notebook Navigator's live reconciled ordering configuration (`nnActive: true`) or Rhizome's deterministic natural-order configuration (`nnActive: false`).
- **EffectiveSortName** is the resolved sort label used to break ties or order unranked siblings within a parent folder: a note's formatted frontmatter display name (when `nnActive === true` and `useFrontmatterMetadata === true`) falling back to `file.basename`, or an unordered subfolder's Folder Note frontmatter display name (when `nnActive === true`, `enableFolderNotes === true`, and `useFrontmatterMetadata === true`) falling back to `folder.name`.
- **VaultTreeOrderIndex** (`src/adapters/vault-tree-order-index.ts`) is the in-memory sidecar index maintained by `VaultIndexCoordinator` alongside `NormalizedDocumentCache`, `BacklinkIndex`, `ExportGraph`, and `TaskBlockIndex`, mapping every `QueryEligibleNote` path to its contiguous `1..N` tree rank and maintaining an incremental `xxhash64` digest.

---

## 1. Language Surface & 4VL Semantics (`file.nnOrder`)

### 1.1 Closed-World Field & Grammar Surface

`file.nnOrder` is a first-class closed-world scalar metadata field (`ObsidianPropertyType`: `'number'`, named explicitly to reflect Notebook Navigator custom binder order with natural `1..N` folder/filename fallback) available identically across `{% query %}`, Liquid template pipelines (`{{ ... }}`, `{% if %}`, `| sort:`, `| where:`, `| reject:`, `| has:`, `| window`, `| pick:`, `| table`, `| list`, `| group`, `| cumulative`, `| pivot`, `| json`), and standalone `` `◊ ...` `` inline expressions:

1. **Schema & grammar registration:**
   - Added to `FILE_SCALAR_FIELD_TYPES` (`nnOrder: 'number'`) in `src/core/search/collection-schema.ts` and `VIRTUAL_FILE_KEYS_LIST` in `src/core/templates/types.ts`.
   - Added to the Chevrotain `Subject` rule (`"file." ( "path" | "parent" | "name" | "basename" | "extension" | "created" | "modified" | "size" | "nnOrder" )`) in `src/core/search/parser.ts` (regenerating SVG railroad diagrams via `npm run docs:railroad`) and `@core` `CompletionRegistry` (`docs/spec/Editor Ergonomics and Autocomplete.md` §2.1, §2.3).
   - No shorthand alias exists for `file.nnOrder` (`file.ext`, `file.ctime`, and `file.mtime` remain the sole `file.*` template shorthands); pre-release `file.order` fails Pass 1 (`ERROR_UNKNOWN_FIELD` / `TEMPLATE_SYNTAX_ERROR`) with fix-it hint `Use 'file.nnOrder' instead of 'file.order'`.
2. **`ProjectedFileInfo` (`9` enumerable fields on `VaultQueryMatch.file`):**
   - `projectVaultQueryMatch(doc, backlinks, nnOrder)` attaches a frozen `ProjectedFileInfo` carrying the `8` intrinsic `NormalizedFileInfo` fields (`path`, `parent`, `name`, `basename`, `extension`, `created`, `modified`, `size`) plus enumerable `nnOrder: number | null`.
   - Default column discovery in `| table` and full serialization in `| json` over `VaultQueryMatch.file` include `nnOrder` automatically alongside the `8` intrinsic fields, while `{% frontmatter sourceNote %}` continues to copy only frontmatter-sourced user properties (`tags`, `aliases`, `cssclasses`, and user YAML keys), never `file.*`.
3. **Orthogonal manuscript & neighbor composition:**
   - **Manuscript compilation:** `{{ query.scenes | sort: file.nnOrder | content: exclude: ["title", "comments", "properties"] }}` compiles matched scene/chapter notes in exact binder/tree order with zero special-case `| content` or `| sort` flags.
   - **Sequence neighbor navigation:** `{% assign (query.scenes | sort: file.nnOrder | window) as nav %}` pins output-invisible `@prev` and `@next` scene neighbors (`null` at sequence boundaries) in exact tree order—and inside a chapter or scene note, `file.nnOrder < this.file.nnOrder` / `file.nnOrder > this.file.nnOrder` queries predecessor and successor notes directly.

### 1.2 Value Domain: `1..N` Contiguous Bijection vs. `null` (`VACUOUS`)

1. **Query-eligible vault notes (`1..N`):**
   - Across the `N` `QueryEligibleNote`s currently indexed in the vault (`N >= 0`), `file.nnOrder` forms a strict `1..N` bijection (`number`, integer `1 <= nnOrder <= N`, zero gaps, zero duplicates).
   - Every note inside `query.<name>` is by definition a `QueryEligibleNote` and therefore carries a crisp integer `file.nnOrder` in `1..N` (`2VL` `{TRUE, FALSE}` in query and filter comparisons; `file.nnOrder is null` is `FALSE` and `file.nnOrder is present` / `file.nnOrder is valid` is `TRUE`).
   - Every indexed host note (`this` in a reactive block or `` `◊ ...` `` span on a `QueryEligibleNote`, `@active` when the active note is a `QueryEligibleNote`, `from "<path>"` when `<path>` resolves to an existing `QueryEligibleNote`, existing-note `InsertBlock`s in `InsertTemplateAtSelections`, and existing-note `{% target ..., mode: "prepend" | "append" %}` `CreateBlock`s whose target note is a `QueryEligibleNote`) resolves `this.file.nnOrder` / `@active.file.nnOrder` to its live `1..N` integer rank.
   - Inside `| content` (and recursive `.md` transclusions up to depth `5`), synchronous embedded `` `◊ this.file.nnOrder` `` expressions evaluate against each source `QueryEligibleNote`'s live `1..N` rank before emission.
2. **Excluded & uncommitted virtual notes (`null` / `VACUOUS`):**
   - `file.nnOrder` resolves to `null` (never `0` or `-1`) whenever the note is not an indexed `QueryEligibleNote`:
     - **Index-excluded existing notes:** Notes inside `TemplateDirectory` (`templatesFolder`, `partialsFolder`, `layoutsFolder`), `RhizomeSettings.excludedFolders`, or carrying frontmatter `◊Rhizome: {"001": ...}` resolve `this.file.nnOrder` and `@active.file.nnOrder` to `null`.
     - **Uncommitted staged notes (`newNote` `CreateBlock`s & `@created`):** Virtual `ThisNote` snapshots synthesized via `buildStagedNormalizedDocument` (`existingDoc === undefined` in `NewNoteFromTemplate`, `NewNoteFromUnresolvedLink`, `CollectTemplateInputs`, and reactive `TemplateDirectory` previews) and staged virtual entries appended to `{{ @created }}` resolve `file.nnOrder` to `null`.
     - **Missing `from "<path>"` targets:** Continue to resolve `this` to `NULL_MATCH_PROTO` (`this.file === null`, `this.file.nnOrder` evaluates to `null`).
   - **4VL comparison safety on `null`:** When `this.file.nnOrder` is `null` (for example, previewing a template inside `templatesFolder` that runs `{% query prior %} #scene and file.nnOrder < this.file.nnOrder {% endquery %}`), comparing any note's `file.nnOrder` against `null` evaluates to `4VL VACUOUS` (retained by neither `{% query %}` nor `| where:`, and never falsely matching every vault note as `< 0` or `> 0` would). Epistemic checks remain crisp `2VL` (`this.file.nnOrder is null` $\to$ `TRUE`).

---

## 2. Deterministic 5-Step DFS Algorithm, Rank Extraction, & Fallback Ladder

### 2.1 Three-Rung Precedence Ladder

`computeVaultTreeOrder(docs, folders, config)` (`src/core/search/tree-order.ts`) computes `ReadonlyMap<string, number>` (`path -> 1..N`) in pure `@core` code using a three-rung precedence ladder:

1. **Rung 1 — Notebook Navigator custom folder & note order** (`config.nnActive === true`): Folder Notes (`#1`), frontmatter numeric ranks (`config.rankPropertyKey`), and explicit `folderChildOrder` / `folderTreeSortOverrides` / `folderSortOrder` subfolder ordering.
2. **Rung 2 — Notebook Navigator frontmatter display names** (`config.nnActive === true && config.useFrontmatterMetadata === true`): `EffectiveSortName` derived from `frontmatterNameField` + `frontmatterNameFormat` for note tie-breaking, unranked note sorting, and (when `enableFolderNotes === true`) unordered subfolder sorting.
3. **Rung 3 — Deterministic natural path/name order** (universal tie-breaker and full fallback when `config.nnActive === false`): Natural `Intl.Collator` (`{ numeric: true, sensitivity: 'base' }`, matching `getNaturalSortCollator` in `src/core/templates/sort-group-filters.ts`) over `folder.name` / `file.basename`, breaking final case/diacritic ties deterministically by code-point `file.path` / `folder.path` comparison (`a < b ? -1 : a > b ? 1 : 0`).

### 2.2 Per-Folder 5-Step Depth-First Traversal

Starting at the vault root folder (`path === ""`, parent key `'/'` in `folderChildOrder` and `folderTreeSortOverrides`) and recursing depth-first into non-excluded subfolders (pruning `app.vault.configDir`, `rhizomeFolder` excluded subtrees, and `RhizomeSettings.excludedFolders` subtrees up front so pruned subtrees cost zero traversal work), each visited folder `F` assigns consecutive increasing integer ranks in exact **5-step binder order**:

1. **Step 1 — Folder Note (`#1` in `F`):**
   - If `config.nnActive === true` and `config.enableFolderNotes === true`, resolve `F`'s Folder Note (§2.3). If that `.md` file exists as a direct child of `F` and is a `QueryEligibleNote` (applicable when `F` is a non-root folder, since vault root `""` has no folder name), emit it first as the opening binder overview of `F` and mark it emitted so Steps 2–3 do not emit it again.
2. **Step 2 — Ranked direct notes in `F`:**
   - Precompute `(rank, effectiveSortName)` once per remaining `QueryEligibleNote` whose `file.parent === F.path` in a single $O(k)$ pass before sorting so comparators read cached keys only (never re-scanning YAML frontmatter or re-evaluating `frontmatterNameFormat` inside `.sort()`).
   - Select those notes carrying a finite numeric `rank` (§2.4) and sort ascending by numeric `rank` (`a.rank - b.rank`), breaking ties by:
     1. Natural ascending comparison of precomputed note `EffectiveSortName` (§2.5),
     2. Natural ascending comparison of `file.basename`,
     3. Exact UTF-16 code-point ascending comparison of `file.path`.
3. **Step 3 — Unranked direct notes in `F`:**
   - Collect the remaining direct `QueryEligibleNote`s in `F` (`rank === null` from the Step-2 pass).
   - Sort ascending by:
     1. Natural ascending comparison of precomputed note `EffectiveSortName` (§2.5),
     2. Natural ascending comparison of `file.basename`,
     3. Exact UTF-16 code-point ascending comparison of `file.path`.
   - _(All direct notes in `F`—both ranked and unranked—are emitted before `F`'s subfolders so newly created unranked notes in a folder stay grouped with their sibling files rather than sinking below deep child folder trees.)_
4. **Step 4 — Explicitly ordered direct subfolders of `F` (DFS):**
   - When `config.nnActive === true`, look up `orderedNames = config.folderChildOrder[parentKey]` where `parentKey` is `'/'` for vault root (`F.path === ""`) and `F.path` otherwise (`"Novel/Act 1"`).
   - Note that `orderedNames` stores direct **child folder names** (`"Chapter 02"`, not full paths). Iterate `orderedNames` in listed array order (deduplicating repeated names in first-seen order and ignoring stale names that do not match an existing non-excluded direct subfolder of `F`), recursing DFS into each matched subfolder before advancing to the next sibling.
5. **Step 5 — Unordered direct subfolders of `F` (DFS):**
   - Collect all remaining non-excluded direct subfolders of `F` not visited in Step 4 and precompute each subfolder's `EffectiveSortName` (§2.5) once in $O(k)$ before sorting.
   - Determine folder sort direction `dir = (config.nnActive ? config.folderTreeSortOverrides[parentKey] ?? config.folderSortOrder : 'alpha-asc')` (`'alpha-asc'` or `'alpha-desc'`).
   - Sort remaining subfolders by natural comparison of precomputed folder `EffectiveSortName`—negating the primary and `folder.name` comparisons when `dir === 'alpha-desc'`—and breaking exact ties by ascending UTF-16 code-point `folder.path`.
   - Recurse DFS into each sorted subfolder in order.

Empty folders and folders containing zero `QueryEligibleNote` descendants neither consume rank integers nor leave gaps in `1..N`.

### 2.3 Folder Note Identification (`enableFolderNotes`)

When `config.nnActive === true` and `config.enableFolderNotes === true` on a non-root folder `F` (`F.name !== ""`):

1. **Markdown-only eligibility:** Only `.md` notes can be `QueryEligibleNote`s in Rhizome. If Notebook Navigator's `folderNoteType` is set to a non-Markdown type (such as Canvas or Base), no `.md` note in `F` is treated as a Folder Note.
2. **Expected basename resolution:**
   - Let `pattern = config.folderNoteNamePattern.trim()`.
   - When `pattern === ""`, the expected Folder Note basename is `F.name` (`${F.path}/${F.name}.md`).
   - When `pattern !== ""`, substitute `{{folder}}` (and `{folder}` if present; literal `pattern` when no placeholder token appears) with `F.name` to obtain `<expectedBasename>`, matching the direct child note `${F.path}/${expectedBasename}.md` (strip trailing `.md` from `pattern` first if authored with an extension).

### 2.4 Frontmatter Rank Extraction & Lingering-Index Semantics

1. **Raw YAML frontmatter only (`config.nnActive === true`):**
   - Let `targetKey = config.rankPropertyKey.trim()` (default `'sort_index'` when Notebook Navigator is active and its manual sort property key is unset/default). If `targetKey === ""` or `config.nnActive === false`, no notes receive Step-2 numeric ranks.
   - Inspect the note's **raw YAML frontmatter** keys in declaration order, matching `key.trim().toLowerCase() === targetKey.toLowerCase()` (first matching key wins). Inline prose properties (`%%.sort_index:: 1%%`, `[sort_index:: 1]`) are **ignored**—manual tree ranks are structural binder metadata owned by YAML frontmatter.
2. **Finite number parsing:**
   - If the raw frontmatter value is a JS `number` satisfying `Number.isFinite(val)`, use `val`.
   - If the raw frontmatter value is a `string`, let `trimmed = val.trim()`; if `trimmed !== ""` and `Number.isFinite(Number(trimmed))` (accepting negative numbers `-5`, `0`, integers `10`, and manual decimal insertions `1.5`), use `Number(trimmed)`.
   - All other values (`null`, booleans, arrays, objects, `NaN`, `±Infinity`, Hubbard `~...~` strings, ISO dates like `"2026-12-01"`) are treated as **unranked** (falling through cleanly to Step 3 with zero errors).
3. **Honored regardless of active UI sort mode (`defaultFolderSort` / `folderSortOverrides` ignored):**
   - Authors frequently establish narrative or structural order via `sort_index` in Notebook Navigator and then temporarily switch a folder's UI view to `modified-desc` while actively drafting scenes. `file.nnOrder` represents **structural binder order**, not transient UI recency: when `config.nnActive === true`, Step 2 **always** honors finite `rankPropertyKey` frontmatter values regardless of `defaultFolderSort` or `folderSortOverrides`, and ignores `pinnedNotes`.

### 2.5 Frontmatter Display Name Resolution (`useFrontmatterMetadata`)

When `config.nnActive === true`, `config.useFrontmatterMetadata === true`, and `config.frontmatterNameField.trim() !== ""`:

1. **Comma-separated case-insensitive key fallback:**
   - Split `config.frontmatterNameField` on `,`, trimming and discarding empty segments (`["title", "display_name"]`).
   - For each candidate key in order, find the first raw YAML frontmatter entry matching `key.trim().toLowerCase() === candidate.toLowerCase()`:
     - If its raw value is a `string` with `val.trim() !== ""`, select `rawName = val.trim()`.
     - If its raw value is an `Array`, select the first element that is a `string` with `el.trim() !== ""` as `rawName`.
     - Otherwise continue to the next candidate key.
   - If no candidate key yields a non-empty `rawName`, the note's `EffectiveSortName` falls back to `file.basename`.
2. **Clean-scope `frontmatterNameFormat` expansion:**
   - Let `fmt = config.frontmatterNameFormat` (default `'{{name}}'` when empty).
   - **Scope guard (`{{date...}}` fallback):** If `fmt` contains a `{{date` token (`/{{date(?::[^}]*)?}}/i`), Rhizome does **not** couple `@core` tree ordering to Moment.js or Periodic Notes date parsing; instead, `EffectiveSortName` uses unformatted `rawName` directly.
   - Otherwise, replace case-insensitive `{{name}}` with `rawName` and `{{filename}}` with `file.basename`. If the resulting trimmed string is non-empty, use it as `EffectiveSortName`; else fall back to `rawName`.
3. **Unordered subfolder `EffectiveSortName` (`getFolderSortName` parity):**
   - In Step 5, when **both** `config.enableFolderNotes === true` and `config.useFrontmatterMetadata === true`, an unordered subfolder `S` resolves its `EffectiveSortName` from `S`'s resolved Folder Note (§2.3, provided that `.md` note exists in the vault—even if not yet ranked, reading its raw YAML frontmatter via rules 1–2 above), falling back to `S.name` when `S` has no Folder Note or its Folder Note has no non-empty frontmatter display name.

---

## 3. Hexagonal `TreeOrderPort` & Clean-Room `NotebookNavigatorOrderAdapter`

### 3.1 Port Contract (`src/ports/tree-order-port.ts`)

`src/ports/tree-order-port.ts` defines the pure runtime-agnostic contract (zero `obsidian` imports):

```ts
export type FolderAlphaSortOrder = 'alpha-asc' | 'alpha-desc';

export interface TreeOrderConfigSnapshot {
	readonly nnActive: boolean;
	readonly rankPropertyKey: string;
	readonly folderSortOrder: FolderAlphaSortOrder;
	readonly folderChildOrder: Readonly<Record<string, readonly string[]>>;
	readonly folderTreeSortOverrides: Readonly<Record<string, FolderAlphaSortOrder>>;
	readonly enableFolderNotes: boolean;
	readonly folderNoteNamePattern: string;
	readonly folderNoteIsMarkdown: boolean;
	readonly useFrontmatterMetadata: boolean;
	readonly frontmatterNameField: string;
	readonly frontmatterNameFormat: string;
}

export interface TreeOrderPort {
	/** Returns the current immutable configuration snapshot. */
	getSnapshot(): TreeOrderConfigSnapshot;
	/**
	 * Performs an O(1) runtime check for third-party plugin enable/disable/reload
	 * or settings-initialization transitions; returns true iff the effective
	 * TreeOrderConfigSnapshot changed (and notifies subscribers when it did).
	 */
	ensureSynced(): boolean;
	/** Subscribes to configuration changes; returns an idempotent unsubscribe closure. */
	onChange(listener: () => void): () => void;
}
```

When `nnActive === false`, `DEFAULT_INACTIVE_TREE_ORDER_SNAPSHOT` sets `rankPropertyKey: 'sort_index'`, `folderSortOrder: 'alpha-asc'`, empty frozen null-prototype records (`Object.freeze(Object.create(null))`) for `folderChildOrder` and `folderTreeSortOverrides`, `enableFolderNotes: false`, `folderNoteNamePattern: ''`, `folderNoteIsMarkdown: true`, `useFrontmatterMetadata: false`, `frontmatterNameField: ''`, and `frontmatterNameFormat: '{{name}}'`.

### 3.2 Clean-Room Licensing Boundary (`MIT` vs. `GPL-3.0-or-later`)

Notebook Navigator (`johansan/notebook-navigator`) is licensed under **`GPL-3.0-or-later`**, whereas Rhizome is licensed under **`MIT`** (`package.json`):

1. **Strict clean-room rule:** Rhizome source files, test helpers, and specifications **must never** copy, vendor, or derive code or TypeScript declaration files (`notebook-navigator.d.ts`) from Notebook Navigator.
2. **Interoperability boundary:** `src/adapters/notebook-navigator-order-adapter.ts` is authored 100% from scratch in Rhizome using narrow structural `unknown` property narrowing and defensive runtime type guards over the host Obsidian `app.plugins` object at runtime, bundling `0` third-party bytes into `main.js`.
3. **Future public-API upgrade seam:** Notebook Navigator's public `nn.api` (`v2.0.0`) does not currently expose folder/note sort configuration. Because all NN Coupling is encapsulated behind `TreeOrderPort` inside a single `<250`-line adapter (`src/adapters/notebook-navigator-order-adapter.ts`), if a future Notebook Navigator release exposes official sort/order APIs on `nn.api`, `NotebookNavigatorOrderAdapter` can prefer `nn.api` first while retaining structural `nn.settings` fallback with zero changes to `@core`, `VaultTreeOrderIndex`, or user templates.

### 3.3 Runtime Structural Validation & In-Memory `nn.settings` Authority

`NotebookNavigatorOrderAdapter` inspects `(app as AppWithPlugins).plugins`:

1. **Activation gate:** Notebook Navigator is treated as active (`nnActive === true`) if and only if:
   - `plugins.enabledPlugins` is a `Set` containing `'notebook-navigator'`,
   - `nn = plugins.plugins?.['notebook-navigator']` is a non-null object,
   - `nn.hasStartedWithSettings !== false` — specifically, when `'hasStartedWithSettings' in nn`, `nn.hasStartedWithSettings === true` (ensuring Rhizome waits until NN finishes async IndexedDB/localStorage hydration rather than reading half-initialized boot defaults; if a future version omits `hasStartedWithSettings`, presence of a non-null `nn.settings` object suffices), and
   - `nn.settings` is a non-null plain object.
2. **Why in-memory `nn.settings` is authoritative (never reading `.obsidian/plugins/notebook-navigator/data.json`):**
   - Notebook Navigator supports per-device local-only `syncModes` for settings including `folderSortOrder`: when a user disables sync for a setting, NN deletes that key from `data.json` on disk and stores the authoritative value in vault-scoped `localStorage`, reconciling both into live `nn.settings` in memory. Reading `data.json` from disk would both add unnecessary disk I/O and misread local-only settings.
3. **Defensive field normalization:**
   - Every property read off `nn.settings` is validated defensively with runtime type checks (never assuming internal NN shapes):
     - `rankPropertyKey`: non-empty string `manualSortPropertyKey` (or `'sort_index'` when absent/non-string).
     - `folderSortOrder`: `'alpha-desc'` when `nn.settings.folderSortOrder === 'alpha-desc'`, else `'alpha-asc'`.
     - `folderChildOrder`: copies own entries (explicitly dropping `'__proto__'`, `'constructor'`, and `'prototype'` keys) whose value is `Array.isArray(v)` into a frozen `Object.create(null)` record of frozen `string[]` arrays (filtering elements to `typeof item === 'string'`) so folder names such as `constructor` or `toString` never hit `Object.prototype` properties or mutate prototypes.
     - `folderTreeSortOverrides`: copies own entries (dropping `'__proto__'`, `'constructor'`, and `'prototype'` keys) whose value is `'alpha-asc'` or `'alpha-desc'` into a frozen `Object.create(null)` record.
     - `enableFolderNotes`: `nn.settings.enableFolderNotes === true`.
     - `folderNoteNamePattern`: `typeof nn.settings.folderNoteNamePattern === 'string' ? nn.settings.folderNoteNamePattern : ''`.
     - `folderNoteIsMarkdown`: `true` unless `typeof nn.settings.folderNoteType === 'string'` and its lowercase value is neither `'markdown'` nor `'md'`.
     - `useFrontmatterMetadata`: `nn.settings.useFrontmatterMetadata === true`.
     - `frontmatterNameField` & `frontmatterNameFormat`: validated strings defaulting to `''` and `'{{name}}'`.
   - Snapshots are compared by deterministic structural fingerprint (`xxhash64`) so unrelated NN UI settings changes (colors, pane widths, icon packs, `pinnedNotes`, `defaultFolderSort`, `folderSortOverrides`) return `false` without triggering `VaultTreeOrderIndex` recomputation.

### 3.4 Hybrid Push Listener + $O(1)$ Pull Lifecycle (`onLayoutReady` .. `onunload`)

Because Obsidian community plugins load in user-dependent order and users can enable, disable, or hot-reload Notebook Navigator mid-session without restarting Obsidian, `NotebookNavigatorOrderAdapter` combines push registration with $O(1)$ lazy pull verification:

1. **Push subscription (`registerSettingsUpdateListener`):**
   - When `NotebookNavigatorOrderAdapter` binds to a live `nn` plugin instance exposing `typeof nn.registerSettingsUpdateListener === 'function'`, it registers listener ID `'rhizome-tree-order'`. NN invokes this callback synchronously on folder drag-and-drop reorders, manual sort updates, settings UI toggles, and `onExternalSettingsChange()`.
   - Whenever Rhizome unbinds from a previous `nn` instance (because NN was disabled or reloaded with a new object reference) or when `NotebookNavigatorOrderAdapter.dispose()` runs during `RhizomePlugin.onunload()`, it calls `nn.unregisterSettingsUpdateListener('rhizome-tree-order')` inside a `try/catch` guard and clears its retained `boundPluginRef` so zero closures leak into Notebook Navigator across reload cycles.
2. **$O(1)$ `ensureSynced()` pull guard:**
   - `ensureSynced()` checks whether `plugins.enabledPlugins.has('notebook-navigator')`, `plugins.plugins['notebook-navigator'] === boundPluginRef`, and `nn?.hasStartedWithSettings` match the currently bound state:
     - If the plugin instance changed (e.g., NN finished loading after Rhizome, or the user toggled/reloaded NN in Settings → Community plugins), `ensureSynced()` unregisters from any stale `boundPluginRef`, binds `'rhizome-tree-order'` on the new instance if present, recomputes the `TreeOrderConfigSnapshot` fingerprint, and—if the snapshot fingerprint changed—notifies `onChange` listeners.
   - `VaultIndexCoordinator` invokes `treeOrderPort.ensureSynced()` after `workspace.onLayoutReady`, on vault file/metadata mutations, before query execution passes (`VaultQueryRunner`), and before one-time `TemplateTrigger` runs (`NewNoteFromTemplate`, `InsertTemplateAtSelections`, `NewNoteFromUnresolvedLink`, `CollectTemplateInputs`). When NN is steady, `ensureSynced()` is three pointer/boolean checks ($O(1)$, zero allocations).

---

## 4. Sidecar `VaultTreeOrderIndex`, Coordinator Wiring, & `usesFileNnOrder` Invalidation

### 4.1 Zero Churn in `NormalizedDocumentCache`

1. **`NormalizedFileInfo` remains `8` intrinsic fields:**
   - Adding a note `00-Preface.md` at the top of a `5,000`-note vault shifts `file.nnOrder` for all `5,000` downstream notes from `k` to `k + 1`. Storing `nnOrder` inside `NormalizedDocument.file` would invalidate `coreDigest` and re-clone `5,000` `deepFreeze` document objects on a `1`-file edit.
   - Keeping `nnOrder` in sidecar `VaultTreeOrderIndex`—mirroring `BacklinkIndex` (`src/adapters/backlink-index.ts`)—leaves `NormalizedDocumentCache` `O(1)` per edited file while recomputing the entire `5,000`-note rank map in memory in `< 2 ms` with zero disk reads and zero `NormalizedDocument` allocations.
2. **`VaultTreeOrderIndex` state & `digest()`:**
   - Holds `orderByPath: ReadonlyMap<string, number>` (`size === count(QueryEligibleNote)`), `orderDigest: string` (`16`-char lowercase hex `xxhash64` over sorted `(path, nnOrder)` pairs + `nnActive` flag), and `hasSortIndexProperty(): boolean` (delegating in $O(1)$ to `FrontmatterTypeTracker` for case-insensitive `'sort_index'`).
   - Exposes `getOrder(path: string): number | null` (`orderByPath.get(path) ?? null`), `size: number`, and `digest(): string`.
3. **Evaluation & projection threading:**
   - `DocumentEvaluationContext` (`src/core/search/evaluator.ts`, `scalar-expr-eval.ts`, and `tests/helpers/oracle/`) adds optional `getFileNnOrder?: ((path: string) => number | null) | undefined` alongside `getBacklinks`. When evaluating `Subject` `file.nnOrder` on a candidate `NormalizedDocument`, the evaluator reads `ctx.getFileNnOrder ? ctx.getFileNnOrder(doc.file.path) : null` (falling back to `(doc.file as { nnOrder?: number | null }).nnOrder ?? null` in standalone unit fixtures).
   - `projectVaultQueryMatch(doc, backlinks, nnOrder)` attaches `ProjectedFileInfo` (`{ ...doc.file, nnOrder }`, frozen) when constructing `VaultQueryMatch` objects for `query.<name>`, `this`, `@active`, and `| content` source contexts.

### 4.2 `VaultIndexCoordinator` Topological Update & Relevance Filtering

`VaultIndexCoordinator` (`docs/spec/Architecture and Code Health Specification.md` §2.5) updates `VaultTreeOrderIndex` in deterministic topological order (`NormalizedDocumentCache` $\to$ `BodyScanCache` $\to$ `BacklinkIndex` $\to$ `ExportGraph` $\to$ `TaskBlockIndex` $\to$ `VaultTreeOrderIndex`) **before** firing consumer invalidations:

1. **Events that recompute `VaultTreeOrderIndex`:**
   - Initial boot hydration and `plugin.rebuildIndex()`.
   - `create`, `delete`, and `rename` of any `.md` file or folder (when either old or new path is non-excluded, or when folder hierarchy changes under `nnActive === true` Folder Note / `folderChildOrder` rules).
   - Live `RhizomeSettings` updates to `rhizomeFolder` or `excludedFolders`.
   - `TreeOrderPort.onChange` notifications (NN folder drag-and-drop, sort setting edits, or NN enable/disable transitions).
   - `MetadataCache` `'changed'` on a `.md` file **only** when at least one tree-order-relevant input for that file changed compared to its previous cached frontmatter order signature:
     1. Index eligibility flipped (e.g., frontmatter `◊Rhizome` `"001"` added or removed),
     2. Extracted numeric rank under `snapshot.rankPropertyKey` changed (when `nnActive === true`), or
     3. Extracted `EffectiveSortName` under `snapshot.frontmatterNameField` / `frontmatterNameFormat` changed (when `nnActive === true && useFrontmatterMetadata === true`).
   - Ordinary prose body edits, inline property edits, task edits, `file.modified` / `file.size` updates, and unrelated YAML frontmatter edits skip `VaultTreeOrderIndex` recomputation in $O(1)$.
2. **Digest-gated downstream notification:**
   - Even when `VaultTreeOrderIndex` recomputes, downstream consumers are notified **only** if `newOrderDigest !== prevOrderDigest` (or `nnActive` flipped while `hasSortIndexProperty()` is true, updating fallback diagnostics).

### 4.3 Selective `usesFileNnOrder` Consumer & `ExportValueCache` Invalidation

To guarantee that vaults not using `file.nnOrder` pay **zero** reactive re-render cost when files are added, renamed, or dragged in Notebook Navigator:

1. **Static Pass-1 `usesFileNnOrder: boolean` detection & IndexedDB persistence:**
   - Pass-1 query compilation (`QueryExecutionPlan.usesFileNnOrder`), template AST analysis (`ParsedRhizomeTemplate.usesFileNnOrder`, propagating across `{% layout %}` and `{% render %}` trees), inline `` `◊ ...` `` expression parsing, and `BodyScanCache` `CodeblockExportSummary.usesFileNnOrder` (`ProducerCodeblock.usesFileNnOrder` in `ExportGraph`) set `usesFileNnOrder = true` whenever an AST references `file.nnOrder` (directly as `Subject` `file.nnOrder`, `this.file.nnOrder`, `@active.file.nnOrder`, `<var>.file.nnOrder`, or via whole-`file` inspection such as `{{ note.file | json }}` / `{{ note.file | table }}`).
   - Adding `CodeblockExportSummary.usesFileNnOrder` to `PersistedBodyScanRecord` increments `SCANNER_SCHEMA_VERSION` (`7` $\to$ `8`, following `4` $\to$ `5` in `Chunk 5.0`, `5` $\to$ `6` in `Chunk 5.5c`, and `6` $\to$ `7` in `Chunk 5.5d1`) in `src/adapters/body-scan-idb.ts` (`docs/spec/Exports and Imports.md` §2.2) so `onupgradeneeded` drops pre-`5.5e` body-scan records rather than hydrating `usesFileNnOrder: undefined` on cold boot.
2. **Targeted consumer wakeup when `orderDigest` changes:**
   - `ActiveQueryRoster`: schedules debounced refreshes **only** on mounted `rhizome` / `rhizome-sample` codeblocks whose `ParsedRhizomeTemplate.usesFileNnOrder === true` (or that transitively import from an invalidated `ProducerCodeblock`).
   - `InlineHostResolver`: refreshes open workspace notes hosting `` `◊ ...` `` spans **only** when at least one inline span in that note has `usesFileNnOrder === true` (or reads an invalidated `@import.*` path).
   - `ExportGraph` & `ExportValueCache` (`docs/spec/Exports and Imports.md` §2.1, §2.3, §3.3): when `orderDigest` changes, evicts cached values for `ProducerCodeblock`s where `producer.usesFileNnOrder === true` (and on `vault.on('rename')`, invalidates a renamed producer's cached export when `producer.usesThisFile || producer.usesFileNnOrder`), fanning out breadth-first to downstream consumers.

---

## 5. Diagnostics & `rhizome-sample` Explain Integration

### 5.1 Fallback Mode (`nnActive === false`) & Stale-`sort_index` Warning

When Notebook Navigator is not installed, disabled, or not yet initialized (`nnActive === false`), Rhizome computes `file.nnOrder` deterministically via Rung 3 (natural folder/file order) and **ignores** `sort_index` frontmatter keys rather than silently trusting potentially unmaintained numbers after manual file moves.

To adhere to Principle #2 (_Judge, don't sentence — inform, don't block_) without spamming vaults that never used Notebook Navigator, Rhizome emits a fallback warning **if and only if**:

1. A query, template, or inline expression evaluates `file.nnOrder` (`usesFileNnOrder === true`),
2. `snapshot.nnActive === false`, **and**
3. `treeOrderIndex.hasSortIndexProperty() === true` ($O(1)$ `FrontmatterTypeTracker` check confirming at least one indexed note in the vault carries a `sort_index` frontmatter property).

When all three conditions hold:

1. **Deduplicated `LoggerPort` warning (zero unredacted vault prose):**
   - Logs once per transition into fallback state (`warn` level, reset if `nnActive` becomes `true` and later transitions back to `false`):
     - `message`: `'Notebook Navigator is inactive while sort_index frontmatter exists; file.nnOrder is using natural folder and file order.'`
     - `meta`: `{ source: 'query.nnOrder', count: treeOrderIndex.size }` (containing purely structural counts and zero vault paths, note titles, or property values outside `‼️...‼️`).
2. **`rhizome-sample` `Things to Check` notice (plain Obsidian language, zero internal jargon):**
   - In `Query <name>` (`Things to Check`, when the query AST uses `file.nnOrder`) and/or `Template Walkthrough` (`Things to Check`, when template steps use `file.nnOrder` without an already-flagged query), emits a `1.`-numbered item:
     - ``**Custom Order Inactive (`sort_index` Ignored)**: Notes in this vault have a `sort_index` frontmatter property, but the Notebook Navigator plugin is not enabled. `file.nnOrder` used natural folder and file name order (`1` to `<N>`) instead of `sort_index`.``
     - ``**Fix**: Enable **Notebook Navigator** in **Settings → Community plugins** if you want `file.nnOrder` to follow your custom folder order, folder notes, and `sort_index` values.``

### 5.2 `Query <name>`, `Template Walkthrough`, & `Concepts Reference` (`tree-order`)

All user-facing walkthrough and concept prose in `rhizome-sample` follows `.kilo/skill/user-documentation/SKILL.md` anti-jargon rules—never mentioning `TreeOrderPort`, `VaultTreeOrderIndex`, `ProjectedFileInfo`, `FrontmatterTypeTracker`, `4VL`, or `VACUOUS`:

1. **`Query <name>` (`How Notes Match`):**
   - Describes `file.nnOrder` predicates in plain binder terms (e.g., `` `file.nnOrder < this.file.nnOrder` checks that the note appears earlier in vault folder and note order than the current note (`#<K>`) ``, or explains when previewing an unsaved template in `templatesFolder` that `this.file.nnOrder` has no vault position yet so comparisons against `this.file.nnOrder` match `0` notes during preview).
2. **`Template Walkthrough` (`Steps`):**
   - Phrases `| sort: file.nnOrder` (`asc` / `desc`) as sorting notes in **vault folder and note order** (noting whether custom Notebook Navigator order or natural folder/file order is currently active).
3. **`Concepts Reference` (`tree-order` → `Custom Folder & Note Order (file.nnOrder)`):**
   - Triggered whenever a `rhizome-sample` block's query or template AST references `file.nnOrder`:
     - **Whole-vault reading order (`1` to `N`)**: Numbers every searchable Markdown note in the vault from `1` to `N`—walking each folder's notes before stepping into its subfolders—so `| sort: file.nnOrder | content` compiles scenes or chapters in binder order and `| sort: file.nnOrder | window` links `@prev` and `@next` neighbors.
     - **Notebook Navigator integration**: When Notebook Navigator is enabled, `file.nnOrder` honors each folder's Folder Note first (`#1` in that folder), then notes carrying a numeric `sort_index` in YAML frontmatter (even while viewing a folder by modified date), then remaining notes in that folder, and then custom-ordered subfolders (`folderChildOrder`)—using configured frontmatter display names when enabled.
     - **Natural order fallback**: When Notebook Navigator is not installed or disabled, `file.nnOrder` falls back automatically to natural alphabetical order (`Chapter 2` before `Chapter 10`) across folders and file names and ignores `sort_index`.
     - **Templates & excluded folders**: Unsaved template previews and notes inside excluded or template folders are outside the searchable vault order, so their `file.nnOrder` is `null`.

---

## 6. Conformance Properties & Live-Obsidian BDD Verification Strategy

### 6.1 Unit & `fast-check` Property Invariants (`tests/properties/tree-order.property.ts`)

1. **`TO-P1` — Strict `1..N` Bijection & Exclusion Invariant:** For any generated vault tree of folders, `QueryEligibleNote`s, excluded notes (`TemplateDirectory`, `excludedFolders`, `◊Rhizome` `"001"`), non-`.md` files, and any `TreeOrderConfigSnapshot`, `orderByPath.size === eligibleCount`, the image of `orderByPath` is `{1, 2, ..., eligibleCount}`, and every non-eligible path resolves `getOrder(path) === null`.
2. **`TO-P2` — Subtree Interval Contiguity:** For every folder `F` whose subtree contains $k \ge 1$ `QueryEligibleNote`s, the set of `file.nnOrder` ranks assigned to all `QueryEligibleNote`s inside `F` (direct notes and all non-excluded descendant folders) forms a single contiguous integer interval $[a, a + k - 1]$ with zero interleaving from outside `F`.
3. **`TO-P3` — Intra-Folder 5-Step Monotonicity:** Within every folder `F`, `order(FolderNote(F)) < order(RankedDirectNote(F)) < order(UnrankedDirectNote(F)) < order(OrderedSubfolderDescendant(F)) < order(UnorderedSubfolderDescendant(F))` whenever the respective sets are non-empty, and `r1 < r2 => order(n1) < order(n2)` for all finite numeric frontmatter ranks (including negative, `0`, and decimal values, regardless of `defaultFolderSort`).
4. **`TO-P4` — Fallback Equivalence & Order-Input Independence:** When `nnActive === false`, arbitrary mutations to `sort_index` frontmatter values, `folderChildOrder`, or `frontmatterNameField` leave `orderByPath` and `digest()` byte-for-byte identical to natural folder/basename DFS order.
5. **`TO-P5` — Incremental vs. Full-Rebuild Digest Equivalence:** Across random sequences of `create`, `delete`, `rename`, frontmatter `changed`, `excludedFolders` updates, and `TreeOrderConfigSnapshot` transitions applied through `VaultIndexCoordinator`, `treeOrderIndex.digest()` equals the digest of a fresh `rebuildIndex()` pass at every step (also enforced in `Chunk 6.1` Soak Oracle 3; see `docs/spec/Live Obsidian Testing and Soak Specification.md` §5.3).

### 6.2 Live-Obsidian BDD Verification (`tests/obsidian/features/tree-order.feature`)

Live-Obsidian `.feature` scenarios verify end-to-end behavior inside `Test/` using Stage 0's Rung-3 harness (`tests/obsidian/probes/`):

1. **Non-destructive synthetic NN stubbing:** Live BDD steps exercise both active-NN custom order and inactive-NN fallback inside `Test/` via a scoped test stub or `TreeOrderPort` override on `app.plugins`—recording pre-test state in `beforeEach` and restoring exact plugin/listener state and trashing `Test/` fixtures in `afterEach`—**never** modifying the user's real `.obsidian/plugins/notebook-navigator/data.json`.
2. **Required scenarios:**
   - Compiling multi-folder acts/chapters/scenes via `{{ query.scenes | sort: file.nnOrder | content }}` with a Folder Note (`#1`), decimal/negative `sort_index` overrides, unranked trailing scenes, custom `folderChildOrder`, and `useFrontmatterMetadata` titles.
   - Sequence neighbor navigation via `| sort: file.nnOrder | window` (`@prev` / `@next`) and host-relative `file.nnOrder > this.file.nnOrder` queries, plus verifying `this.file.nnOrder is null` (`0` false matches) inside a `templatesFolder` `CreateBlock` preview.
   - Live reactive update on simulated `registerSettingsUpdateListener` folder reorder (verifying blocks with `usesFileNnOrder === true` re-render while unrelated blocks do not) and clean listener unregistration on unload.
   - Fallback mode (`nnActive === false`) when `Test/` notes contain `sort_index`: verifying natural folder/basename output, `rhizome-sample` `Things to Check` warning + `Concepts Reference` (`Custom Folder & Note Order (file.nnOrder)`), and `LoggerPort` `query.nnOrder` warning redaction safety.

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
  P017 thus004@---> C004("(Rev 1.1)<br/>ActiveQueryRoster, InlineHostResolver, and ProducerCodeblock track usesFileNnOrder for selective invalidation")
  P016 thus005@---> C005("(Rev 1.1)<br/>file.nnOrder maps QueryEligibleNotes to 1..N (null on excluded/virtual notes); Pass 1 hints file.order -> file.nnOrder")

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
  class C001,C004,C005 consequence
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
  thus005@{ animate: true }
```

> _Note:_ `C002` / `thus002` and `C003` / `thus003` (`Rev 1.0` `file.order` / `usesFileOrder` naming) are retired at `Rev 1.1` in favor of `C004` / `thus004` and `C005` / `thus005`; retired IDs are never reused.

### `I002` — Per-Folder 5-Step Binder Traversal & Lingering `sort_index` Semantics

```mermaid
flowchart TD
  I002{{"(Rev 1.0)<br/>Issue: How should Folder Notes, frontmatter-ranked notes,<br/>unranked notes, subfolders, and UI sort overrides<br/>combine into a single binder order?"}}

  I002 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Gate sort_index on active folderSortOverrides<br/>and place unranked direct notes after subfolders"])
  I002 ip002@==> P002(["ACCEPTED<br/>(Rev 1.0)<br/>5-step per-folder DFS (Folder Note -> Ranked -> Unranked<br/>-> Ordered Subfolders -> Unordered Subfolders) always honoring rank"])

  P002 win001@-- "wins over" --> P001

  P001 pro001@-- "+" --> P003["(Rev 1.0 - benefit)<br/>Mirrors transient UI recency sorts when a user<br/>switches a folder pane to modified-desc"]
  P001 con001@-. "-" .-> P004["(Rev 1.0 - cost)<br/>Switching a folder to modified-desc while drafting<br/>scrambles compiled manuscript chapter order"]
  P001 con002@-. "-" .-> P005["(Rev 1.0 - cost)<br/>Every prose save mutates file.modified and churns<br/>file.order across active editing sessions"]
  P001 con003@-. "-" .-> P006["(Rev 1.0 - cost)<br/>Trailing unranked notes in Act 1 sink below<br/>all chapters and scenes inside Act 1 subfolders"]

  P002 pro002@-- "+" --> P007["(Rev 1.0 - benefit)<br/>Preserves author's lingering frontmatter sort_index<br/>even while browsing recently edited scenes in NN"]
  P002 pro003@-- "+" --> P008["(Rev 1.0 - benefit)<br/>Folder Note #1 + Ranked + Unranked direct notes stay<br/>together as a folder's opening matter before subfolders"]
  P002 pro004@-- "+" --> P009["(Rev 1.0 - benefit)<br/>Accepting negative, zero, and decimal YAML numbers<br/>supports quick manual insertions without renumbering"]
  P002 con004@-. "-" .-> P010["(Rev 1.0 - cost)<br/>Ignores transient UI-only pinnedNotes and<br/>date-based folderSortOverrides"]

  P007 thus001@---> C001("(Rev 1.0)<br/>VaultIndexCoordinator ignores file.modified edits for tree order and ignores defaultFolderSort / folderSortOverrides")
  P008 thus002@---> C002("(Rev 1.0)<br/>Every folder subtree occupies a contiguous [a, a+k-1] slice with Folder Note at a")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I002 issue
  class P001 rejected
  class P002 accepted
  class P003,P004,P005,P006,P007,P008,P009,P010 argument
  class C001,C002 consequence
  class pro001,pro002,pro003,pro004 linkPro
  class con001,con002,con003,con004 linkCon

  ip002@{ animate: true }
  pro002@{ animate: true }
  pro003@{ animate: true }
  pro004@{ animate: true }
  con004@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
```

### `I003` — Clean-Room Runtime `TreeOrderPort` & Stale-`sort_index` Fallback Policy

```mermaid
flowchart TD
  I003{{"(Rev 1.0)<br/>Issue: How should MIT-licensed Rhizome integrate with<br/>GPL-3.0 Notebook Navigator and behave when<br/>Notebook Navigator is disabled or absent?"}}

  I003 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Read .obsidian/plugins/notebook-navigator/data.json<br/>from disk or honor sort_index when NN is off"])
  I003 ip002@==> P002(["REJECTED<br/>(Rev 1.0)<br/>Return file.order = null across all notes<br/>whenever Notebook Navigator is not active"])
  I003 ip003@==> P003(["ACCEPTED<br/>(Rev 1.0)<br/>Clean-room TreeOrderPort over live nn.settings +<br/>natural 1..N fallback with conditional sort_index warning"])

  P002 win001@-- "wins over" --> P001
  P003 win002@-- "wins over" --> P002

  P001 pro001@-- "+" --> P004["(Rev 1.0 - benefit)<br/>Works without inspecting app.plugins<br/>runtime objects in memory"]
  P001 con001@-. "-" .-> P005["(Rev 1.0 - cost)<br/>Misses local-only syncModes settings (folderSortOrder)<br/>deleted from data.json and stored in localStorage"]
  P001 con002@-. "-" .-> P006["(Rev 1.0 - cost)<br/>Honoring unmaintained sort_index when NN is off<br/>silently misorders folders reorganized in core Files"]

  P002 pro002@-- "+" --> P007["(Rev 1.0 - benefit)<br/>Never guesses order when custom<br/>navigation plugin is absent"]
  P002 con003@-. "-" .-> P008["(Rev 1.0 - cost)<br/>Breaks shared manuscript templates (| sort: file.order)<br/>for users who organize with numbered filenames"]

  P003 pro003@-- "+" --> P009["(Rev 1.0 - benefit)<br/>Live nn.settings + registerSettingsUpdateListener +<br/>ensureSynced() reflect local-only and drag updates instantly"]
  P003 pro004@-- "+" --> P010["(Rev 1.0 - benefit)<br/>Clean-room structural port/adapter keeps MIT bundle<br/>free of GPL-3.0 declarations or copied code"]
  P003 pro005@-- "+" --> P011["(Rev 1.0 - benefit)<br/>Natural 1..N fallback works out of the box while warning<br/>in Things to Check & LoggerPort if stale sort_index exists"]
  P003 con004@-. "-" .-> P012["(Rev 1.0 - cost)<br/>Couples single adapter to undocumented nn.settings<br/>until nn.api exposes sort metadata"]

  P009 thus001@---> C001("(Rev 1.0)<br/>NotebookNavigatorOrderAdapter never reads NN data.json and unregisters 'rhizome-tree-order' on unload")
  P010 thus002@---> C002("(Rev 1.0)<br/>Zero copied types or helpers from johansan/notebook-navigator anywhere in Rhizome")
  P011 thus004@---> C004("(Rev 1.1)<br/>Fallback ignores sort_index and warns only when usesFileNnOrder && !nnActive && FrontmatterTypeTracker has sort_index")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I003 issue
  class P001,P002 rejected
  class P003 accepted
  class P004,P005,P006,P007,P008,P009,P010,P011,P012 argument
  class C001,C002,C004 consequence
  class pro001,pro002,pro003,pro004,pro005 linkPro
  class con001,con002,con003,con004 linkCon

  ip003@{ animate: true }
  pro003@{ animate: true }
  pro004@{ animate: true }
  pro005@{ animate: true }
  con004@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
  thus004@{ animate: true }
```

> _Note:_ `C003` / `thus003` (`Rev 1.0` `usesFileOrder` naming) is retired at `Rev 1.1` in favor of `C004` / `thus004`.
