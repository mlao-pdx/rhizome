# Changelog

All notable changes to Rhizome are documented in this file.

## [0.5.0] - 2026-12-31

Adds context-aware editor autocomplete, codeblock formatting, custom template commands, independent scenario sampling and fan charts, a guided range builder and `90%` calibration trainer, and expanded per-item filter reference documentation.

### Breaking changes

- Model two-point `~low, high~` ranges as smooth symmetric curves centered on `(low + high) / 2` instead of flat uniform ranges, and expand uncertain evaluations from `2,000` to `2,520` scenarios (with `40%`–`60%` borderline highlights in `rhizome-sample`), shifting quantiles, tail odds, and threshold match counts.
- Write 6 shape-redacted columns to diagnostic log files under `<Rhizome folder>/logs/` instead of 7, omitting the unredacted `‼️Description‼️` column so log files can be attached to bug reports without manual editing.
- Reject trailing commas before `]` in `[...]` list literals (such as `[1, 2,]`) across queries, templates, and inline properties, with a one-click editor quick fix to remove the trailing comma.

### Features

- Add context-aware editor autocomplete across `rhizome` codeblocks, `{% query %}` blocks, and inline `` `◊ ...` `` expressions for tags, filters, option keys and values, comparison operators, vault properties, classifier contexts, `#tags`, note paths, heading and position markers, partials, layouts, `{% export %}` paths, and local variables.
- Add the **Format codeblock** command and **Settings → Rhizome → Editor → Auto-format codeblocks** toggle to format `{{ ... }}` expressions, `{% ... %}` tags, `{% rhizome %}` scripts, and `{% query %}` blocks with two-space indentation in a single undo step while leaving surrounding Markdown and `{% raw %}` content untouched.
- Add `| spawn` for independent uncertain draws (including flat integer `a..b` ranges), `| draw` for random single-item or multi-item picks, multi-step `| plot` fan charts (`x:` and `y:`) and `| fan` sketches, `explain: true` plain-English chart summaries on `| plot` and `| drivers`, scenario-wise `| sort` (`asc` / `desc`) plus `| first` and `| last` filters, `@index` item positions, integer `a..b` pipeline support, and dynamic `[<expr>]` target-path keys in `as` bindings.
- Add **Insert uncertain range** to build `~low, high~` and `~low, likely, high~` literals with live previews and optional `min|` / `|max` limits, and **Calibrate 90% range estimation** to practice `90%` interval estimation with 200 built-in questions or custom Markdown question tables in `<Rhizome folder>/calibration/`.
- Register dedicated Command Palette entries from template notes via `RhizomeCommand` frontmatter (`create` or `insert`, keeping assigned hotkeys across template renames and moves), and exclude individual notes from indexing, queries, backlinks, template pickers, and `| content` with `RhizomeDoNotIndex: true`.
- Replace the startup diagnostic logging dialog with a non-blocking **Diagnostic logging on** floating bar while **Settings → Rhizome → Diagnostics → Write diagnostic logs to vault** is enabled, providing **Reveal logs**, **Turn off logging**, and an input for recording step markers into the active log.
- Expand the user documentation with an alphabetical A–Z **Lookup index**, six domain-grouped filter reference pages with per-item syntax and examples, and a **Hints and tips** troubleshooting guide.

### Fixes

- Reconcile **Rhizome folder**, **Excluded folders**, and custom template commands live when settings sync externally across devices, align `matches` pattern behavior on missing and invalid values between queries and templates, and guard partial, layout, and export caches against stale reads during note renames.

### Performance improvements

- Skip redundant frontmatter and empty task-block updates during background index reconciliation when note metadata is unchanged, and reduce per-note allocation overhead when freezing cached records.

## [0.4.0] - 2026-12-26

Adds codeblock and inline-expression typing aids, three block-authoring commands, one-click editor quick fixes for common query and template mistakes, and a restructured user guide covering filter pipelines and codeblock workflows.

### Features

