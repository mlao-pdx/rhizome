# One-time Rhizome Templates

## Terminology

Obsidian terms such as note, wiki-link, transclusion, callout, frontmatter, and vault are assumed to be understood. Syntax elements used in Rhizome will always be written as `inline code`. All other specific terms will be written in plain text using CamelCase.

- **Rhizome** is the Obsidian plugin that this spec helps define.
- **RhizomeCodeBlock** is a top-level fenced code block with the language `rhizome` or `rhizome-sample` assigned to it (canonically ` ```rhizome[-sample] [from "<vault-relative-path>"] [active|closed] `; see `docs/spec/Template Syntax.md` §1.4). They are contained in notes. RhizomeCodeBlocks do not support nested rendering; thus, a nested RhizomeCodeBlock is literal template content, not an executable template itself (enforced at the DOM boundary so any `rhizome` or `rhizome-sample` block mounted inside an ancestor rendered Rhizome container renders as inert code without executing). The `-sample` suffix only activates the authoring and diagnostics workbench during reactive rendering; during one-time TemplateTriggers, `rhizome` and `rhizome-sample` blocks execute identically. Rhizome is a LiquidJS derivative that uses layouts (`{% layout %}`) and partials (`{% render %}`): each partial (`${rhizomeFolder}/partials/**/*.md`) and layout (`${rhizomeFolder}/layouts/**/*.md`) note must contain **at least and at most one** closed top-level `RhizomeCodeBlock` (`rhizome` or `rhizome-sample`; `I003`) and acts strictly as a pure Liquid presentation layer (`{% query %}` is forbidden inside `partialsFolder` and `layoutsFolder`, failing Pass 1 with `TEMPLATE_SYNTAX_ERROR` both standalone and when loaded via `{% render %}` / `{% layout %}`; `I004`). Surrounding YAML frontmatter (other than `RhizomeDoNotIndex: true` opt-out, which hides the file from `VaultLiquidFs`; `I005`), Markdown headings, prose documentation, comments, and non-Rhizome code fences (such as ` ```liquid ` or ` ```markdown ` examples) are ignored when `{% render %}` or `{% layout %}` loads the file. Valid opening-fence options (`rhizome-sample`, `from "<path>"`, `active` / `closed`) and standalone `{% mock <Expr> [as <VarPath>], ... %}` declarations on a partial or layout govern standalone reactive preview of that note itself: fence options are stripped when `VaultLiquidFs` loads `block.source` for a caller and `{% mock %}` becomes a pure `0`-character, `0`-allocation Pass-2 no-op whenever `currentFile !== null` (`I003`, `I004`); `0` blocks, `2+` blocks, an unclosed fence at EOF (`block.bodyTo === rawContent.length`), or invalid opening-fence syntax (`block.fenceInfoError !== null`) keeps `VaultLiquidFs.exists(filepath) === true` (never misreporting `ENOENT`) and fails Pass 1 (`TEMPLATE_SYNTAX_ERROR`).
- **HostPin (`from "<vault-relative-path>"`)** is an optional static single- or double-quoted vault-relative note path on the opening fence of a RhizomeCodeBlock (`.md` appended automatically if omitted; empty paths, `.`, `..` traversal, and `app.vault.configDir` fail Pass 1) that pins `this` across the entire block. Combining `from "<path>"` with `{% target %}` in the same RhizomeCodeBlock fails Pass 1 (`TEMPLATE_SYNTAX_ERROR`).
- **TabMode** is an optional mutually exclusive flag (`active` or `closed`) on the opening fence of a RhizomeCodeBlock (for example, ` ```rhizome active `, ` ```rhizome from "Notes/Ch 1.md" active `, or ` ```rhizome-sample closed `):
  - Omitted (default): opens a newly created or edited `.md` TargetNote in an unfocused background tab (if not already open); leaves open Markdown tabs untouched on `.docx` targets and shows a confirmation `Notice`.
  - `active`: opens the `.md` TargetNote and gives its editor focus at the end of the TemplateTrigger—or invokes `app.openWithDefaultApp(committedFile.path)` when the final `active` target is a `.docx` file (`docs/spec/Docx Export.md` §1.3).
  - `closed`: creates or edits the TargetNote on disk without opening a tab (showing a confirmation `Notice` on `.docx` targets).
  - When multiple InsertBlocks are concatenated into a single note, `active` wins if any InsertBlock carries `active`, and `closed` applies only if all InsertBlocks carry `closed`.
- **FolderLadder** is the four-rung graceful-degradation resolution order (`notebookNavigator -> obsidianFiles -> activeNote -> fallback`) used to determine a default parent folder for new note creation (`I001`):
  1. `notebookNavigator`: The selected folder reported by the Notebook Navigator plugin when enabled (`null` when disabled, unselected, or inside a skipped system/dot folder).
  2. `obsidianFiles`: Obsidian's core _Files and links → Default location for new notes_ (`newFileLocation`) **only** when set to `'folder'` with a non-empty valid `newFileFolderPath` or `'current'` with an open ActiveNote outside a skipped system/dot folder; returns `null` (deferring down the ladder to `activeNote` → `fallback`) when `newFileLocation` is `'root'`, `undefined`, `null`, `'folder'` with an empty/invalid path, or `'current'` with no valid ActiveNote.
  3. `activeNote`: The parent folder of ActiveNote (`""` when ActiveNote is at the vault root, such as `Home.md` with `parent === ""`; `null`—degrading to `fallback`—when no note is open or ActiveNote is inside a skipped system/dot folder).
  4. `fallback`: Sanitized `RhizomeSettings.newNoteFallbackFolder` (default `""`, vault root; degrades to `""` if `rhizomeFolder` is later moved onto or above it).
  - Any candidate folder inside `rhizomeFolder` (TemplateDirectory, partials, layouts, or diagnostic logs), `app.vault.configDir`, or dot-folders (`.`, `..`, or dot-prefixed path segments) is skipped. `RhizomeSettings.excludedFolders` does **not** filter FolderLadder candidates, so users can route new notes into an unindexed `Inbox/` folder until classified.
  - `RhizomeSettings.newNoteDefaultFolderRung` (`'notebookNavigator' | 'obsidianFiles' | 'activeNote' | 'fallback'`, dropdown label **Fallback folder** for `'fallback'`, with `PluginDataStore.mergeSettings` forgivingly migrating persisted `'vaultRoot'` → `'fallback'`) selects the starting rung at which default resolution begins (`default` resolves to the first non-`null` rung at or below `newNoteDefaultFolderRung`).
  - `RhizomeSettings.newNoteFallbackFolder` (`string`, default `""`, placeholder `Vault root (/)`, placed under **Templates** directly below **Default new-note folder** and above TemplateMapping / **Indexing** / **Diagnostics**) configures the `fallback` rung via `VaultFolderSuggest` type-ahead (filtering out `app.vault.configDir` and `rhizomeFolder` subtrees) and inline validation (accepting `""` or `"/"` as vault root and permitting valid non-existent vault-relative folder paths while rejecting control characters, illegal folder characters, `.` / `..`, dot-segments, `app.vault.configDir`, and `rhizomeFolder` subtrees). Updating either `newNoteDefaultFolderRung` or `newNoteFallbackFolder` clears `codeBlockRenderCache` and resets `activeQueryRoster` so live reactive previews across `templatesFolder`, `partialsFolder`, and `layoutsFolder` immediately reflect updated `@template.folders.*` values.
  - `TemplateFolderLadder` exposes five frozen `string` properties on `{{ @template.folders }}`: `{ notebookNavigator, obsidianFiles, activeNote, fallback, default }` (where each upper rung falls back down the ladder when its raw probe returns `null`, and `""` denotes the vault root).
