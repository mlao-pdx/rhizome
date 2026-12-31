# Rhizome Architecture and Code Health: Specification

## Terminology

Obsidian terms such as note, frontmatter, workspace leaf, editor, and vault are assumed to be understood. Code symbols, CLI scripts, and configuration paths are written as `inline code`. Defined architectural terms are written in plain text using CamelCase.

- **HexagonalBoundary** is the compile-time and lint-enforced separation between pure domain logic (`src/core/**`) and port contracts (`src/ports/**`) on the inside, and Obsidian, CodeMirror 6, DOM, and IndexedDB runtime integrations (`src/adapters/**`, `src/ui/**`, `src/settings.ts`, `src/main.ts`) on the outside.
- **GodModule** is a source module (`> 700` lines with multiple orthogonal responsibilities) where unrelated concerns—such as AST parsing, runtime evaluation, cache invalidation, DOM mounting, or diagnostic formatting—are coupled in one file and increase regression risk when modified.
- **RatchetCeiling** is the per-file maximum line count enforced by `scripts/check-code-health.mjs`: `<= 350` lines for all newly created and unlisted `src/**/*.ts` modules (targeting `200–300` lines per `AGENTS.md`), paired with a monotonically decreasing ceiling table for legacy oversized files.
- **IdbConnection** is the shared IndexedDB lifecycle helper (`src/adapters/idb-connection.ts`) managing bounded-timeout connection opening (`1,500 ms`), failed-promise reset on error/block/timeout, and deterministic `db.close()` disposal on plugin unload across all IndexedDB-backed stores.
- **VaultPropertyTypeStore** is the single plugin-owned adapter (`src/adapters/vault-property-type-store.ts`) maintaining the in-memory `PropertyTypeRegistry` and timezone-keyed `ResolvedEngineConfig` derived from `${app.vault.configDir}/types.json` via `Vault.adapter.stat` (`mtime` + `size`) invalidation, using public Obsidian APIs exclusively.
- **VaultIndexCoordinator** is the dedicated lifecycle and reconciliation adapter (`src/adapters/vault-index-coordinator.ts`) extracted from `src/main.ts` to own vault boot hydration, symmetric file-event invalidation/eviction (`create`, `modify`, `delete`, `rename`, `MetadataCache` `changed`/`resolve`), and `__DEV__` quiescence tracking while keeping `src/main.ts <= 250` lines.
- **CodeBlockMountController** is the shared reactive fence lifecycle controller (`src/adapters/codeblock-mount-controller.ts`) unifying `rhizome` and `rhizome-sample` codeblock orchestration behind typed flavor strategies so mount, abort, Pass-1 caching, crash-sentinel probation, preview partitioning, and `ActiveQueryRoster` subscriptions exist in exactly one implementation.
- **BoundedLruMap** is the zero-dependency capacity-bounded least-recently-used map (`src/core/cache/bounded-lru-map.ts`) required for every module- or instance-scoped memoization cache keyed by dynamic vault content, user expressions, or formatting options.
- **SmellAuditGate** is the mandatory stage-boundary architectural review (`5.4r`, `5.6r`, `P.1`, `A.1`, `T.4`, and `D.2`, backed by `.kilo/command/audit-architecture.md`, `npm run check:health`, and from `5.6r` onward `npm run check:knip`) verifying that recent feature work introduced zero boundary leaks, lifecycle leaks, AST mutability hazards, dead exports, CSS theme violations, or anti-jargon regressions before advancing.

### Baseline Audit Traceability (`M1`–`M6`, `S1`–`S5`)

| ID   | Category & Root Cause                                                                                              | Normative Section | Scheduled Chunk |
| :--- | :----------------------------------------------------------------------------------------------------------------- | :---------------- | :-------------- |
| `M1` | Blocking `await Promise.all(startupTasks)` in `onload()` + unshared/unbounded IndexedDB open promises              | §2.1, §2.2        | `Chunk 4.1r1`   |
| `M2` | Repeated/divergent `.obsidian/types.json` reads, empty-config initial inline pass, missing `ContentPort` injection | §2.4              | `Chunk 4.1r2`   |
| `M3` | ESLint flat-config `files: ['src/**/*.ts']` silently overwriting `src/core/**` & `src/ports/**` import bans        | §1.1, §4.1        | `Chunk 4.1r1`   |
| `M4` | Historical `versions.json` preservation contract + internal port jargon in `interactive-tags.ts` user diagnostics  | §1.3, §3.4        | `Chunk 4.1r1`   |
| `M5` | Multi-step open-editor `replaceRange` breaking single-Undo, post-unload logger timers, & mock-accommodation casts  | §1.2, §2.3, §3.2  | `Chunk 4.1r1`   |
| `M6` | Unbounded module-global `Intl`/formatter `Map`s, per-call `IdentCtor` lookup, & unguarded `liquidjs` private hooks | §3.4, §3.5, §4.1  | `Chunk 4.1r1`   |
| `S1` | Duplicated ~800-line reactive mount/abort/sentinel/roster state machines across `rhizome` & `rhizome-sample`       | §3.3              | `Chunk 4.1r3`   |
| `S2` | `src/main.ts` bloat + asymmetric `rename`/`resolve` cache eviction & `hasExtraHashSubscriber()` checks             | §2.5              | `Chunk 4.1r2`   |
| `S3` | Mutable Pass-2 query fields on `ParsedRhizomeTemplate.env` requiring `parsedTemplateRenderChains` `WeakMap` locks  | §3.1              | `Chunk 4.1r2`   |
| `S4` | Multi-concern `> 800`–`1,940` LOC GodModules in templates (`4.1r2`), codeblocks (`4.1r3`), & search/cache (`5.4r`) | §3.1, §3.3, §4.1  | `4.1r2`–`5.4r`  |
| `S5` | Differential test oracles (`oracle*.ts`) exported from `@core/search` & ad-hoc `as unknown as App` unit-test stubs | §1.2, §4.1        | `Chunk 4.1r1`   |

---

## 1. Module, Bundle, & Test-Fake Boundaries

### 1.1 Hexagonal ESLint Flat-Config Ordering (`M3`)