- Auto-pair `{{ }}`, `{% %}`, parentheses, quotes, brackets, braces, `~...~` ranges, and `/.../` patterns across `rhizome` codeblocks and inline `` `◊ ...` `` expressions, with **Tab** delimiter hopping, empty-pair **Backspace**, **Enter** auto-closing for paired block tags (`query`, `if`, `for`, `capture`, `callout`, `heading`, `raw`, and `{% rhizome %}`), and automatic `\|` escaping inside Markdown table cells.
- Add **Toggle sample workbench**, **Toggle template whitespace trimming**, and **Toggle block comment** commands to the Command Palette for switching `rhizome` and `rhizome-sample` fences, cycling `{{- ... -}}` / `{%- ... -%}` markers, and commenting lines inside codeblocks or queries.
- Add one-click editor quick fixes on lint tooltips for common query, tag, and filter diagnostics, including operator casing and `==` / `in` fixes, `<expr> as <var>` rewrites, parenthesizing filter arguments, and renaming mistyped tags or fields.
- Expand the user documentation with a conceptual landing overview, dedicated explanations for queries vs. filter pipelines and live codeblocks vs. one-time templates, and a complete six-stage **Template filters** reference.

### Fixes

- Shift the hover **Copy Markdown** button left of right-gutter pane overlays (such as minimap hitboxes) so it stays clickable in narrow and split Reading view panes.

## [0.3.0] - 2026-12-25

Adds range-based uncertainty and forecasting (`~low, high~`, `| estimate`, `| plot`, and `| drivers`), cross-note `{% export %}` and `@import.*` value sharing, interactive template prompts and note-editing modes, unresolved-link note creation and folder templates, Live Preview inline-property badges with an **Inline properties** sidebar, and rich prose, duration, task-dependency, icon, and typography filters (requires Obsidian `1.15.1+`).

### Breaking changes

- **Minimum Obsidian version (`1.15.1+`):** Raises the minimum supported Obsidian version from `1.14.0` to `1.15.1` on desktop and mobile.
- **Host and query variable names (`this` and `query`):** Replaces `@this` and `@query` with bare `this` and `query` across queries, templates, and inline `◊` expressions, reserving `@` prefixes for read-only system values (`@today`, `@item`, `@input`, `@import`).
- **Unified `<expr> as <name>` tag bindings and retired Liquid tags:** Standardizes `{% assign %}`, `{% render %}`, `{% layout %}`, and `{% frontmatter %}` on `<expr> [as <name>]` bindings (for example, `{% assign (query.tasks | size) as count %}` and `{% render "card", row as item %}`) instead of `=` or `key: value` arguments, and retires `{% comment %}` (use `{% # ... %}`), `{% unless %}` (use `{% if not (...) %}`), `{% case %}` / `{% when %}` (use `{% if %}` / `{% elsif %}`), `{% render ..., for: %}`, and `{% query %}` inside `partials/` or `layouts/`.
- **Single codeblock rule for partials and layouts:** Requires each file in `<Rhizome folder>/partials/` and `<Rhizome folder>/layouts/` to contain one fenced `rhizome` (or `rhizome-sample`) codeblock; surrounding Markdown prose and frontmatter document the file and are ignored during rendering.
- **Exact date equality (`==` vs. `in`), spaced `+`/`-` math, and boolean `fuzzy` search:** Uses `==` for exact matching bounds and `in` for calendar-window containment (`file.created in @today`, `file.modified in 2026-12`), requires spaces around binary `+` and `-` offsets (`@today - 7d`, `.score - 5 > 0`), and replaces numeric `fuzzy: 0 | 1 | 2` in `search(...)` with `fuzzy: true | false` scaled automatically by word length.
- **Consolidated aggregation, collection, and formatting filters:** Replaces `| agg` with scalar `| sum`, `| avg`, `| min`, `| max`, running `| cumulative`, and `| group` rollup arguments (`sum: .hours as total`); replaces `| wikilink: embed: true` with `| embed`; and retires `| compact`, `| find`, `| merge`, `| prune`, `| percent`, `| int`, `| subpath`, `| extension`, `| segments`, `| locations` (use `.locations`), and `| strikethrough` (use `| strike`) with inline migration hints.
- **Expanded task fields, scoped classifiers, and default folder name:** Replaces task fields `scheduled`, `start`, `completed`, `repeat`, and status `"on_hold"` with `planned`, `started`, `ended`, `recurrence`, boolean `done` and `cancelled`, `duration`, `effort`, `blocked`, and ranked `priority` ordering; scopes `|` and `(...)` classifier operators to `~` prose-pair inline properties while `.` / `!` properties, bare list properties, and frontmatter treat them as literal characters (using `>` for context paths); and defaults **Rhizome folder** on new installs to `Rhizome` (existing `◊Rhizome` settings are preserved).