- **TargetPath** is the initial default vault-relative `.md` path used for new note creation. It combines the parent folder resolved from FolderLadder with `"Untitled.md"`, canonicalizing any existing on-disk ancestor `TFolder` prefixes case-insensitively during Pass 2 (`resolveInitialNewNoteTargetPath`) and failing Pass 2 (`INVALID_TARGET_PATH`) if any ancestor segment is obstructed by an existing on-disk `TFile` (`I002`).
- **Template** is a note stored inside TemplateDirectory (`templatesFolder`, `isPathInTemplatesFolder`) that contains one or more RhizomeCodeBlocks.
- **TemplateDirectory** (`templatesFolder`, checked via `isPathInTemplatesFolder`) is the dedicated directory under `rhizomeFolder` (`RhizomeSettings.rhizomeFolder`, defaulting to pure-ASCII `"Rhizome"` so `/templates`, `/partials`, `/layouts`, and `/logs` avoid non-ASCII filesystem/ZIP encoding mishaps, paired with pure-ASCII `RhizomeDoNotIndex` and `RhizomeCommand` frontmatter properties; `I005`) that holds selectable Template notes for TemplatePicker, TemplateMapping, and `RhizomeCommand` palette commands (`NewNoteFromTemplate`, `InsertTemplateAtSelections`, and `NewNoteFromUnresolvedLink`). By contrast, `isPathInTemplateFolders` spans all three authoring directories (`templatesFolder`, `partialsFolder`, and `layoutsFolder`): notes across all three folders (as well as `<rhizomeFolder>/logs`, which writes frontmatter-free Markdown tables and is blocked by path in `| content`) are excluded from vault query indexing by folder path and support standalone `newNote` reactive preview (`isTemplatePreview`, when fence `from "<path>"` is omitted) as well as `CollectTemplateInputs` / `Reset template preview inputs` (`I003`), while `partialsFolder` and `layoutsFolder` (`isPathInPartialsOrLayoutsFolder`) forbid `{% query %}` and enable standalone-preview `{% mock <Expr> [as <VarPath>], ... %}` declarations (`I004`):
  - **First-use onboarding, commit-on-blur/Enter/pick, obstruction validation, consequence confirmation, & authoring-folder provisioning (`I006`):**
    - `RhizomeSettings.rhizomeFolderInitialized` (`boolean`, default `false` on fresh installs with no `data.json`, normalized strictly via `Boolean(candidate.rhizomeFolderInitialized)` in `PluginDataStore.mergeSettings`) tracks whether the user has confirmed `rhizomeFolder`.
    - **First-use onboarding (`!settings.rhizomeFolderInitialized`):** On `workspace.onLayoutReady()`, when `rhizomeFolderInitialized === false`, Rhizome opens **Settings → Rhizome** (when Obsidian's settings modal manager is available) and adds `.rhizome-folder-onboarding-pulse` to the **Rhizome folder** text input so its border fades smoothly to and from `--interactive-accent` (`@media (prefers-reduced-motion: reduce)` renders a steady accent border). The onboarding pulse stops and `rhizomeFolderInitialized` flips to `true` (persisting `data.json` and provisioning `<rhizomeFolder>/{templates,partials,layouts}`) as soon as the user either commits a valid `rhizomeFolder` value **or** dismisses/leaves the Settings tab (`PluginSettingTab.hide()`, when the active `rhizomeFolder` is unobstructed).
    - **Commit-on-blur / `Enter` / folder-suggest pick (zero per-keystroke folder spam):** **Rhizome folder** renders via a custom `SettingDefinitionRender` row pairing `VaultFolderSuggest` type-ahead (`app.vault.configDir` excluded) with commit-on-`blur`, `Enter` (`!evt.isComposing`), or suggester pick—never calling `setControlValue` or creating vault directories on intermediate `input` keystrokes.
    - **Syntax + on-disk `TFile` obstruction validation:** Inline validation (`validateRhizomeFolderSelection`) rejects both static path violations (`validateRhizomeFolderPath`: empty/root, control/illegal characters, `.` / `..` / dot-segments, and `app.vault.configDir` overlap) **and** case-insensitive on-disk `'file'` (`TFile`) obstructions across every ancestor segment of `<rhizomeFolder>` as well as `<rhizomeFolder>/templates`, `<rhizomeFolder>/partials`, and `<rhizomeFolder>/layouts` (inspected via `InspectVaultPathFn`), keeping the previous `rhizomeFolder` untouched and surfacing a plain-language `.rhizome-setting-validation-error` inline.
    - **Unified pre-commit `ConfirmationModal` (`templateCommandIds` hotkey pruning + folder-setting overlap):** Before committing a changed `rhizomeFolder` from the Settings UI, Rhizome checks two pure consequence predicates (`planRhizomeFolderChangeConsequences`): (1) whether any persisted `settings.templateCommandIds` `<displayPath>` is absent from `<nextRhizomeFolder>/templates/` (meaning its Command Palette entry will return when switching back, while its `.obsidian/hotkeys.json` shortcut assignment will be pruned on the next Obsidian restart or **Rebuild index**), and (2) whether `<nextRhizomeFolder>` overlaps case-insensitively with a non-root `settings.newNoteFallbackFolder` (which resets to vault root `""`) or any `settings.templateMappings` destination folder (which is ignored while inside `rhizomeFolder`). When neither applies, the change commits immediately without modal friction; when one or both apply, Rhizome presents a single Obsidian `ConfirmationModal` (**Change folder** / **Cancel**, reverting the text input to the active `rhizomeFolder` on **Cancel** or `Esc`).
    - **Case-insensitive provisioning of `<rhizomeFolder>/{templates,partials,layouts}` (leaving `logs/` & `calibration/` lazy and leaving the old folder untouched):** Whenever `rhizomeFolderInitialized` becomes `true`, whenever `rhizomeFolder` changes in Settings, on subsequent startups (`onLayoutReady` when `rhizomeFolderInitialized === true`), and on `onExternalSettingsChange()` across synced devices (because Git and cloud sync frequently omit empty directories), Rhizome ensures `<rhizomeFolder>` and its three required authoring subdirectories (`templates`, `partials`, `layouts`) exist via shared case-insensitive `ensureVaultFolder` (`inspectVaultTargetPath` + missing-suffix `vault.createFolder` with concurrent sync-race recovery), logging any unexpected filesystem failure via `LoggerPort` (`source: 'template.folders'`) without unhandled rejections. Rhizome **never** moves, copies, or deletes contents from the previous `rhizomeFolder`, and `<rhizomeFolder>/logs` and `<rhizomeFolder>/calibration` remain strictly lazy on demand.
- **RhizomeDoNotIndex** (`RhizomeDoNotIndex: true`, pure-ASCII CamelCase YAML checkbox property retiring `◊Rhizome: { "001": ... }`; read forgivingly case-insensitively and tolerating hyphenated `rhizome-do-not-index`, accepting boolean `true` or case-insensitive `"true"`; `I005`) opts an individual vault note out of `NormalizedDocumentCache`, `BodyScanCache`, `ProseIndex`, `MentionIndex`, `BacklinkIndex`, `ExportGraph` producer registration, `InlineHostResolver`, `| content` reads, and `{% target %}` overwrites—and, when placed on a note inside `isPathInTemplateFolders`, hides that note from `TemplatePicker`, `TemplateMapping`, `RhizomeCommand` registration, `VaultLiquidFs`, and authoring-folder cardinality lints. Rhizome itself never writes `RhizomeDoNotIndex` onto files inside `<rhizomeFolder>/` (`<rhizomeFolder>/logs/<epoch>.md` segments contain zero YAML frontmatter).
- **RhizomeCommand** (`RhizomeCommand: "create" | "insert" | ["create", "insert"]`, pure-ASCII CamelCase YAML `text` or `multitext` property active strictly on `.md` notes inside `templatesFolder` without `RhizomeDoNotIndex: true`; read forgivingly case-insensitively on both the property key—tolerating `rhizome-command`—and `"create"` / `"insert"` mode strings, deduplicated in canonical `create` $\to$ `insert` order; `I005`) registers zero-default-hotkey Obsidian Command Palette commands for that Template so users can invoke it directly or bind custom hotkeys in **Settings → Hotkeys**:
  - **Action-first collision-free Command Palette titles:**
    - `"create"` registers **`Create new note from template: <displayPath>`** (rendered by Obsidian as `Rhizome: Create new note from template: <displayPath>`), invoking `executeCreateNoteFromTemplate(plugin, templateFile)` under `LongFormRenderBudget` (`callback`, always available regardless of whether an editor is focused).
    - `"insert"` registers **`Insert from template: <displayPath>`** (rendered by Obsidian as `Rhizome: Insert from template: <displayPath>`), invoking `executeInsertFromTemplate(plugin, editor, hostFile, templateFile)` under `InteractiveRenderBudget` (`editorCheckCallback`, active whenever a `.md` Markdown editor is focused).
    - Built-in Rhizome command names never contain `:`, guaranteeing zero visual or naming collisions between user Template commands and current or future built-in commands.
  - **Rename-surviving Command IDs (`template:<mode>:<stableId>`, `100%` public Obsidian API):**
    - `RhizomeSettings` persists `templateCommandIds: Readonly<Record<string, string>>` (default `{}`), mapping each `<displayPath>` (normalized relative to `<rhizomeFolder>/templates/` without `.md`) to a collision-checked 8-character `[a-z0-9]` `<stableId>`.
    - Registered command IDs use the reserved `template:create:<stableId>` and `template:insert:<stableId>` namespace—mathematically disjoint from flat kebab-case built-in command IDs (`create-note-from-template`, `insert-from-template`, etc.).
    - On `vault.on('rename')` within `templatesFolder` (including subfolder moves), Rhizome moves the existing `<stableId>` from `<oldDisplayPath>` to `<newDisplayPath>` in `settings.templateCommandIds` and updates the registered command via public `plugin.addCommand(...)` with the **identical `id`** and updated `name`, preserving user-assigned hotkeys in `.obsidian/hotkeys.json` natively without touching private `app.hotkeyManager`. Relocating `rhizomeFolder` in Settings likewise preserves all `<displayPath>` $\to$ `<stableId>` entries intact. Deleting a template, moving it outside `templatesFolder`, removing `RhizomeCommand`, or setting `RhizomeDoNotIndex: true` unregisters its command(s) via public `plugin.removeCommand(id)` (pruning `<stableId>` when the file is deleted or moved outside `templatesFolder`).
  - **Zero-disk-IO startup & lazy execution validation ("Judge, don't sentence"):**
    - Hydrates synchronously from `app.metadataCache.getFileCache(file)?.frontmatter` once `MetadataCache` resolves (zero `Vault.read()` / `Vault.cachedRead()` calls during startup or reconciliation) and reconciles incrementally on `metadataCache.on('changed')`, `metadataCache.on('deleted')`, `vault.on('rename')`, `handleRhizomeFolderChanged()`, and `onExternalSettingsChange()`.
    - Unrecognized mode entries in `RhizomeCommand` (or `RhizomeCommand` placed outside `templatesFolder`) are ignored without blocking valid sibling modes, logging a `warn` (`source: 'template.commands'`). Block eligibility (`>= 1` top-level `rhizome[-sample]` block for `"create"`, and `>= 1` `InsertBlock` for `"insert"`) is validated lazily on command invocation, surfacing a plain-language `Notice` and `LoggerPort` `warn` (`source: 'template.commands'`) with zero vault or editor mutations if ineligible, while authoring-time feedback surfaces via the `command` icon on `.rhizome-codeblock-capability-pill` and CM6 frontmatter lints (`docs/spec/Editor Ergonomics and Autocomplete.md` §4.2, §4.3).
- **TemplateTrigger** is the command, link activation, or reactive rendering pass that causes Rhizome to evaluate a Template or RhizomeCodeBlock.
- **TemplatePicker** is an Obsidian FuzzySuggestModal that allows the user to pick a single eligible Template strictly from TemplateDirectory (`isPathInTemplatesFolder`, excluding `partialsFolder` and `layoutsFolder`). Escaping out of TemplatePicker cancels the TemplateTrigger with no vault or editor changes.
- **ActiveTemplate** is the Template note selected via TemplateMapping, TemplatePicker, or a dynamic `RhizomeCommand` palette command (or the open template/partial/layout ActiveNote under `isPathInTemplateFolders` during CollectTemplateInputs) for execution by a TemplateTrigger.
- **TemplateMapping** (`RhizomeSettings.templateMappings: readonly TemplateFolderMapping[]`, surfaced in **Settings → Rhizome → Templates** as **Folder templates** directly below **Fallback new-note folder** and above **Indexing** / **Diagnostics**, sorted in deterministic segment-wise natural order via `compareFolderPathsNaturally` alongside `excludedFolders`) is a user-configured association between a non-root vault folder (outside `rhizomeFolder` and `app.vault.configDir`) and a Template identifier stored relative to `<rhizomeFolder>/templates/` without `.md` (`isPathInTemplatesFolder`, so relocating `rhizomeFolder` preserves all mappings; `mergeSettings` validates static path legality without destructively deleting mappings across intermediate `rhizomeFolder` keystrokes). During note-creating triggers (`NewNoteFromTemplate` in default mode and `NewNoteFromUnresolvedLink`), Rhizome matches the parent folder of the initial TargetPath case-insensitively by longest mapped folder prefix (`Projects/2026` inherits `Projects` unless `Projects/2026` has its own mapping; vault root `""` never matches). If an eligible mapped Template exists (`>= 1` top-level `rhizome[-sample]` block and not `RhizomeDoNotIndex: true`), Rhizome uses it as ActiveTemplate without opening TemplatePicker; if the mapped Template is missing, `RhizomeDoNotIndex`-excluded, or lacks executable blocks on disk, Rhizome logs a `warn` (`source: 'template.run'`), shows a plain-language `Notice`, preserves `settings.templateMappings`, and falls back to TemplatePicker. TemplateMapping never applies to `InsertTemplateAtSelections`, to **Create new note from chosen template** (`id: 'create-note-from-chosen-template'`), or to direct `RhizomeCommand` invocations.
- **ActiveNote** is the note open and focused in the workspace when a TemplateTrigger is initiated, if any. Its normalized metadata is exposed in template scope as `{{ @active }}` (or `null` when no note is active; `@active.file.nnOrder` is `1..N` when ActiveNote is query-eligible and `null` when inside `isPathInTemplateFolders` or `excludedFolders`; see [`Tree Order.md`](./Tree%20Order.md) §1.2).
- **TargetNote** is a `.md` Markdown vault note—or, during `NewNoteFromTemplate` once Post-Core Track `D` lands, a `.docx` Word document (`DocxTarget`; see [`Docx Export.md`](./Docx%20Export.md))—created or updated via `{% target %}` (or default TargetPath) during a one-time TemplateTrigger.
- **ThisNote** is the note whose normalized metadata backs `this` during the evaluation of a RhizomeCodeBlock:
  - For a CreateBlock targeting a path that does not yet exist (and for NewNoteFromUnresolvedLink, as well as standalone reactive previews inside `templatesFolder`, `partialsFolder`, or `layoutsFolder` when fence `from "<path>"` is omitted), ThisNote is a virtual representation of TargetNote that dynamically updates in memory as `{% target %}` and `{% frontmatter %}` execute (`this.file.nnOrder` is `null` because uncommitted virtual notes are not yet in the vault tree order).
  - For a CreateBlock using `mode: "prepend"` and/or `mode: "append"` whose TargetNote already exists on disk (or was staged earlier in the same pass), ThisNote is initialized from that existing TargetNote's normalized metadata (preserving its live `1..N` `this.file.nnOrder` when TargetNote is an indexed query-eligible note on disk, or `null` when uncommitted/excluded) and dynamically updates in memory as `{% frontmatter %}` executes.
  - For an InsertBlock or ReactiveInsertBlock carrying `from "<path>"` on its opening fence, ThisNote is the vault note at `<path>` (preserving its live `1..N` `this.file.nnOrder` when query-eligible, `null` when excluded, or resolving gracefully to the empty `NULL_MATCH_PROTO` snapshot with `file: null` when `<path>` does not exist on disk).
  - Otherwise, for an InsertBlock in InsertTemplateAtSelections and for a ReactiveInsertBlock outside `isPathInTemplateFolders` without `from "<path>"`, ThisNote is the hosting note (ActiveNote / `sourcePath`, carrying its live `1..N` `this.file.nnOrder` when query-eligible and `null` when excluded).
- **SelectorExpression** is an unquoted Rhizome `<Expr> [as <TargetPath>]` argument (wrapping filter or operator pipelines in `(...)`) as defined in `docs/spec/Template Syntax.md`.
- **PositionMarkers** (`%% ◊prepend %%`, `%%. ◊prepend %%`, `%%! ◊prepend %%`, and their `◊append` counterparts) are standalone single-line Obsidian comments inside a TargetNote targeted by `{% target %}` edit modes:
  - A PositionMarker opens with `%%`, an optional visibility sigil (`.` or `!`, reusing the Live Preview rendering modes defined in `docs/spec/Rendering, Editor, and Sidebar Specification.md`: plain comment when omitted, hoverable collapsed badge for `.`, or hidden single-stop atomic range for `!`), optional spaces/tabs, the leading directive `◊prepend` or `◊append`, optional spaces/tabs plus single-line explanation text (free of `%%` and `Cc` control characters other than `\t`, for example `%%. ◊prepend — newest entries first %%` or `%%!◊append%%`), optional trailing spaces/tabs, and closes with `%%` on the same line.
  - Matched via the Unified Scanner (`docs/spec/Inline Property, Scanner, and Index Specification.md`) only when that single `InlineComment` span is preceded on its line by `0..3` spaces (`U+0020` only, preventing `>= 4`-column / `\t` markers in list continuations from turning into CommonMark `IndentedCode` after unindented edits), followed on its line only by spaces/tabs (`[ \t]*`), and lies outside excluded ranges (`Frontmatter`, `FencedCode`, `IndentedCode`, `InlineCode`, `BlockComment`). Comments where `◊prepend` / `◊append` is not the leading token (such as `%% Note about ◊append %%`) or inline properties (`%%.note:: ◊append%%`) are never treated as PositionMarkers.
  - Replacing a `◊prepend` PositionMarker line `<markerLine>` inserts `<markerLine>\n<rendered>` so the exact raw marker line (preserving its `0..3` leading spaces, visibility sigil, and explanation text) stays at the top of the stack for subsequent runs. If `prepend` is requested on a TargetNote containing zero `◊prepend` PositionMarkers, an implicit `prepend` position immediately after leading YAML frontmatter (top of body) is used.
  - Replacing an `◊append` PositionMarker line `<markerLine>` inserts `<rendered>\n<markerLine>` so the exact raw marker line stays at the bottom of the stack for subsequent runs. If `append` is requested on a TargetNote containing zero `◊append` PositionMarkers, an implicit `append` position at EOF is used.
  - **Empty-body guard on existing notes (`rendered === ""`):** When a `prepend` or `append` edit step against an already-existing TargetNote evaluates to an empty string (`rendered === ""`)—for example, a block that updates YAML metadata via `{% frontmatter %}` without emitting body Markdown—PositionMarker body insertion (and implicit fallback marker/newline insertion) is skipped completely so **zero body newlines** are added to the existing file.
- `{% target <Expr> [, mode: <Expr>, marker: <StrOrArrExpr>, format: <Expr>] %}` is a Rhizome tag that sets or overrides the vault-relative `.md` or `.docx` path of the current block's TargetNote (canonicalizing explicit `.docx` suffixes to `.docx` in Post-Core Track `D`, appending `.md` automatically when no extension is given, and rejecting unsupported extensions such as `.pdf` or `.epub` with `INVALID_TARGET_PATH`; see [`Docx Export.md`](./Docx%20Export.md) §1) without changing ActiveTemplate:
  - **Automatic subfolder creation & Pass-2 ancestor canonicalization / obstruction preflight (`I002`):**
    - Authors never create parent folders manually; any missing subfolders in `{% target %}` or FolderLadder TargetPath are created automatically at commit time via shared `ensureVaultParentFolders`.
    - Keeping `@core/templates` free of `obsidian` imports (`docs/spec/Architecture and Code Health Specification.md` §1.1) via an optional tree-inspection callback on `TargetPathClaimRegistry` (`inspectVaultPath?: (normalizedPrefix: string) => { readonly canonicalPath: string; readonly kind: 'file' | 'folder' } | null`), Pass 2 (`resolveInitialNewNoteTargetPath` and `applyTargetPathMutation`) walks ancestor directory segments (`0 .. n - 2`) top-down against the vault tree and active intra-pass `TargetPathClaimRegistry` claims:
      - If any ancestor segment (`0 .. n - 2`) matches an existing on-disk `'file'` or an earlier block's active file claim case-insensitively, Pass 2 fails immediately with `INVALID_TARGET_PATH` (using plain anti-jargon user copy) before any vault writes occur.
      - If an ancestor segment matches an existing on-disk `'folder'` case-insensitively, Pass 2 adopts that `TFolder`'s canonical casing; for missing deeper segments, Pass 2 reuses any first-seen intra-run folder claim casing from earlier blocks in the same pass and otherwise preserves the template's authored casing—so `this.file.path`, `this.file.parent`, `{{ @target }}`, and `{{ @created }}` always carry canonical vault paths across standalone reactive template/partial/layout previews, CollectTemplateInputs, and one-time triggers.
      - On the leaf `.md` or `.docx` path (`n - 1`), Pass 2 checks both on-disk `'folder'` entries and earlier blocks' claimed ancestor directory prefixes: `mode: "create"` resolves folder obstructions via `" 1"`, `" 2"`, etc. collision renaming, whereas `mode: "if_missing"`, `mode: "replace"` (`.docx` only), and `mode: "prepend"` / `"append"` (`.md` only) fail Pass 2 with `INVALID_TARGET_PATH`.
      - Releasing a block's claim (`claimRegistry.release(blockIndex)`) releases both its file claim and any ancestor-directory claims recorded for `blockIndex`.
  - **`.docx` binary targets (`format: "manuscript" | "vellum"`, `mode: "create" | "if_missing" | "replace"` — Post-Core Track `D`, [`Docx Export.md`](./Docx%20Export.md)):**
    - Accepted strictly in `NewNoteFromTemplate` (plus simulated previews in `rhizome-sample` / `CollectTemplateInputs`); `InsertTemplateAtSelections` and `NewNoteFromUnresolvedLink` reject `.docx` targets in Pass 2 (`INVALID_TARGET_PATH`).
    - `format:` (`"manuscript"` default | `"vellum"`, case-insensitive) is permitted **only** on `.docx` targets (failing Pass 1 / Pass 2 with `INVALID_TARGET_PATH_ARGS` on `.md` paths). `mode: "replace"` (recoverable overwrite via `FileManager.trashFile` + `Vault.createBinary`) is permitted **only** on `.docx` targets, while `"prepend"`, `"append"`, and `marker:` are rejected on `.docx` targets. Staged `{% frontmatter %}` populates `docProps/core.xml`, `docProps/custom.xml`, and (`"manuscript"` only) the generated Title Page & Running Header; `{% cursor %}` emits any `<Expr>` text as a runtime no-op with a `DOCX_CURSOR_NOOP_WARNING` in `rhizome-sample`; `{{ @created }}` entries carry `file.extension: "docx"` and `file.nnOrder: null`.
  - **Omitted `mode:` or `mode: "create"` (default):** Always stages creating a new note, resolving case-insensitive collisions against existing vault entries and prior claims in the same run by appending `" 1"`, `" 2"`, etc. to the base name (`marker:` is rejected in Pass 1 when `mode:` is omitted or statically `"create"`, and rejected in Pass 2 before any vault writes if dynamic `mode:` resolves to `"create"`).
  - `mode: "if_missing"` (mutually exclusive with `"prepend"` and `"append"`): Stages creating TargetNote at the exact path if it does not yet exist on disk or in the current run; if TargetNote already exists, the current CreateBlock becomes a no-op (`marker:` is rejected in Pass 1 when `mode:` is statically `"if_missing"`, and rejected in Pass 2 before any vault writes if dynamic `mode:` resolves to `"if_missing"`).
  - `mode: "prepend"`, `mode: "append"`, or `mode: ["prepend", "append"]` (combinable with each other; mutually exclusive with `"if_missing"`): Overrides collision renaming into create-or-edit mode at the exact path:
    - **Optional `marker: <StrOrArrExpr>` scoping & validation:** When omitted, matches any standalone PositionMarker of the active direction (`◊prepend` for `"prepend"`, `◊append` for `"append"`). When supplied (`string` or non-empty `string[]`, trimmed and deduplicated case-insensitively in first-seen order), every label entry must be a non-empty single-line string containing no `"%%"` substring or `\r` / `\n` characters (failing Pass 1 on invalid static literals and Pass 2 before any vault writes on invalid dynamic values, including empty `[]`). Matches only standalone PositionMarkers whose trimmed scanner `label` (`docs/spec/Inline Property, Scanner, and Index Specification.md` §4) case-insensitively matches an entry in `marker:`—allowing a single note to host multiple independent insertion slots (e.g., `%%! ◊append scenes %%` vs. `%%! ◊append log %%`) without duplicating edits across unrelated sections.
    - **When TargetNote does not yet exist:** Creates TargetNote with the rendered content. If the rendered body already contains one or more explicit matching PositionMarkers for an active mode, those explicit markers are preserved as-is; otherwise a default plain PositionMarker—carrying the first normalized label `<primaryLabel>` when `marker:` was supplied—is added once at the corresponding edge (`%% ◊prepend [<primaryLabel>] %%\n<rendered>` when `"prepend"` has no matching explicit `◊prepend` marker; `<rendered>\n%% ◊append [<primaryLabel>] %%` when `"append"` has no matching explicit `◊append` marker).
    - **When TargetNote already exists (on disk or staged earlier in the same run):** Inserts the block's rendered content once at every matching PositionMarker in TargetNote (preserving each matched marker's raw text); if zero matching PositionMarkers exist for an active mode, inserts once at the implicit top-of-body (`prepend`) or EOF (`append`) fallback position—adding a single plain marker carrying the first normalized label (`%% ◊prepend <primaryLabel> %%` / `%% ◊append <primaryLabel> %%`) when `marker:` was specified so subsequent runs target that slot deterministically without duplicating `<rendered>`.
