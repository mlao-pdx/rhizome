# Rhizome Uncertainty-Native Task Management: Specification

## Terminology

Obsidian terms such as note, frontmatter, callout, block reference (`^block-id`), and vault are assumed to be understood. Syntax elements used in Rhizome are written as `inline code`. Defined domain terms are written in plain text using CamelCase.

- **NormalizedTask** is the canonical flat 20-field task record exposed on `VaultQueryMatch.tasks` across `{% query %}` (`tasks { ... }`), Liquid templates (`this.tasks`, `query.<name>.tasks`, `query.<name> | map: .tasks | flatten`), `| dependencies`, `| list`, `| tasks`, and `| visualize` (never embedding nested cross-note dependency subtrees inside `NormalizedDocumentCache`).
- **TaskBlockIndex** is a lightweight incremental in-memory lookup table (`Map<string, { path: string; taskIndex: number; status: TaskStatus; text: string; recurrence: string | null; dependsOn: readonly string[] }>` plus reverse `dependentsById: ReadonlyMap<string, readonly string[]>` and deterministic `digest(): string`, maintained alongside `NormalizedDocumentCache` and `BacklinkIndex` with zero disk reads on query or template evaluation) indexing tasks that carry an `id` / `^block-id` so 1-hop `.blocked` status, virtual read-only **`Blocks N`** chips/popovers, $O(1)$ `NormalizedDocumentCache` task resolution for `| dependencies` and `| tasks`, `RhizomeTaskSuggest` cycle/recurrence exclusion, and CM6 task lints resolve in memory without cross-file re-normalization when a predecessor task is checked off.
- **TaskLineKind** (`'rhizome' | 'plain' | 'foreign'`) is the per-line syntactic ownership classification governing passive indexing vs. interactive prose and reactive `| tasks` mutation—never converting foreign `obsidian-tasks` or Dataview task lines into Rhizome `(Key:Value)` syntax.
- **CalendarConfig** is the resolved per-vault calendar configuration hydrated on demand from reserved `rhizome.calendar.*` exports (`B.2`) with per-key fallback to hardcoded ISO-8601 defaults (`B.1`).
- **RhizomeTaskSuggest** is the Zone 5 (`task-line`) Obsidian `EditorSuggest` active on non-foreign task lines (`docs/spec/Editor Ergonomics and Autocomplete.md`).
- **TaskBriefingModal** is an optional reactive Markdown modal driven by `rhizome.tasks.briefing` and the **Open task briefing** command.

---

## 1. Overview, Language-Driven Ownership (`TaskLineKind`), & Mode-Pure Rendering

### 1.1 Zero Settings Toggles, Three-Kind Task Ownership, & Independence from Inline Properties