1. **Flat-config rule-replacement hazard:** In ESLint 9 flat configs (`eslint.config.mts`), a later config object matching a superset glob (`files: ['src/**/*.ts']`) **replaces**—rather than merges—any rule of the same name (`no-restricted-imports`, `no-restricted-globals`, `no-restricted-properties`) defined in an earlier config object (`files: ['src/core/**/*.ts', 'src/ports/**/*.ts']`), and vice versa when a narrower block follows a broader block.
2. **Mandatory config ordering and rule union:**
   - The broad `files: ['src/**/*.ts']` block banning test-only shims (`fake-indexeddb`, `fake-indexeddb/*`) and ambient V8 `Temporal` access MUST appear **before** the narrower `files: ['src/core/**/*.ts', 'src/ports/**/*.ts']` block.
   - The `files: ['src/**/*.ts']` block MUST configure `no-restricted-globals` (`Temporal`) and `no-restricted-properties` (`globalThis.Temporal`, `window.Temporal`) with an actionable message instructing authors to `import { Temporal } from '@js-temporal/polyfill'` (preventing Chromium/Electron native `globalThis.Temporal` vs. pinned polyfill `chinese` era-year and `instanceof` branding divergence; see [`Task Management.md`](./Task%20Management.md) §4.3.4, §6 `I004`). If `no-restricted-globals` or `no-restricted-properties` is ever also declared on the later `core`/`ports` block, that narrower block MUST carry the full union of restricted globals/properties so flat-config rule replacement never clears the `Temporal` ban.
   - Because the narrower `core`/`ports` block overrides `no-restricted-imports` for those directories, its `patterns` array MUST carry the **complete union** of restricted imports:
     - `obsidian` and `obsidian/*`
     - `@codemirror/*`
     - `fake-indexeddb` and `fake-indexeddb/*`
     - Relative adapter/UI paths (`../adapters/**`, `../../adapters/**`, `../../../adapters/**`, `../ui/**`, `../../ui/**`, `../../../ui/**`, `../main`, `../../main`, `../settings`, `../../settings`) and path aliases resolving outside `@core/*` / `@ports/*`.
   - Suppressing `no-restricted-imports`, `no-restricted-globals`, or `no-restricted-properties` via inline `eslint-disable` comments in `src/**` is prohibited.
3. **Config regression test:** A unit test (`tests/unit/eslint-boundary-config.test.ts`) MUST invoke `ESLint.calculateConfigForFile()` against representative paths (`src/core/search/evaluator.ts`, `src/ports/logger-port.ts`, and `src/adapters/body-scan-idb.ts`) and assert that all banned import groups and ambient `Temporal` restrictions (`no-restricted-globals` / `no-restricted-properties`) remain active in effective rule resolution.

### 1.2 Production Bundle Purity & Shared Typed Test Fakes (`M5`, `S5`)

1. **Zero test oracles inside `src/**`:** Differential reference evaluators (`oracle.ts`, `oracle-scalar-expr.ts`, and any future reference/model evaluators) belong exclusively under `tests/helpers/oracle/` and MUST NOT reside in `src/**` or be re-exported from `src/core/**/index.ts`.
2. **Test-only hook discipline:** Production modules MUST NOT expose `*ForTesting` mutators or internal state dumpers unless they are either pure zero-cost read-only accessors required by architectural contracts or strictly gated behind `if (__DEV__)` so `esbuild` tree-shakes them to `0` bytes in production `main.js`.
3. **Zero mock-accommodating casts in `src/**`:** Production adapters and UI classes MUST code strictly against documented Obsidian (`obsidian@^1.14.4` / runtime `minAppVersion: "1.15.1"`), CodeMirror 6, and standard DOM types. The following anti-patterns are banned in `src/**`:
   - Synthetic test properties on production objects (e.g., `(file as { mockPath?: string }).mockPath`).
   - Optional-method structural casts working around incomplete unit-test stubs on standard APIs (e.g., `(vault as { getAllFolders?: ... })`, `(workspace as { getLeaf?: ... })`, `typeof el.createEl === 'function'`).
4. **Shared realistic test fakes (`tests/helpers/`):** Unit tests requiring `App`, `Vault`, `MetadataCache`, `FileManager`, `Workspace`, `Editor`, or Obsidian DOM helpers (`createEl`, `createDiv`, `createSpan`, `addClass`, `empty`) MUST instantiate shared, typed, behaviorally faithful fakes from `tests/helpers/` rather than inline `{ ... } as unknown as App` casts.
5. **Seam-level testability without visibility leakage (`I003`):** Contract-first unit tests (`.kilo/skill/selective-tdd/SKILL.md`) MUST target public `@core` entry points, `@ports` contracts, and shared `tests/helpers/` fakes rather than exporting module-internal helper functions solely for micro-tests, preventing fragile internal coupling across `< 350`-LOC module splits and dead-export churn under `knip` (§4.2).

### 1.3 Historical `versions.json` Compatibility Invariant (`M4`)

1. **Immutable historical entries:** `versions.json` is Obsidian's append-only map from each **already-released** plugin `version` to the `minAppVersion` required at that release (`"0.2.0": "1.14.0"`). Existing keys for tagged releases MUST NEVER be retroactively edited or deleted when `manifest.json`'s `minAppVersion` advances (`"1.15.1"`).
2. **Automated release append:** `version-bump.mjs` appends `"<nextVersion>": manifest.minAppVersion` (e.g., `"0.3.0": "1.15.1"`) atomically when `npm run release` cuts the next version tag.

---

## 2. Lifecycle, Persistence, & Vault Coordination Contracts

### 2.1 Non-Blocking `Plugin.onload()` (`M1`)

1. **Synchronous `onLayoutReady` trap:** When a user enables or reloads a plugin inside an already-open Obsidian workspace, `app.workspace.onLayoutReady(cb)` invokes `cb` **synchronously** inside the `onload()` call stack. Awaiting vault-wide reconciliation or IndexedDB hydration inside `onload()` blocks Obsidian's UI thread and violates `AGENTS.md` (_Keep startup light; avoid long-running tasks during `onload`_).
2. **Fire-and-track startup rule:** `Plugin.onload()` MUST register commands, views, post-processors, editor extensions, and event listeners synchronously and return without awaiting full-vault `reconcileVaultBodies()` or background hydration. Asynchronous boot tasks MUST:
   - Guard every continuation against plugin unload (`signal.aborted` / `disposed` check).
   - Catch and route unexpected errors through `LoggerPort` without unhandled promise rejections.
   - Register with `trackDevPromise(...)` under `if (__DEV__)` so `devFlushAndSettle()` deterministically awaits full startup quiescence in live-Obsidian BDD and soak suites.