- **CreateBlock** is a RhizomeCodeBlock in ActiveTemplate whose compiled template tree (including any referenced `{% layout %}` or `{% render %}` files) contains at least one `{% target %}` tag. CreateBlocks are processed independently in document order. If all `{% target %}` tags in a CreateBlock are bypassed at runtime (for example, inside an untaken `{% if %}` branch) or skipped via `mode: "if_missing"`, that CreateBlock becomes a no-op for the current run rather than falling back to an InsertBlock.
- **InsertBlock** is a RhizomeCodeBlock whose compiled template tree contains no `{% target %}` tag. Multiple InsertBlocks in an ActiveTemplate are processed as one logical InsertBlock: rendered in document order (sharing heading state, merging staged `{% frontmatter %}`, and tracking `{% cursor %}` offsets across the combined output) and concatenated with `\n\n` into a single Markdown result before being applied.
- `{{ @created }}` is a read-only array in template scope containing the normalized virtual note objects (including final resolved `file.path` and `file.basename`; `file.nnOrder` is `null` on uncommitted virtual entries and preserves live `1..N` `file.nnOrder` only when an entry edited an already-indexed note on disk via `mode: "prepend"` / `"append"`) of all non-skipped CreateBlocks already staged earlier in the current ActiveTemplate pass.
- `{{ @input }}` is a read-only nested record exposed on the shared root template state (`{{ @input.<deep.path> }}`) holding all user values collected via `{% prompt %}` and `{% suggest %}` across the current ActiveTemplate pass (propagating across `{% if %}` branches, `{% layout %}` files, `{% render %}` partials, and sibling blocks within that pass without colliding with or being shadowed by local `{% assign %}` variables):
  - Each canonical dotted target path in `{{ @input }}` begins in an internal untouched state (distinct from `null`, `""`, `false`, or `0`).
  - Compatible re-encounters skip prompting (first-satisfied-wins); incompatible re-encounters that re-prompt overwrite `@input.<deep.path>` (last-executed-wins). Setting a scalar on a path that previously held a nested object (or setting a child path beneath a path that previously held a scalar) overwrites that subtree and clears any invalidated ancestor or descendant touched markers.
- **Selection** is a CodeMirror 6 selection range consisting of an anchor and a head within ActiveNote. If anchor and head are equal, the Selection is zero-width (a cursor).
- **Selections** is the non-empty array of one or more CodeMirror 6 Selection ranges in ActiveNote captured when the TemplateTrigger starts, sorted in ascending document order.
- `{{ @selections }}` is an array of strings representing the selected text of each Selection in Selections (`""` for each zero-width Selection).
- `{{ @selection }}` is a string representing the text of the current Selection being evaluated (or the first Selection when evaluating NewNoteFromTemplate).
- `{{ @clipboard }}` is a string representing the text contents of the system clipboard, read lazily only if ActiveTemplate references `@clipboard`.
- `{% cursor %}` or `{% cursor <Expr> %}` is a Rhizome tag that emits `""` (when given no expression) or the rendered `<Expr>` text, and records an anchor-to-head Selection spanning that emitted text so CodeMirror 6 places the cursor or selection(s) there when the target Markdown editor receives focus.
- `{% heading <Expr> %}` (and contextual heading state): Only initial host/selection context and explicit `{% heading %}` tags set or advance the active heading level; hardcoded raw `#` headings written in template content pass through verbatim without altering heading state. Initial heading depth is:
  - The surrounding heading depth of the hosting note immediately preceding the code block for any ReactiveInsertBlock (including when viewing a Template note reactively, allowing authors to test heading shifts by placing placeholder headings above a block).
  - The surrounding heading depth of ActiveNote at each individual Selection for InsertBlocks in InsertTemplateAtSelections (carried across concatenated InsertBlocks).
  - `0` for standalone note creation or `{% target %}` edits (CreateBlocks, promoted InsertBlocks in NewNoteFromTemplate, and NewNoteFromUnresolvedLink).