### Features

- **Uncertain ranges, forecasting, and interactive sensitivity charts:** Express calibrated `~low, high~` and `~low, likely, high~` ranges, `min|` / `|max` walls, and `~p%~` odds across properties, queries (`(cond) >= 80%`), and templates; forecast from historical notes with `| estimate` and `| choose:`; branch across scenarios with `{% if %}`; and inspect inline sparklines, micro-bars, split-cluster warnings, interactive `| plot` charts, and `| drivers` sensitivity and `versus:` decision-value rankings.
- **Cross-note `{% export %}` and `@import.*` value sharing:** Publish derived values, collections, and correlated uncertain ranges in memory from top-level `{% export <expr> as <path> %}` declarations and read them across `rhizome` codeblocks, inline `◊` expressions, and `{% query %}` filters via `{% import <path> %}` or `@import.<path>`, with cycle and duplicate-owner diagnostics and zero edits to vault files.
- **Interactive prompts, note-editing modes, unresolved-link creation, and folder templates:** Collect modal inputs with `{% prompt %}` and `{% suggest %}` (`@input`) and preview them via **Collect template inputs** and **Reset template preview inputs**; place post-commit selections with `{% cursor %}` alongside `@active`, `@created`, `@selection`, `@selections`, and `@clipboard`; create or update notes with `{% target %}` modes (`"create"`, `"if_missing"`, `"prepend"`, `"append"`, and `marker:` with `◊prepend` / `◊append` position markers) and cloned `{% frontmatter %}`; evaluate **Insert from template** across multiple selections in one undo step; create missing `.md` notes from unresolved links (**Create new note from unresolved link** or link click/tap); and map vault folders to templates under **Settings → Rhizome → Folder templates** alongside **Create new note from chosen template** and **Fallback new-note folder**.
- **Inline property Live Preview badges, editing commands, and sidebar:** Collapse `.` and `!` inline properties and plain `%% ... %%` comments (**Settings → Rhizome → Collapse plain comments in Live Preview** and **Toggle plain comment collapsing in Live Preview**) behind clickable badges with single-step cursor navigation, author properties with **Wrap selection as inline property**, **Cycle inline visibility mode**, and lint quick fixes, index flat `[...]` inline arrays while excising inline `#tags` cleanly from property values, and browse or jump to properties in the open note via **Show inline properties** (**Inline properties** sidebar).
- **Arithmetic, durations, intervals, nullable operators, prose metrics, and custom note order:** Write scalar arithmetic (`+`, `-`, `*`, `/`, `%`), date subtraction (`Date - Date`), duration math and localized `| duration` formatting, ISO week/quarter literals (`2026-W53`, `2026-Q4`), `[...]` list and `a..b` range literals (`in`, `contains`, `overlaps`), side-placed nullable `?` comparisons (`?<=`, `?!=`, `?in`), automatic frontmatter type inference for unassigned properties, manuscript `prose.*` counts (`prose.words`, `prose.sentences`, `prose.paragraphs`, `prose.sentenceWords`, `prose.paragraphSentences`), unlinked `mentions` (`mentions ->` / `mentions <-`), cross-note `tasks.blocked` dependency checks, and Notebook Navigator custom note order (`file.nnOrder`).
- **Note body transclusion, report primitives, Lucide icons, and typography filters:** Extract and transform note bodies or heading sections with `| content`; format reports with `{% callout %}`, `| embed`, `| pivot`, `| window` (`@prev` / `@next`), `| number`, and `| paragraphs` / `| sentences` / `| words`; insert theme-aware Lucide icons (`| icon`) with inline editor autocomplete; and apply null-safe `| highlight`, `| italic`, `| bold`, `| strike`, `| smallcaps`, `| nowrap`, `| banner`, and Chicago-style `| typography` (configurable via `rhizome.typography.*` exports).
- **Plain-language `rhizome-sample` walkthroughs and codeblock controls:** Replace technical explain plans with **Template Walkthrough**, per-query walkthroughs, and **Concepts Reference** callouts; pin a codeblock's host note with `from "<path>"`; preview partial and layout inputs with `{% mock %}`; display line numbers and template capability badges in the editor; copy rendered output with the hover **Copy Markdown** button; and raise render budgets for one-time note generation on desktop and mobile.

