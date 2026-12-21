# Live Obsidian Testing and Soak: Specification

## Terminology

Obsidian terms such as note, frontmatter, tag, workspace leaf, and vault are assumed to be understood. Syntax elements used in Rhizome are written as `inline code`. Defined domain terms from `docs/spec/One-time Templates.md` (such as RhizomeCodeBlock, TemplateDirectory, PositionMarkers, and FolderLadder) carry the same meanings here.

- **Idiomatic Mutation Ladder** is the strict precedence hierarchy governing how automated live-Obsidian tests and soak actions drive changes inside a running Obsidian instance—stepping down from the narrowest user-equivalent UI/API entry point first before touching broader persistence APIs.
- **Quarantine-and-Branch** is the failure-isolation protocol used by Layer 4 soak runs: when an oracle trips inside `Test/branch-k/`, that branch directory is frozen untouched on disk, added to `excludedFolders`, captured into `.soak-findings/`, and succeeded immediately by a fresh `Test/branch-(k+1)/` sandbox so unattended soak runs continue discovering independent bugs.

---

## 1. Test Pyramid & Execution Posture

Rhizome divides verification across four complementary layers so headless unit/property suites remain fast and CI-gated while real Obsidian UI, `MetadataCache`, and CodeMirror 6 surfaces receive deterministic end-to-end and stateful soak coverage:

| Layer                                               | Script                    | Environment                                                                                        | Scope & Responsibility                                                                                                                                                                                                                       | Execution Posture                                                             |
| :-------------------------------------------------- | :------------------------ | :------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------- |
| **Layer 1 — Unit & Conformance**                    | `npm test`                | Headless Vitest 4 (`fake-indexeddb`, `mock-obsidian-app.ts`)                                       | Pure `@core/*` parsers, 4VL query evaluation, template AST passes, scanner conformance cases (`A–T`), and mocked port/adapter contracts.                                                                                                     | Fast; preversion, hook, and CI gated.                                         |
| **Layer 2 — Algebraic & Invariant Properties**      | `npm run test:properties` | Headless Vitest 4 + `fast-check`                                                                   | Algebraic laws (`P1–P34`), parser/printer round-trips, classifier equivalence, and counterexample promotion via `.fast-check-findings/` (`npm run test:promote`).                                                                            | Headless; run on `@core/*` changes and pre-release.                           |
| **Layer 3 — Live-Obsidian BDD**                     | `npm run test:obsidian`   | Serial Vitest 4 + official `@cucumber/gherkin` driving open `obsidian-narradin` via `obsidian` CLI | Multi-step user workflows, real `MetadataCache` / `Vault` event cascades, Obsidian 1.14 Reading mode (**P2** zero-leak), CM6 Live Preview decorations/atomic carets/lints, interactive modals, and mobile emulation (`obsidian dev:mobile`). | Local-only (requires running Obsidian desktop with `obsidian-narradin` open). |
| **Layer 4 — Stateful Soak & Quarantine-and-Branch** | `npm run test:soak`       | Duration-bounded (`--duration`) weighted Markov user simulation against `obsidian-narradin`        | Long-horizon race conditions across debounced reactive refreshes, IndexedDB body-scan persistence, renames, modal cancellations, and differential cache consistency.                                                                         | Local-only, tail-end / parallel pre-release unattended burn-in runs.          |

---

## 2. Vault Segmentation & Index Exclusion (`excludedFolders`)

### 2.1 Development Vault Layout (`obsidian-narradin`)

The development and verification vault (`obsidian-narradin`) partitions its required top-level directories into two non-overlapping roles (end-user documentation in `docs/user/` builds statically in CI via Zensical rather than syncing a `Documentation/` vault folder; see `docs/spec/User Documentation Pipeline Specification.md`):

1. **`Rhizome/`** — Default `rhizomeFolder` owning `/templates` (TemplateDirectory), `/partials`, `/layouts`, and `/logs`.
2. **`Test/`** — Mutable automated sandbox owned exclusively by Layer 3 BDD scenarios and Layer 4 soak branches (`Test/branch-k/`, plus `Test/_rhizome` when a scenario mutates templates or folder settings).

### 2.2 `RhizomeSettings.excludedFolders` Contract

`RhizomeSettings` adds `excludedFolders: readonly string[]` (default `[]`):