- `{% callout [<TypeExpr> [, <TitleExpr>]] [, fold: "open" | "closed"] %} ... {% endcallout %}` is a Rhizome block tag that wraps rendered inner content in an Obsidian callout (`> [!type]± Title`, defaulting `<TypeExpr>` to `"note"` and collapsing header newlines to `' '`). Non-empty body lines are prefixed with `> ` and blank lines with bare `>`, supporting arbitrary nesting and shifting any recorded inner `{% cursor %}` UTF-16 selection offsets by `+2` per non-empty line (`+1` per blank line) plus the header line length.
- `{% frontmatter <ArgList> %}` is a Rhizome tag that accumulates structured frontmatter mutations on the shared block state (evaluated left-to-right with last-executed-wins precedence, updating virtual `this` immediately) to be written atomically via Obsidian's `FileManager.processFrontMatter()`. Each positional `<Expr> [as <TargetPath>]` argument may evaluate to:
  - A scalar, array literal (`["#a", "#b"] as tags`), or `TemporalDrop` (`@today as created`) projected into `<TargetPath>` (using leaf-segment omission on paths such as `this.tags` or `title`).
  - A plain key-value record (such as `note.properties` or `(note.properties | pick: author, year)`), copying all entries in the record (including merged frontmatter and inline properties when `.properties` is passed).
  - A normalized note object (`VaultQueryMatch`, such as `{% frontmatter sourceNote %}`), which copies **only** frontmatter-sourced metadata (`source === 'frontmatter'` entries from `locations.properties`, `locations.tags`, and `locations.aliases`, plus `cssclasses`, excluding reserved Rhizome frontmatter keys `RhizomeDoNotIndex` and `RhizomeCommand`) so pairing `{% frontmatter sourceNote %}` with `{{ sourceNote | content: transclude: false }}` (or `{{ sourceNote | content }}`) clones a note's frontmatter without duplicating inline `%%.key:: value%%` / `[key:: value]` properties, prose `#tags`, or system properties into YAML.
- `{% prompt <type>: <DefaultExpr> [as <TargetPath>], ... %}` is a Rhizome tag evaluated dynamically during Pass 2 rendering:
  - `<type>` is one of `text`, `multiline`, `number`, `checkbox`, `date`, or `datetime` (defaulting to `text` on positional `<DefaultExpr> as <TargetPath>`); `<DefaultExpr>` evaluates to the field's initial default value; field labels are humanized from `<TargetPath>`.
  - Any field whose `<TargetPath>` is already touched in the current ActiveTemplate pass with a compatible `<type>` (`text` also satisfies `multiline`) is omitted from the modal regardless of its default value. If all fields in the tag are omitted, no modal opens. If a field is re-presented due to an incompatible `<type>`, the existing value is pre-filled if coercible.
  - Remaining fields in the tag are presented together in a single form modal; submitted values are stored at `@input.<TargetPath>` (marking each path touched) and the tag emits `""`. Escaping out of the modal cancels the entire TemplateTrigger.
- `{% suggest <CandidatesExpr> [as <TargetPath>], ... [, multiple: <BoolExpr>] %}` is a Rhizome tag evaluated sequentially during Pass 2 rendering:
  - `<CandidatesExpr>` yields the candidate list (scalars are wrapped in a single-element array; normalized note objects display their note basename/path in the modal while binding the full note object(s) to `@input.<TargetPath>`).
  - **Single-select mode (`multiple` omitted or `false`):** If `<TargetPath>` is already touched in the current ActiveTemplate pass and its current value is a member of the evaluated candidate list (matched by `file.path` for note objects or strict equality for scalars/temporals), the modal is skipped; otherwise an Obsidian FuzzySuggestModal is presented, storing the chosen value at `@input.<TargetPath>` (marking it touched) and emitting `""`.
  - **Multi-select mode (`multiple: true`):** Presents a multi-select fuzzy picker modal allowing `0..N` candidate selections and stores a frozen array (`T[]`, `[]` if submitted empty) at `@input.<TargetPath>` (marking it touched) and emitting `""`. If `<TargetPath>` is already touched with an array whose elements are all members of `<CandidatesExpr>`, the modal is skipped. Escaping out of any modal (`Esc`) cancels the entire TemplateTrigger with zero vault writes.