### 2.2 Shared `IdbConnection` Lifecycle (`M1`)

All IndexedDB adapters—`BodyScanIdbStore` (`src/adapters/body-scan-idb.ts`), `RenderSentinelIdbStore` (`src/adapters/render-sentinel-idb.ts`), and Stage `5.5c` `ExportGraph` persistence—MUST delegate connection management to `IdbConnection` (`src/adapters/idb-connection.ts`):

1. **Bounded open timeout (`1,500 ms`):** `open()` races `indexedDB.open(name, version)` against a `1,500 ms` timer (cleared on settle). If `onblocked` fires or the timer expires, `open()` rejects with a typed timeout/blocked error so callers fall back cleanly to in-memory operation without hanging queries or renders.
2. **Self-healing promise reset:** On `request.onerror`, `request.onblocked`, `db.onversionchange`, or open timeout, `IdbConnection` MUST clear its cached `dbPromise = null` (and close any late-arriving `IDBDatabase` handle) so a transient lock during boot does not permanently poison the store for the rest of the session.
3. **Deterministic unload disposal:** `IdbConnection.close()` sets `disposed = true`, aborts new `open()` calls immediately, closes any resolved `IDBDatabase` (`db.close()`), and closes any in-flight `open()` result the instant it resolves.

### 2.3 Post-Unload `ObsidianLoggerAdapter.dispose()` Gate (`M5`)

1. **Unload ordering hazard:** Obsidian may invoke child `MarkdownRenderChild.onunload()` callbacks _after_ `Plugin.onunload()` has already flushed logs and cleared plugin timers. Any log entry emitted during late child teardown would otherwise schedule a new untracked `window.setTimeout` flush timer that outlives the unloaded plugin.
2. **Disposal contract:** `ObsidianLoggerAdapter.dispose()` MUST cancel any pending flush timer, perform one final best-effort flush if buffered entries exist, and set `disposed = true`. Once `disposed === true`, `scheduleFlush()` and new timer allocations MUST be strict no-ops.

### 2.4 Public-API `VaultPropertyTypeStore` (`M2`)

`VaultPropertyTypeStore` (`src/adapters/vault-property-type-store.ts`) is the **sole** reader of `${app.vault.configDir}/types.json`:

1. **Public Obsidian APIs only:** Reads `${app.vault.configDir}/types.json` exclusively via `app.vault.adapter.stat(typesPath)` and `app.vault.adapter.read(typesPath)`. Reliance on undocumented internal `app.metadataTypeManager` methods or events is prohibited.
2. **`stat`-gated caching:** Caches the parsed `PropertyTypeRegistry` alongside `{ mtime: number; size: number }` from `adapter.stat(typesPath)` plus a timezone-keyed `BoundedLruMap<string, ResolvedEngineConfig>` (capacity `64`).
   - Calling `ensureFresh()` stats `typesPath` and skips `adapter.read` + `JSON.parse` whenever `(mtime, size)` match the cached snapshot (treating missing `types.json` as an empty registry with sentinel `{ mtime: -1, size: -1 }`).
   - Invalid checks trigger on debounced workspace window-focus / metadata-change ticks and unconditionally (`forceReload()`) on **Rebuild index** and vault-config changes.
3. **Boot ordering & subscriber broadcast:**
   - Initial hydration (`await propertyTypeStore.ensureFresh()`) completes **before** `VaultIndexCoordinator` marks the vault ready or runs initial `InlineHostResolver` / `ActiveQueryRoster` passes, eliminating empty-config first-render races.
   - Whenever the effective `PropertyTypeRegistry` digest changes, `VaultPropertyTypeStore` notifies registered subscribers (`NormalizedDocumentCache`, `InlineHostResolver`, `ActiveQueryRoster`, and `createRhizomeEditorExtension` via CM6 compartment/state dispatch) so live `.obsidian/types.json` edits propagate to queries, `◊` spans, and CM6 lint diagnostics without reloading the plugin.
4. **Universal `ContentPort` injection:** Every `createObsidianContentPort(...)` call site (reactive codeblocks, `rhizome-sample`, one-time `template-runner`, and headless `ExportValueCache`) MUST receive `propertyTypeStore.getEngineConfig(timeZone)` so embedded `` `◊ ...` `` evaluation inside `| content` uses identical Rung-1/Rung-2 property coercion.

### 2.5 `VaultIndexCoordinator` & Symmetric Event Invalidation (`S2`)

1. **`src/main.ts` ceiling (`<= 250` lines):** `src/main.ts` is restricted to `RhizomePlugin` lifecycle wiring (`onload`, `onunload`, `addCommand`, `registerView`, `registerEditorExtension`, `registerEditorSuggest`, `registerMarkdownCodeBlockProcessor`, `registerMarkdownPostProcessor`, and `addSettingTab`). Index state machines, file-watcher routing, and `__DEV__` settle tracking live in `VaultIndexCoordinator` (`src/adapters/vault-index-coordinator.ts`).
2. **Single exclusion & eviction predicate:** `isIndexExcluded(path)` (`rhizomeFolder` template/log/partial/layout exclusions + `settings.excludedFolders` + `RhizomeDoNotIndex: true` opt-out) MUST live in one shared helper invoked identically across initial scan, `create`, `modify`, `delete`, `rename`, `MetadataCache` `changed`, `MetadataCache` `resolve`, and live Settings updates.
3. **Symmetric subscriber invalidation:** Across `changed`, `delete`, `rename` (both `oldPath` and `file.path`), and `resolve`:
   - `NormalizedDocumentCache`, `BodyScanCache` (including Plane-2 `ProseScanPlane`), `BacklinkIndex`, and (from Stage `5.5c`/`5.5d`/`5.5e`/`5.5f`) `ExportGraph`, `TaskBlockIndex`, `VaultTreeOrderIndex`, and `MentionIndex` update in deterministic topological order before notifying consumers (`NotebookNavigatorOrderAdapter` also unregisters `'rhizome-tree-order'` idempotently on unbind and `onunload()`; see [`Tree Order.md`](./Tree%20Order.md) §3.4, §4.2 and [`Prose Hierarchy and Mentions.md`](./Prose%20Hierarchy%20and%20Mentions.md) §4.2).
   - Consumer wakeups MUST check **both** `activeQueryRoster.hasExtraHashSubscriber()` (including `contentReadPaths` and `from "<path>"` host pins) and `inlineHostResolver.hasActivePath(...)` symmetrically on `rename` and `resolve`, matching `modify`/`changed`, while gating `VaultTreeOrderIndex`-triggered consumer wakeups and `ExportValueCache` evictions strictly by `usesFileNnOrder` and `orderDigest` change (with `VaultTreeOrderIndex` itself recomputed on every relevant event) and gating Plane-2 `ProseScanPlane` / `MentionIndex` consumer wakeups and cold-boot IDB hydration strictly by `usesProse` / `usesMentions`.