- **Settings UI placement:** Declared in `RhizomeSettingTab.getSettingDefinitions()` (`src/settings.ts`) inside the **Indexing** group (`heading: 'Indexing'`), strictly above the trailing **Diagnostics** `type: 'page'` sub-page entry bar.
- **Path normalization & validation:** Each entry is normalized as a vault-relative folder prefix reusing the `rhizomeFolder` path-normalization rules (`validateRhizomeFolderPath` conventions: trimming leading/trailing slashes, collapsing duplicate slashes, and rejecting empty strings, `.`, `..` traversal segments, and paths inside `app.vault.configDir`).
- **Strict index-exclusion-only boundary:** `excludedFolders` feeds a shared folder-prefix matcher wired into **both** `RhizomePlugin.isIgnoredNote(file)` (`src/main.ts`) and `BodyScanCache`'s `isIgnoredPath(path)` predicate (`src/adapters/body-scan-cache.ts`) so any Markdown note under a matching folder prefix (`path.startsWith(`${prefix}/`)`) is excluded from:
  - `NormalizedDocumentCache` (`documentCache`),
  - `BodyScanCache`, `ProseIndex` (`search()` and `prose.*` hierarchy stats), `MentionIndex` (`mentions`), and `ExportGraph` / `ExportValueCache` (`{% export %}` producer registration),
  - `BacklinkIndex`, and
  - `InlineHostResolver`.
    `excludedFolders` does **not** alter `FolderLadder` resolution (`docs/spec/One-time Templates.md`) and does **not** alter Explain Plan folder-exclusion hints (`docs/spec/Extended Explain Plan.md`).
- **Live eviction and reconciliation:** Mutating `excludedFolders` through `RhizomeSettingTab.setControlValue('excludedFolders', next)` immediately evicts newly excluded cached paths from `documentCache` and `exportGraph` / `exportValueCache`, disposes/refreshes `backlinkIndex`, clears `codeBlockRenderCache`, triggers `bodyScanCache.reconcileVaultBodies(...)` to purge excluded body entries and index newly un-excluded notes, notifies `inlineHostResolver`, and resets `activeQueryRoster`—without requiring a manual **Rebuild index** click.

### 2.3 Suite Isolation Invariants

Every Layer 3 and Layer 4 run enforces four vault-hygiene invariants around `obsidian-narradin`:

1. **Legacy folder exclusion guard:** Before scenarios execute, the harness configures `excludedFolders` to include `"Documentation"` as a defensive guard so any leftover local `Documentation/` notes in `obsidian-narradin` never pollute test queries.
2. **Template isolation:** Scenarios or soak actions that create, edit, or delete templates, partials, layouts, or `rhizomeFolder` settings point `rhizomeFolder` at `"Test/_rhizome"` rather than mutating the author's top-level `Rhizome/` folder.
3. **Pre-run snapshot:** Suite setup records a snapshot of `plugin.settings` and a content/path digest of `Rhizome/`.
4. **Post-run restoration gate:** Suite teardown restores `plugin.settings` via `RhizomeSettingTab.setControlValue`, trashes remaining non-quarantined `Test/` fixtures via `FileManager.trashFile()`, and asserts that both `plugin.settings` and the `Rhizome/` digest match the pre-run snapshot byte-for-byte.

---

## 3. CLI Controller (`scripts/obsidian-ctl.mjs`), Quiescence, & Idiomatic Mutation Ladder

### 3.1 Central CLI Chokepoint (`scripts/obsidian-ctl.mjs`)

All host-side communication with the running Obsidian instance routes through `node scripts/obsidian-ctl.mjs`:

- **Direct `execFile` invocation:** Spawns `obsidian` via Node's `child_process.execFile('obsidian', ['vault=obsidian-narradin', ...args])` (never a shell string), preventing zsh/sh metacharacter expansion on Liquified syntax (`{{`, `|`, `%%`, `\#`, quotes, and newlines) and pinning `vault=obsidian-narradin` centrally regardless of which Obsidian window was focused last.
- **Dev-tooling alignment:** `esbuild.config.mjs` (`reloadPlugin`), `.kilo/skill/obsidian-cli/SKILL.md`, and `.kilo/command/verify-in-obsidian.md` follow the same explicit `vault=obsidian-narradin` targeting convention.
- **Typed in-app probes (`tests/obsidian/probes/*.ts`):** Complex assertions and Rung 1–3 in-app operations are authored as small TypeScript modules under `tests/obsidian/probes/*.ts`, bundled in memory via `esbuild` by `obsidian-ctl.mjs`, executed via `obsidian eval`, and required to return structured JSON envelopes. Every mutating test probe enforces a runtime path guard rejecting target paths outside `Test/` (except reversible settings updates through `RhizomeSettingTab.setControlValue`).