### Fixes

- **Consistent Rhizome folder exclusion:** Excludes every note and diagnostic log inside **Rhizome folder** from vault indexing, backlinks, and live editor analysis, with hardened path normalization for non-breaking spaces and duplicate slashes.

### Performance improvements

- **Faster vault-wide date and property queries:** Shares calendar date-shift calculations across notes within each query pass and skips unassigned frontmatter type overlays when no candidate properties apply.
- **Lock-free concurrent rendering and stat-gated property types:** Shares parsed templates safely across open panes without render serialization locks and re-reads `.obsidian/types.json` only when its file timestamp or size changes.

## [0.2.0] - 2026-12-02

Introduces Rhizome's initial pre-release engine for Obsidian (`1.14.0+` on desktop and mobile): four-valued vault queries with full-text prose search and graph traversal, reactive Liquid templates and inline `◊` expressions, one-time note generation, and an interactive `rhizome-sample` authoring workbench.

### Features

- **Vault indexing and four-valued query language:** Filter frontmatter, inline properties, tags, links, backlinks, and tasks using four-valued epistemic logic, temporal literals and ranges (`@today` and relative offsets), full-text prose `search()` (phrase, proximity, and fuzzy matching), `@this` host-note references, multi-hop link traversal, and `@query` wave composition.
- **Reactive `rhizome` code blocks and Liquid templates:** Render live-updating vault queries with `{% query %}` (including configurable `cutoff` limits), partials, layouts, and built-in filters for sorting, grouping, aggregation, Markdown `table` and `list` output, recursive `heading` trees, spatial/location projections, wikilinks, and Moment.js/strftime `date` formatting.
- **`rhizome-sample` authoring workbench and explain plans:** Preview sampled query results alongside plain-English filter narratives, template scope and output-size diagnostics, and footnoted concept references before deploying queries in live notes.
- **Inline `◊` expressions:** Evaluate host-note properties and Liquid filter pipelines directly in Live Preview and Reading view, with editor autocomplete and the **Insert inline expression** command.
- **One-time note and cursor templates:** Generate notes or insert rendered content with **Create new note from template** and **Insert from template**, supporting `{% target %}` destination paths (`active` and `closed` tab modes), atomic `{% frontmatter %}` updates, and a configurable **Default new-note folder** fallback ladder.
- **Editor linting and render safety:** Surface query and template diagnostics inline in the editor, display standby callouts during heavy renders, and quarantine runaway templates behind a crash sentinel so vault navigation stays responsive.
- **Folder exclusions and plugin settings** (**Settings → Rhizome**): Configure the root **Rhizome folder** (`◊Rhizome` by default), exclude vault-relative folder prefixes with live cache eviction under **Excluded folders**, trigger **Rebuild index**, and opt into segmented Markdown logs under **Diagnostics**.

### Performance improvements

- **Incremental IndexedDB-backed caching:** Hydrate scanned note bodies and prose indexes from IndexedDB, time-slice background vault reconciliation, and debounce vault/metadata refresh passes to keep Obsidian startup light.
- **Fast pane switching and link rebinding:** Cache rendered code blocks across remounts and rebind resolved links in place so switching tabs or editing unrelated notes avoids redundant query passes.