### 2.6 Multi-Device Sync Safety (`PluginDataStore` & `onExternalSettingsChange`) & Vault-Scoped Local Storage (`Chunk 5.6r`)

1. **Corrupt or half-synced `data.json` clobber guard:** When cloud sync providers (Obsidian Sync, iCloud Drive, Dropbox) deliver a truncated/unreadable `data.json` or `loadData()` throws/returns a non-null non-object corrupted payload, `PluginDataStore` MUST log through `LoggerPort` (`source: 'datastore'`) and refuse to overwrite `data.json` with `defaultSettings`—preserving the user's synced settings file until a valid payload arrives or the user explicitly changes a setting after recovery.
2. **Live external settings reload (`Plugin.onExternalSettingsChange`):** `RhizomePlugin` MUST implement `onExternalSettingsChange()` (serialized against `PluginDataStore`'s write queue and guarded against `disposed` / unload) to reload `data.json`, diff `RhizomeSettings` (`rhizomeFolder`, `excludedFolders`, `collapsePlainComments`, `newNoteDefaultFolderRung`, `newNoteFallbackFolder`, `templateMappings`, `templateCommandIds`, and diagnostic flags), evict/reconcile affected caches (`NormalizedDocumentCache`, `BodyScanCache`, `ExportGraph`, `InlineHostResolver`, `ActiveQueryRoster`, and dynamic `RhizomeCommand` palette registrations), and keep `PluginDataStore.cached` fresh so late-arriving Obsidian Sync updates are never overwritten by stale in-memory state.
3. **Prohibition on cross-vault `window.localStorage`:** Browser `window.localStorage` and `globalThis.localStorage` share one origin across **every** Obsidian vault on the device. Any future device-local state MUST use Obsidian's vault-scoped `app.loadLocalStorage(key)` / `app.saveLocalStorage(key, value)` APIs; direct `localStorage` property/global access in `src/**` is banned by `eslint.config.mts` and `scripts/check-code-health.mjs`.

---

## 3. Template State Isolation, Editor Atomicity, Codeblock Controller, & Memory Bounds

### 3.1 Immutable `ParsedRhizomeTemplate` & `TemplateTargetState` Ownership (`S3`, `S4`)

1. **Root cause eliminated:** Storing per-render Pass-2 query execution state (`payload`, `uncutQueryPaths`, `lazyCutoffCallouts`, `lazyQueryNames`, `runLazyQuery`) on `ParsedRhizomeTemplate.env` mutated a cached Pass-1 parse artifact during async Pass-2 renders, previously forcing a `WeakMap` render-serialization mutex (`parsedTemplateRenderChains`) to prevent concurrent renders of the same template from corrupting each other's query results.
2. **Per-render isolation invariant:**
   - All mutable Pass-2 query and target state MUST reside exclusively on `TemplateTargetState` (`rootScope[TEMPLATE_TARGET_STATE_SYMBOL]`), instantiated fresh per render pass.
   - `ParsedRhizomeTemplate` (AST tokens, static Pass-1 diagnostics, query wave plan, and static symbol metadata) MUST be **deeply immutable** once returned from Pass 1, allowing unrestricted concurrent Pass-2 renders (e.g., multiple reactive panes, `rhizome-sample` + live block, or Stage `5.5c` `ExportValueCache` fan-out) with **zero** `WeakMap` render locks (`parsedTemplateRenderChains` is deleted).
3. **`template-engine.ts` decomposition (`S4`):** Split `src/core/templates/template-engine.ts` into single-responsibility modules each `<= 350` lines:
   - `template-diagnostics-format.ts` — diagnostic formatting, line/column mapping, and user-facing callout rendering.
   - `liquid-factory.ts` — configured `Liquid` instance construction, tag/filter registration, and kernel patch installation.
   - `template-pass1.ts` — Pass-1 static AST walk, loop/scope validation, and immutable `ParsedRhizomeTemplate` assembly.
   - `template-pass2.ts` — Pass-2 `TemplateTargetState` allocation, wave execution, budget enforcement, and output rendering.
   - `template-engine.ts` — thin public facade (`<= 200` lines) composing Pass 1 and Pass 2.

### 3.2 Single-Undo Open-Editor Mutations (`M5`)

1. **Single-transaction rule:** Whenever Rhizome mutates a file that is currently open in an active Markdown `Editor`—including multi-marker `prepend` / `append` / `["prepend", "append"]` commits in `commitEditsToExistingTargetFile` (`src/adapters/template-target-resolver.ts`), `InsertTemplateAtSelections` (`changeByRange`), typing aids, and lint quick-fixes—all edits for that user action MUST be dispatched as a **single** atomic transaction (`editor.transaction({ changes, selection })` or CM6 single `TransactionSpec` with offsets computed against the pre-edit document snapshot).
2. **Prohibition on looped `replaceRange`:** Calling `editor.replaceRange(...)` inside a loop over multiple markers or selections is prohibited because each call pushes a separate CodeMirror undo history entry, leaving the note partially mutated on a single `Mod+Z`.
3. **Closed-file mutations:** Edits to vault files with no open Markdown editor MUST use `app.vault.process(file, fn)` for body text and `app.fileManager.processFrontMatter(file, fn)` for YAML frontmatter.

### 3.3 Shared `CodeBlockMountController` (`S1`, `S4`)

`rhizome` (`src/adapters/rhizome-codeblock.ts`) and `rhizome-sample` (`src/adapters/rhizome-sample-workbench.ts`) MUST share a single `CodeBlockMountController` (`src/adapters/codeblock-mount-controller.ts`):

1. **Centralized lifecycle responsibilities (implemented once):**
   - `MarkdownRenderChild` mount/unmount registration and `AbortController` generation cancellation on re-render or unload.
   - Opening-fence parsing (`from "<path>"`, `TabMode`) and Pass-1 `ParsedRhizomeTemplate` cache lookup + `fenceDiagnostic` merge.
   - Fatal Pass-1 template/partial/layout reset and rename subscriptions.
   - `RenderSentinelStore` pre-render arm, crash quarantine callout + retry button, and post-render probation clear.
   - `isTemplatePreview` (`isPathInTemplateFolders` — `templates/`, `partials/`, and `layouts/` when fence `from "<path>"` is omitted — + Stage `4.2` ephemeral preview snapshot) partitioning.
   - `waitForVaultReady()` gating, remount `CodeBlockRenderCache` fast hits, `contentReadPaths` hash tracking, and `ActiveQueryRoster` registration/cleanup.
2. **Flavor strategy boundary (`<= 350` lines per module):** `rhizome` and `rhizome-sample` supply thin typed `CodeBlockFlavorStrategy` implementations responsible only for flavor-specific query sampling (`sampleLimit` / linked-note retention) and DOM projection (single-region rendered Markdown + hover **Copy Markdown** button vs. two-region `Sample preview` + `Explain Walkthrough` stack).

### 3.4 Bounded Caches, Hot-Path Allocation, & Anti-Jargon Copy (`M4`, `M6`)

1. **`BoundedLruMap<K, V>` (`src/core/cache/bounded-lru-map.ts`):**
   - Implements $O(1)$ `get` (promoting entry recency), `set` (evicting oldest entry when `size > maxEntries`), `has`, `delete`, `clear`, and `size` over standard `Map` insertion order with zero third-party dependencies.
   - Every cache keyed by user-authored strings, locales, timezones, number/duration format options, regexes, or classifier selectors MUST use `BoundedLruMap` with an explicit documented capacity (`64`–`512` entries) rather than an unbounded `new Map()`.
2. **Parse-time constructor hoisting:** `rhizome-context-scope.ts` MUST resolve internal `IdentCtor` / prototype references once at module/engine initialization rather than inspecting prototype chains per property access.
3. **Anti-jargon user copy:** Runtime and Pass-1 messages surfaced in modals, callouts, notices, or `@codemirror/lint` tooltips (including `src/core/templates/interactive-tags.ts` when interactive input is unavailable in the current execution mode) MUST describe the authoring situation in plain Obsidian terms (e.g., _"Interactive prompts (`{% prompt %}` and `{% suggest %}`) only run when creating or inserting from a template, or via Collect template inputs."_) and MUST NEVER mention internal TypeScript identifiers (`InputPort`, `TemplateRuntimeContext`, `ContentPort`, `TemplateTargetState`, Drop class names, or symbol names).

### 3.5 Pinned `liquidjs` Kernel-Patch Contract Suite (`M6`)

1. Because Rhizome patches `liquidjs@10.31.0` prototypes and token fast paths (`Expression.prototype.evaluate`, `Filter.prototype.render`, `Context.prototype.findScope`, `PropertyAccessToken.literalPath`, `TimeLimiter.check`, and custom `TokenKind.FilteredValue` `.content` fast paths), `tests/unit/liquidjs-kernel-contract.test.ts` MUST assert the existence, arity, synchronous non-iterator return path (`!isIterator(res)`), and field shapes of every touched `liquidjs` surface.
2. Any future `liquidjs` version upgrade MUST run `liquidjs-kernel-contract.test.ts` first so upstream internal renames fail loudly with pinpoint assertions rather than silent behavioral regressions.

---

## 4. Automated Code-Health Ratchet (`scripts/check-code-health.mjs`) & Dead-Code Gate (`knip`)

`npm run check:health` executes `node scripts/check-code-health.mjs` (zero third-party dependencies; added to `package.json` `scripts`, enforced locally via `verify:push` and in `.github/workflows/lint.yml` and `.github/workflows/release.yml` in `Chunk 4.1r1`, and extended in `Chunk 5.6r`). It exits `1` on any violation across five deterministic checks:

### 4.1 The Five Mechanical Checks (`check:health`)

1. **Module line-count budget & downward ratchet:**
   - **Default cap:** Every `.ts` file under `src/**` not listed in `LEGACY_FILE_CEILINGS` or `STRUCTURAL_EXEMPTIONS` MUST be **`<= 350` lines** (physical `\n`-split line count). Authors should target `200–300` lines per `AGENTS.md`; `350` is the hard mechanical ceiling preventing creeping growth.
   - **Downward ratchet (`LEGACY_FILE_CEILINGS`):** Existing files currently exceeding `350` lines are recorded with their exact line-count ceiling at the time `4.1r1` lands (and reduced in `4.1r2`, `4.1r3`, and `5.4r`).
     - If a listed file's line count **exceeds** its recorded ceiling by even `1` line, `check:health` **fails**—preventing further accretion in legacy modules.
     - If a listed file shrinks to **`<= 350` lines**, `check:health` **fails** until its entry is deleted from `LEGACY_FILE_CEILINGS` (permanently locking it under the default `350`-line cap).
     - If a listed file shrinks by **`>= 25` lines** while remaining `> 350`, `check:health` **fails** with the exact lower ceiling value to commit, ensuring decomposed lines can never silently grow back.
   - **Documented structural exemptions (`STRUCTURAL_EXEMPTIONS`):** Reserved strictly for third-party library architectures where splitting a single class across files is unsupported or counterproductive—initially only `src/core/search/parser.ts` (Chevrotain `CstParser` requires all grammar rules as methods/fields initialized inside one subclass constructor, capped by an explicit structural ceiling). Adding an entry requires user sign-off and an inline architectural rationale.
2. **Module-global mutable collection scan:**
   - Scans top-level (depth-0) declarations in `src/**/*.ts` for `new Map(` and `new Set(`.
   - Permits immutable lookup tables typed as `ReadonlyMap` / `ReadonlySet` initialized with static array literals and `new BoundedLruMap(`.
   - Rejects any unapproved module-global mutable `Map` or `Set` that could accumulate vault/session state across plugin unload/reload cycles.
3. **Hexagonal boundary, ambient-global, & mock-leak scan:**
   - Rejects any `*oracle*` file inside `src/**` or re-export from `src/**/index.ts`.
   - Rejects banned mock-accommodation tokens (`mockPath`, `as { getAllFolders`, `as { getLeaf`, `*ForTesting` outside `if (__DEV__)` or explicit pure-accessor allowlist), insecure PRNG tokens (`Math.random` — banned in `Chunk 5.5h` / `5.6r` so CodeQL `js/insecure-randomness` stays permanently green and `| draw` uses `globalThis.crypto.getRandomValues` exclusively), ambient V8 `Temporal` tokens (`globalThis.Temporal`, `window.Temporal`), and cross-vault browser `localStorage` tokens (`localStorage`, `window.localStorage`, `globalThis.localStorage`; added in `Chunk 5.6r`) across `src/**/*.ts`.
   - Verifies `eslint.config.mts` places the `src/core/**/*.ts` + `src/ports/**/*.ts` `no-restricted-imports` block _after_ `src/**/*.ts` with all required banned patterns and `Math.random` / ambient `Temporal` / `localStorage` restrictions present.
4. **Manifest, `package.json`, & `versions.json` invariants:**
   - Verifies `manifest.json` `version === package.json` `version`, valid SemVer syntax on all keys/values, exact `x.y.z` pins (no `^` or `~`) on `package.json` `dependencies`, `^` carets (`~` on `typescript`) on `devDependencies`, absence of `save-exact=true` in `.npmrc`, and intact historical release entries (`"0.2.0": "1.14.0"`) in `versions.json`.
5. **Zero-dependency `styles.css` theme & selector hygiene (`Chunk 5.6r`):**
   - Strips CSS `/* ... */` comments and scans `styles.css` without adding external CSS linter dependencies, rejecting:
     - Hardcoded color literals (`#hex`, `rgb(...)`, `hsl(...)`; allowing `rgb(var(--color-*-rgb))` and `rgba(var(--color-*-rgb), <alpha>)` Obsidian theme-variable compositions) so every Rhizome surface honors active Light/Dark and community themes natively.
     - `!important` declarations.
     - `:has(...)` relational pseudo-classes that trigger expensive layout recalculations inside CodeMirror 6 Live Preview and large virtualized/rendered DOM subtrees.

### 4.2 Cross-Module Dead-Code & Dependency Gate (`knip`, `Chunk 5.6r`)

Because `<350`-line GodModule decompositions frequently leave behind orphaned helper exports, unreferenced files, or unlisted transitive imports that intra-file `noUnusedLocals` cannot see, `Chunk 5.6r` installs `knip` (`^` in `devDependencies`, `0` runtime bytes in `main.js`) governed by `.kilo/skill/knip/SKILL.md` and `knip.json`:

1. **Complete graph configuration (`knip.json`):** Explicitly teaches Knip about Rhizome's entry frontier (`src/main.ts`, `esbuild.config.mjs`, `version-bump.mjs`, `scripts/*.mjs`, `tests/obsidian/probes/**/*.ts`, and `tests/obsidian/steps/**/*.ts`—appending `tests/obsidian/soak/**/*.ts` in `Chunk 6.1` once that directory exists so Knip emits zero empty-glob configuration hints) and all three Vitest configs (`vitest.config.ts`, `vitest.properties.config.ts`, `vitest.obsidian.config.ts`) while leveraging Knip's built-in TypeScript, Vitest, ESLint, Prettier, Husky, `lint-staged`, and GitHub Actions plugins with zero extra plugin packages.
2. **CI & push enforcement:** `npm run check:knip` (`knip --no-progress`) enforces `"error"` on unused `files`, `dependencies`, `unlisted` dependencies, `binaries`, `unresolved` imports, value `exports`, cross-file `types`, and `duplicates`, running in `verify:push`, `.github/workflows/lint.yml`, `.github/workflows/release.yml`, and Step 2 of `/audit-architecture`.

---

## 5. Stage-Boundary Smell Re-Assessment Protocol (`/audit-architecture`)

At every scheduled `SmellAuditGate` (`Chunk 5.4r`, `Chunk 5.6r`, `Chunk P.1`, `Chunk A.1`, `Chunk T.4`, and `Chunk D.2`)—and whenever `.kilo/command/audit-architecture.md` is invoked on demand—all modules added or modified since the previous gate are audited against this 8-point rubric (including `< 350` LOC per `src/core/docx/*.ts` module, zero `obsidian` / DOM `Image`/`Canvas` / `node:*` imports in `src/core/docx/**`, and `0` runtime npm dependencies for Track `D`; see [`Docx Export.md`](./Docx%20Export.md) §3.1, and 1:1 `docs/api/rhizome.d.ts` signature parity for Track `A`; see [`Public API.md`](./Public%20API.md) §2.1):

| #   | Dimension                               | Pass Criteria (Zero Must-Fix Violations)                                                                                                                                                                                                                             |
| :-- | :-------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `1` | **Hexagonal & Fake Hygiene**            | Zero `obsidian`, `@codemirror/*`, DOM, or `fake-indexeddb` imports in `src/core/**` and `src/ports/**`; zero test oracles or mock-accommodating casts in `src/**`; unit tests use typed fakes from `tests/helpers/`.                                                 |
| `2` | **Lifecycle, Sync, & Unload Symmetry**  | `Plugin.onload()` remains non-blocking; `onExternalSettingsChange()` reconciles synced `data.json` edits without clobbering corrupt files; zero `window.localStorage`; every listener, observer, timer, `AbortController`, API lease, and `IdbConnection` cleans up. |
| `3` | **Single Source of Truth & Coherence**  | Zero duplicate `.obsidian/types.json` readers outside `VaultPropertyTypeStore`; zero ad-hoc fence/comment regex scanners bypassing Unified Scanner or `resolveEditorZone`; symmetric exclusion & subscriber predicates across `rename`.                              |
| `4` | **Concurrency & AST Immutability**      | Cached Pass-1 ASTs, compiled query plans, and `CompletionRegistry` tables carry zero per-render mutable fields; async operations validate generation tokens / `AbortSignal` after every `await` before mutating DOM or caches.                                       |
| `5` | **Memory, Canvas, & Hot-Path Bounds**   | Every dynamic memoization map uses `BoundedLruMap` or is strictly bounded by live vault-file count with delete/rename eviction; zero disk reads on CM6 / `EditorSuggest` input; offscreen `<canvas>` rasterizers enforce `<= 16.7 MP` pixel-area & timeout guards.   |
| `6` | **Editor Undo & Vault Safety**          | Multi-range / multi-marker edits on open Markdown editors execute in a single Undo transaction (`editor.transaction` / `changeByRange`); closed-file edits use `Vault.process()` / `FileManager.processFrontMatter()`; zero outside-vault I/O.                       |
| `7` | **Anti-Jargon & CSS Theme Compliance**  | Modals, callouts, notices, settings descriptions, and lint diagnostics follow sentence case and `.kilo/skill/user-documentation/SKILL.md` anti-jargon rules; `styles.css` contains zero `#hex`, `!important`, or `:has()` selectors.                                 |
| `8` | **Module Cohesion & Dead-Code Hygiene** | `npm run check:health` and (from `5.6r`+) `npm run check:knip` pass with zero dead files/exports/unlisted deps; new modules stay `<= 350` lines (`200–300` target) with one clear responsibility and zero copy-pasted lifecycles.                                    |

Any **Must-Fix Blocker** uncovered by a `SmellAuditGate` MUST be reproduced by a failing regression test first (unless the violation is purely static or compile-time, such as dead exports, line-count ceilings, or hardcoded CSS literals) and resolved at its architectural root cause before the gate's chunk can be marked complete (§6 `I003`).

---

## 6. Decision Records

### `I001` — Scheduling Refactorings & Preventing Architectural Drift Across Feature Stages

```mermaid
flowchart TD
  I001{{"(Rev 1.0)<br/>Issue: How should Rhizome remediate baseline architectural smells<br/>and prevent God-module or lifecycle regressions across Stages 4–6<br/>and Post-Core Tracks P & T?"}}

  I001 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Fold opportunistic cleanups inline<br/>into feature chunks without gates"])
  I001 ip002@==> P002(["REJECTED<br/>(Rev 1.0)<br/>Stop-the-world upfront split of every<br/>large module before Chunk 4.2"])
  I001 ip003@==> P003(["REJECTED<br/>(Rev 1.0)<br/>Seam-aligned r-chunks (4.1r1–4.1r3, 5.4r, 5.6r)<br/>+ check:health downward ratchet + 8-point smell gates (incl. /release)"])
  I001 ip004@==> P015(["ACCEPTED<br/>(Rev 1.1)<br/>Seam-aligned r-chunks & stage-boundary smell gates only;<br/>keep /release & preversion strictly on packaging & stamped-doc gates"])

  P002 win001@-- "wins over" --> P001
  P003 win002@-- "wins over" --> P002
  P015 win003@-- "wins over" --> P003

  P001 pro001@-- "+" --> P004["(Rev 1.0 - benefit)<br/>Zero new rows added to<br/>Phased Implementation.md"]
  P001 con001@-. "-" .-> P005["(Rev 1.0 - cost)<br/>Turns feature chunks into kitchen-sink diffs<br/>mixing behavior changes with structural moves"]
  P001 con002@-. "-" .-> P006["(Rev 1.0 - cost)<br/>No mechanical check stops repaired modules<br/>from re-accumulating 1,000+ lines later"]

  P002 pro002@-- "+" --> P007["(Rev 1.0 - benefit)<br/>Shrinks every file in src/ before<br/>any Stage 4 feature work resumes"]
  P002 con003@-. "-" .-> P008["(Rev 1.0 - cost)<br/>Splits search/evaluator modules weeks before<br/>Stage 5.5 shapes their real Uncertain/Task seams"]
  P002 con004@-. "-" .-> P009["(Rev 1.0 - cost)<br/>High-churn mega-diff delays Stage 4–5 UX<br/>without catching smells introduced in Stages 4–5.6"]

  P003 pro003@-- "+" --> P010["(Rev 1.0 - benefit)<br/>Fixes M1–M6 blockers and Stage 4/5 adapter seams<br/>(4.1r1–4.1r3) right before 4.2 and 5.1 consume them"]
  P003 pro004@-- "+" --> P011["(Rev 1.0 - benefit)<br/>Decomposes search/cache God modules at 5.4r<br/>immediately before Stage 5.5 modifies them"]
  P003 pro005@-- "+" --> P012["(Rev 1.0 - benefit)<br/>check:health caps new files at <= 350 LOC and<br/>ratchets legacy ceilings downward automatically"]
  P003 pro006@-- "+" --> P013["(Rev 1.0 - benefit)<br/>Stage-boundary gates (5.4r, 5.6r, P.1, T.4, /release)<br/>catch newly introduced smells before soak or tag cut"]
  P003 con005@-. "-" .-> P014["(Rev 1.0 - cost)<br/>Adds five explicit r-chunks and a zero-dep<br/>health script to maintain alongside features"]
  P003 con006@-. "-" .-> P016["(Rev 1.1 - cost)<br/>Running 8-point smell audits, full test:obsidian, and<br/>duplicate lint/knip/unit suites inside /release causes rework loops"]

  P015 pro007@-- "+" --> P010
  P015 pro008@-- "+" --> P011
  P015 pro009@-- "+" --> P012
  P015 pro010@-- "+" --> P017["(Rev 1.1 - benefit)<br/>Stage-boundary gates (5.4r, 5.6r, T.4, D.2, P.1, A.1) & verify:push<br/>catch smells before main advances without turning /release into a rework loop"]
  P015 con007@-. "-" .-> P014

  P010 thus001@---> C001("(Rev 1.0)<br/>Chunk 4.2 depends on 4.1r3 and Chunk 5.1 depends on 4.1r2")
  P011 thus002@---> C002("(Rev 1.0)<br/>Search, document-cache, and roster splits execute in Chunk 5.4r directly ahead of Chunk 5.5a")
  P012 thus004@---> C004("(Rev 1.1)<br/>verify:push, CI workflows, and chunk Done Gates enforce npm run check:health with <= 350 LOC cap")
  P017 thus005@---> C005("(Rev 1.1)<br/>/release & preversion stay strictly on packaging (build, check:licenses, audit:bundle) + stamped user-docs validation")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I001 issue
  class P001,P002,P003 rejected
  class P015 accepted
  class P004,P005,P006,P007,P008,P009,P010,P011,P012,P013,P014,P016,P017 argument
  class C001,C002,C004,C005 consequence
  class pro001,pro002,pro003,pro004,pro005,pro006,pro007,pro008,pro009,pro010 linkPro
  class con001,con002,con003,con004,con005,con006,con007 linkCon

  ip004@{ animate: true }
  pro007@{ animate: true }
  pro008@{ animate: true }
  pro009@{ animate: true }
  pro010@{ animate: true }
  con007@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
  thus004@{ animate: true }
  thus005@{ animate: true }
```

### `I002` — Vault `types.json` Coherence & Concurrent Pass-2 Template State Isolation

```mermaid
flowchart TD
  I002{{"(Rev 1.0)<br/>Issue: How should Rhizome keep .obsidian/types.json coherent across<br/>queries, inline spans, and CM6 while isolating concurrent<br/>Pass-2 template evaluations?"}}

  I002 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Per-adapter types.json reads + WeakMap render<br/>mutexes serializing ParsedRhizomeTemplate.env"])
  I002 ip002@==> P002(["ACCEPTED<br/>(Rev 1.0)<br/>stat-gated VaultPropertyTypeStore + immutable Pass-1 AST<br/>with per-render TemplateTargetState ownership"])

  P002 win001@-- "wins over" --> P001

  P001 pro001@-- "+" --> P003["(Rev 1.0 - benefit)<br/>Avoids introducing a shared store or refactoring<br/>QueryTag's Pass-1/Pass-2 env handoff"]
  P001 con001@-. "-" .-> P004["(Rev 1.0 - cost)<br/>Repeated adapter.read + JSON.parse on queries while<br/>CM6 and InlineHostResolver drift on stale types.json"]
  P001 con002@-. "-" .-> P005["(Rev 1.0 - cost)<br/>WeakMap render-chain locks serialize concurrent panes<br/>and risk deadlock under Stage 5.5c ExportValueCache"]

  P002 pro002@-- "+" --> P006["(Rev 1.0 - benefit)<br/>Public Vault.adapter.stat (mtime + size) skips disk<br/>reads when unchanged and broadcasts live updates"]
  P002 pro003@-- "+" --> P007["(Rev 1.0 - benefit)<br/>Pre-ready hydration and ContentPort injection guarantee<br/>identical Rung-1 coercion on first render and | content"]
  P002 pro004@-- "+" --> P008["(Rev 1.0 - benefit)<br/>Moving Pass-2 query fields onto TemplateTargetState makes<br/>ParsedRhizomeTemplate lock-free and concurrently safe"]
  P002 con003@-. "-" .-> P009["(Rev 1.0 - cost)<br/>Requires wiring subscriber notifications and threading<br/>TEMPLATE_TARGET_STATE_SYMBOL into QueryTag"]

  P006 thus001@---> C001("(Rev 1.0)<br/>Zero undocumented metadataTypeManager calls and zero per-query JSON.parse when types.json is unchanged")
  P008 thus002@---> C002("(Rev 1.0)<br/>parsedTemplateRenderChains is deleted and concurrent Pass-2 renders share ParsedRhizomeTemplate lock-free")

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
  class P003,P004,P005,P006,P007,P008,P009 argument
  class C001,C002 consequence
  class pro001,pro002,pro003,pro004 linkPro
  class con001,con002,con003 linkCon

  ip002@{ animate: true }
  pro002@{ animate: true }
  pro003@{ animate: true }
  pro004@{ animate: true }
  con003@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
```

### `I003` — Selective Contract & Conformance TDD vs. Blanket TDD or Post-Hoc Testing

```mermaid
flowchart TD
  I003{{"(Rev 1.0)<br/>Issue: How should Rhizome sequence unit, property, and live-Obsidian<br/>tests relative to production implementation across layers?"}}

  I003 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Post-hoc regression tests written<br/>after implementation across all layers"])
  I003 ip002@==> P002(["REJECTED<br/>(Rev 1.0)<br/>Blanket micro-cycle Red-Green-Refactor<br/>TDD across all layers including UI & CM6"])
  I003 ip003@==> P003(["ACCEPTED<br/>(Rev 1.0)<br/>Selective Contract & Conformance TDD<br/>(RED-first on @core, @ports, oracle, index seams & defects;<br/>test-after + fast-check + live BDD on UI/CM6 & r-splits)"])

  P002 win001@-- "wins over" --> P001
  P003 win002@-- "wins over" --> P002

  P001 pro001@-- "+" --> P004["(Rev 1.0 - benefit)<br/>Zero upfront stubbing overhead during<br/>exploratory UI or grammar prototyping"]
  P001 con001@-. "-" .-> P005["(Rev 1.0 - cost)<br/>Post-hoc tests mirror implementation<br/>shortcuts and confirmation bias in AI/solo flows"]
  P001 con002@-. "-" .-> P006["(Rev 1.0 - cost)<br/>Updating tests/helpers/oracle after evaluators<br/>weakens independent differential parity"]

  P002 pro002@-- "+" --> P007["(Rev 1.0 - benefit)<br/>Forces executable assertions before every<br/>production line of code"]
  P002 con003@-. "-" .-> P008["(Rev 1.0 - cost)<br/>Mocking CM6 decorations, Obsidian modals,<br/>and canvas APIs breeds brittle test doubles"]
  P002 con004@-. "-" .-> P009["(Rev 1.0 - cost)<br/>Line-level micro-TDD tempts *ForTesting hooks<br/>and private helper exports that trip knip"]

  P003 pro003@-- "+" --> P010["(Rev 1.0 - benefit)<br/>Eliminates confirmation bias on @core, @ports,<br/>independent oracle holdouts, and index symmetry"]
  P003 pro004@-- "+" --> P011["(Rev 1.0 - benefit)<br/>Reproducing every bug, review fix, and promoted<br/>counterexample RED-first proves root-cause fixes"]
  P003 pro005@-- "+" --> P012["(Rev 1.0 - benefit)<br/>Public-seam testing preserves <= 350 LOC splits,<br/>zero *ForTesting leaks, and fast live-Obsidian UX"]
  P003 con005@-. "-" .-> P013["(Rev 1.0 - cost)<br/>Requires explicit Test-First vs. Test-After<br/>seam discipline per roadmap chunk"]

  P010 thus001@---> C001("(Rev 1.0)<br/>Chunks from 5.5d onward lock types/oracle and confirm RED conformance suites on @core & stateful index seams before implementation")
  P011 thus002@---> C002("(Rev 1.0)<br/>Every runtime bug fix, review finding, SmellAuditGate blocker, and promoted fast-check finding reproduces RED before src/ edits")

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
  class P004,P005,P006,P007,P008,P009,P010,P011,P012,P013 argument
  class C001,C002 consequence
  class pro001,pro002,pro003,pro004,pro005 linkPro
  class con001,con002,con003,con004,con005 linkCon

  ip003@{ animate: true }
  pro003@{ animate: true }
  pro004@{ animate: true }
  pro005@{ animate: true }
  con005@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
```