### 3.2 Idiomatic Mutation Ladder

Live tests and soak actions must drive mutations using the highest applicable rung (Rung 1 first, falling back to Rung 2 or Rung 3 only when no higher-rung API models the operation):

| Rung                                    | Surface                                                                                                    | Permitted APIs & Commands                                                                                                                                                                                                                                                                        | Primary Use Cases                                                                                                                                                                                                                                                           |
| :-------------------------------------- | :--------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Rung 1 — Interactive UI & Editor**    | Window-scoped Electron CDP (`webContents.debugger`), CodeMirror 6 / `MarkdownView.editor`, Command Palette | CDP `Input.dispatchKeyEvent`, `Input.dispatchMouseEvent`, `Input.synthesizeScrollGesture` (dispatched directly to the vault window's `webContents` without stealing host OS focus); `MarkdownView.editor` (`replaceRange`, `setSelection`, `setSelections`); `obsidian command id=<command-id>`. | Typing aids (`%%.`, `%%!`, `%%~` + `Tab`), atomic `!` caret/Backspace handling, hover/touch-to-reveal, modal input/Esc flows, multi-cursor template insertion, Undo verification, and triggering Rhizome commands.                                                          |
| **Rung 2 — Semantic Obsidian Managers** | `FileManager`, `RhizomeSettingTab`, `Workspace`                                                            | `app.fileManager.processFrontMatter()`, `app.fileManager.renameFile()`, `app.fileManager.trashFile()`, `app.fileManager.generateMarkdownLink()`; `settingTab.setControlValue(key, value)`; `workspace.getLeaf(...).openFile(...)`.                                                               | Structured YAML frontmatter edits (preserving `.obsidian/types.json` property registration), wiki-link-updating renames, safe trash cleanup, and declarative settings mutations.                                                                                            |
| **Rung 3 — Atomic Vault Persistence**   | `Vault`                                                                                                    | `app.vault.create()` / `app.vault.process()` for initial Markdown fixture seeding or background external-edit simulation; `app.vault.createBinary()` / `app.vault.modifyBinary()` **strictly** for non-Markdown binary assets (`.svg`, `.png`, `.jpg`, `.gif`, and `.docx` archives).            | Seeding multi-note fixture graphs before a scenario's `When` steps and simulating background sync writes. Direct host `node:fs` writes inside the vault and `obsidian create content=...` (which interprets `\n`/`\t` escapes and mangles `\#`, `\::`, `\|`) are forbidden. |

### 3.3 Deterministic Quiescence (`devFlushAndSettle()`)

To eliminate arbitrary `sleep()` polling in Layer 3 and Layer 4 assertions, `RhizomePlugin` exposes a `__DEV__`-guarded `devFlushAndSettle(): Promise<void>` method (`if (__DEV__) { ... }`, statically tree-shaken out of production `main.js` when `esbuild.config.mjs` sets `__DEV__: false`):

1. Awaits `this.waitForVaultReady()` so Obsidian's workspace layout and initial `MetadataCache` resolution have settled.
2. Flushes or awaits any pending `REACTIVE_QUERY_DEBOUNCE_MS` reactive refresh timers and template-directory reset timers.
3. Awaits in-flight `BodyScanCache` IndexedDB transactions and `RenderSentinelStore` writes.
4. Awaits all currently mounted `RhizomeCodeBlock`, `rhizome-sample`, and `◊` inline post-processor render cycles until no active render promises remain queued.

---

## 4. Layer 3 — Live-Obsidian BDD with Official Gherkin in Vitest 4

### 4.1 Toolchain & Supply-Chain Boundary

Layer 3 uses the official Cucumber parser/compiler packages in `devDependencies` (pinned with `^` carets per repository `devDependencies` conventions):

- `@cucumber/gherkin`
- `@cucumber/messages`
- `@cucumber/cucumber-expressions`

All three are MIT-licensed and strictly test-time `devDependencies`: `npm run check:licenses` and `npm run audit:bundle` verify that zero `@cucumber/*` modules are reachable from `main.js`.

### 4.2 Thin Pickle Bridge (`tests/obsidian/gherkin-bridge.ts`)

Rather than adopting `@cucumber/cucumber`'s standalone CLI runner, a ~80-line bridge (`tests/obsidian/gherkin-bridge.ts`) compiles `.feature` files directly into serial Vitest 4 suites (`vitest.obsidian.config.ts` configured with `fileParallelism: false` and `maxConcurrency: 1`):

1. **Parse & compile:** Parses each `.feature` file with `Parser` + `AstBuilder` (`@cucumber/gherkin`) and compiles it via `compile()` into flat executable **Pickles**—supporting `Feature:`, `Rule:`, outer and `Rule:`-scoped `Background:`, `Scenario:`, `Scenario Outline:` + `Examples:` (including DocString and DataTable placeholder interpolation), and `@tags` filtering (e.g., `@mobile`, `@smoke`).
2. **Boot-time step validation:** Matches every Pickle step against registered `CucumberExpression` definitions before running any scenario, failing immediately at suite boot if any step is undefined or matches more than one step definition.
3. **Serial Vitest registration:** Registers each Feature/Rule/Pickle under Vitest `describe` / `test` blocks so developers get standard Vitest reporters, stack traces, and `-t` filtering against the single live Obsidian window.

### 4.3 Authoring Guardrails & Automatic `afterEach` Gates

- **Declarative user-intent steps only:** `.feature` files express domain state and user actions (e.g., creating notes, typing in Live Preview, switching to Reading mode, invoking commands, submitting or cancelling modals). Raw CSS class names, DOM selectors, and UTF-16 character offsets belong strictly inside probe implementations, never in Gherkin prose.
- **Orthogonal step modules:** Step definitions stay partitioned into four compact modules under `tests/obsidian/steps/`:
  - `vault.steps.ts` — fixture seeding, note inspection, renames, and trash operations.
  - `editor.steps.ts` — workspace navigation, Source / Live Preview / Reading view mode switching, CDP keystrokes/mouse/scroll, and command triggers.
  - `settings.steps.ts` — `RhizomeSettingTab.setControlValue` mutations and `obsidian dev:mobile` toggles.
  - `assertions.steps.ts` — rendered output, Reading-mode zero-leak checks, CM6 widget/caret/linter state, modal state, and cache assertions.
- **Mandatory `afterEach` verification:** After every Pickle finishes:
  1. `obsidian dev:errors` must be empty (zero uncaught exceptions or console errors).
  2. All scenario files under `Test/` are removed via `app.fileManager.trashFile()`.
  3. `plugin.documentCache.digest()` is verified consistent after cleanup.

---

## 5. Layer 4 — Stateful Soak & Quarantine-and-Branch Engine

### 5.1 Branch Bootstrap, `--vault` / `caffeinate` Runner Controls, & Weighted Markov Action Loop

`npm run test:soak -- --duration <span|ms> [--seed <int>] [--vault <vault-name>]` runs a seeded pseudo-random Markov state machine inside an isolated branch folder `Test/branch-k/`:

- **Vault targeting, macOS idle-sleep prevention, & cumulative run ledger:**
  - Defaults to `obsidian-narradin`, while accepting `--vault <vault-name>` (forwarded through `scripts/obsidian-ctl.mjs` `vault=<vault-name>` / `RHIZOME_TEST_VAULT`) so 1–2 hour scale burn-in sessions can run safely against large synthetic stress vaults (e.g., `20,000` notes / `30` links per note) without mutating `obsidian-narradin`.
  - On `darwin`, the soak runner spawns `caffeinate -i -w <process.pid>` for the lifetime of the run so unattended `6–8` hour overnight executions never stall under macOS App Nap or idle timer throttling.
  - At the end of every soak run (clean, `SIGINT`, or hard-stopped), appends one JSONL record to gitignored `.soak-findings/ledger.jsonl` (`{ gitSha, startedAt, durationMs, totalSteps, seed, vault, capabilities, quarantinedCount }`) so cumulative zero-finding gates (`>= 12 h` / `>= 5` seeds on `0.9.x` baseline; `>= 24 h` across `3` clean overnight runs + `2 h` `20k`-vault run ahead of `1.0.0`) are auditable by commit SHA.
- **Action distribution:**
  - **~95% normal authoring & query workflows:** Creating/editing notes in Live Preview and Source mode, typing inline properties (`~`, `.`, `!`, `bare`, including `[...]` scalar arrays, multi-occurrence concatenation, and static `~...~` uncertain occurrences across all Rhizome carriers), exercising Stage `5.6` authoring ergonomics (`{{` / `{%` / `~` / `%%` paired openers, stateless `Tab` delimiter-hops, `RhizomeLanguageSuggest` and `RhizomeIconSuggest` popup trigger/accept/`Escape` flows across fenced codeblocks (notes, `templates/`, `partials/`, and `layouts/`) and `` `◊` `` spans, authoring commands, and 1-click `@codemirror/lint` `Diagnostic.actions` quick-fixes), typing `{% export %}`, `{% import %}`, and `@import.<path>` across multi-note dashboards (including `rhizome.typography.*` house-style updates driving `| typography`, `| highlight`, `| smallcaps`, and `| banner` renders), capability-gated Track `T` task workflows (3-state checkbox cycling + context-menu `[-]` cancellation, surgical 3-state `'foreign'` toggling in reactive `| tasks`, `Zone 5` Tail-Pinned `Enter`, `(Key:Value)` + eager `^block-id` & `+ Create blocker` edits, history-pinned recurrence spawning, and `rhizome.calendar.*` updates; active when `'tasks'` is registered in `CompletionRegistry`, see `docs/spec/Task Management.md`), capability-gated Track `D` `.docx` template execution (`NewNoteFromTemplate` across `format: "manuscript"` and `format: "vellum"` with `mode: "create" | "if_missing" | "replace"` inside `Test/branch-k/**/*.docx`, plus `rhizome.docx.{paperSize, endMark}` house-style updates and `FileManager.trashFile()` cleanup on branch rotation; active when `format:` on `target` is registered in `CompletionRegistry`, see [`Docx Export.md`](./Docx%20Export.md)), capability-gated `| visualize` (`VizSlot` / `VizLockStore`) diagram mounts (active when `'visualize'` is registered in `CompletionRegistry`, see [`Visualize.md`](./Visualize.md)), capability-gated Track `A` headless Public API callers (`plugin.api.onReady()` + both well-behaved `renew()` / `unsubscribe()` callers and intentionally negligent callers letting `RHIZOME_API_NUDGE_LEASE_MS = 5_000` expire; active when `'api' in plugin`, see [`Public API.md`](./Public%20API.md)), switching between Live Preview and Reading mode, navigating workspace tabs, invoking `NewNoteFromTemplate` / `InsertTemplateAtSelections` / `CollectTemplateInputs` / `ResetTemplatePreviewInputs` through modals (including intentional `Escape` cancellations), `FileManager.processFrontMatter` edits, and `FileManager.renameFile` moves (including renaming exporting producer notes and moving them across folders).
  - **~5% adversarial & timing-stress transitions:** Editing active templates/partials/layouts under `Test/_rhizome` while reactive blocks are mounted, injecting and resolving deliberate transient `{% export %}` ownership clashes and cross-note import cycles, and firing rapid un-settled bursts inside `REACTIVE_QUERY_DEBOUNCE_MS` without calling `devFlushAndSettle()` between intermediate edits.
- **Window-scoped input:** All simulated keystrokes, clicks, and scroll gestures dispatch via Electron-scoped CDP to the `obsidian-narradin` `webContents` so the developer's host OS cursor and active applications are never hijacked during background soak runs.

### 5.2 Quarantine-and-Branch Protocol

When any oracle fails at step `s` inside `Test/branch-k/`:

1. **Freeze vault evidence:** Leave `Test/branch-k/` completely untouched in the vault so the exact failing Markdown files, frontmatter, and folder layout can be inspected live in Obsidian.
2. **Capture artifact bundle:** Verify `.soak-findings/` is covered by `.gitignore` before writing any files, then write `.soak-findings/<timestamp>-branch-k/` containing:
   - `seed.json` — PRNG seed, failing step index `s`, active settings, and oracle failure details,
   - `steps.json` — full deterministic JSON action log from step `0..s` of `branch-k`,
   - `draft.feature` — auto-rendered Gherkin scenario draft covering the last `N` steps leading up to the failure for promotion into `tests/obsidian/features/`,
   - `screenshot.png` — viewport capture via `obsidian dev:screenshot`,
   - `errors.log` — output of `obsidian dev:errors`, and
   - `rhizome-log-tail.md` — retained diagnostic log tail when logging is active, with unredacted `‼️...‼️` sensitive columns stripped so captured bundles remain safe to attach to bug reports.
3. **Quarantine from index & reset UI:** Append `"Test/branch-k"` to `excludedFolders` via `RhizomeSettingTab.setControlValue` (evicting the broken branch from all caches), close any dangling `.modal-container` modals, `.suggestion-container` `EditorSuggest` popups, and `Test/branch-k/` workspace leaves, and increment `k -> k + 1`.
4. **Continue run with 20 GB free-disk system guard:** Check available host disk space (`node:fs` `statfs`) before bootstrapping `Test/branch-(k+1)/` (and at soak checkpoints). If free disk space on the vault or repository volume reaches or drops below **20 GB**, execute an immediate **hard stop** of the entire soak run (running post-run settings restoration and trashing only healthy branches while preserving already-quarantined branches) so unattended runs bound resource usage by host system sanity rather than an arbitrary failure-count cap; otherwise continue soaking until `--duration` expires or `SIGINT` is received. Healthy branches that rotate out or finish cleanly on exit are removed via `FileManager.trashFile()`.

### 5.3 The Five Soak Oracles

After settled steps (and at branch checkpoints after un-settled burst sequences), the soak runner evaluates five invariant oracles:

1. **Runtime health oracle:** `obsidian dev:errors` is empty, zero unhandled promise rejections occurred, and zero unexpected crash-sentinel quarantine callouts rendered in `Test/branch-k/`.
2. **Reading-mode P2 zero-leak oracle:** Switching open notes containing `.` properties, `!` properties, `~` property wrappers, or PositionMarkers into Obsidian 1.14 Reading mode leaks zero raw sigil/comment delimiters (`%%.`, `%%!`, `%%~`, `%%%%`, `◊prepend`, `◊append`) into visible rendered text.
3. **Differential index-rebuild oracle:** Periodically records `plugin.documentCache.digest()`, `plugin.exportGraph.digest()`, `plugin.taskBlockIndex.digest()`, `plugin.treeOrderIndex.digest()`, and `plugin.mentionIndex.digest()` (plus Plane-2 prose hierarchy digests and backlink summary counts), invokes `await plugin.rebuildIndex()` followed by `await plugin.devFlushAndSettle()`, and asserts that all post-rebuild digests and index summaries match the incremental event-driven state identically.
4. **Active query roster, API lease, & export-graph leak oracle:** `plugin.activeQueryRoster.size` equals the exact count of currently mounted reactive `RhizomeCodeBlock` / `rhizome-sample` lifecycle instances across open workspace leaves plus (when Track `A` `'api' in plugin` is present) `plugin.api` active non-suspended subscriptions (and once `RHIZOME_API_NUDGE_LEASE_MS = 5_000` elapses after pausing unacknowledged API nudges at branch checkpoints, `suspendedLeaseCount === 0`), and `plugin.exportGraph` consumer subscription counts match the indexed non-excluded vault notes (`0` retained subscriptions from closed/trashed/quarantined notes or expired API leases).
5. **Modal & suggestion popup hygiene oracle:** Outside an actively executing modal or autocomplete step, `document.querySelectorAll('.modal-container').length === 0` and `document.querySelectorAll('.suggestion-container').length === 0`.

---

## 6. Open Parameters (To Finalize During Implementation)

The architectural boundaries above are normative; the following tuning parameters remain open to finalize empirically during Stage 0 and the tail-end Soak Gate (`Chunk 6.1`):

- **Settings control presentation for `excludedFolders`:** Exact declarative/custom control affordance inside `RhizomeSettingTab`'s **Indexing** group (e.g., folder-suggest list rows with remove buttons vs. normalized multi-line/token input) in Chunk 0.1.
- **Exact Markov transition matrix weights:** Per-action probabilities within the 95% normal / 5% race-burst split in Chunk 6.1.
- **Differential rebuild stride:** Exact step interval (e.g., every `25`–`50` settled steps) for running Oracle 3's full `rebuildIndex()` digest comparison without dominating wall-clock soak time.
- **Gherkin draft tail length `N`:** Default ring-buffer window size (e.g., `N = 15`–`30` steps) emitted into `.soak-findings/<timestamp>-branch-k/draft.feature`, alongside optional promotion-script tooling (`scripts/promote-soak.mjs` or an extension to `scripts/promote-fast-check.mjs`).