- `| icon` (`{{ <NameExpr> | icon [: size: <NumberExpr>, color: <ColorExpr>] }}`; see `docs/spec/Icon.md`) is a synchronous Pass 2 Liquid filter (vectorized over `string[]`) whose output splits on `TemplateTargetState.isReactive`:
  - **Reactive renders (`TemplateTargetState.isReactive === true`, including `ReactiveInsertBlock` and inline `` `◊ ...` `` spans):** Resolves `<NameExpr>` via `IconPort` and emits a single-line, `\n`-free, `|`-free `<span class="rhizome-icon[ rhizome-icon-<token>]" aria-hidden="true"[ style="..."]><svg ...>...</svg></span>` centered on `0.5cap` and themed exclusively through Obsidian `--text-*` / `--color-*` modifier classes (falling back to `"circle-help"` or default `size:` / `color:` with a non-blocking `TemplateDiagnostic` on unrecognized dynamic vault values).
  - **One-time renders (`TemplateTargetState.isReactive === false`, across `NewNoteFromTemplate`, `InsertTemplateAtSelections`, and `NewNoteFromUnresolvedLink`):** Evaluates `<NameExpr>`, `size:`, and `color:` at template run time and emits the minimal canonical `this`-free inline code span `` `◊ "<canonicalName>" | icon[: size: <S>][, color: "<canonicalColor>"]` `` (omitting default `size: 1` and omitted `color:`, with `docs/spec/Template Syntax.md` §3.3's scanner-backed output finalizer automatically escaping unescaped `|` $\to$ `\|` on GFM table rows outside fenced code blocks, including `{% capture %}` interpolations, and adjusting `cursorRanges` offsets), keeping vault Markdown clean in Source mode and free of `<svg>` prose bloat.
- **Uncertain outputs, `RhizomeIfTag` `[!uncertain]` callouts, & cross-codeblock exports (`docs/spec/Uncertainty.md` §4.5, §5 & `docs/spec/Exports and Imports.md` §1):**
  - **Inline distributions & boolean comparisons (`{{ x }}`):** Emit single-line `<span class="rhizome-dist">...</span>` sparklines or `<span class="rhizome-cmp">...</span>` monotone check/`×` + 4-bucket micro-bars when `TemplateTargetState.isReactive === true`, and emit self-contained `` `◊ "<44-char-base64>" | dist: ...` `` or `` `◊ ... | cmp` `` inline code spans when `isReactive === false` (automatically escaped as `\|` on GFM table rows outside fenced code blocks via `Template Syntax.md` §3.3's scanner-backed output finalizer and inside `| table` cells).
  - **Block-level `| plot` & `| drivers`:** When `isReactive === true`, `| plot` mounts an interactive density/CDF card and `| drivers` renders a two-opacity theme-accent Tornado / Decision-Flip card; when `isReactive === false`, `| plot` emits a 3-line frozen ` ```rhizome ` snapshot codeblock wrapping `"<base64>" | dist: ... | plot` and `| drivers` emits a GFM Markdown table with clickable `[[Note Path|displayName]]` WikiLinks.
  - **Scenario-muxed `{% if %}` (`RhizomeIfTag`):** Block-level uncertain conditionals emit foldable `> [!uncertain|true]+` (`lucide-check`) / `> [!uncertain|false]-` (`lucide-x`) callouts and shift any inner `{% cursor %}` UTF-16 selection offsets by the callout header length plus `+2` per non-empty body line (`+1` per blank `>` line), matching `{% callout %}`; mid-line or GFM table-cell splits emit `.rhizome-uncertain-inline` pills reactively or `` `◊ ... | choose: ...` `` spans in one-time mode (auto-escaping `|` $\to$ `\|` on GFM table rows).
  - **Cross-codeblock purity (`{% export %}` vs. `{% import %}` / `@import`):** Pass 1 rejects `{% export %}` inside any `CreateBlock` or any codeblock containing `{% target %}`, `{% frontmatter %}`, `{% prompt %}`, `{% suggest %}`, or `{% cursor %}` (`TEMPLATE_SYNTAX_ERROR`). Read-only `{% import %}` and `@import.<ExportPath>` remain available across both reactive previews and all one-time TemplateTriggers.
- `| content` (`{{ note_or_array | content [: <SectionExpr> [as <TargetPath>], ...] [, exclude: <RuleOrArray>, transclude: <BoolExpr>] }}`, retiring `| body`) is an asynchronous Pass 2 Liquid filter—disallowed inside synchronous collection-filter item expressions (`where` / `sort` / `group` / `map` / `pick` / `table` / `cumulative` / `pivot`) and synchronous inline `` `◊` `` spans so queries remain strictly cache-sized—that reads Markdown note content on demand and either returns cleaned Markdown text (collapsing runs of 3+ blank lines down to `\n\n`) or enriches cloned records at `as <TargetPath>`:
  - **Mandatory frontmatter removal:** Leading YAML frontmatter (`--- ... ---`) is always stripped.
  - **Positive `<SectionExpr>` selection & `as <TargetPath>` enrichment:**
    - When `as` is omitted on a single note/path: `0` positional arguments select the whole body; `1+` positional arguments select matching level-agnostic `"Heading"` / `"#Heading"` section subtrees (`H1`–`H6`, case-insensitive, fence-aware; `"##+"` strings fail validation with a hint to use `"#Heading"`) or `"^block-id"` / `"#^block-id"` blocks, returning `""` gracefully when absent.
    - When `as <TargetPath>` is present on positional `<SectionExpr>` arguments (`"*" as prose` for the whole body, `"Scene Prose" as prose, "Synopsis" as synopsis` for named sections): accepts a `VaultQueryMatch` or `VaultQueryMatch[]`, reads each referenced file from disk at most once, and writes the cleaned string(s) onto `shallowClonePlainRecord` clones (rejecting closed-world `VaultQueryMatch` root keys in Pass 1) so downstream synchronous filters (`| words | size`, `| group`, `| cumulative`, `| pivot`, `| table`) can aggregate extracted prose (where `| words` strips inline `.rhizome-icon`, `.rhizome-dist`, `.rhizome-cmp`, and `.rhizome-uncertain-inline` spans so rendered icons and uncertain badges contribute `0` words).
  - **Recursive `.md` transclusions (`transclude: true` default when `"embeds"` is not excluded):**
    - Inlines Markdown note transclusions (`![[Note]]`, `![[Note#Heading]]`, `![[Note#^block]]`) up to Obsidian's depth cap of `5` with `(resolvedPath, canonicalSubpath)` ancestor cycle breaking (`transclude: false` preserves raw `![[...]]` syntax).
    - Child calls derive their positive inclusion strictly from the transclusion link's own subpath (never inheriting outer `<SectionExpr>` arguments) while inheriting the caller's `exclude:` rules unchanged; non-Markdown embeds (`.png`, `.pdf`, `.canvas`, audio, external URLs) remain intact.
  - **Unified `exclude:` rules (`exclude: <RuleOrArray>`, retiring separate `heading:` and `language:` parameters):**
    - Block exclusions: `"#<Heading>"` (level-agnostic `H1`–`H6` section subtree removal; `"##+"` rejected), `"^<block-id>"` (block removal), `"codeblocks"` or `"```<lang>"` (all or language-matched code blocks), `"callouts"` or `"[!<type>]"` (all or type-matched `> [!type]` callouts, keeping plain `> ` blockquotes), `"tasks"`, `"tables"`, and `"footnotes"` (`[^id]`, `^[...]`, and `[^id]: ...`).
    - Leading-title & inline exclusions: `"title"` (removes only an opening ATX/Setext heading line at the start of the extracted content unit after skipping leading blank lines and stripped metadata, keeping all subsequent headings intact), `"comments"` (`%%...%%` and `<!--...-->`, unwrapping `~` inline-property wrappers while keeping `~`'s inner prose), `"properties"` (all delimited `.`/`!`, `~` wrappers, standalone `bare` `- k:: v` lines, and Dataview `[k:: v]`/`(k:: v)` fields), `"blockids"` (trailing ` ^block-id` tokens), `"embeds"` (`![[...]]` and `![...](...)`), `"links"` (unwraps wikilinks and Markdown links to display text), `"tags"` (inline `#tags` + preceding space), and `"highlights"` (unwraps `==...==` spans and 6-color `==🔴...==`..`==🟣...==` / inline `| highlight` marks to their inner prose text).
    - Ordered-last `/pattern/imsu` regex literals: executed **last** in template declaration order across remaining non-code prose segments (matching globally per segment even when `g` is omitted), after surviving headings are re-leveled relative to active `{% heading %}` depth.
  - **Embedded Rhizome constructs inside `| content` (root and recursively transcluded `.md` notes):**
    - **Reactive renders (`TemplateTargetState.isReactive === true`):** Automatically strips `rhizome` and `rhizome-sample` fenced code blocks (cycle prevention).
    - **One-time renders (`TemplateTargetState.isReactive === false`):** Preserves `rhizome` and `rhizome-sample` fenced code blocks (unless excluded by `"codeblocks"` or `"```rhizome"`) and rewrites any opening fence without an explicit `from "..."` clause to include `from "<source.file.path>"` while preserving any `active` or `closed` token (for example, ` ```rhizome active ` $\to$ ` ```rhizome from "Chapters/Ch 01.md" active `).
    - **Both modes (inline `◊` expressions):** Evaluates synchronous `` `◊ ...` `` inline expressions outside excluded code, comment, and `{% raw %}` spans against each respective source note as `this` (preserving each indexed source note's live `1..N` `this.file.nnOrder` and propagating `TemplateTargetState.isReactive`) before emission so host-relative inline expressions never silently rebind to the compiled destination note—evaluating `` `◊ ... | icon` `` and uncertain `` `◊ ...` `` spans to `.rhizome-icon` / `.rhizome-dist` / `.rhizome-cmp` HTML spans during reactive `| content` previews while resolving/preserving canonical `this`-free `` `◊ "<name>" | icon...` ``, `` `◊ "<base64>" | dist...` ``, and `` `◊ ... | cmp` `` spans idempotently during one-time `| content` extraction.

### Render Budgets and Triggers

- **InteractiveRenderBudget** (`5,000 ms` render time, `32 MB` / `32,000,000` LiquidJS filter memory-allocation units, `3.25 MiB` / `3,407,872` UTF-16 code units) is the tighter time, memory, and output-character ceiling applied to ReactiveInsertBlocks (both outside and inside `isPathInTemplateFolders`), inline `` `◊` `` spans, CollectTemplateInputs, InsertTemplateAtSelections (`atCursor`), and NewNoteFromUnresolvedLink (including write-ahead crash-sentinel quarantine and standby callouts on ReactiveInsertBlocks prior to un-virtualized DOM rendering).
- **LongFormRenderBudget** is the elevated time, memory, and output-character ceiling applied to all one-time NewNoteFromTemplate renders (`trigger === 'newNote'` with `TemplateTargetState.isReactive === false`, covering both CreateBlocks and promoted concatenated InsertBlocks), whose output is written directly to vault files without mounting an un-virtualized code-block DOM widget:
  - **Mobile tier** (`platform.isMobile || platform.isMobileApp`, including desktop `obsidian dev:mobile on` emulation): `15,000 ms` render time, `64 MB` (`64,000,000` allocation units), `8.00 MiB` (`8,388,608` UTF-16 code units).
  - **Desktop tier** (`!platform.isMobile && !platform.isMobileApp`): `30,000 ms` render time, `128 MB` (`128,000,000` allocation units), `16.00 MiB` (`16,777,216` UTF-16 code units).
- **Unshadowable `TemplateTargetState.isReactive`:** Pass 2 attaches `isReactive: boolean` and the active `RenderBudget` onto `TemplateTargetState` behind `TEMPLATE_TARGET_STATE_SYMBOL` on `ctx.globals` (never as a shadowable Liquid variable), preserving exact reactive vs. one-time semantics across `{% assign %}`, `{% capture %}`, `{% render %}` isolated partial scopes, and `{% layout %}` chains while keeping standalone reactive template/partial/layout previews (`trigger === 'newNote'`, `isReactive === true`) distinct from one-time NewNoteFromTemplate execution (`trigger === 'newNote'`, `isReactive === false`).

The following are the TemplateTriggers:

- **ReactiveInsertBlock** is any RhizomeCodeBlock rendered reactively in place by Obsidian's Markdown renderer (whether the hosting note resides outside or inside `isPathInTemplateFolders`) under InteractiveRenderBudget:
  - It never opens modals or writes files. TabMode flags (`active`, `closed`), `{% cursor %}`, `{{ @selections }}`, `{{ @selection }}`, and `{{ @clipboard }}` are runtime no-ops (emitting non-blocking diagnostics in `rhizome-sample` explain plans). Outside `isPathInTemplateFolders` (`templatesFolder`, `partialsFolder`, and `layoutsFolder`), `{% target %}` and `{% frontmatter %}` are no-ops; inside `isPathInTemplateFolders` when the opening fence omits `from "<path>"` (`isTemplatePreview`), `{% target %}` and `{% frontmatter %}` update in-memory virtual `this`, `{{ @target }}`, and `{{ @frontmatter }}` (alongside `{{ @template }}`) for previewing without touching disk. When the opening fence specifies `from "<path>"`, `this` binds to the note at `<path>` (or an empty `NULL_MATCH_PROTO` snapshot when missing on disk). Inside `partialsFolder` and `layoutsFolder` (`isPathInPartialsOrLayoutsFolder` on the codeblock's own authoring file path, never `fromPath`), `{% mock <Expr> [as <VarPath>], ... %}` executes **strictly** when that partial or layout note itself is rendered directly as the root standalone block (`currentFile === null`, both when fence `from "<path>"` is omitted and when `from "<path>"` pins `this`, binding `<VarPath>`s with `"assign:" + canonicalVarPath` uncertain seed ownership) and becomes a pure `0`-character, `0`-allocation Pass-2 no-op whenever invoked via `{% render %}` or `{% layout %}` (`currentFile !== null`; `I004`). `{% prompt %}`, `{% suggest %}`, `{{ @input }}`, and `{{ @created }}` are no-ops unless an ephemeral snapshot has been populated for that template, partial, or layout file via CollectTemplateInputs.
  - Healthy committed renders expose a hover-revealed copy button (offset beside Obsidian's edit-block button in Live Preview and shown on hover in Reading View; hidden during standby, error, or quarantine states) that copies the committed rendered Markdown string directly to the system clipboard.
- **CollectTemplateInputs** is a Rhizome authoring command (registered via `checkCallback` and available whenever ActiveNote resides in `templatesFolder`, `partialsFolder`, or `layoutsFolder` — `isPathInTemplateFolders` — regardless of whether a Source tab or Reading tab is focused) that flushes any unsaved editor buffer for ActiveNote, executes a full top-to-bottom in-memory pass across ActiveNote's RhizomeCodeBlocks under InteractiveRenderBudget with interactive `{% prompt %}` and `{% suggest %}` modals enabled (creating or modifying zero vault files), stores the resulting `{{ @input }}` and simulated `{{ @created }}` snapshot in memory keyed by `ActiveNote.path` (until all workspace leaves for that note close or the user resets it), and refreshes all open reactive panes for `ActiveNote` while preserving tab focus. If a prior test snapshot already exists for `ActiveNote.path`, CollectTemplateInputs starts with a fresh untouched map and fresh `{{ @created }}` array while seeding initial modal UI defaults from the prior snapshot. A companion **Reset template preview inputs** command (`id: 'reset-template-preview-inputs'`, zero default hotkeys, available via `checkCallback` whenever ActiveNote is in `isPathInTemplateFolders` and holds a stored preview snapshot; see `docs/spec/Editor Ergonomics and Autocomplete.md` §4.1) clears the stored `@input` / `@created` snapshot for `ActiveNote.path` and refreshes open reactive panes for `ActiveNote`.
- **NewNoteFromTemplate** is a Rhizome command that creates or updates (`prepend` / `append` on `.md`; `create` / `if_missing` / `replace` on `.docx` once Track `D` lands) one or more `.md` notes or `.docx` Word documents from ActiveTemplate under LongFormRenderBudget (using TemplateMapping when present, opening TemplatePicker via _Create new note from chosen template_, or running ActiveTemplate directly when invoked via a template's `RhizomeCommand: create` palette command).
- **InsertTemplateAtSelections** is a Rhizome command that evaluates an ActiveTemplate (chosen via TemplatePicker or invoked directly via a template's `RhizomeCommand: insert` palette command) once per Selection in ActiveNote under InteractiveRenderBudget, executing any CreateBlocks and replacing each Selection with the concatenated InsertBlocks.
- **NewNoteFromUnresolvedLink** is a Rhizome trigger (invoked on activating an unresolved wiki-link or markdown link in ActiveNote, or via the editor command/context menu on an unresolved link) that creates the missing `.md` note from an eligible single-note ActiveTemplate under InteractiveRenderBudget so the link resolves.

## Compilation and Pass-Order Rules

1. **Pass 1 (Static Parse & Validation):** Rhizome parses the root RhizomeCodeBlock (validating any fence `from "<path>"` clause) alongside all transitively referenced `{% layout %}` and `{% render %}` files (`RhizomeLayoutTag` and `RhizomeRenderTag` validate positional `<Expr> [as <VarPath>]` bindings and reject legacy `key: val` / `key=val` / `with` / `for` forms with migration hints, just as `RhizomeAssignTag` rejects legacy `=`), extracting `{% query %}` blocks strictly from root codeblocks outside `partialsFolder` and `layoutsFolder` (encountering `{% query %}` or `{% rhizome %}` `query ... endquery` inside any `.md` file in `partialsFolder` or `layoutsFolder`—whether opened standalone or loaded via `{% render %}` / `{% layout %}`—fails Pass 1 with `TEMPLATE_SYNTAX_ERROR` and a self-teaching hint to pass root `query.<name>` results in or read shared `@import.<ExportPath>` exports, retiring cross-file query lifting, cross-file `DUPLICATE_QUERY_NAME` tracking, and `indirectLoopFiles` indirect-loop query checks; `I004`), validating `{% mock %}` folder placement (`isPathInPartialsOrLayoutsFolder` only, failing Pass 1 elsewhere with `TEMPLATE_SYNTAX_ERROR` and rejecting duplicate or prefix-colliding `<VarPath>`s across the partial/layout file), validating `{% target %}` and top-level `{% export %}` options, rejecting codeblocks that combine fence `from "<path>"` with `{% target %}` or combine `{% export %}` with `{% target %}`, `{% frontmatter %}`, `{% prompt %}`, `{% suggest %}`, or `{% cursor %}`, rejecting static uncertain `{% for %}` loop bounds, and validating that `{% query %}` never appears inside a direct `{% for %}` loop and neither `{% prompt %}` nor `{% suggest %}` appears inside a direct loop (`{% for %}`) or an indirect loop (a partial transitively invoked from inside a loop).
2. **Pass 1.5 (Static Queries):** All extracted non-`this` queries execute against the in-memory vault cache, populating `query.*` before Pass 2 begins.
3. **Pass 2 (Bounded Async Rendering & Modal Clock Pausing):**
   - `{% prompt %}` and `{% suggest %}` are allowed inside conditionals (`{% if %}`, `{% elsif %}`, `{% else %}`), `{% layout %}` files, and non-loop `{% render %}` partials, executing only when control flow reaches them (`{% unless %}` and `{% case %}` / `{% when %}` are retired in favor of `{% if ... %}` / `{% elsif ... %}`).
   - While any `{% prompt %}` or `{% suggest %}` modal is awaiting user input, the Pass 2 render-timeout clock (`ctx.renderLimit`) is paused so user think-time never counts toward InteractiveRenderBudget or LongFormRenderBudget.
   - _Layout ordering note:_ Because LiquidJS evaluates bare top-level expressions in a child template (`STORE` pass) before executing its `{% layout %}` file (`OUTPUT` pass), child templates that read `{{ @input.<deep.path> }}` values collected by a `{% layout %}` must place those dependent expressions inside named `{% block %}` tags. Pass 1 / `Template Walkthrough` emits a warning when a child template reads `@input.*` outside `{% block %}` while wrapping a layout that declares `{% prompt %}` or `{% suggest %}`.

## One-Time Render Template

All one-time TemplateTriggers pin a single reference timestamp across the entire execution and preflight all work in memory before performing any vault or editor writes. If any block fails validation/rendering or the user cancels any modal (`Esc`), the entire TemplateTrigger aborts with zero files created and zero edits applied.

### NewNoteFromTemplate

1. Set the initial default TargetNote path to TargetPath (resolved via FolderLadder + `"Untitled.md"`, canonicalizing any existing on-disk ancestor `TFolder` prefixes case-insensitively and failing Pass 2 with `INVALID_TARGET_PATH` if an ancestor segment is obstructed by an existing `TFile`).
2. Determine ActiveTemplate:
   1. When invoked via a template's `RhizomeCommand: create` command (`id: 'template:create:<stableId>'`), verify that the bound Template exists in TemplateDirectory, is not opted out via `RhizomeDoNotIndex: true`, and contains at least one top-level `rhizome[-sample]` block (otherwise log a `warn` under `source: 'template.commands'`, show a plain-language `Notice`, and stop with zero vault writes), and set ActiveTemplate directly to that Template without checking TemplateMapping or opening TemplatePicker.
   2. When invoked in default mode (`id: 'create-note-from-template'`), look up the parent folder of TargetPath in TemplateMapping using case-insensitive longest-prefix non-root matching. If a mapping matches and resolves to an eligible Template in TemplateDirectory, set ActiveTemplate to that mapped Template; if a mapping matches in settings but the file is missing, `RhizomeDoNotIndex`-excluded, or has zero executable blocks on disk, log a `warn`, show a `Notice`, leave `settings.templateMappings` intact, and fall through to step 2.3.
   3. Otherwise (or when invoked via **Create new note from chosen template**, `id: 'create-note-from-chosen-template'`), prompt the user with TemplatePicker to choose ActiveTemplate.
3. Initialize a single ActiveTemplate pass with a fresh `{{ @input }}` (all paths untouched), `{{ @created }} = []`, a path-claim and staged-note registry (`TargetPathClaimRegistry` wired with `inspectVaultPath`), `{{ @active }}`, lazy `{{ @clipboard }}`, `{{ @selections }}`, and `{{ @selection }}` (first Selection's text, or `""`).
4. Preflight blocks under LongFormRenderBudget:
   1. **If ActiveTemplate contains one or more CreateBlocks:** Ignore all InsertBlocks and preflight each CreateBlock independently in document order:
      - Bind `this` to the virtual TargetNote initialized at TargetPath, with initial heading depth `0`.
      - Render through Pass 1, Pass 1.5, and Pass 2:
        - Reached `{% prompt %}` and `{% suggest %}` tags update shared `{{ @input }}` (skipping satisfied touched paths and pausing the timeout clock while modals are open).
        - Reached `{% target %}` tags validate the `.md` path without changing ActiveTemplate, walking ancestor segments top-down to canonicalize existing on-disk `TFolder` prefixes (and first-seen intra-pass subfolder claims) case-insensitively and rejecting any ancestor segment obstructed by an on-disk `TFile` or prior-block file claim (`INVALID_TARGET_PATH`):
          - Default mode (`mode: "create"`) claims a case-insensitively unique path (`" 1"`, `" 2"`, etc., including when obstructed at the leaf by an existing `TFolder` or prior-block claimed directory prefix) and binds virtual `this` to that new TargetNote.
          - `mode: "if_missing"` checks whether the exact path already exists on disk or was already staged in step 4.1 (failing Pass 2 with `INVALID_TARGET_PATH` if the leaf collides with an existing `TFolder` or prior-block claimed directory prefix); if the note exists, marks the CreateBlock as skipped; otherwise claims the exact path.
          - `mode: "prepend"`, `mode: "append"`, or `mode: ["prepend", "append"]` (with optional `marker:` label scoping) targets the exact path (failing Pass 2 with `INVALID_TARGET_PATH` if the leaf collides with an existing `TFolder` or prior-block claimed directory prefix); if the note already exists on disk or was staged earlier in step 4.1, binds `this` to that existing/staged TargetNote's normalized metadata.
        - Reached `{% frontmatter %}` tags update staged frontmatter and re-normalize `this`.
        - `| icon` evaluates dynamic expressions and emits minimal canonical `this`-free `` `◊ "<name>" | icon...` `` inline code spans (`isReactive === false`).
        - `| content` reads, extracts, and cleans referenced note content (and any recursively inlined `.md` transclusions up to depth `5`) on demand—evaluating embedded synchronous `` `◊ ...` `` inline spans against each respective source note as `this` (preserving `` `◊ "<name>" | icon...` `` spans idempotently) and rewriting `from`-less `rhizome`/`rhizome-sample` opening fences to include `from "<source.file.path>"` in one-time mode.
        - Reached `{% cursor %}` tags record body-relative selection offsets (including `{% callout %}` line-prefix shifts).
      - If no `{% target %}` executed at runtime (for example, skipped by `{% if %}`) or `mode: "if_missing"` matched an existing note, release that block's file and ancestor-directory claims and discard the CreateBlock as a no-op; otherwise stage the CreateBlock (creating a new virtual note or applying its PositionMarker `prepend` / `append` whole-block edits—scoped to `marker:` when present—onto the staged/existing TargetNote) and append the resulting virtual note metadata to `{{ @created }}`.
   2. **If ActiveTemplate contains zero CreateBlocks:** Render all InsertBlocks in document order as one concatenated `.md` note targeting a single collision-resolved TargetPath from step 1 (`"Untitled.md"`, `"Untitled 1.md"`, etc., with Pass-2 canonicalized ancestor prefixes), sharing `{{ @input }}`, carrying heading state starting at `0`, merging staged `{% frontmatter %}` in order (immediately visible on virtual `this` when `!hostPinned` and on `{{ @frontmatter }}` in subsequent blocks), recording `{% cursor %}` offsets across the concatenated output, resolving combined TabMode (`active` wins if any block carries `active`; `closed` applies only if all blocks carry `closed`; otherwise `'background'`), and joining rendered markdown with `\n\n`.
5. If step 4 fails (other than user modal cancellation, which aborts silently), cancel the TemplateTrigger, notify the user, and log the diagnostic error.
6. Commit each staged TargetNote in order:
   1. For `.docx` targets (`isDocxTarget === true`, Post-Core Track `D`; see [`Docx Export.md`](./Docx%20Export.md) §1.3), ensure parent folders exist via `ensureVaultParentFolders`, trash any existing `.docx` via `FileManager.trashFile()` when `mode === "replace"`, write the preflight-built OOXML archive via `vault.createBinary()`, skip `FileManager.processFrontMatter()`, show a confirmation `Notice`, and invoke `app.openWithDefaultApp(committedFile.path)` only if this `.docx` target is the final staged target carrying `TabMode: 'active'`.
   2. For newly created `.md` notes, re-verify the claimed path, ensure parent folders exist via shared case-insensitive `ensureVaultParentFolders` (walking `app.vault.getRoot()` `TFolder.children` case-insensitively, verifying `instanceof TFolder`, calling `app.vault.createFolder(...)` only for genuinely missing suffix segments while re-checking case-insensitively on concurrent sync races so macOS/Windows/iOS case-insensitive filesystems never fail with `EEXIST`), and write the rendered content via `vault.create()`. For existing `.md` notes modified via `prepend` and/or `append`, if any edit step rendered non-empty body text (`rendered !== ""`), apply the non-empty PositionMarker insertions atomically via `Vault.process()` (or via a single atomic `Editor.transaction()` if that note is open in an active Markdown editor); when an edit step rendered `""` alongside staged `{% frontmatter %}` mutations on an existing file, skip body insertion for that step so zero body newlines are added. Route any unexpected commit I/O failure through `LoggerPort` and surface a clean user notification/modal without unhandled promise rejections.
   3. If `{% frontmatter %}` staged any entries for a `.md` TargetNote, write/merge them via `FileManager.processFrontMatter()`.
   4. Open `.md` tabs according to TabMode:
      - `closed`: do not open a new tab.
      - Default (no TabMode flag): open in an unfocused background tab if not already open.
      - `active`: open (or reveal) the tab; only the **last** staged TargetNote marked `active` receives focus.
7. If a `.md` TargetNote marked `active` received focus in step 6.4 and recorded one or more `{% cursor %}` ranges, compute their post-frontmatter document offsets and set the CodeMirror 6 Selections in that editor (otherwise place the caret at the start of the inserted/created body).
8. Release control back to the user.

### InsertTemplateAtSelections

1. Require an ActiveNote with an active Markdown editor; otherwise `InsertTemplateAtSelections` is unavailable.
2. When invoked via a template's `RhizomeCommand: insert` command (`id: 'template:insert:<stableId>'`), verify that the bound Template exists in TemplateDirectory, is not opted out via `RhizomeDoNotIndex: true`, and contains at least one InsertBlock (otherwise log a `warn` under `source: 'template.commands'`, show a plain-language `Notice`, and stop with zero editor or vault writes), and set ActiveTemplate directly to that Template; otherwise prompt the user with TemplatePicker to select an ActiveTemplate that contains at least one InsertBlock (Templates with zero InsertBlocks are omitted from TemplatePicker; TemplateMapping is never used here).
3. Sort Selections in ascending document order and initialize trigger-wide shared state: pinned reference timestamp, initial default TargetPath (resolved via FolderLadder + `"Untitled.md"` with Pass-2 ancestor canonicalization), `{{ @active }}` bound from ActiveNote, lazy `{{ @clipboard }}`, full `{{ @selections }}` array, and a shared path-claim / staged-note registry (`TargetPathClaimRegistry` wired with `inspectVaultPath`).
4. For each Selection in Selections, run an independent ActiveTemplate pass under InteractiveRenderBudget:
   1. Reset `{{ @input }}` (all paths untouched) and `{{ @created }} = []` for this Selection, and bind `{{ @selection }}` to this Selection's text.
   2. Preflight each CreateBlock in ActiveTemplate independently in document order using the CreateBlock rules in `NewNoteFromTemplate` step 4.1 (binding `this` to each CreateBlock's virtual or existing TargetNote with initial heading depth `0`, canonicalizing ancestor `TFolder` prefixes, rejecting on-disk `TFile` or intra-pass file/folder obstructions, resolving default collision paths, `mode: "if_missing"`, or `mode: "prepend"`/`"append"` via the shared registry without changing ActiveTemplate, staging `{% frontmatter %}` and `{% cursor %}`, and appending each non-skipped TargetNote for this Selection to `{{ @created }}`). CreateBlocks run regardless of Selection width unless guarded by a template conditional such as `{% if @selection != "" %}`.
   3. Preflight all InsertBlocks in ActiveTemplate in document order as one concatenated insertion against `this` bound to ActiveNote (unless overridden on an individual block's fence by `from "<path>"`), starting heading depth at ActiveNote's surrounding heading level immediately preceding this Selection, sharing this Selection's `{{ @input }}` and `{{ @created }}`, merging staged `{% frontmatter %}`, joining rendered markdown with `\n\n`, and recording any `{% cursor %}` offsets within the joined replacement.
5. If any iteration in step 4 fails (other than user modal cancellation), cancel the TemplateTrigger, notify the user, and log the diagnostic error.
6. Commit all staged work across all Selections:
   1. Commit every staged CreateBlock's TargetNote in order via the shared `commitStagedTargetNotes` / `ensureVaultParentFolders` helper (creating missing parent folders case-insensitively with `instanceof TFolder` verification, creating new files or applying `prepend`/`append` edits, applying staged `{% frontmatter %}` via `FileManager.processFrontMatter()`, logging/reporting any unexpected commit I/O failure cleanly, and opening tabs per TabMode where `closed` opens no tab, default opens unfocused, and only the final `active` CreateBlock across the entire trigger is slated for focus).
   2. Replace all Selections in ActiveNote with their respective concatenated InsertBlock markdown in a single atomic CodeMirror 6 `changeByRange` transaction so a single Undo reverts all insertions, and map any recorded InsertBlock `{% cursor %}` ranges across the updated ranges (defaulting to zero-width cursors at the end of each inserted span when no `{% cursor %}` was used).
   3. If InsertBlocks staged any `{% frontmatter %}` entries across the Selections, merge them in Selection order onto ActiveNote via `FileManager.processFrontMatter()` after the editor transaction settles and adjust ActiveNote's Selections for any YAML length delta.
   4. Focus resolution: if one or more staged CreateBlocks had the `active` TabMode flag, focus the **last** such CreateBlock's tab and apply its `{% cursor %}` Selections; otherwise keep focus in ActiveNote with ActiveNote's updated Selections.
7. Release control back to the user.

### NewNoteFromUnresolvedLink

`NewNoteFromUnresolvedLink` activates only on unresolved non-embed internal `.md` note links (`[[WikiLink]]` and `[Label](Path/To%20Note.md)`, excluding `![[...]]` / `![...](...)` embeds, external URI schemes, `#same-note` subpath links, explicit non-Markdown file extensions such as `.canvas` / `.base` / `.pdf` / media / attachments, and links inside YAML frontmatter, comments, inline code, or fenced/indented codeblocks) across four user surfaces: (a) Reading View `a.internal-link` click/mobile tap, (b) collapsed Live Preview link click/mobile tap or `Mod+Click` in Source mode / expanded Live Preview, (c) right-click `editor-menu` (**Create new note from unresolved link**, plus **Create new note from unresolved link with chosen template** bypassing `TemplateMapping` when the destination folder matches a mapping), and (d) the `create-note-from-unresolved-link` command (**Create new note from unresolved link**, zero default hotkeys, enabled via `editorCheckCallback` when the primary cursor is on an unresolved non-embed internal `.md` link).

1. Resolve the `.md` TargetNote path from the activated unresolved link in ActiveNote, canonicalizing any existing on-disk ancestor `TFolder` prefixes case-insensitively:
   1. If the link target contains a folder path (`[[Missing/Sub/Note]]` or relative `./` / `../` resolved against ActiveNote), normalize and canonicalize existing ancestor folder prefixes on that path (with `.md`) as TargetNote.
   2. If the link target is a bare base name (`[[Note]]`), combine the parent folder of TargetPath (from FolderLadder, including any uncreated `newNoteFallbackFolder`) with `<baseName>.md` as TargetNote.
2. Verify TargetNote and its ancestor segments against the vault tree (including case-insensitive path checks):
   - Do **not** append numeric collision suffixes (`" 1"`), because doing so would leave the activated unresolved link in ActiveNote unresolved. If an existing on-disk `TFile` obstructs any ancestor folder segment, or if an existing non-note file or `TFolder` obstructs the leaf TargetNote path, notify the user, log the diagnostic error, and cancel the TemplateTrigger with zero vault writes; if a matching Markdown note already exists at that target, open it and stop.
3. Determine ActiveTemplate:
   - An ActiveTemplate is eligible for `NewNoteFromUnresolvedLink` only if it produces a single `.md` note—specifically, either **zero CreateBlocks** (one or more InsertBlocks concatenated as one) or **exactly one CreateBlock and zero InsertBlocks** (multi-CreateBlock and mixed CreateBlock + InsertBlock Templates are omitted from TemplatePicker).
   - Unless invoked via **Create new note from unresolved link with chosen template**, look up the parent folder of TargetNote in TemplateMapping. If an eligible mapped Template exists, use it; if a mapped Template is missing, excluded, or multi-note ineligible, preserve the mapping, notify the user, and fall back to TemplatePicker; if no mapping exists, prompt with TemplatePicker.
   - If zero eligible single-note Templates exist in `<RhizomeFolder>/templates` (and no `TemplateMapping` matched), click/tap activations delegate transparently to Obsidian's native `app.workspace.openLinkText(...)` without showing error modals or warning notices, whereas explicit command or `editor-menu` invocations notify the user with a plain-language `Notice` and make zero vault writes.
4. Preflight ActiveTemplate under InteractiveRenderBudget with a fresh `{{ @input }}`, initial heading depth `0`, `this` bound to the virtual TargetNote from step 1 (unless an InsertBlock explicitly pins `from "<path>"`), and `{{ @active }}` bound to the note where the link was activated:
   1. If ActiveTemplate contains a single CreateBlock, treat every `{% target %}` tag inside it as a no-op so TargetNote remains locked to the `.md` unresolved link's canonicalized path; otherwise render and join all InsertBlocks with `\n\n` (recording `{% cursor %}` offsets across the joined output).
   2. Evaluate `{% prompt %}`, `{% suggest %}` (updating `{{ @input }}` with the render-timeout clock paused), `{% frontmatter %}`, `{% callout %}`, `| icon`, `| content`, `{{ @selections }}`, `{{ @selection }}`, `{{ @clipboard }}`, and `{% cursor %}` during Pass 2 rendering.
5. If step 4 fails (other than user modal cancellation), cancel the TemplateTrigger, notify the user, and log the diagnostic error.
6. Ensure parent folders exist via shared case-insensitive `ensureVaultParentFolders` (`instanceof TFolder` verification + missing-suffix `vault.createFolder(...)`), create TargetNote with the rendered body markdown, and apply any staged `{% frontmatter %}` entries via `FileManager.processFrontMatter()`, routing any unexpected commit I/O error through `LoggerPort` and user notification without unhandled rejections.
7. Handle tab opening and focus according to TabMode (where `active` wins if any concatenated InsertBlock carries `active`, and `closed` applies if all blocks carry `closed`):
   - `closed`: leave TargetNote closed on disk (the link in ActiveNote resolves in place).
   - Default (no TabMode flag): open TargetNote in a new unfocused background tab, keeping focus in ActiveNote.
   - `active`: open TargetNote, give its editor focus, and place CodeMirror 6 Selections at any recorded `{% cursor %}` ranges (adjusted for serialized frontmatter length).
8. Release control back to the user.

---

## Decision Records

### `I001` — `FolderLadder` Terminal Rung & `obsidianFiles` Default Deferral

```mermaid
flowchart TD
  I001{{"(Rev 1.1)<br/>Issue: How should FolderLadder resolve its terminal fallback<br/>and handle Obsidian's default 'Vault folder' / open-less<br/>'Same folder as current file' new-note settings?"}}

  I001 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Hardcoded vaultRoot ('') terminal rung +<br/>obsidianFiles returning '' on 'root'/unset"])
  I001 ip002@==> P002(["ACCEPTED<br/>(Rev 1.1)<br/>Configurable newNoteFallbackFolder + @template.folders.fallback +<br/>obsidianFiles deferring on 'root'/unset and open-less 'current'"])

  P002 win001@-- "wins over" --> P001

  P001 pro001@-- "+" --> P003["(Rev 1.0 - benefit)<br/>Zero additional folder settings;<br/>vault root always exists on disk"]
  P001 con001@-. "-" .-> P004["(Rev 1.0 - cost)<br/>Obsidian's default 'Vault folder' ('root') halts at Rung 2 (''),<br/>making Rung 3 activeNote dead by default"]
  P001 con002@-. "-" .-> P005["(Rev 1.0 - cost)<br/>Users cannot route unmatched new notes into an Inbox/<br/>folder without overriding Obsidian-wide new-file settings"]

  P002 pro002@-- "+" --> P006["(Rev 1.1 - benefit)<br/>'root'/unset and open-less 'current' defer to activeNote -> fallback,<br/>so default Obsidian vaults follow ActiveNote naturally"]
  P002 pro003@-- "+" --> P007["(Rev 1.1 - benefit)<br/>Configurable newNoteFallbackFolder (default '') + @template.folders.fallback<br/>supports uncreated or excludedFolders-unindexed Inbox/ workflows"]
  P002 con003@-. "-" .-> P008["(Rev 1.1 - cost)<br/>Requires migrating persisted 'vaultRoot' -> 'fallback' and<br/>auto-creating non-existent fallback folders on commit"]

  P006 thus001@---> C001("(Rev 1.1)<br/>Rung 2 returns a folder only on explicit 'folder' path or 'current' with a valid ActiveNote; Home.md at root yields '' on Rung 3 while no ActiveNote yields null")
  P007 thus002@---> C002("(Rev 1.1)<br/>excludedFolders never filters FolderLadder candidates and changing rung/fallback invalidates codeBlockRenderCache + activeQueryRoster")
  P008 thus003@---> C003("(Rev 1.1)<br/>PluginDataStore.mergeSettings migrates legacy 'vaultRoot' to 'fallback'")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I001 issue
  class P001 rejected
  class P002 accepted
  class P003,P004,P005,P006,P007,P008 argument
  class C001,C002,C003 consequence
  class pro001,pro002,pro003 linkPro
  class con001,con002,con003 linkCon

  ip002@{ animate: true }
  pro002@{ animate: true }
  pro003@{ animate: true }
  con003@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
  thus003@{ animate: true }
```

### `I002` — Incomplete, Case-Mismatched, & File-Obstructed `{% target %}` Folder Paths

```mermaid
flowchart TD
  I002{{"(Rev 1.1)<br/>Issue: How should Rhizome resolve missing subfolders,<br/>case-mismatched existing ancestor folders, and file/folder<br/>obstructions in {% target %} and FolderLadder paths?"}}

  I002 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Commit-only exact-case getAbstractFileByPath<br/>ensureParentFolders without Pass-2 tree inspection"])
  I002 ip002@==> P002(["ACCEPTED<br/>(Rev 1.1)<br/>Pass-2 case-insensitive TFolder prefix canonicalization +<br/>on-disk TFile & intra-pass obstruction preflight + shared ensureVaultParentFolders"])

  P002 win001@-- "wins over" --> P001

  P001 pro001@-- "+" --> P003["(Rev 1.0 - benefit)<br/>TargetPathClaimRegistry needs zero vault-tree<br/>inspection callbacks during Pass 2"]
  P001 con001@-. "-" .-> P004["(Rev 1.0 - cost)<br/>Case-mismatched existing folders ('projects/New/Note' vs. 'Projects/')<br/>miss getAbstractFileByPath and throw EEXIST on macOS/Windows/iOS"]
  P001 con002@-. "-" .-> P005["(Rev 1.0 - cost)<br/>File-obstructed segments ('Notes.md/Sub/Note') or multi-block file/folder<br/>clashes fail mid-commit after earlier blocks already wrote to disk"]

  P002 pro002@-- "+" --> P006["(Rev 1.1 - benefit)<br/>Pass-2 canonicalization gives this.file.path, @target, and @created<br/>canonical on-disk TFolder casing before commit"]
  P002 pro003@-- "+" --> P007["(Rev 1.1 - benefit)<br/>On-disk TFile and intra-pass file/folder obstructions abort Pass 2<br/>with INVALID_TARGET_PATH and zero vault writes"]
  P002 pro004@-- "+" --> P008["(Rev 1.1 - benefit)<br/>Shared case-insensitive ensureVaultParentFolders walks TFolder.children<br/>across all three one-time triggers without EEXIST crashes"]
  P002 con003@-. "-" .-> P009["(Rev 1.1 - cost)<br/>Adds an optional inspectVaultPath callback on TargetPathClaimRegistry<br/>and splits ladder/target modules to stay <= 350 LOC"]

  P007 thus001@---> C001("(Rev 1.1)<br/>Folder-obstructed leaf .md paths rename (' 1') in 'create' mode and fail Pass 2 in 'if_missing'/'prepend'/'append' modes")
  P008 thus002@---> C002("(Rev 1.1)<br/>NewNoteFromTemplate, InsertTemplateAtSelections, and NewNoteFromUnresolvedLink share ensureVaultParentFolders in vault-target-tree.ts")
  P009 thus003@---> C003("(Rev 1.1)<br/>@core/templates stays free of obsidian imports via inspectVaultPath and Chunk 4.2a removes template-folder-ladder.ts + target-path.ts from LEGACY_FILE_CEILINGS")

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
  class C001,C002,C003 consequence
  class pro001,pro002,pro003,pro004 linkPro
  class con001,con002,con003 linkCon

  ip002@{ animate: true }
  pro002@{ animate: true }
  pro003@{ animate: true }
  pro004@{ animate: true }
  con003@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
  thus003@{ animate: true }
```

### `I003` — Partial & Layout File Representation & Authoring Workbench Support

```mermaid
flowchart TD
  I003{{"(Rev 1.1)<br/>Issue: How should partial and layout files be represented<br/>on disk and previewed/tested while authoring?"}}

  I003 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Unfenced raw .md partial and layout files<br/>treated directly as RhizomeCodeBlock bodies"])
  I003 ip002@==> P002(["REJECTED<br/>(Rev 1.1)<br/>Dedicated .rhizome file extension<br/>registered via Plugin.registerExtensions"])
  I003 ip003@==> P003(["ACCEPTED<br/>(Rev 1.1)<br/>Standard .md partial and layout notes mandating<br/>exactly one closed top-level rhizome[-sample] codeblock"])

  P002 win001@-- "wins over" --> P001
  P003 win002@-- "wins over" --> P002

  P001 pro001@-- "+" --> P004["(Rev 1.0 - benefit)<br/>Standard .md files remain readable if Rhizome is disabled<br/>and open natively in Obsidian's MarkdownView"]
  P001 con001@-. "-" .-> P005["(Rev 1.0 - cost)<br/>YAML frontmatter, documentation headings/prose, and example fences<br/>leak verbatim into {% render %} and {% layout %} output"]
  P001 con002@-. "-" .-> P006["(Rev 1.0 - cost)<br/>Authors cannot preview or test partials/layouts standalone via<br/>rhizome-sample, from '<path>', or CollectTemplateInputs"]
  P001 con003@-. "-" .-> P007["(Rev 1.0 - cost)<br/>Requires a separate unfenced Zone 2 CM6 scanner<br/>for editor autocomplete and linting"]

  P002 pro002@-- "+" --> P008["(Rev 1.1 - benefit)<br/>Prevents accidental Reading-mode Markdown rendering<br/>of unfenced Liquid template fragments"]
  P002 con004@-. "-" .-> P009["(Rev 1.1 - cost)<br/>Strands vault files in an unopenable custom extension<br/>when Rhizome is disabled or uninstalled"]
  P002 con005@-. "-" .-> P010["(Rev 1.1 - cost)<br/>Custom TextFileView loses Obsidian's native MarkdownView<br/>CM6 lifecycle, EditorSuggest, and wikilink tooling"]

  P003 pro003@-- "+" --> P004
  P003 pro004@-- "+" --> P011["(Rev 1.1 - benefit)<br/>Surrounding YAML frontmatter, prose docs, comments, and<br/>example code fences never leak into {% render %} or {% layout %}"]
  P003 pro005@-- "+" --> P012["(Rev 1.1 - benefit)<br/>Standalone rhizome-sample, from '<path>' host pinning, and<br/>CollectTemplateInputs work directly inside partials/ and layouts/"]
  P003 pro006@-- "+" --> P013["(Rev 1.1 - benefit)<br/>Retires Zone 2 unfenced CM6 scanner; Zone 1 fenced blocks<br/>unify notes, templates/, partials/, and layouts/"]
  P003 con006@-. "-" .-> P014["(Rev 1.1 - cost)<br/>Adds one opening/closing fence per partial or layout and<br/>tracks fileLineOffsets (bodyStartLine - 1) for .md line numbers"]

  P011 thus001@---> C001("(Rev 1.1)<br/>VaultLiquidFs keeps exists(filepath) === true on existing .md files while failing Pass 1 with TEMPLATE_SYNTAX_ERROR on 0 blocks, 2+ blocks, unclosed fences, or fenceInfoError, and strips valid fence flags on caller loads")
  P012 thus002@---> C002("(Rev 1.1)<br/>isTemplatePreview and CollectTemplateInputs / Reset template preview inputs span isPathInTemplateFolders while TemplatePicker and TemplateMapping stay strictly isPathInTemplatesFolder")
  P014 thus003@---> C003("(Rev 1.1)<br/>VaultLiquidFs binds fileSources to extracted block.source (keeping sentinel hashes prose-invariant) and tracks fileLineOffsets (bodyStartLine - 1) for callout and explain line numbers")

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
  class P004,P005,P006,P007,P008,P009,P010,P011,P012,P013,P014 argument
  class C001,C002,C003 consequence
  class pro001,pro002,pro003,pro004,pro005,pro006 linkPro
  class con001,con002,con003,con004,con005,con006 linkCon

  ip003@{ animate: true }
  pro003@{ animate: true }
  pro004@{ animate: true }
  pro005@{ animate: true }
  pro006@{ animate: true }
  con006@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
  thus003@{ animate: true }
```

### `I004` — Root-Only `{% query %}` Boundary & `{% mock %}` Partial/Layout Input Declarations

```mermaid
flowchart TD
  I004{{"(Rev 1.2)<br/>Issue: Where may {% query %} execute across template files,<br/>and how should partials and layouts declare standalone preview inputs?"}}

  I004 ip001@==> P001(["REJECTED<br/>(Rev 1.1)<br/>Cross-file Pass-1 {% query %} lifting across partials/layouts +<br/>ad-hoc {% assign %} | default: preview fallbacks"])
  I004 ip002@==> P002(["REJECTED<br/>(Rev 1.2)<br/>Dedicated query-only partials or<br/>runtime-enforced partial signature contracts"])
  I004 ip003@==> P003(["ACCEPTED<br/>(Rev 1.2)<br/>Root-only {% query %} + vault {% export %}/@import sharing +<br/>standalone-preview {% mock Expr [as VarPath] %} in partials/ & layouts/"])

  P003 win001@-- "wins over" --> P001

  P001 pro001@-- "+" --> P004["(Rev 1.1 - benefit)<br/>Partials can bundle self-contained vault queries<br/>without caller arguments or vault exports"]
  P001 con001@-. "-" .-> P005["(Rev 1.2 - cost)<br/>Couples Pass 1 to cross-file query lifting, duplicate-name<br/>collisions, indirectLoopFiles walks, and analyzer suppressions"]
  P001 con002@-. "-" .-> P006["(Rev 1.2 - cost)<br/>Authors resort to {% assign %} | default: guards that run on<br/>every caller render and mask real null/vacuous values"]

  P002 pro002@-- "+" --> P007["(Rev 1.2 - benefit)<br/>Separates data-fetching partials from presentation<br/>and catches missing caller args at runtime"]
  P002 con003@-. "-" .-> P008["(Rev 1.2 - cost)<br/>Duplicates {% export %} / @import.* with a second<br/>unindexed query-sharing mechanism"]
  P002 con004@-. "-" .-> P009["(Rev 1.2 - cost)<br/>Hard runtime parameter enforcement violates<br/>'judge, don't sentence' on optional partial inputs"]

  P003 pro003@-- "+" --> P010["(Rev 1.2 - benefit)<br/>Partials and layouts return to pure Liquid presentation;<br/>cross-file query lifting and indirect-loop query checks vanish"]
  P003 pro004@-- "+" --> P011["(Rev 1.2 - benefit)<br/>{% mock %} runs strictly in standalone partial/layout preview<br/>(including with fence from '<path>') and is a 0-cost caller no-op"]
  P003 pro005@-- "+" --> P012["(Rev 1.2 - benefit)<br/>Static mock entries power AuthoringCapabilityStore call-site<br/>warnings, missing-mock hints, and post-as fuzzy suggestions"]
  P003 con005@-. "-" .-> P013["(Rev 1.2 - cost)<br/>Shared vault queries move to root codeblocks or<br/>{% export %} + @import.*, and partials/layouts reject {% query %}"]

  P010 thus001@---> C001("(Rev 1.2)<br/>Pass 1 rejects {% query %} inside partialsFolder and layoutsFolder with self-teaching hints and retires cross-file query lifting")
  P011 thus002@---> C002("(Rev 1.2)<br/>{% mock %} is restricted to partialsFolder/layoutsFolder in Pass 1 and executes in Pass 2 iff currentFile === null")
  P012 thus003@---> C003("(Rev 1.2)<br/>RhizomeMockTag omits ownScope(), exposing static entries for intra-partial collision checks, caller lints, and post-as autocomplete")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I004 issue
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

### `I005` — Pure-ASCII System Frontmatter (`RhizomeDoNotIndex` & `RhizomeCommand`), Frontmatter-Free Logs, & Rename-Surviving Command IDs

```mermaid
flowchart TD
  I005{{"(Rev 1.3)<br/>Issue: How should notes opt out of indexing and how should<br/>templates register hotkey-bindable Command Palette commands<br/>without command clashes, private APIs, or non-ASCII YAML friction?"}}

  I005 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Nested ◊Rhizome: {'001': ...} YAML object +<br/>per-template command list in Settings data.json"])
  I005 ip002@==> P002(["REJECTED<br/>(Rev 1.3)<br/>Path-baked command IDs (template:create:Path)<br/>migrated on rename via private app.hotkeyManager"])
  I005 ip003@==> P003(["ACCEPTED<br/>(Rev 1.3)<br/>Pure-ASCII RhizomeDoNotIndex & RhizomeCommand frontmatter +<br/>frontmatter-free logs + data.json template:mode:stableId map"])

  P002 win001@-- "wins over" --> P001
  P003 win002@-- "wins over" --> P002

  P001 pro001@-- "+" --> P004["(Rev 1.0 - benefit)<br/>Single ◊Rhizome namespace unlikely to collide<br/>with user frontmatter keys"]
  P001 con001@-. "-" .-> P005["(Rev 1.3 - cost)<br/>Non-ASCII ◊ is awkward to type and nested {'001': ...}<br/>renders as an uneditable JSON blob in Obsidian Properties UI"]
  P001 con002@-. "-" .-> P006["(Rev 1.3 - cost)<br/>Settings-tab command lists violate Vault-is-Truth (#3 & #9)<br/>and break when sharing template .md files across vaults"]
  P001 con003@-. "-" .-> P007["(Rev 1.3 - cost)<br/>Writing ◊Rhizome frontmatter onto <rhizomeFolder>/logs/*.md<br/>is redundant clutter since <rhizomeFolder>/ is path-excluded"]

  P002 pro002@-- "+" --> P008["(Rev 1.3 - benefit)<br/>Zero surrogate ID map persisted in data.json"]
  P002 con004@-. "-" .-> P009["(Rev 1.3 - cost)<br/>Mutates undocumented app.hotkeyManager / .obsidian/hotkeys.json,<br/>violating Obsidian Community Plugin review rules"]

  P003 pro003@-- "+" --> P010["(Rev 1.3 - benefit)<br/>RhizomeDoNotIndex (checkbox) and RhizomeCommand (create/insert)<br/>edit natively in Obsidian Properties UI and travel with the note"]
  P003 pro004@-- "+" --> P011["(Rev 1.3 - benefit)<br/>template:<mode>:<stableId> IDs + ':'-delimited titles prevent<br/>all clashes and survive live renames via 100% public Plugin APIs"]
  P003 pro005@-- "+" --> P012["(Rev 1.3 - benefit)<br/>MetadataCache-only startup hydration (0 Vault.read calls) and<br/>frontmatter-free <rhizomeFolder>/logs/ blocked by path in | content"]
  P003 con005@-. "-" .-> P013["(Rev 1.3 - cost)<br/>Persists compact templateCommandIds in data.json and requires<br/>offline-rename pruning + onExternalSettingsChange reconciliation"]

  P010 thus001@---> C001("(Rev 1.3)<br/>◊Rhizome: {'001': ...} is retired in favor of RhizomeDoNotIndex: true, stripped alongside RhizomeCommand by {% frontmatter sourceNote %}")
  P011 thus002@---> C002("(Rev 1.3)<br/>Create new note from template: <displayPath> and Insert from template: <displayPath> bind zero default hotkeys and re-register in place on vault.on('rename')")
  P012 thus003@---> C003("(Rev 1.3)<br/>LOG_FILE_HEADER drops YAML frontmatter and ContentPort blocks <rhizomeFolder>/logs/** by path")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I005 issue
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

### `I006` — `rhizomeFolder` First-Use Onboarding, Blur/Enter Commit, Obstruction Validation, & Authoring-Folder Provisioning

```mermaid
flowchart TD
  I006{{"(Rev 1.4)<br/>Issue: How and when should Rhizome provision <rhizomeFolder> and its<br/>required authoring folders without per-keystroke folder spam,<br/>unprompted cold-start writes, or silent hotkey/setting fallout?"}}

  I006 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Passive live-keystroke control: 'text' setting;<br/>never create <rhizomeFolder>/{templates,partials,layouts}"])
  I006 ip002@==> P002(["REJECTED<br/>(Rev 1.4)<br/>Auto-create on every valid setControlValue keystroke +<br/>unprompted cold-start creation + migrate old folder contents"])
  I006 ip003@==> P003(["ACCEPTED<br/>(Rev 1.4)<br/>First-use pulsing Settings onboarding + blur/Enter/pick commit +<br/>TFile obstruction rejection + unified ConfirmationModal +<br/>case-insensitive {templates,partials,layouts} provisioning"])

  P003 win001@-- "wins over" --> P001

  P001 pro001@-- "+" --> P004["(Rev 1.0 - benefit)<br/>Zero background vault directory writes<br/>when settings load or change"]
  P001 con001@-. "-" .-> P005["(Rev 1.4 - cost)<br/>Forces authors to memorize exact plural subfolder names<br/>(templates, partials, layouts) and leaves folder unverified"]

  P002 pro002@-- "+" --> P006["(Rev 1.4 - benefit)<br/>Subfolders exist immediately without<br/>explicit commit or onboarding UI"]
  P002 con002@-. "-" .-> P007["(Rev 1.4 - cost)<br/>Live text-control keystrokes spam orphan prefix folders<br/>(S/, Sy/, Sys/...) across the vault while typing"]
  P002 con003@-. "-" .-> P008["(Rev 1.4 - cost)<br/>Moving files breaks multi-set template switching<br/>and violates Opt-in First (#5) & Never Worse Than Manual (#7)"]

  P003 pro003@-- "+" --> P009["(Rev 1.4 - benefit)<br/>First-use Settings prompt with pulsing accent border lets users<br/>choose or accept Rhizome/ before staking the directory tree"]
  P003 pro004@-- "+" --> P010["(Rev 1.4 - benefit)<br/>Blur/Enter/suggest commit + case-insensitive ensureVaultFolder<br/>provisions templates/, partials/, layouts/ cleanly across Sync/Git"]
  P003 pro005@-- "+" --> P011["(Rev 1.4 - benefit)<br/>Inline TFile obstruction rejection + single ConfirmationModal<br/>surfaces hotkey pruning and fallback/mapping overlaps upfront"]
  P003 con004@-. "-" .-> P012["(Rev 1.4 - cost)<br/>Persists rhizomeFolderInitialized in settings and replaces<br/>declarative text control with a custom SettingDefinitionRender row"]

  P009 thus001@---> C001("(Rev 1.4)<br/>onLayoutReady opens Settings -> Rhizome with .rhizome-folder-onboarding-pulse when !rhizomeFolderInitialized and finalizes on commit or hide()")
  P010 thus002@---> C002("(Rev 1.4)<br/>ensureRhizomeAuthoringFolders creates <rhizomeFolder>/{templates,partials,layouts} on commit, startup, and external sync while keeping logs/ & calibration/ lazy and old folders untouched")
  P011 thus003@---> C003("(Rev 1.4)<br/>validateRhizomeFolderSelection blocks TFile collisions inline and ConfirmationModal warns once on orphaned templateCommandIds or fallback/mapping overlap")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I006 issue
  class P001,P002 rejected
  class P003 accepted
  class P004,P005,P006,P007,P008,P009,P010,P011,P012 argument
  class C001,C002,C003 consequence
  class pro001,pro002,pro003,pro004,pro005 linkPro
  class con001,con002,con003,con004 linkCon

  ip003@{ animate: true }
  pro003@{ animate: true }
  pro004@{ animate: true }
  pro005@{ animate: true }
  con004@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
  thus003@{ animate: true }
```