1. **Language-driven activation (`0` settings toggles, Principle #9):**
   - Task indexing, querying, `(Key:Value)` authoring, reactive `| tasks` checkboxes, and `rhizome.tasks.briefing` require zero `RhizomeSettings` toggles. Rhizome **never** rewrites or converts foreign `obsidian-tasks` emoji or Dataview `[key:: value]` task lines into `(Key:Value)` syntax.
   - Every `TASK_LINE_RE` line outside excluded scanner ranges resolves to one of three ownership kinds (`TaskLineKind`):
     - **`'rhizome'` (Rhizome task):** Carries $\ge 1$ canonical `(Priority|Dependencies|Effort|Start|End|Recurrence|Change:...)` parenthetical and `0` recognized foreign (`obsidian-tasks` emoji or Dataview `[key:: value]`) task signifiers. Owned by Rhizome across Source Mode lints, CM6 Live Preview, Reading View, `RhizomeTaskSuggest`, and `| tasks`.
     - **`'plain'` (Plain Markdown task, e.g. `- [ ] Buy milk`):** Carries `0` canonical Rhizome parentheticals and `0` foreign task signifiers. Left to native Obsidian 1-click `[ ]` $\leftrightarrow$ `[x]` toggling in prose (zero prose chip decorations or checkbox interception, avoiding multi-click friction on simple checklists and avoiding collisions with `obsidian-tasks`), while supporting `(` $\to$ `RhizomeTaskSuggest` promotion into a `'rhizome'` task, Zone 5 Tail-Pinned `Enter` whenever a trailing `^block-id` is present, and interactive cycling inside reactive `| tasks`.
     - **`'foreign'` (Foreign or hybrid task — `obsidian-tasks` / Dataview signifiers present):** Carries $\ge 1$ recognized `obsidian-tasks` emoji or Dataview task signifier (including manually mixed hybrid lines carrying both foreign signifiers and Rhizome `(Key:Value)` parentheticals). Passively extracted into `NormalizedTask` (with explicit Rhizome `(Key:Value)` slots taking read precedence on hybrid lines); completely skipped in prose Live Preview, Reading View, and `RhizomeTaskSuggest`; supports **strictly** surgical 3-state `[ ]` $\to$ `[/]` $\to$ `[x]` $\to$ `[ ]` `[<symbol>]` replacement when clicked inside a reactive `rhizome` `| tasks` codeblock.
2. **Orthogonality to Inline Properties (`%%...%%` / `- key::`):**
   - Task `(Key:Value)` metadata is completely independent of Rhizome's Inline Property scanner and Live Preview toggles (`docs/spec/Inline Property, Scanner, and Index Specification.md`). Task parentheticals attach strictly to their enclosing `NormalizedTask` and never populate note-level `.properties`.
   - `| content` with `exclude: ["tasks"]` (`docs/spec/One-time Templates.md`) strips full `TASK_LINE_RE` lines across all three `TaskLineKind`s cleanly.

### 1.2 Mode-Pure Rendering Across Surfaces & `[data-rhizome-block]` Guard

| Surface                                            | Rendering & Mutation Contract                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| :------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Source Mode**                                    | Displays raw canonical ASCII `- [ ] ... (Key:...) ^block-id` syntax verbatim (zero `Decoration.replace` hiding), with syntax coloring on `'rhizome'` lines and `@codemirror/lint` diagnostics on `'rhizome'` and hybrid `'foreign'` lines.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **CodeMirror 6 Live Preview**                      | Active strictly on `'rhizome'` lines (`'plain'` and `'foreign'` prose lines stay untouched):<br/>- **Inactive lines** (cursor and selection do not touch the line): collapses `(Key:Value)` parentheticals into compact theme-push-down chips (`--text-*`, `--color-*`, zero `#hex`, zero forced emojis), renders a virtual read-only **`Blocks N`** chip from in-memory `TaskBlockIndex.dependentsById` when downstream tasks depend on this task's `^block-id`, hides/minimizes trailing `^block-id`, attaches dependency/dependents/variance hover popovers, and intercepts checkbox clicks (`[ ]` $\to$ `[/]` $\to$ `[x]` $\to$ `[ ]`) and context menus (`[-]`).<br/>- **Active cursor line** (cursor or selection touches any column of the line): **line-level reveal** keeps raw `(Key:Value)` and trailing `^block-id` visible as dimmed `--text-faint` tokens (`Decoration.mark`, zero `Decoration.replace` hiding on the active line, freezing during IME composition) so character boundaries are unambiguous before `Enter` or `Backspace`. |
| **Reading View (`registerMarkdownPostProcessor`)** | **Mandatory guard:** Immediately skips any element where **`Boolean(el.closest('[data-rhizome-block]'))`** is `true` so reactive Rhizome codeblock output is never double-processed or hijacked by the prose Reading View post-processor. Skips `'plain'` and `'foreign'` prose lines; upgrades `'rhizome'` prose task lines with 3-state click + context-menu `[-]` checkbox handlers, semantic metadata + virtual in-memory **`Blocks N`** chips, and hover popovers.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **`\| list` vs. `\| tasks` in Templates**          | - **`\| list` (`docs/spec/Template Syntax.md` §6):** Remains 100% pure, static, non-mutating GFM Markdown (`- [<symbol>] <text>`), safe for static checklists and nested dependency outlines.<br/>- **`\| tasks` (§5.3):** Dedicated task-management filter across `NormalizedTask[]`, `VaultQueryMatch[]`, `GroupByBucket[]`, and (in reactive mode) `TreeNode[]` / `dependencies:`. Emits interactive `origin`-bound task rows inside `[data-rhizome-block]` when `isReactive === true` (supporting `'rhizome'`, `'plain'`, and 3-state surgical `'foreign'` toggling), and emits flat subgraph-ID-remapped task lines (preserving `'foreign'` lines verbatim minus `^block-id`, and rejecting tree expansion) when `isReactive === false`.                                                                                                                                                                                                                                                                                                            |

### 1.3 Day-and-Coarser `Temporal.PlainDate` `[start, end)` Invariant

Intra-day task scheduling (hours, minutes, timezones) is explicitly out of scope. Every task temporal field (`planned`, `started`, `due`, `ended`, `created`, `modified`) operates on timezone-free `Temporal.PlainDate` half-open intervals `[start, end)` across five calendar grains—`day` (`YYYY-MM-DD`), `week` (`YYYY-W01..W53`), `month` (`YYYY-MM`), `quarter` (`YYYY-Q[1-4]`), and `year` (`YYYY`)—plus explicit date/period ranges (`lhs..rhs`, such as `2027-03-01..2027-03-15`).

---

## 2. Canonical 7-Key On-Disk Syntax, 4 Lifecycle Statuses, & `NormalizedTask` Schema

### 2.1 Canonical 7-Key Parenthetical Syntax & Slot Ordering

When Rhizome formats or updates a task line on disk, metadata appears after the prose description in a fixed, closed 7-key order followed by an optional trailing native Obsidian `^block-id`:

```markdown
- [ ] Description (Priority:high) (Dependencies:^a1b2c3, ^d4e5f6) (Effort:~2d, 4d, 9d~) (Start:2027-03-01>2027-03-02) (End:2027-03-15>2027-03-14) (Recurrence:every 2 weeks when done>prepend) (Change:2027-02-20>2027-03-14) ^x9y8z7
```

1. **Closed 7-key vocabulary (case-insensitive on read, TitleCase on write):**
   - `(Priority:<highest|high|medium|low|lowest>)` — `normal` is the default and is **omitted on disk** when canonicalized.
   - `(Dependencies:^id1, ^id2)` — `1+` comma-separated vault `^block-id` references (`^` prefix required on write, optional on forgiving read).
   - `(Effort:<DurationOrNumberOrUncertain>)` — Crisp positive duration/number (`3d`, `2w`, `5`) or calibrated Hubbard `~...~` range (`~2d, 4d, 9d~`, `~0|3, 5, 13~`; `allowRelative: false` at rest).
   - `(Start:[<planned>][><started>])` — Planned start date/interval on the left of `>`; actual started date (`YYYY-MM-DD`) on the right of `>`. Bare `(Start:2027-03-01)` sets `planned` only (`started = null`); explicit `(Start:>2027-03-02)` is read forgivingly (`planned = null`, `started = 2027-03-02`), while interactive checkbox transitions stamp `><started>` **only** when a non-empty tentative `<planned>` value already precedes `>`.
   - `(End:[<due>][><ended>])` — Target due date/interval on the left of `>`; actual terminal date (`YYYY-MM-DD`, whether completed or cancelled) on the right of `>`. Bare `(End:2027-03-15)` sets `due` only (`ended = null`); explicit `(End:>2027-03-14)` is read forgivingly (`due = null`, `ended = 2027-03-14`), while interactive checkbox transitions stamp `><ended>` **only** when a non-empty tentative `<due>` target already precedes `>`.
   - `(Recurrence:<rule>[ when done][>(replace|prepend|append)])` — Symbolic recurrence cadence, optional completion-relative anchor (`when done`), and optional placement mode (`>prepend` default when omitted).
   - `(Change:<created>[><modified>])` — Creation date (`YYYY-MM-DD`) on the left of `>` and optional last-Rhizome-mutation date (`YYYY-MM-DD`) on the right.
2. **Prose parenthetical preservation:** Any `( ... )` group whose leading token before `:` is **not** one of the `7` canonical keys is treated as ordinary task prose in `text` (so `- [ ] Review chapter (see Note: Act 2)` never misparses).

### 2.2 Four Core Lifecycle Statuses, 3-State Click Cycle, & Foreign-Task Boundary

- **Primary checkbox click cycle (`[ ]` $\to$ `[/]` $\to$ `[x]` $\to$ `[ ]`):** Clicking a checkbox in prose (`'rhizome'` tasks) or inside a reactive `| tasks` block (`'rhizome'`, `'plain'`, and `'foreign'` tasks) cycles strictly through the 3 active workflow states (`'todo'`, `'in_progress'`, `'done'`). `'cancelled'` (`[-]`) is **never** entered via primary click cycling; clicking an already-cancelled `[-]` checkbox re-opens it to `[ ]`.
- **Context-menu status selection (`[-]` `'cancelled'`):** Right-clicking (or long-pressing on mobile) a checkbox on a `'rhizome'` task (in prose or reactive `| tasks`) or a `'plain'` task (in reactive `| tasks`) opens a menu offering direct status transitions including **`Cancel task` (`[-]`)**. Context-menu cancellation is omitted on `'foreign'` tasks.
- **Surgical 3-character edit on `'foreign'` tasks (reactive `| tasks` only):** Clicking a `'foreign'` task inside `[data-rhizome-block]` replaces **only** the 3-character `[<symbol>]` token (`[ ]` $\to$ `[/]` $\to$ `[x]` $\to$ `[ ]`), leaving all legacy `obsidian-tasks` emoji and Dataview `[key:: value]` signifiers untouched, stamping zero `>started` / `>ended` / `>modified` or `✅` dates, and firing zero Rhizome recurrence.

| Status (`TaskStatus`)      |   Checkbox   |   `done`   | `cancelled` | Interactive Lifecycle Transition Rules (`'rhizome'` & reactive `'plain'` tasks)                                                                                                                                                                                                                                                                                           |
| :------------------------- | :----------: | :--------: | :---------: | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `'todo'`                   |    `[ ]`     |  `false`   |   `false`   | Re-opening from `[x]` or `[-]` clears `End`'s `>ended` slot while preserving `due` and `Start`.                                                                                                                                                                                                                                                                           |
| `'in_progress'`            |    `[/]`     |  `false`   |   `false`   | Starting from `[ ]` stamps `Start`'s `>started` slot with `@today` (`YYYY-MM-DD`) **only** when `(Start:<planned>...)` already carries a non-empty tentative `planned` value and `started` is `null` (otherwise leaves `Start` untouched / omitted).                                                                                                                      |
| `'done'`                   |    `[x]`     | **`true`** |   `false`   | Completing from `[ ]` or `[/]` writes `[x]` (normalizing `[X]` $\to$ `[x]`), stamps `End`'s `>ended` slot with `@today` **only** when `(End:<due>...)` already carries a non-empty tentative `due` target (leaving tasks without an `End` target—such as `'plain'` `- [ ] Buy milk`—unadorned), and triggers next-occurrence generation if `(Recurrence:...)` is present. |
| `'cancelled'`              |    `[-]`     |  `false`   | **`true`**  | Reached via checkbox context menu (never primary click cycling): writes `[-]`, stamps `End`'s `>ended` slot with `@today` **only** when `(End:<due>...)` already carries a non-empty tentative `due` target (otherwise leaving `End` omitted), and **never** triggers `(Recurrence:...)`.                                                                                 |
| `'non_task'` _(read-only)_ | `[~]`, `[Q]` |  `false`   |   `false`   | Indexed passively for query filtering (`status != "non_task"`); never cycled into by standard checkbox clicks. _(Legacy `[?]` / `[h]` / `[H]` `'on_hold'` is retired in the clean break, normalizing on read to `status: 'todo'` while preserving raw `symbol`.)_                                                                                                         |

Whenever `(Change:<created>[><modified>])` is already present on a `'rhizome'` task line, any Rhizome-mediated status or field edit updates `><modified>` to `@today` (`YYYY-MM-DD`) (and ensures a trailing `^block-id` is present if missing).

### 2.3 Clean-Break `NormalizedTask` Schema (`20` Fields)

_(Retired legacy subfields `tasks.scheduled`, `tasks.start`, `tasks.repeat`, and `tasks.completed` are rejected in Pass 1 with actionable migration hints naming `tasks.planned` / `tasks.started`, `tasks.recurrence`, and `tasks.done` / `tasks.ended`.)_

| Field        | Type / Query Kind                                                        | Semantics & Clean-Break Rules                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| :----------- | :----------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `text`       | `string` (`text`)                                                        | Trimmed task description with canonical `(Key:Value)` parentheticals, peeled legacy signifiers, and trailing `^block-id` excised (retaining inline `#tags` and `[[links]]`).                                                                                                                                                                                                                                                                                                                                        |
| `status`     | `TaskStatus` (`text`)                                                    | `'todo' \| 'in_progress' \| 'done' \| 'cancelled' \| 'non_task'`.                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `symbol`     | `string` (`text`)                                                        | Raw single character inside `[<symbol>]`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `done`       | `boolean` (`checkbox`)                                                   | **Strictly `status === 'done'`** (`false` on `'cancelled'` and `'non_task'`).                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `cancelled`  | `boolean` (`checkbox`)                                                   | **Strictly `status === 'cancelled'`** (`false` on `'done'` and `'non_task'`).                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `priority`   | `TaskPriority` (`text`)                                                  | `'highest' \| 'high' \| 'medium' \| 'normal' \| 'low' \| 'lowest'` (ordered `highest > high > medium > normal > low > lowest` in comparisons and `\| sort: .priority`; legacy `[!]` and `critical` map to `'highest'`).                                                                                                                                                                                                                                                                                             |
| `planned`    | `TemporalDrop \| null` (`date`)                                          | Planned start date/interval (`YYYY-MM-DD`, `YYYY-Www`, `YYYY-MM`, `YYYY-Q[1-4]`, `YYYY`, or `lhs..rhs`) from `(Start:<planned>...)`. Legacy `🛫 D1` (`start`) and `⏳`/`⌛ D2` (`scheduled`) both map here on passive read: when both appear on a legacy line with `D1 <= D2` (`D1.start <= D2.start`), they combine into half-open interval `D1..D2` (deduplicating when identical); if `D1.start > D2.start`, `🛫` wins on passive read (explicit `(Start:...)` wins on hybrid lines).                            |
| `started`    | `TemporalDrop \| null` (`date`)                                          | Day-grain (`YYYY-MM-DD`, `[d, d + 1d)`) actual start date from `(Start:...><started>)` (`null` when no `>started` slot is present).                                                                                                                                                                                                                                                                                                                                                                                 |
| `due`        | `TemporalDrop \| null` (`date`)                                          | Target due date/interval (`YYYY-MM-DD`, `YYYY-Www`, `YYYY-MM`, `YYYY-Q[1-4]`, `YYYY`, or `lhs..rhs`) from `(End:<due>...)` (or legacy `📅`/`📆`/`🗓` / `[due::]`).                                                                                                                                                                                                                                                                                                                                                   |
| `ended`      | `TemporalDrop \| null` (`date`)                                          | Day-grain (`YYYY-MM-DD`, `[d, d + 1d)`) raw terminal date from `(End:...><ended>)` across both `'done'` and `'cancelled'` tasks (or legacy `✅`/`❌` / `[completion::]`/`[cancelled::]`; strictly `null` on unadorned tasks such as `- [x] Buy milk` where no `End` target existed).                                                                                                                                                                                                                                |
| `duration`   | `DurationDrop \| null` (`duration`)                                      | Half-open calendar span **`effectiveEnd.end - effectiveStart.start`** as a positive integer-day `DurationDrop`, where `effectiveStart = started ?? planned` and `effectiveEnd = ended ?? due`. Evaluates to `null` (`VACUOUS` in 4VL) if either bound is `null` or `effectiveEnd.end <= effectiveStart.start`. _(A single-day task `Start:2027-03-10` + `End:2027-03-10` spans `[2027-03-10, 2027-03-11)` and yields `1d`.)_                                                                                        |
| `effort`     | `DurationDrop \| number \| UncertainDuration \| UncertainNumber \| null` | Parsed from `(Effort:...)` (stored at rest as crisp scalar/duration or `48`-byte `UncertainSpec`). **Strictly `null` when `(Effort:...)` is omitted—never defaults to `.duration`.** Seeded from `("task-effort", docPath, id ?? lineOrdinal)` with `\| drivers` provenance link `[[Note Path#^id\|text]]` (or `[[Note Path\|text]]` when `id` is `null`).                                                                                                                                                          |
| `recurrence` | `string \| null` (`text`)                                                | Recurrence rule string from `(Recurrence:...)` (or legacy `🔁` / `[repeat::]`).                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `created`    | `TemporalDrop \| null` (`date`)                                          | Creation date from `(Change:<created>...)` (or legacy `➕` / `[created::]`).                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `modified`   | `TemporalDrop \| null` (`date`)                                          | Last-modified date from `(Change:...><modified>)`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `id`         | `string \| null` (`text`)                                                | Unified task identifier from trailing `^block-id` (falling back on read to legacy `🆔` / `[id::]` when no `^block-id` is present).                                                                                                                                                                                                                                                                                                                                                                                  |
| `dependsOn`  | `readonly string[]` (`multitext`)                                        | Normalized `^`-stripped predecessor IDs from `(Dependencies:...)` (or legacy `⛔` / `[dependsOn::]`).                                                                                                                                                                                                                                                                                                                                                                                                               |
| `blocked`    | `boolean` (`checkbox`)                                                   | **$O(1)$ date-free 1-hop open-predecessor check** via `TaskBlockIndex`: `false` when `status` $\in$ `{'done', 'cancelled', 'non_task'}` or `dependsOn.length === 0`; otherwise `true` iff $\ge 1$ entry in `dependsOn` resolves unambiguously in `TaskBlockIndex` with `status === 'todo' \|\| status === 'in_progress'`. Unresolved/missing IDs and duplicate-ID collisions evaluate to `false` (surfacing a lint/popover or `LoggerPort` warning instead), and future `planned` dates never set `blocked = true`. |
| `tags`       | `readonly string[]` (`multitext`)                                        | Lowercased `#`-stripped inline tags present on the task line.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `origin`     | `string` (`text`)                                                        | Addressable Obsidian link target (`"<file.path>#^<id>"` when a trailing Markdown `^block-id` is present on the line, else heading/note fallback via `origin-resolver.ts`).                                                                                                                                                                                                                                                                                                                                          |

---

## 3. Eager Rhizome `^block-id`s, In-Memory `Blocks` Rendering, Dependency Workflows, & Tail-Pinned `Enter`

### 3.1 Write-Time Eager 6-Character `^block-id`s on `'rhizome'` Tasks (`0` Background Watcher Writes)

- Every `'rhizome'` task receives a vault-unique 6-character lowercase alphanumeric `^block-id` (`^[a-z0-9]{6}`, verified collision-free against `TaskBlockIndex`, `NormalizedDocument.blocks`, and same-batch template allocations) at write time so `task.origin` is immediately an idiomatic `[[Note#^id|Label]]` target across `| wikilink`, `| embed`, native prose `[[Note#^` links, `| drivers` provenance, Tier-A `Vault.process()` write-back, and line-shift-invariant `("task-effort", docPath, id ?? lineOrdinal)` QMC seeds:
  - Accepting any `(Key:Value)` completion or **`+ Create blocker`** in `RhizomeTaskSuggest` on a task line lacking `^block-id` appends ` ^<id>` at the end of the line in the **same single-Undo CM6 transaction**, placing the caret immediately after the completed `)` so additional `(Key:...)` slots can be chained or `Enter` pressed directly.
  - Emitting `'rhizome'` tasks via one-time `| tasks` (§5.3.2), spawning a new open occurrence via `(Recurrence:...)` (§4.2), mutating an ID-less `'rhizome'` task via Rhizome checkbox actions, or applying CM6's **`Canonicalize task metadata`** quick-fix appends ` ^<id>`.
- **Zero unsolicited background file-watcher writes:** Hand-typed Source Mode `'rhizome'` lines lacking `^block-id` are indexed forgivingly (`id: null`), and `'plain'` checklists (`- [ ] Buy milk`) plus `'foreign'` tasks never receive unsolicited `^block-id`s.

### 3.2 `(Dependencies:^id1, ^id2)` Linking, Single-Undo `+ Create blocker`, & Purely In-Memory Reverse `Blocks`

- Typing `(Dependencies:` opens `RhizomeTaskSuggest` searching open (`todo` / `in_progress`), **non-recurring** (`recurrence === null`) tasks across `NormalizedDocumentCache`—listing (a) any task in `TaskBlockIndex` across the vault that **already** carries a trailing `^block-id` (including `'foreign'` tasks with an existing `^block-id`, requiring zero edits to upstream files) and (b) `'rhizome'` or `'plain'` tasks in the **active note** lacking a `^block-id` (appending ` ^<id>` to that active-note blocker line in the **same single-Undo CM6 transaction**; never modifying `'foreign'` lines)—ranked with active-note tasks first and excluding self-references and candidates that would form a dependency cycle.
- When the typed query `<title>` is non-empty, `RhizomeTaskSuggest` appends **`+ Create blocker: "<title>"`** at the bottom of the popup: selecting it inserts `- [ ] <title> ^<newId>` on the line immediately above the current task (matching indentation), inserts `^<newId>` into `(Dependencies:...)`, and ensures the current task carries its own trailing `^<selfId>` in a **single** CodeMirror 6 transaction so one `Mod+Z` reverts both lines.
- **Purely in-memory reverse `Blocks` (`0` cross-file autocomplete writes):** Dependencies are stored exclusively on downstream tasks in `(Dependencies:...)` (`§6 I001`). Reverse **`Blocks N`** chips and hover popovers on upstream tasks are computed 100% in memory from `TaskBlockIndex.dependentsById` and rendered virtually in CM6 Live Preview (inactive lines), Reading View, and reactive `| tasks`.

### 3.3 Orthogonality of `(Recurrence:...)` Routines and `(Dependencies:...)` DAGs

- Recurring obligations (`recurrence !== null`) and one-time DAG dependencies (`dependsOn.length > 0`) are mutually exclusive in authoring UI: `RhizomeTaskSuggest` excludes recurring tasks from `(Dependencies:...)` candidates, omits `Dependencies:` key completion on lines carrying `(Recurrence:...)`, and omits `Recurrence:` key completion on lines carrying `(Dependencies:...)`.
- Hand-edited lines combining both or referencing a recurring task in `(Dependencies:^id)` index forgivingly without throwing (_Judge, don't sentence_), surface a CM6 warning diagnostic (§5.4), and never copy `(Dependencies:...)` onto newly spawned recurring occurrences.

### 3.4 Tail-Pinned `Enter` in `Zone 5` (Preventing `^block-id` Theft During Rapid List Entry)

- When pressing plain `Enter` on a `'rhizome'` task line—or a `'plain'` task line carrying a trailing `^block-id`—with a collapsed cursor and no `EditorSuggest` popup open (`Editor Ergonomics and Autocomplete.md` §1.4), a `Prec.high` `Zone 5` handler keeps native `Shift+Enter` (indented soft continuation) and `Mod+Enter` (toggle checkbox) untouched while executing one single-Undo transaction:
  - **Start of prose** (`- [ ] |Buy apples (End:2027-03-15) ^a1b2c3`): inserts `<indent>- [ ] |` **above**, moving the entire existing task and its `(Key:Value) ... ^block-id` tail down intact onto line 2.
  - **End of prose, inside/between `(Key:Value)` and `^block-id`, or at line end** (`- [ ] Buy apples| (End:2027-03-15) ^a1b2c3`, `- [ ] Buy apples (End:2027-03-15)| ^a1b2c3`, or `... ^a1b2c3|`): keeps `(Key:Value) ... ^block-id` anchored to line 1 and opens an **unadorned** `<indent>- [ ] |` on line 2 (no `^block-id` is minted on the new line until `(Key:Value)` metadata or a dependency link is added, preserving native double-`Enter` list exit and unadorned `'plain'` checklists).
  - **Mid-prose split** (`- [ ] Buy apples| and pears (End:2027-03-15) ^a1b2c3`): keeps `<before> (Key:Value) ... ^block-id` anchored to line 1 and moves **only** the split prose onto an unadorned `<indent>- [ ] |and pears` line 2 (preventing dual-ID collisions if `Backspace` later rejoins the lines).
  - **Empty task line** (`- [ ] |` with zero prose and zero tail): returns `false` so Obsidian's native list handler clears `- [ ] ` and exits the task list cleanly.

### 3.5 Native `file.path#^id` Hover Popovers

- Hovering a dependency chip, blocked badge, or virtual **`Blocks N`** chip in Live Preview, Reading View, or reactive `| tasks` mounts an `obsidian.HoverPopover` displaying upstream/downstream task status, description, schedule variance, and clickable `[[Note#^id]]` navigation (reading downstream `dependentsById` entries live from `TaskBlockIndex` on hover).

---

## 4. Half-Open Interval Variance, Recurrence, Ported Holidays, & `rhizome.calendar.*`

### 4.1 Half-Open `[start, end)` Schedule Variance

For both `Start:<planned>><started>` and `End:<due>><ended>`, let planned interval $P = [P_{\text{start}}, P_{\text{end}})$ and day-grain actual interval $A = [d, d + 1\text{d}) = [A_{\text{start}}, A_{\text{end}})$ (partitioned exhaustively on `A.end` so even generalized interval comparisons leave zero unclassified gap):

- **Early (`A.end <= P.start`, i.e. `d < P.start`):** Completed/started strictly before the planned window opened, by `P.start - A.start` (`P.start - d`, or `P.start - A.end + 1d` on 1-day `A`; e.g., `(End:2027-03-15>2027-03-14)` $\to$ `1d early`, `(End:2027-03-15>2027-03-12)` $\to$ `3d early`, `(End:2027-03>2027-02-27)` $\to$ `2d early`). Styled with subtle `--text-success` badge semantics.
- **On-Time (`A.end > P.start && A.end <= P.end`, i.e. `P.start <= d && d < P.end`):** Terminal boundary falls inside the half-open planned interval—so `(End:2027-03>2027-03-18)` (`[2027-03-18, 2027-03-19) ⊆ [2027-03-01, 2027-04-01)`) is **On-Time**, never 17 days late.
- **Late (`A.end > P.end`, i.e. `d >= P.end`):** Overran the closing boundary of $P$ by `A.end - P.end` integer days (e.g., `(End:2027-03-15>2027-03-18)` $\to$ `[2027-03-18, 2027-03-19)` vs. `[2027-03-15, 2027-03-16)` $\to$ `3d late`; `(End:2027-03>2027-04-02)` $\to$ `2d late`). Open tasks whose `P.end <= @today.start` render live overdue variance (`@today.end - P.end` days overdue) using `--text-warning` / `--text-error`.

### 4.2 Four-Primitive `PlainDate` Expression & Recurrence Grammar

1. **Concrete ISO dates & intervals:** `YYYY-MM-DD`, `YYYY-W01..W53`, `YYYY-MM`, `YYYY-Q[1-4]`, `YYYY`, and `lhs..rhs`.
2. **Relative calendar, zero-config weekday, & workday shifts:** `today`, `tomorrow`, `yesterday`, **`this <weekday>`** (the named weekday inside Monday-start `@thisweek`), **`upcoming <weekday>`** (strictly `1..7` calendar days after `@today`), **`next <weekday>`** (the named weekday inside `@nextweek`), **`<weekday> after next`** (`upcoming <weekday> + 7d`, surfaced for disambiguation when `upcoming <weekday> == next <weekday>`; zero `rhizome.calendar.upcoming` configuration knob), `next <week|month|quarter|year>`, `+ <N>(d|w|mo|q|y)` / `- <N>(d|w|mo|q|y)`, and `+ <N> workdays` (matching Rhizome's canonical spaced `+` / `-` convention while forgivingly accepting unspaced `+5d` / `+5 workdays` inside `RhizomeTaskSuggest`, stepping across working days defined by `rhizome.calendar.workdays` minus active `rhizome.calendar.holidays.*` after `observedHolidays` adjustment).
3. **Ordinal weekday & named calendar anchors:** `<first|second|third|fourth|last> <weekday|workday> [of <month|quarter|year>]`, `<N> (days|workdays) (before|after) <Anchor>`, built-in season/holiday names, and user `rhizome.calendar.<category>.<name>` anchors.
4. **Recurrence rules (`(Recurrence:<rule>[ when done][>(replace|prepend|append)])`):**
   - **In-house single-step `@js-temporal/polyfill` engine (`§6 I004`):** Both 4-primitive `PlainDate` evaluation and recurrence advancement are implemented in-house in `@core` over `import { Temporal } from '@js-temporal/polyfill'` (`0` third-party `RRULE` dependencies, `0` vendored recurrence files, and `0` reads of `globalThis.Temporal` / `window.Temporal`), advancing strictly to the **single next occurrence** rather than materializing unbounded multi-occurrence `ZonedDateTime` streams.
   - **Clock-independent on-disk rule:** One-off natural phrases typed in `(Start:...)` or `(End:...)` (`next Friday`, `+ 5 workdays`, `Diwali`, `Ada's Birthday`) resolve via `RhizomeTaskSuggest` into **concrete ISO dates/intervals on disk** (`2027-03-19`, `2027-10-29`, `2027-12-10`). Symbolic rules persist on disk **only** inside `(Recurrence:...)`.
   - **Cadence & anchor preservation:** `every [<N>] (day|days|workday|workdays|week|weeks|month|months|quarter|quarters|year|years) [on ...]` or `every <NamedAnchor>`:
     - Fixed-schedule (default, no `when done`): advances from the current task's planned/due anchor (stepping past `@today` if multiple cycles elapsed while preserving coarse grain `YYYY-W01..W53` / `YYYY-MM` / `YYYY-Q[1-4]` / `YYYY` and preserving the `due - planned` span when both `Start` and `End` are present).
     - Completion-relative (`when done`): computes the single next cycle relative to `@today` (completion date).
     - Leap-day origin dates (`Feb 29` / `"02-29"`) project to `Feb 28` in non-leap years.
   - **Placement modes & `^block-id` ownership on `[x]` completion:**
     - `>prepend` (default when `>...` is omitted): inserts the fresh `- [ ]` next occurrence immediately **above** the completed `- [x]` line.
     - `>append`: inserts the fresh `- [ ]` next occurrence immediately **below** the completed `- [x]` line.
     - `>replace`: resets the task line in place to `- [ ]` with advanced `Start`/`End` windows, cleared `>started`/`>ended` actuals, and its existing `^block-id` retained in place (minting one if absent).
     - In `prepend` and `append`, the **completed `- [x]` historical line retains its original `^oldId`** (so historical `[[Note#^oldId]]` links stay permanently accurate and any manual `(Dependencies:^oldId)` reference unblocks cleanly without zombie re-blocking) and strips `(Recurrence:...)` so history rows never re-trigger, while the **newly spawned open `- [ ]` occurrence receives a fresh vault-unique `^[a-z0-9]{6}` ID** (`^newId`), keeps `(Recurrence:...)`, and never copies `(Dependencies:...)`.

### 4.3 Built-In Multi-Calendar Holiday Resolver (`0` New Dependencies)

Rhizome resolves built-in holidays in `@core` with **zero** third-party holiday packages (`0` added dependencies):

1. **Fixed Gregorian `(month, day)` & seasons:** `New Year's Day` (`01-01`), `Valentine's Day` (`02-14`), `International Women's Day` (`03-08`), `St. Patrick's Day` (`03-17`), `Earth Day` (`04-22`), `May Day` (`05-01`), `Juneteenth` (`06-19`), `Halloween` (`10-31`), `Veterans Day` / `Remembrance Day` (`11-11`), `Christmas Eve` (`12-24`), `Christmas Day` (`12-25`), `Boxing Day` (`12-26`), `New Year's Eve` (`12-31`), plus `Spring`, `Summer`, `Autumn` (`Fall`), and `Winter` resolved via `rhizome.calendar.hemisphere` (`"northern"` | `"southern"`) and `rhizome.calendar.seasons` (`"meteorological"` `03-01 / 06-01 / 09-01 / 12-01` vs. `"astronomical"` solstice/equinox calculation).
2. **Ordinal weekday holidays:** `Martin Luther King Jr. Day`, `Presidents' Day`, `Memorial Day`, `Mother's Day`, `Father's Day`, `Labor Day`, `Indigenous Peoples' Day`, `Thanksgiving` (US 4th Thu Nov), and `Canadian Thanksgiving` (2nd Mon Oct).
3. **Meeus Gregorian Easter feasts:** $O(1)$ integer computation of `Easter` (`Easter Sunday`) deriving `Mardi Gras` (`-47d`), `Ash Wednesday` (`-46d`), `Palm Sunday` (`-7d`), `Maundy Thursday` (`-3d`), `Good Friday` (`-2d`), `Easter Monday` (`+1d`), `Ascension Day` (`+39d`), `Pentecost` (`+49d`), and `Corpus Christi` (`+60d`).
4. **Non-Gregorian religious & cultural calendars via `@js-temporal/polyfill` & `Intl` (`PlainDate[]` per Gregorian year, ICU-guarded):** Probes host ICU support once per calendar via `new Intl.DateTimeFormat('en-US-u-ca-' + id).resolvedOptions().calendar === id` (because `@js-temporal/polyfill` delegates non-ISO calendar conversion to `Intl.DateTimeFormat` without checking silent Gregorian fallback; if a thin-ICU WebView lacks `<id>`, Rhizome skips that calendar's built-in projection and logs a one-time `LoggerPort` warning rather than returning wrong Gregorian dates). When supported, projects calendar coordinates internally to ISO-8601 `Temporal.PlainDate[]`—returning **`0`, `1`, or `2` Gregorian dates** for a given Gregorian year so ~354-day lunar Hijri holidays occurring twice in one Gregorian year never drop their second occurrence. Every projection MUST obey three invariants (`§6 I004`):
   - **Pinned polyfill binding:** Always import `{ Temporal } from '@js-temporal/polyfill'`; reading `globalThis.Temporal` or `window.Temporal` is forbidden (`docs/spec/Architecture and Code Health Specification.md` §1.1, §4.1), preventing V8 native `Temporal` vs. polyfill era-year and `instanceof` branding divergence.
   - **`(calendarId, monthCode, day)` keying only (never numeric `month`):** Numeric `month` indices MUST NEVER be used because Hebrew leap years insert `Adar I` (`'M05L'`, `month: 6`), shifting `Adar II` (`'M06'`), `Nisan` (`'M07'`), and `Sivan` (`'M09'`) to `month: 7, 8, 10` (`7` of every `19` years), and Chinese leap months (`'M02L'`–`'M11L'`) shift every subsequent lunar month's numeric `month` by `+1`.
   - **Calendar-specific projection avoiding `@js-temporal/polyfill@0.5.1`'s ICU 75+ `chinese` `era: 'short'` crash:**
     - **`hebrew` & `islamic-umalqura`:** For Gregorian year `Y`, derive `startCalYear = Temporal.PlainDate.from({ year: Y, month: 1, day: 1 }).withCalendar(id).year` through `endCalYear = Temporal.PlainDate.from({ year: Y, month: 12, day: 31 }).withCalendar(id).year` (never hardcoded Gregorian year offsets), construct `{ calendar: id, year: calYear, monthCode, day }`, verify `.monthCode === monthCode && .day === day` (skipping years where a leap-only code does not exist), and filter `.withCalendar('iso8601')` to `.year === Y`.
     - **`chinese` (`era`-omitted `Intl.DateTimeFormat` over `@js-temporal/polyfill` ISO `PlainDate`):** Because `@js-temporal/polyfill@0.5.1`'s internal `ChineseBaseHelper` passes `era: 'short'` to `Intl.DateTimeFormat('en-US-u-ca-chinese', ...)`, causing CLDR 45+ / ICU 75+ runtimes (Node 22+ and Chromium/Electron in Obsidian `1.15.1+`) to emit `'Mo1'`..`'Mo12'` / `'Mo2bis'` and throw `RangeError: Unexpected leap month suffix: Mo12` on `.withCalendar('chinese')`, `chinese` MUST NOT invoke `.withCalendar('chinese')` or `{ calendar: 'chinese', ... }`. Instead, advance ISO `Temporal.PlainDate` across Gregorian year `Y` using a cached `new Intl.DateTimeFormat('en-u-ca-chinese', { year: 'numeric', month: 'numeric', day: 'numeric', timeZone: 'UTC' })` (**omitting `era`**), normalizing `month` parts `/^(?:Mo)?(\d{1,2})(bis)?$/` into canonical `(monthCode, day)` (`'M01'`..`'M12'` / `'M01L'`..`'M12L'`) with safe `>= 29`-day lunar-month lower-bound strides (`targetDay - currentDay` when `currentDay < targetDay` inside `targetMonthCode`, `28` days after recording a match, and `Math.max(1, 29 - currentDay + targetDay)` otherwise; `<= 14` probes/year).
   - **Authoritative `19` built-in `(calendarId, monthCode, day)` opening-day coordinates** (each overridable, disableable via `false`, or widenable to a multi-day `lhs..rhs` interval via `rhizome.calendar.holidays.<name>`):
     - **Hebrew (`hebrew`):** `Rosh Hashanah` `('M01', 1)`, `Yom Kippur` `('M01', 10)`, `Sukkot` `('M01', 15)`, `Simchat Torah` `('M01', 23)` _(Diaspora 23 Tishrei default; overridable via `rhizome.calendar.holidays["Simchat Torah"]`)_, `Hanukkah` `('M03', 25)`, `Purim` `('M06', 14)` _(14 Adar in regular years, 14 Adar II in leap years—never `Adar I` `'M05L'`)_, `Passover` (`Pesach`) `('M07', 15)`, `Shavuot` `('M09', 6)`.
     - **Islamic (`islamic-umalqura`):** `Islamic New Year` `('M01', 1)`, `Ashura` `('M01', 10)`, `Ramadan` `('M09', 1)`, `Eid al-Fitr` `('M10', 1)`, `Eid al-Adha` `('M12', 10)`.
     - **Chinese lunisolar (`chinese`):** `Lunar New Year` `('M01', 1)`, `Lantern Festival` `('M01', 15)`, `Dragon Boat Festival` `('M05', 5)`, `Qixi` `('M07', 7)`, `Mid-Autumn Festival` `('M08', 15)`, `Double Ninth Festival` `('M09', 9)`.
5. **Indian holidays (`< 0.5 KB` base-36 table `1970–2100` + fixed dates):** Fixed Gregorian dates for `Republic Day` (`01-26`), `Independence Day` (`08-15`), and `Gandhi Jayanti` (`10-02`), paired with `< 0.5 KB` base-36 day-of-year offset strings (`1970–2100`) for lunisolar `Holi`, `Dussehra` (`Vijayadashami`), and `Diwali` (alias `Deepavali`).

### 4.4 Reserved `rhizome.calendar.*` System Exports (`B.2 ▷ B.1`, No `B.3`)

1. **Implicit system consumption (`B.2 ▷ B.1`) without local `B.3` overrides:**
   - Per `docs/spec/Exports and Imports.md` (§1.3), `rhizome.calendar.*` is implicitly read from `ExportGraph` / `ExportValueCache` (`B.2`, subscribing `'rhizome.calendar'` for reactive invalidation) with per-key fallback to hardcoded ISO defaults (`B.1`) + a `LoggerPort` warning if any exported key is malformed or in clash/cycle `'INVALID'` state.
   - Local template variables (`{% assign ... as calendar %}`) or scoped `{% import ... as calendar %}` bindings (`B.3`) have **zero** implicit effect on Rhizome's workday, holiday, or recurrence routines.
2. **Schema & workday-exclusion boundary:**
   - `rhizome.calendar.workdays`: `string[]` of weekdays (`B.1` default `["Mon", "Tue", "Wed", "Thu", "Fri"]`).
   - `rhizome.calendar.hemisphere`: `"northern" | "southern"` (`B.1` default `"northern"`).
   - `rhizome.calendar.seasons`: `"meteorological" | "astronomical"` (`B.1` default `"meteorological"`).
   - `rhizome.calendar.observedHolidays`: `"none" | "nearestWeekday" | "followingMonday"` (`B.1` default `"none"`).
   - **`rhizome.calendar.holidays.<name>` (non-working holidays):** Entries add or override named holidays **and exclude their resolved dates from `workdays`**; exporting `false` (`{% export false as rhizome.calendar.holidays["Veterans Day"] %}`) disables any built-in holiday case-insensitively.
   - **`rhizome.calendar.<category>.<name>` (open-ended user anchor categories):** Arbitrary non-reserved category namespaces (`birthdays`, `anniversaries`, `memorials`, `workshops`, `conferences`, `sprints`, etc.) register searchable date/interval anchors in `RhizomeTaskSuggest`, `(Recurrence:...)`, and `@import.rhizome.calendar.*` **without** excluding business days.
3. **Six accepted anchor value forms:**
   1. Concrete `YYYY-MM-DD` date (`2027-07-05`).
   2. Concrete interval (`2027-08-10..2027-08-14`, `2027-W32`, `2027-Q3`).
   3. Past-year origin date (`1985-12-10`): preserved intact as a `1985-12-10` `TemporalDrop` in `@import.rhizome.calendar.*` (supporting age/elapsed-year math), while projecting `(month, day)` (`Feb 29 -> Feb 28` in non-leap years) to the upcoming cycle in `RhizomeTaskSuggest` and `every` recurrence.
   4. Yearless `"MM-DD"` string (`"12-24"`).
   5. Calendar rule string (`"Friday after Thanksgiving"`).
   6. `false` (on `rhizome.calendar.holidays.<name>` only).
4. **Self-reconfiguring `Calendar.md` template pattern:** Because `{% export %}` codeblocks must be pure and non-interactive (`Exports and Imports.md` §1.1), Rhizome's starter `Calendar` setup template in `${rhizomeFolder}/templates/` uses `{% prompt %}` / `{% suggest %}`, `{% frontmatter %}`, and `{% target "Calendar.md", mode: "prepend", marker: ... %}` `PositionMarkers` to generate or update a pure static `rhizome` exporter codeblock inside `Calendar.md` cleanly.

### 4.5 Calendar & Recurrence Verification Contract — Runtime Isolation & 1-Day-Step Oracle

1. **Ambient `globalThis.Temporal` isolation:**
   - Static lint and code-health rules ban `globalThis.Temporal`, `window.Temporal`, and unimported global `Temporal` across `src/**/*.ts` (`docs/spec/Architecture and Code Health Specification.md` §1.1, §4.1).
   - Unit tests MUST include a poisoned-global regression check that temporarily stubs `globalThis.Temporal` with a throwing getter/Proxy while executing holiday projection, workday shifts, and recurrence evaluation, proving zero runtime coupling to Chromium/Electron's native `Temporal`.
2. **Differential 1-day-step reference oracle (`tests/helpers/oracle/task-calendar-oracle.ts`):**
   - Placed strictly under `tests/helpers/oracle/` (`0` imports or exports inside `src/**` per `docs/spec/Architecture and Code Health Specification.md` §1.2), the reference evaluator steps `1` day at a time (`d = d.add({ days: 1 })`) over `@js-temporal/polyfill` `Temporal.PlainDate`—evaluating `(monthCode, day)` matches day-by-day (`.withCalendar(id)` on `hebrew` / `islamic-umalqura` and `era`-omitted `Intl.DateTimeFormat('en-u-ca-chinese', ...)` part normalization on `chinese`, with zero lunar-month stride or boundary-year shortcuts), `workdays` minus `observedHolidays`-adjusted `holidays.*`, ordinal weekdays, and `nextOccurrence` advancement without closed-form period-skipping shortcuts.
   - `npm run test:properties` (`fast-check`) asserts exact equivalence between `@core` recurrence/holiday functions and `task-calendar-oracle.ts` across randomized `CalendarConfig`s, all five anchor grains (`day`, `week`, `month`, `quarter`, `year`) + `lhs..rhs` spans, fixed-schedule vs. `when done` anchors, and multi-year spans, paired with deterministic unit vectors covering:
     - **Chinese leap-month years:** `2023` (leap `M02L`, `Dragon Boat Festival` `2023-06-22`) and `2025` (leap `M06L`, `Mid-Autumn Festival` `2025-10-06`), plus RFC 7529 `Lunar New Year` vectors (`2013-02-10`, `2014-01-31`, `2015-02-19`, `2016-02-08`).
     - **Hebrew leap years:** `5784` / `2024` (`Purim` `2024-03-24` on `M06-14`, never `Adar I` `2024-02-23` on `M05L-14`) and `5787` / `2027` (`Purim` `2027-03-23`, `Passover` `2027-04-22`, `Shavuot` `2027-06-11`).
     - **Dual-occurrence Hijri Gregorian years (`islamic-umalqura`):** Gregorian years in which a lunar holiday occurs twice (e.g., `Islamic New Year` in `2008` and `Ramadan` in `2030`), asserting both ISO dates are returned in ascending chronological order.
     - **Calendar & workday boundaries:** ISO `YYYY-W53` $\to$ `W01` year rollovers, `Jan 31` + `1mo` month-end `28/29/30/31` clamping, `Feb 29 -> Feb 28` non-leap projection, and consecutive weekend/holiday `observedHolidays` cascades.

---

## 5. `TaskLineKind` Ownership, Stale-Line Resolver, `| dependencies` & `| tasks` Filters, Lints, & Briefing Modal

### 5.1 Three-Kind Ownership & Zero Legacy Conversion (`TaskLineKind`)

Every `TASK_LINE_RE` line outside excluded scanner ranges is classified into one of three ownership kinds without ever converting foreign task lines into `(Key:Value)` syntax:

1. **`'rhizome'` — Canonical Rhizome Task:** Contains $\ge 1$ canonical `(Priority|Dependencies|Effort|Start|End|Recurrence|Change:...)` parenthetical and `0` legacy `obsidian-tasks` emoji or Dataview task signifiers. Indexed directly; mutated in place in canonical 7-key order with eager trailing `^block-id` assignment (§3.1), 3-state primary click cycling (`[ ]` $\to$ `[/]` $\to$ `[x]` $\to$ `[ ]`), context-menu `[-]` cancellation, tentative-gated `>started` / `>ended` / `>modified` stamps, and `(Recurrence:...)` spawning across prose Live Preview, Reading View, and reactive `| tasks`.
2. **`'plain'` — Plain Markdown Task (`- [ ] Buy milk`):** Contains `0` Rhizome `(Key:Value)` parentheticals and `0` foreign `obsidian-tasks` / Dataview signifiers. Left untouched in prose Live Preview and Reading View so native Obsidian 1-click `[ ]` $\leftrightarrow$ `[x]` toggling (and `obsidian-tasks` if installed) operates without interference; inside reactive `| tasks` (`[data-rhizome-block]`), supports 3-state primary click cycling (`[ ]` $\to$ `[/]` $\to$ `[x]` $\to$ `[ ]`) and context-menu `[-]` transitions cleanly in place without injecting unsolicited `(Start:>...)`, `(End:>...)`, or `^block-id` tokens (`ended === null`). Typing `(` matching one of the `7` canonical keys promotes the line into `'rhizome'`.
3. **`'foreign'` — Foreign or Hybrid Task (`obsidian-tasks` / Dataview):** Contains $\ge 1$ recognized `obsidian-tasks` emoji signifier (`🛫`, `⏳`/`⌛`, `📅`/`📆`/`🗓`, `✅`, `❌`, `🔁`, `➕`, `🆔`, `⛔`, priority emojis, `[!]`) or Dataview task field (`[due::]`, `[start::]`, `[scheduled::]`, `[completion::]`, `[cancelled::]`, `[repeat::]`, `[created::]`, `[id::]`, `[dependsOn::]`, `[priority::]`), including manually mixed hybrid lines that also contain Rhizome `(Key:Value)` parentheticals:
   - **Passive read:** Extracted forgivingly into the 20-field `NormalizedTask` schema (`[!]` / `critical` $\to$ `'highest'`; ordered `🛫 D1` + `⏳ D2` with `D1 <= D2` $\to$ `D1..D2` and `🛫` winning when `D1 > D2`; explicit Rhizome `(Key:Value)` slots winning on hybrid lines; non-task `[custom:: value]` fields retained in `text`).
   - **Zero conversion & prose non-interference:** Never rewritten into `(Key:Value)` syntax, never given a `^block-id`, and completely skipped by prose Live Preview chips, prose Reading View post-processing, and `RhizomeTaskSuggest`.
   - **Reactive `| tasks` 3-state bracket-only toggle:** Inside `[data-rhizome-block]`, clicking the checkbox cycles strictly through `[ ]` $\to$ `[/]` $\to$ `[x]` $\to$ `[ ]` by replacing **only** the 3-character `[<symbol>]` slice—leaving all legacy/hybrid signifiers untouched, omitting `[-]` (`cancelled`), stamping zero dates, and firing zero Rhizome recurrence.

### 5.2 Three-Tier `Vault.process()` Stale-Line Resolver

When mutating a task in `sourcePath` from a reactive `| tasks` block (routing through the active `Editor` when `sourcePath` is focused, or `Vault.process()` otherwise):

1. **Tier A (`^block-id` match):** Locate the unique non-excluded task line in `sourcePath` carrying trailing `^<task.id>` (resolving all ID-bearing `'rhizome'`, `'plain'`, and `'foreign'` tasks in $O(1)$ regardless of line insertions above).
2. **Tier B (Cached line-index fast path):** Check `origin`'s cached line index if its raw line text still matches the snapshot at render time.
3. **Tier C (Unique exact-line scan):** Scan `sourcePath` for a **single** exact raw task-line match; if `0` or $\ge 2$ lines match, abort with zero writes and show an Obsidian `Notice` (`"Task changed on disk; wait for refresh and try again."`).

### 5.3 Transitive `| dependencies` Shaping, Mode-Aware `| tasks` Filter, & Theme DOM Contract

```liquid
{% query project %}
  #project/alpha and .status == "active"
{% endquery %}

{% assign (query.project.tasks | where: not .done | sort: .due, .priority desc) as open_roots %}
{% assign (open_roots | dependencies: open: true) as work_cone %}

**Remaining effort:** {{ work_cone | sum: .effort }}
{{ work_cone | sum: .effort | drivers: top: 5 }}

{{ open_roots | group: (.origin | wikilink) | tasks: dependencies: "open" }}
```

#### 5.3.1 Synchronous `| dependencies` Shaping Filter (`Chunk T.3`)

```liquid
{{ input | dependencies [: mode: "flat" | "tree", open: <BoolExpr>, includeSelf: <BoolExpr>] }}
```

1. **Accepted inputs, purity, & surface availability:**
   - Accepts `NormalizedTask`, `NormalizedTask[]`, or `VaultQueryMatch` / `VaultQueryMatch[]` (flattening `.tasks`; vacuous or empty input returns `[]`; `0` positional arguments).
   - Resolves transitive `(Dependencies:^id)` (and legacy `⛔` / `[dependsOn::]`) links synchronously in memory via `TaskBlockIndex` + `NormalizedDocumentCache` with **zero disk I/O**, checking `checkFilterRenderLimit` every `FILTER_LIMIT_CHECK_STRIDE` steps and enforcing `MAX_TREE_DEPTH = 64` and a single call-wide `MAX_TREE_NODES = 10_000` budget across all input roots combined. Unresolved or index-excluded `^id`s are skipped cleanly without throwing (_Judge, don't sentence_).
   - Permitted across `template-outer`, `rhizome-script`, and inline `` `◊ ...` `` expressions (e.g., `` `◊ this.tasks | where: not .done | dependencies: open: true | sum: .effort` ``). Registered in `@core` `CompletionRegistry` in **Chunk `T.3`**.
2. **`mode: "flat"` (default — deduplicated DAG closure $\to$ `NormalizedTask[]`):**
   - Traverses `TaskBlockIndex` prerequisites in deterministic pre-order using a `visited: Set<string>` closure (keyed by task `id`, plus root `origin` identity for `id === null` roots) so every reachable `NormalizedTask` appears **at most once**—preventing shared diamond blockers from double-counting in `| sum: .effort`, `| plot`, or `| drivers`.
   - `includeSelf:` defaults to `true` (retaining input root tasks as piped alongside their transitive prerequisites; `false` steps from every input root into its direct `dependsOn` edges and emits strictly transitive prerequisites unless an input root is itself depended upon as an eligible prerequisite of another root).
   - When `open: true` (`false` default), governs **prerequisite traversal and retention** uniformly across `"flat"` and `"tree"`: stepping from every input root (regardless of the root's own status, leaving root filtering to upstream `| where: not .done`), it traverses and retains only unfinished (`status === 'todo' || status === 'in_progress'`) prerequisite tasks and prunes completed/cancelled prerequisite branches immediately without descending through them.
3. **`mode: "tree"` (branch-cycle-cut hierarchy $\to$ `TreeNode[]`):**
   - Wraps each input task as a depth-`0` `{ item: NormalizedTask, children: readonly TreeNode[], depth: number, size: number }` `TreeNode` (`src/core/templates/tree-filter.ts`; `includeSelf: false` is rejected with an actionable hint because input tasks form the tree roots) and recursively expands cross-note prerequisites underneath each task via `TaskBlockIndex` (pruning closed prerequisite subtrees when `open: true`).
   - **Cycle cutting (`branchAncestors`):** Tracks `branchAncestors: Set<string>` along each active root-to-leaf path (`MAX_TREE_DEPTH = 64`, shared call-wide `MAX_TREE_NODES = 10_000`). Self-loops and back-edges to any ancestor on the active branch terminate immediately without re-expanding that task (attaching non-enumerable cycle-cut metadata read by `| tasks` and `rhizome-sample` `Things to Check`), while legitimate DAG diamonds across sibling branches expand normally.
   - Composes directly with reactive `| tasks` (interactive), `| list` (static Markdown), and `| visualize` (Mermaid `graph` / `mindmap` / `gantt`).

#### 5.3.2 Mode-Aware `| tasks` Filter & Theme DOM Contract (`Chunk T.3`)

```liquid
{{ input | tasks [: showOrigin: <BoolExpr>, dependencies: <BoolOrModeExpr>] }}
```

1. **Accepted inputs, `dependencies:` option, & surface guard:**
   - Accepts `NormalizedTask[]`, `VaultQueryMatch[]` (flattening `.tasks`), `GroupByBucket[]` (rendering nested group headings above task lists), and (when `isReactive === true`) **`TreeNode[]`** (rendering indented nested task sublists produced by `| dependencies: mode: "tree"` or `| tree`).
   - Optional `dependencies:` (`false` default; in reactive mode, `true` / `"all"` expands all transitive prerequisites underneath each leaf task via §5.3.1's branch-cycle-cut `"tree"` logic, and `"open"` expands only `todo` / `in_progress` prerequisite subtrees, sharing a single call-wide `MAX_TREE_NODES = 10_000` budget across all rendered leaf tasks and `GroupByBucket` buckets combined; no-op when piped input is already `TreeNode[]`) and optional `showOrigin: <BoolExpr>` (default `true` whenever any rendered task or expanded dependency originates outside `this`).
   - Rejected in Pass 1 inside `inline-lozenge` and synchronous collection-filter item closures. Registered in `@core` `CompletionRegistry` in **Chunk `T.3`**.
2. **Reactive mode (`TemplateTargetState.isReactive === true`):** Emits `<ul class="contains-task-list rhizome-tasks-list">` (nesting child `<ul class="contains-task-list rhizome-tasks-list">` sublists for `TreeNode` / `dependencies:` hierarchies) inside `[data-rhizome-block]`, where each `<li class="task-list-item rhizome-task-item" data-task-origin="...">` binds §2.2 / §5.1 checkbox interactions to §5.2's 3-tier mutator (`[ ]` $\to$ `[/]` $\to$ `[x]` $\to$ `[ ]` click cycling across `'rhizome'`, `'plain'`, and surgical `[<symbol>]`-only `'foreign'` tasks, plus context-menu `[-]` on `'rhizome'` and `'plain'` tasks), renders theme-variable priority/effort/schedule/variance pills, virtual read-only **`Blocks N`** chips from `TaskBlockIndex.dependentsById`, and a subtle `--text-warning` cycle-cut indicator chip when `branchAncestors` truncates a circular `(Dependencies:...)` back-edge (`--checkbox-*`, `--text-*`, `--color-*`; zero `#hex`, zero forced emojis), and mounts clickable `[[Note#^id]]` origin links + dependency/dependents hover popovers.
3. **One-time mode (`TemplateTargetState.isReactive === false`):**
   - **Tree-expansion guard:** Rejects `TreeNode[]` piped input and non-`false` `dependencies:` options (`true`, `"all"`, `"open"`) with an actionable error directing authors to flat `| dependencies | tasks` (so shared diamond prerequisites are emitted once rather than duplicated as separate tasks on disk) or `| dependencies: mode: "tree" | list` (for a static nested Markdown checklist).
   - **Flat subgraph ID remapping & ownership preservation:** Let $S$ be the set of non-null source task `id`s across all tasks emitted in a single one-time `| tasks` call:
     - **`'rhizome'` tasks:** Emits canonical Rhizome Markdown task lines (`- [<symbol>] <text> (Priority:...) ... ^<newId>`) with a **fresh vault-unique `^[a-z0-9]{6}` ID** (`newId`) on every emitted `'rhizome'` task, rewriting `(Dependencies:...)` entries whose `depId` $\in S$ to `^<newId>` (instantiating a working internal dependency subgraph in the target note) while preserving external `depId` $\notin S$ intact.
     - **`'plain'` tasks:** Emits `- [<symbol>] <text> ^<newId>` **only** if that task's source `id` is referenced in `.dependsOn` by another task in $S$, and unadorned `- [<symbol>] <text>` (with any source `^block-id` stripped) otherwise.
     - **`'foreign'` tasks:** Emits the original raw task line verbatim with only any trailing `^block-id` stripped—zero conversion to `(Key:Value)` syntax.

#### 5.3.3 Cross-Note `TaskBlockIndex` Reactive Invalidation, Duplicate-ID Clash Healing, & Rebuild Digest

`TaskBlockIndex` tracks all active `(path, taskIndex)` claimers per non-empty task `id`: when $\ge 2$ indexed tasks (within one note or across notes) claim the same `id`, `TaskBlockIndex` marks `id` conflicted, returns `undefined` from `get(id)` (so 1-hop `.blocked` evaluates cleanly to `false`), logs a deduplicated `LoggerPort` `'warn'` (`source: 'index.tasks'`, wrapping vault paths/IDs in `‼️...‼️`), heals automatically when edits/deletes/renames leave a single claimer, and exposes an order-independent `digest(): string` (hashing canonicalized active forward `(id, path, taskIndex, status, text, recurrence, dependsOn)` entries, sorted conflicted claim sets, and sorted `dependentsById` reverse edges) that reconstructs byte-for-byte under `plugin.rebuildIndex()` (`docs/spec/Live Obsidian Testing and Soak Specification.md` §5.3 Oracle 3).

Whenever `{% query %}` wave evaluation (`DocumentEvaluationContext` evaluating `tasks { blocked }`) or Liquid/inline evaluation (`TemplateRuntimeContext` across both codeblock Pass 2 and `InlineHostResolver.buildRuntimeContext(...)` evaluating `.blocked`, `| dependencies`, or `| tasks: dependencies: ...`) looks up a `dependsOn` ID in `TaskBlockIndex`, a shared consulted-ID collector records **every looked-up `^id`**—both resolved entries and unresolved IDs. Per-ID digests hash resolved entry state `(path, status, text, effort, planned, started, due, ended, recurrence, dependsOn)` and an explicit `'missing'` sentinel for unresolved IDs, folding the resulting digest into `ActiveQueryRoster`'s subscriber `extraHash`, `InlineHostResolver` host-bucket invalidation, and `ExportValueCache` dependency tracking alongside `contentReadPaths`. For tasks rendered by reactive `| tasks`, `TemplateRuntimeContext` additionally folds **only the rendered task's dependent count** (`dependentsById.get(id)?.length ?? 0`) into `ActiveQueryRoster` `extraHash` to keep **`Blocks N`** chips fresh while reading downstream dependent details lazily from `TaskBlockIndex` on hover (`0` reverse-target list hashing in `InlineHostResolver` or `ExportValueCache`). Checking off, editing (including adding or removing `dependsOn` edges), creating/un-excluding a previously unresolved `^id`, renaming, or deleting a transitive blocker in another vault note deterministically invalidates and refreshes dependent reactive blocks and inline `` `◊ ...` `` expressions even when that other note was not matched by a local `{% query %}`.

### 5.4 CM6 Task Linter, Quick-Fixes, & `Tab`-Safe `RhizomeTaskSuggest`

1. **CM6 task diagnostics (suppressed at active caret token):**
   - On `'rhizome'` lines: malformed `(Start:...)`, `(End:...)`, `(Effort:...)`, or `(Recurrence:...)` values; reversed bounds (`due < planned`); self-loop, cycle, or unresolved `^id` in `(Dependencies:...)`.
   - On `'rhizome'` lines: combining `(Recurrence:...)` and `(Dependencies:...)` on the same line, or referencing a recurring task (`recurrence !== null`) inside `(Dependencies:^id)` (`warning` — recurring routines repeat on a schedule rather than completing once).
   - On `'rhizome'` lines: duplicate or out-of-order `(Key:...)` parentheticals, or a hand-typed `'rhizome'` line missing a trailing `^block-id` $\to$ 1-click `Diagnostic.actions` **`Canonicalize task metadata`** (ordering keys canonically and appending a collision-free ` ^<id>` if missing).
   - On hybrid `'foreign'` lines mixing foreign `obsidian-tasks` / Dataview signifiers with Rhizome `(Key:Value)` parentheticals: non-converting `warning` diagnostic noting that lines with foreign task signifiers are treated as foreign (read-only in prose, 3-state `[ ]`/`[/]`/`[x]` in reactive `| tasks`).
2. **`Tab`-indent-safe `RhizomeTaskSuggest` (`Zone 5`, `'rhizome'` & `'plain'` lines only):**
   - Returns `null` on `'foreign'` task lines and at leading line indentation so `Tab` and `Shift+Tab` always indent/outdent list items natively.
   - Typing `(` on a non-foreign task line triggers key completion over the `7` canonical keys (`Priority:`, `Dependencies:`, `Effort:`, `Start:`, `End:`, `Recurrence:`, `Change:`—omitting already-present keys, omitting `Dependencies:` when `(Recurrence:...)` is present, and omitting `Recurrence:` when `(Dependencies:...)` is present) **only** while the characters after `(` match a prefix of one of those eligible keys with zero spaces—so typing prose parentheses like `(see draft ` immediately dismisses the popup without trapping `Enter` or `Tab`.
   - Inside `(Start:`, `(End:`, and `(Recurrence:`, previews resolved ISO dates in `.suggestion-aux` across relative phrases, built-in holidays, and `rhizome.calendar.*` anchors, inserting concrete ISO dates on `Start:`/`End:` and symbolic rules on `Recurrence:`. For weekday queries (`Monday`, `next ...`, `upcoming ...`, `this ...`), `RhizomeTaskSuggest` surfaces `this <weekday>` (`@thisweek`), `upcoming <weekday>` (`1..7` days ahead), and `next <weekday>` (`@nextweek`)—substituting `<weekday> after next` (`+7d`) as the secondary future option whenever `upcoming <weekday>` and `next <weekday>` fall on the same date—so every weekday choice displays an unambiguous `YYYY-MM-DD` date in `.suggestion-aux`.

### 5.5 Optional `rhizome.tasks.briefing` Modal & Command

1. **Language-configured contract (`0` settings toggles):** Exporting `{ note: "<vault-path>", trigger: "startup" | "daily" | "manual" }` (or string `"<vault-path>"`, defaulting `trigger` to `"daily"`) as `rhizome.tasks.briefing` configures the briefing note via `ExportGraph` / `ExportValueCache`.
2. **Command & lifecycle:**
   - **Open task briefing** (`id: 'open-task-briefing'`, zero default hotkeys): opens `TaskBriefingModal` rendering the configured vault note via `MarkdownRenderer.render()` with full reactive `rhizome` and `| tasks` interactivity.
   - After `workspace.onLayoutReady`: `"startup"` opens once per app session; `"daily"` opens at most once per local calendar date (`YYYY-MM-DD`); `"manual"` (or unexported `rhizome.tasks.briefing`) opens only via the command.

---

## 6. Decision Records

### `I001` — Canonical `(Key:Value)` + `^block-id` Syntax, Ownership Boundary, & Editor Safety

```mermaid
flowchart TD
  I001{{"(Rev 1.0)<br/>Issue: How should Rhizome represent task metadata, IDs, and<br/>legacy obsidian-tasks / Dataview tasks on disk?"}}

  I001 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Emoji signifiers with separate 🆔 tokens<br/>and automatic vault-wide migration"])
  I001 ip002@==> P002(["REJECTED<br/>(Rev 1.0)<br/>Obsidian %%...%% comment wrappers<br/>around task metadata"])
  I001 ip003@==> P003(["REJECTED<br/>(Rev 1.0)<br/>Closed 7-key ASCII (Key:Value) + ^block-id stamping<br/>actuals on all tasks and escalating distinct 🛫+⏳"])
  I001 ip004@==> P013(["REJECTED<br/>(Rev 1.1)<br/>Closed 7-key ASCII (Key:Value) + ^block-id with tentative-gated<br/>actuals and Tier-3 🛫+⏳ -> (Start:D1..D2) range folding"])
  I001 ip005@==> P016(["ACCEPTED<br/>(Rev 1.2)<br/>Language-driven 3-kind ownership (zero legacy conversion / zero tasksEnabled),<br/>eager Rhizome ^block-id, Tail-Pinned Enter, and history-pinned recurrence IDs"])

  P002 win001@-- "wins over" --> P001
  P003 win002@-- "wins over" --> P002
  P013 win003@-- "wins over" --> P003
  P016 win004@-- "wins over" --> P013

  P001 pro001@-- "+" --> P004["(Rev 1.0 - benefit)<br/>Familiar to existing obsidian-tasks users"]
  P001 con001@-. "-" .-> P005["(Rev 1.0 - cost)<br/>Hardcodes Unicode emojis, splits planned vs. actual<br/>across 5 icons, and duplicates Obsidian ^block-id"]
  P001 con002@-. "-" .-> P006["(Rev 1.0 - cost)<br/>Unsolicited batch rewrites violate<br/>Principle #5 (Opt-in first)"]

  P002 pro002@-- "+" --> P007["(Rev 1.0 - benefit)<br/>Hidden automatically in Reading View"]
  P002 con003@-. "-" .-> P008["(Rev 1.0 - cost)<br/>Makes tasks unreadable in plain Markdown editors<br/>and collides with note-level inline properties"]

  P003 pro003@-- "+" --> P009["(Rev 1.0 - benefit)<br/>Plain ASCII (Start:plan>actual) and (End:due>ended)<br/>preserve schedule variance in Git and mobile text"]
  P003 pro004@-- "+" --> P010["(Rev 1.0 - benefit)<br/>Unifying id with trailing ^block-id enables native<br/>[[Note#^id]] links, Page Preview, and | drivers"]
  P003 pro005@-- "+" --> P011["(Rev 1.0 - benefit)<br/>4-tier waterfall reads legacy lines forgivingly and<br/>converts only touched lines under tasksEnabled"]
  P003 con004@-. "-" .-> P012["(Rev 1.0 - cost)<br/>Requires prose-safe '(' trigger guard and<br/>exception-only ConflictDiffModal on Tier 2 lines"]
  P003 con005@-. "-" .-> P014["(Rev 1.1 - cost)<br/>Unconditional >ended stamps pollute plain Tier 4 checklists<br/>and ordered 🛫+⏳ unnecessarily triggers ConflictDiffModal"]

  P013 pro006@-- "+" --> P009
  P013 pro007@-- "+" --> P010
  P013 pro008@-- "+" --> P011
  P013 pro009@-- "+" --> P015["(Rev 1.1 - benefit)<br/>Stamping >started / >ended only after planned / due keeps<br/>plain - [x] tasks clean while ordered 🛫+⏳ folds to D1..D2"]
  P013 con006@-. "-" .-> P012
  P013 con007@-. "-" .-> P017["(Rev 1.2 - cost)<br/>Copy-on-write legacy conversion, ConflictDiffModal, and tasksEnabled<br/>violate Principle #9 and rewrite foreign task lines"]
  P013 con008@-. "-" .-> P018["(Rev 1.2 - cost)<br/>Dependency-only lazy ^block-id degrades | wikilink and | drivers,<br/>while moving ^id on recurrence drifts links and zombie-locks"]

  P016 pro010@-- "+" --> P009
  P016 pro011@-- "+" --> P010
  P016 pro012@-- "+" --> P019["(Rev 1.2 - benefit)<br/>Zero tasksEnabled setting, zero ConflictDiffModal, and 3-state<br/>reactive [ ]/[/]/[x] foreign cycling coexist cleanly with obsidian-tasks"]
  P016 pro013@-- "+" --> P020["(Rev 1.2 - benefit)<br/>Eager Rhizome ^block-id + Tail-Pinned Enter + active-line reveal<br/>keep [[Note#^id]] and QMC seeds stable without Enter ID theft"]
  P016 pro014@-- "+" --> P021["(Rev 1.2 - benefit)<br/>Completed recurrence keeps ^oldId, spawned cycle gets ^newId,<br/>and routines stay orthogonal to in-memory-reverse Dependencies"]
  P016 con009@-. "-" .-> P022["(Rev 1.2 - cost)<br/>Requires prose-safe 7-key '(' trigger guard, Zone 5 Tail-Pinned Enter<br/>handler, and active-line Live Preview reveal"]

  P009 thus001@---> C001("(Rev 1.0)<br/>Closed 7-key order with planned>started and due>ended slot pairs")
  P019 thus005@---> C005("(Rev 1.2)<br/>tasksEnabled, TaskLineTier conversion, convert-legacy-tasks, and ConflictDiffModal are retired; foreign lines cycle [ ]/[/]/[x] in reactive | tasks only")
  P020 thus006@---> C006("(Rev 1.2)<br/>Rhizome tasks mint eager 6-char [a-z0-9] ^block-id on write with tentative-gated actuals; Zone 5 Enter pins tail to line 1 while new sibling starts unadorned")
  P021 thus007@---> C007("(Rev 1.2)<br/>>prepend/>append recurrence keeps ^oldId on [x] and mints ^newId on [ ]; (Blocks:...) is retired in favor of in-memory dependentsById")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I001 issue
  class P001,P002,P003,P013 rejected
  class P016 accepted
  class P004,P005,P006,P007,P008,P009,P010,P011,P012,P014,P015,P017,P018,P019,P020,P021,P022 argument
  class C001,C005,C006,C007 consequence
  class pro001,pro002,pro003,pro004,pro005,pro006,pro007,pro008,pro009,pro010,pro011,pro012,pro013,pro014 linkPro
  class con001,con002,con003,con004,con005,con006,con007,con008,con009 linkCon

  ip005@{ animate: true }
  pro010@{ animate: true }
  pro011@{ animate: true }
  pro012@{ animate: true }
  pro013@{ animate: true }
  pro014@{ animate: true }
  con009@{ animate: true }
  thus001@{ animate: true }
  thus005@{ animate: true }
  thus006@{ animate: true }
  thus007@{ animate: true }
```

_Retirement note (`Rev 1.2`):_ `C002` / `thus002` (_"Lazy 6-char `[a-z0-9]` `^block-id` with transient `(Blocks:...)` reverse-linker"_), `C003` / `thus003` (_"`tasksEnabled` defaults to `false`; Tier 3 lines convert copy-on-write only"_), and `C004` / `thus004` (_"Actuals require tentative target (Tier 4 stays unadorned); ordered `🛫 D1 + ⏳ D2` maps to `(Start:D1..D2)`"_) from `Rev 1.0`–`1.1`, along with `RhizomeSettings.tasksEnabled`, `TaskLineTier` (`Tier 1`–`Tier 4` conversion), `ConflictDiffModal`, `convert-legacy-tasks`, and transient `(Blocks:...)`, are retired at `Rev 1.2` and never reused.

### `I002` — `rhizome.calendar.*` (`B.2 ▷ B.1`) System Exports vs. Settings UI Sprawl or Local `B.3` Overrides

```mermaid
flowchart TD
  I002{{"(Rev 1.0)<br/>Issue: How should users configure workdays, hemisphere/seasons,<br/>non-working holidays, and custom annual/event dates?"}}

  I002 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Dedicated calendar, holiday, and birthday<br/>tables inside RhizomeSettingTab"])
  I002 ip002@==> P002(["REJECTED<br/>(Rev 1.0)<br/>3-tier B.3 local codeblock calendar overrides<br/>shadowing B.2 unprefixed calendar.* exports"])
  I002 ip003@==> P003(["ACCEPTED<br/>(Rev 1.0)<br/>Reserved rhizome.calendar.* exports (B.2) falling back<br/>per key to built-in ISO defaults (B.1), with no B.3"])

  P002 win001@-- "wins over" --> P001
  P003 win002@-- "wins over" --> P002

  P001 pro001@-- "+" --> P004["(Rev 1.0 - benefit)<br/>Discoverable GUI controls without<br/>writing a vault note"]
  P001 con001@-. "-" .-> P005["(Rev 1.0 - cost)<br/>Buries dates in .obsidian/plugins/rhizome/data.json<br/>violating Principle #3 (Vault is truth) and #9"]

  P002 pro002@-- "+" --> P006["(Rev 1.0 - benefit)<br/>Allows per-codeblock workday experiments<br/>via local {% assign calendar = ... %}"]
  P002 con002@-. "-" .-> P007["(Rev 1.0 - cost)<br/>Task lines and codeblocks disagree on workday math<br/>and unprefixed calendar.* collides with user exports"]

  P003 pro003@-- "+" --> P008["(Rev 1.0 - benefit)<br/>One vault-wide calendar truth shared across task UI,<br/>recurrence, and @import.rhizome.calendar.*"]
  P003 pro004@-- "+" --> P009["(Rev 1.0 - benefit)<br/>rhizome.* reservation enables Pass-1/CM6 typo lints<br/>while keeping user calendar.* exports collision-free"]
  P003 pro005@-- "+" --> P010["(Rev 1.0 - benefit)<br/>Separates workday-excluding holidays.* from open-ended<br/>birthdays/conferences/sprints anchor categories"]
  P003 con003@-. "-" .-> P011["(Rev 1.0 - cost)<br/>Documented sole implicit-import exception to the<br/>explicit {% import %} consumption rule"]

  P008 thus001@---> C001("(Rev 1.0)<br/>Invalid rhizome.calendar.* keys log a warning and fall back per key to B.1")
  P009 thus002@---> C002("(Rev 1.0)<br/>Calendar.md starter template reconfigures exports via PositionMarkers + prompts")
  P010 thus003@---> C003("(Rev 1.0)<br/>Past-year origin dates keep full year in @import and project (month, day) in tasks")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I002 issue
  class P001,P002 rejected
  class P003 accepted
  class P004,P005,P006,P007,P008,P009,P010,P011 argument
  class C001,C002,C003 consequence
  class pro001,pro002,pro003,pro004,pro005 linkPro
  class con001,con002,con003 linkCon

  ip003@{ animate: true }
  pro003@{ animate: true }
  pro004@{ animate: true }
  pro005@{ animate: true }
  con003@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
  thus003@{ animate: true }
```

### `I003` — Explicit `(Effort:...)`, Half-Open `.duration`, & Dedicated `| tasks` Filter

```mermaid
flowchart TD
  I003{{"(Rev 1.0)<br/>Issue: How should task work effort, calendar span, and<br/>interactive task lists integrate with Uncertainty and templates?"}}

  I003 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Default missing .effort to .duration and<br/>make | list checkboxes mutate source notes"])
  I003 ip002@==> P002(["REJECTED<br/>(Rev 1.0)<br/>Nullable explicit (Effort:...) + half-open .duration<br/>and dedicated mode-aware | tasks filter"])
  I003 ip003@==> P010(["ACCEPTED<br/>(Rev 1.1)<br/>Nullable explicit (Effort:...) + half-open .duration + mode-aware | tasks<br/>with one-time flat subgraph ID remapping and tree-mode guard"])

  P002 win001@-- "wins over" --> P001
  P010 win002@-- "wins over" --> P002

  P001 pro001@-- "+" --> P003["(Rev 1.0 - benefit)<br/>Every scheduled task yields a non-null number<br/>without typing (Effort:...) and needs zero new filter"]
  P001 con001@-. "-" .-> P004["(Rev 1.0 - cost)<br/>Conflates a 1-month calendar window with 30d of active<br/>work, corrupting | sum: .effort and | estimate"]
  P001 con002@-. "-" .-> P005["(Rev 1.0 - cost)<br/>Interactive | list violates Principle #16 on static<br/>lists and double-processes [data-rhizome-block] DOM"]

  P002 pro002@-- "+" --> P006["(Rev 1.0 - benefit)<br/>Omitted .effort is null (4VL VACUOUS) while ~low, likely, high~<br/>feeds | sum, | plot, and [[Note#^id|text]] | drivers"]
  P002 pro003@-- "+" --> P007["(Rev 1.0 - benefit)<br/>Half-open [effectiveStart.start, effectiveEnd.end) gives<br/>1d on same-day tasks and exact coarse-grain durations"]
  P002 pro004@-- "+" --> P008["(Rev 1.0 - benefit)<br/>| list stays static Markdown while | tasks binds origin<br/>reactively and strips ^block-id in one-time templates"]
  P002 con003@-. "-" .-> P009["(Rev 1.0 - cost)<br/>Adds one terminal filter (| tasks) and a 3-tier<br/>Vault.process() stale-line resolver"]
  P002 con004@-. "-" .-> P011["(Rev 1.1 - cost)<br/>Stripping ^block-id while keeping (Dependencies:^id) breaks cloned<br/>subgraphs, and one-time tree expansion duplicates diamond tasks"]

  P010 pro005@-- "+" --> P006
  P010 pro006@-- "+" --> P007
  P010 pro007@-- "+" --> P012["(Rev 1.1 - benefit)<br/>| list stays static while | tasks binds origin reactively and remaps<br/>flat subgraph ^block-ids (guarding tree diamonds) in one-time mode"]
  P010 con005@-. "-" .-> P009

  P006 thus001@---> C001("(Rev 1.0)<br/>NormalizedTask.effort is strictly null when (Effort:...) is absent")
  P012 thus003@---> C003("(Rev 1.1)<br/>Reading View post-processor skips [data-rhizome-block]; one-time | tasks remaps flat ^ids, preserves foreign lines minus ^id, and rejects tree expansion")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I003 issue
  class P001,P002 rejected
  class P010 accepted
  class P003,P004,P005,P006,P007,P008,P009,P011,P012 argument
  class C001,C003 consequence
  class pro001,pro002,pro003,pro004,pro005,pro006,pro007 linkPro
  class con001,con002,con003,con004,con005 linkCon

  ip003@{ animate: true }
  pro005@{ animate: true }
  pro006@{ animate: true }
  pro007@{ animate: true }
  con005@{ animate: true }
  thus001@{ animate: true }
  thus003@{ animate: true }
```

_Retirement note (`Rev 1.1`):_ `C002` / `thus002` (_"Reading View post-processor skips `[data-rhizome-block]`; `| tasks` owns block interactivity"_) from `Rev 1.0` is retired at `Rev 1.1` and never reused.

### `I004` — In-House `@js-temporal/polyfill` `PlainDate` Recurrence & `(monthCode, day)` Projection vs. `rrule-temporal`

```mermaid
flowchart TD
  I004{{"(Rev 1.0)<br/>Issue: How should Rhizome implement task recurrence and non-Gregorian<br/>holiday projection without bundle bloat, leap-month drift, or V8 runtime divergence?"}}

  I004 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Add rrule-temporal (RFC 5545 / RFC 7529)<br/>as a runtime dependency"])
  I004 ip002@==> P002(["REJECTED<br/>(Rev 1.0)<br/>Vendor sliced rrule-temporal source helpers<br/>into src/core/"])
  I004 ip003@==> P003(["ACCEPTED<br/>(Rev 1.0)<br/>In-house single-step PlainDate recurrence & (monthCode, day)<br/>projection pinned to @js-temporal/polyfill + 1-day-step oracle"])

  P002 win001@-- "wins over" --> P001
  P003 win002@-- "wins over" --> P002

  P001 pro001@-- "+" --> P004["(Rev 1.0 - benefit)<br/>Off-the-shelf RFC 5545 and RFC 7529<br/>RSCALE recurrence expansion"]
  P001 con001@-. "-" .-> P005["(Rev 1.0 - cost)<br/>Bundles a duplicate temporal-polyfill into main.js<br/>alongside @js-temporal/polyfill"]
  P001 con002@-. "-" .-> P006["(Rev 1.0 - cost)<br/>Models ZonedDateTime instants and ICS RRULE syntax—lacking coarse<br/>PlainDate grains, workdays/holidays.*, when done, islamic-umalqura, and Hindu feasts"]

  P002 pro002@-- "+" --> P007["(Rev 1.0 - benefit)<br/>Zero added package.json dependency<br/>(MIT compatible)"]
  P002 con003@-. "-" .-> P008["(Rev 1.0 - cost)<br/>RRuleTemporal.ts is a ~421 KB monolithic ZonedDateTime state machine<br/>fighting <= 350 LOC check:health caps and THIRD-PARTY-NOTICES.md maintenance"]

  P003 pro003@-- "+" --> P009["(Rev 1.0 - benefit)<br/>Zero new dependencies or vendored bulk; single-step PlainDate<br/>math shares §4.2's 4-primitive grammar and preserves coarse grains"]
  P003 pro004@-- "+" --> P010["(Rev 1.0 - benefit)<br/>Importing Temporal strictly from @js-temporal/polyfill (banning<br/>globalThis.Temporal) prevents V8 vs. polyfill chinese year-era divergence"]
  P003 pro005@-- "+" --> P011["(Rev 1.0 - benefit)<br/>Keying lunisolar holidays by (monthCode, day) + era-free chinese<br/>Intl prevents M05L/leap-month shifts and ICU 75+ Mo12 crashes"]
  P003 con004@-. "-" .-> P012["(Rev 1.0 - cost)<br/>Requires ~150 LOC of in-house @core recurrence/calendar math<br/>plus a dedicated property-based reference oracle"]

  P010 thus001@---> C001("(Rev 1.0)<br/>eslint.config.mts and check:health ban globalThis.Temporal in src/**; all Temporal calls import @js-temporal/polyfill")
  P011 thus002@---> C002("(Rev 1.0)<br/>§4.3.4 pins all 19 Hebrew, Islamic, and Chinese holidays by (calendarId, monthCode, day) with era-omitted chinese Intl")
  P012 thus003@---> C003("(Rev 1.0)<br/>tests/helpers/oracle/task-calendar-oracle.ts 1-day-step fast-check oracle verifies recurrence, workday cascades, leap months, and dual-Hijri years")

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

### `I005` — Flat `TaskBlockIndex` + Synchronous `| dependencies` (`"flat"` vs. `"tree"`) Over Eager Index Trees or Note-Level Arrows

```mermaid
flowchart TD
  I005{{"(Rev 1.0)<br/>Issue: How should Rhizome resolve and render transitive cross-note task<br/>dependencies while handling cycles and diamond effort rollups?"}}

  I005 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Eagerly materialize nested dependent-task trees<br/>underneath NormalizedTask in NormalizedDocumentCache"])
  I005 ip002@==> P002(["REJECTED<br/>(Rev 1.0)<br/>Extend {% query %} -> / <- graph arrows inside tasks { ... }<br/>or rely on user-land | tree: .dependsOn"])
  I005 ip003@==> P003(["REJECTED<br/>(Rev 1.0)<br/>Flat O(1) TaskBlockIndex + synchronous | dependencies<br/>('flat' DAG closure vs. 'tree' TreeNode[]) + | tasks TreeNode[]/dependencies:"])
  I005 ip004@==> P014(["ACCEPTED<br/>(Rev 1.1)<br/>Flat O(1) TaskBlockIndex (with recurrence) + synchronous | dependencies<br/>+ reactive | tasks TreeNode[] and count-only Blocks N invalidation"])

  P002 win001@-- "wins over" --> P001
  P003 win002@-- "wins over" --> P002
  P014 win003@-- "wins over" --> P003

  P001 pro001@-- "+" --> P004["(Rev 1.0 - benefit)<br/>Zero extra template filter needed<br/>to inspect nested dependencies"]
  P001 con001@-. "-" .-> P005["(Rev 1.0 - cost)<br/>Checking off one task invalidates coreDigest across<br/>all upstream/downstream notes, defeating TaskBlockIndex"]
  P001 con002@-. "-" .-> P006["(Rev 1.0 - cost)<br/>Clones diamond subgraphs in idle RAM and double-counts<br/>shared blockers in | sum: .effort and | drivers"]

  P002 pro002@-- "+" --> P007["(Rev 1.0 - benefit)<br/>Reuses computeReachablePaths and | tree<br/>cycle guards with zero new filter names"]
  P002 con003@-. "-" .-> P008["(Rev 1.0 - cost)<br/>{% query %} returns whole VaultQueryMatch notes, leaking<br/>unrelated sibling tasks and missing bare ^block-id edges"]
  P002 con004@-. "-" .-> P009["(Rev 1.0 - cost)<br/>User-land | tree: .dependsOn requires a second vault-wide query<br/>and inverts root-milestone -> prerequisite direction"]

  P003 pro003@-- "+" --> P010["(Rev 1.0 - benefit)<br/>Preserves single-file NormalizedDocumentCache isolation<br/>and frozen 21-field NormalizedTask with zero idle tree clones"]
  P003 pro004@-- "+" --> P011["(Rev 1.0 - benefit)<br/>'flat' visited-set closure counts diamond (Effort:...) once<br/>while 'tree' branchAncestors cuts cycles for | tasks, | list, | visualize"]
  P003 pro005@-- "+" --> P012["(Rev 1.0 - benefit)<br/>Recording resolved and missing looked-up TaskBlockIndex IDs across<br/>DocumentEvaluationContext and TemplateRuntimeContext refreshes reactive blocks and inline ◊ spans"]
  P003 con005@-. "-" .-> P013["(Rev 1.0 - cost)<br/>Adds one synchronous shaping filter (| dependencies)<br/>and nested TreeNode[] rendering in | tasks"]
  P003 con006@-. "-" .-> P015["(Rev 1.1 - cost)<br/>Omitting recurrence from TaskBlockIndex prevents O(1)<br/>routine exclusion in RhizomeTaskSuggest and task lints"]

  P014 pro006@-- "+" --> P016["(Rev 1.1 - benefit)<br/>Storing recurrence alongside status/dependsOn in TaskBlockIndex<br/>preserves single-file cache isolation and O(1) routine checks"]
  P014 pro007@-- "+" --> P011
  P014 pro008@-- "+" --> P017["(Rev 1.1 - benefit)<br/>Folding looked-up IDs plus count-only Blocks N into ActiveQueryRoster<br/>avoids reverse target-list fan-out with lazy on-hover popovers"]
  P014 con007@-. "-" .-> P013

  P016 thus004@---> C004("(Rev 1.1)<br/>TaskBlockIndex stores { path, taskIndex, status, text, recurrence, dependsOn } + reverse dependentsById without mutating NormalizedTask")
  P011 thus002@---> C002("(Rev 1.0)<br/>| dependencies defaults to deduplicated flat closure and supports mode: 'tree' + open: true with MAX_TREE_DEPTH = 64 / call-wide MAX_TREE_NODES = 10,000")
  P017 thus005@---> C005("(Rev 1.1)<br/>Contexts fold resolved + 'missing' looked-up IDs; reactive | tasks hashes Blocks N count only and reads popovers lazily on hover")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I005 issue
  class P001,P002,P003 rejected
  class P014 accepted
  class P004,P005,P006,P007,P008,P009,P010,P011,P012,P013,P015,P016,P017 argument
  class C002,C004,C005 consequence
  class pro001,pro002,pro003,pro004,pro005,pro006,pro007,pro008 linkPro
  class con001,con002,con003,con004,con005,con006,con007 linkCon

  ip004@{ animate: true }
  pro006@{ animate: true }
  pro007@{ animate: true }
  pro008@{ animate: true }
  con007@{ animate: true }
  thus004@{ animate: true }
  thus002@{ animate: true }
  thus005@{ animate: true }
```

_Retirement note (`Rev 1.1`):_ `C001` / `thus001` (_"`TaskBlockIndex` stores `{ path, taskIndex, status, text, dependsOn }` + reverse `dependentsById` without mutating `NormalizedTask`"_) and `C003` / `thus003` (_"Query and Template contexts fold resolved + `'missing'` looked-up `TaskBlockIndex` IDs into `ActiveQueryRoster` `extraHash`, `InlineHostResolver`, and `ExportValueCache`"_) from `Rev 1.0` are retired at `Rev 1.1` and never reused.

### `I006` — 20-Field `NormalizedTask` Boolean Symmetry (`completed` Retired) & Duplicate-ID Clash Resolution

```mermaid
flowchart TD
  I006{{"(Rev 1.0)<br/>Issue: Should NormalizedTask expose separate completed/cancelled date<br/>projections alongside done/ended, and how should duplicate task IDs resolve?"}}

  I006 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>21-field schema with completed/cancelled nullable dates<br/>and last-writer-wins duplicate task IDs"])
  I006 ip002@==> P002(["ACCEPTED<br/>(Rev 1.0)<br/>20-field schema retiring completed, making cancelled a pure boolean,<br/>and omitting conflicted duplicate IDs in TaskBlockIndex"])

  P002 win001@-- "wins over" --> P001

  P001 pro001@-- "+" --> P003["(Rev 1.0 - benefit)<br/>Single-token tasks.completed date shorthand<br/>when a completion date is stamped"]
  P001 con001@-. "-" .-> P004["(Rev 1.0 - cost)<br/>Unadorned - [x] Buy milk has done == true yet completed is null,<br/>creating an epistemic trap between boolean and date checks"]
  P001 con002@-. "-" .-> P005["(Rev 1.0 - cost)<br/>Last-writer-wins duplicate ^id resolution makes blocked and<br/>Oracle 3 digest() order-dependent across incremental edits"]

  P002 pro002@-- "+" --> P006["(Rev 1.0 - benefit)<br/>Symmetric boolean predicates (done, cancelled, blocked) while<br/>every temporal slot maps 1:1 to on-disk (Start/End/Change) pairs"]
  P002 pro003@-- "+" --> P007["(Rev 1.0 - benefit)<br/>Multi-claimer tracking omits conflicted IDs (blocked == false),<br/>heals on edit/delete, and hashes canonically in digest()"]
  P002 con003@-. "-" .-> P008["(Rev 1.0 - cost)<br/>Completion-window queries write explicit<br/>done and ended in @thisweek"]

  P006 thus001@---> C001("(Rev 1.0)<br/>TASKS_FIELDS exposes 20 fields with boolean cancelled; tasks.completed emits a Pass-1 migration hint")
  P007 thus002@---> C002("(Rev 1.0)<br/>TaskBlockIndex.get(id) returns undefined on duplicate-ID clashes, logs deduplicated 'index.tasks' warnings, and hashes claim sets canonically")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I006 issue
  class P001 rejected
  class P002 accepted
  class P003,P004,P005,P006,P007,P008 argument
  class C001,C002 consequence
  class pro001,pro002,pro003 linkPro
  class con001,con002,con003 linkCon

  ip002@{ animate: true }
  pro002@{ animate: true }
  pro003@{ animate: true }
  con003@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
```
