# One-time template tags

One-time templates live inside `<Rhizome folder>/templates/` and create or update vault notes when you run **Create new note from template**, **Create new note from chosen template**, **Create new note from unresolved link**, or **Insert from template**.

---

## Codeblocks by note location

Where a note lives in your vault determines how many `rhizome` codeblocks it can hold, how surrounding text behaves, and what happens when you open the note directly:

| Note location                                       | Allowed `rhizome` blocks                                | Surrounding Markdown and YAML                                        | Viewing the note directly                                                                                                                                                                                                                      | Eligibility and indexing                                                                                                                                          |
| :-------------------------------------------------- | :------------------------------------------------------ | :------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Normal vault note**                               | Any number                                              | Part of the note; indexed normally unless excluded                   | Renders live output in place (`this` is the note itself, or the `from "<path>"` note). One-time tags (`{% target %}`, `{% frontmatter %}`, `{% prompt %}`, `{% cursor %}`) do nothing.                                                         | Indexed for `{% query %}` and `{% export %}`; never shown in template pickers.                                                                                    |
| **`<Rhizome folder>/templates/`**                   | 1 or more                                               | Ignored when the template runs (use freely to document the template) | Renders a simulated new-note preview (`this`, `@target`, and `@frontmatter` update in memory unless `from "<path>"` is set). Run **Collect template inputs** to test `{% prompt %}` and `{% suggest %}` without creating files.                | Excluded from queries; listed in template pickers and **Folder templates**.                                                                                       |
| **`<Rhizome folder>/partials/`** and **`layouts/`** | **1 closed block** (`0` or `2+` blocks report an error) | Ignored when loaded by `{% render %}` or `{% layout %}`              | Simulated standalone preview with `{% mock %}` preview inputs and **Collect template inputs** support. Fence options (`rhizome-sample`, `from "<path>"`, `active`, `closed`) apply **only** when viewing the file directly—callers strip them. | Presentation-only (`{% query %}` belongs in root notes or `templates/`); excluded from queries and template pickers; loaded via `{% render %}` or `{% layout %}`. |

---

## How template blocks behave when invoked

Inside `<Rhizome folder>/templates/`, a codeblock is a **target block** if it uses `{% target %}` directly or loads a partial or layout that uses `{% target %}`. Note that `rhizome` and `rhizome-sample` behave identically during one-time runs—`-sample` only opens the [sample workbench](glossary.md#sample-workbench) while viewing a note directly.

| Template structure                                                                  | **Create new note from template** _(or **…chosen template**)_                                                                                                                                   | **Insert from template** _(runs once per cursor or selection in one undo step)_                                                                                                                                               | **Create new note from unresolved link** _(click, `Cmd/Ctrl+Click`, menu, or command)_                                                                |
| :---------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Only blocks without `{% target %}`**                                              | All blocks join (with a blank line) into **one new note** in your default new-note folder (`Untitled.md`), sharing `@input`, `{% heading %}` depth, `{% frontmatter %}`, and `{% cursor %}`.    | All blocks join and **replace each selection** in the active note (`this` is the active note unless `from` is set); `{% frontmatter %}` merges into the active note.                                                          | All blocks join into **one new note at the link's exact path** (`this` is the new note; `@active` is the note containing the link).                   |
| **Only `{% target %}` blocks** _(direct or via partial/layout)_                     | Each block creates or updates its own target note in order (`this` is that target note; appends to `@created`). Untaken `{% if %}` targets and existing `mode: "if_missing"` notes are skipped. | **Not listed in picker** _(inserting requires at least one block without `{% target %}`)_.                                                                                                                                    | **1 block:** Creates the note at the **link's exact path** (`{% target %}` is ignored so the link resolves).<br/>**2+ blocks:** Not listed in picker. |
| **Mixed template** _(both `{% target %}` blocks and blocks without `{% target %}`)_ | `{% target %}` blocks create or update their notes; **blocks without `{% target %}` are ignored**.                                                                                              | **Companion workflow:** Each `{% target %}` block creates or updates its note first (populating `@created`), then blocks without `{% target %}` replace the selection so you can link `{{ @created[0] \| wikilink }}` inline. | **Not listed in picker** _(unresolved links accept single-note templates only)_.                                                                      |

!!! tip "Live output vs. written Markdown"

    Filters that render rich interactive widgets in live views—such as `| icon`, uncertain ranges and `| cmp`, `| plot`, `| drivers`, and `| content`—write clean, portable Markdown or `` `◊ ...` `` inline expressions during one-time template runs. For example, `| content` strips nested `rhizome` blocks in live views to prevent cycles, while one-time runs preserve them with `from "<source-path>"`.

### Codeblock capability badges in Live Preview and Source mode

<!-- ◊doc-screenshot: template-capability-pills -->

While authoring notes inside `<Rhizome folder>/templates/`, `partials/`, or `layouts/`, Rhizome displays a compact capability pill on each codeblock (at the end of the opening fence line while editing, and in the top-right corner of the collapsed block in Live Preview—including transitive `{% target %}` tags inside partials and layouts). Hover any icon in Obsidian for a plain-English explanation:

| Icon                            | Color             | When it appears and what it means                                                                                                                                              |
| :------------------------------ | :---------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `file-plus-2`                   | Green (`success`) | Runs in **Create new note from template** (shown on `{% target %}` blocks, and on all blocks when the template has no `{% target %}` blocks).                                  |
| `clipboard-paste`               | Green (`success`) | Runs in **Insert from template** (shown whenever the template includes at least one block without `{% target %}`).                                                             |
| `link-2`                        | Green (`success`) | Eligible for **Create new note from unresolved link** (single-note templates only).                                                                                            |
| `scissors-square-dashed-bottom` | Green (`success`) | **Companion extract workflow:** shown alongside `clipboard-paste` in mixed templates that create or update `{% target %}` notes and leave text or a link behind at the cursor. |
| `file-stack`                    | Amber (`warning`) | **Combined block:** shown on the second and later blocks without `{% target %}` to remind you that they join onto the preceding block rather than creating a separate note.    |
| `blocks`                        | Red (`error`)     | **Too many codeblocks:** shown on every codeblock in a partial or layout file when more than one Rhizome codeblock is present.                                                 |

---

## Summary of one-time tags

These five tags control output paths, YAML frontmatter, editor cursor placement, and interactive input modals during a one-time template run:

| Tag                                                            | Purpose                                                                                                                                                                                   |
| :------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{% target <path> [, mode: <expr>, marker: <expr>] %}`         | Sets the output `.md` path when running a one-time template, with optional `mode:` (`"create"`, `"if_missing"`, `"prepend"`, `"append"`, or `["prepend", "append"]`) and `marker:` label. |
| `{% frontmatter <expr> [as <key>], ... %}`                     | Stages YAML frontmatter keys to be written atomically when a one-time template runs.                                                                                                      |
| `{% cursor [<expr>] %}`                                        | Places a cursor (or selects the rendered `<expr>` text) in the editor when a one-time template runs; live codeblocks render `<expr>` in place without moving your cursor.                 |
| `{% prompt [<type>:] <default> as <VarPath>, ... %}`           | Opens a form modal collecting scalar values (`text`, `multiline`, `number`, `checkbox`, `date`, `datetime`) into `@input.<VarPath>`.                                                      |
| `{% suggest <candidates> as <VarPath> [, multiple: <bool>] %}` | Opens a fuzzy single-select or multi-select picker modal over `<candidates>` and stores the chosen item(s) in `@input.<VarPath>`.                                                         |

---

## Target paths and edit modes

**Purpose:** Choose where **Create new note from template** (or companion blocks in **Insert from template**) saves or updates each note. See [Variables and system values](variables-and-system-values.md#default-folder-fallback-order-templatefolders) for `@template.folders.*`.

**Syntax:**

```text
{% target <path> [, mode: <expr>, marker: <expr>] %}
```

### Options and parameters

- **`<path>`:** Vault-relative note path string (leading `/` is stripped, repeated `/` separators collapse, and `.md` is added if omitted).
- **`mode:`** _(optional, default `"create"`):_
  - `"create"` — Creates a new note; if a note or folder already occupies that exact path, Rhizome appends ` 1`, ` 2`, and so on (`Kickoff 1.md`).
  - `"if_missing"` — Creates the note only when no note exists at `<path>`, skipping the block otherwise.
  - `"prepend"`, `"append"`, or `["prepend", "append"]` — Inserts rendered content into an existing note (at a matching [position marker](glossary.md#position-marker) when present, or at the top or bottom of the note body), creating the note first if it does not exist yet.
- **`marker:`** _(optional string or array of strings):_ Targets named `%% ◊prepend — <label> %%` or `%% ◊append — <label> %%` position markers when `mode:` is `"prepend"` or `"append"`.

### Multi-block and vault-safety rules

- **Create new note from template:**
  - **With `{% target %}` blocks:** Each codeblock containing `{% target %}` creates or updates its own target note in document order, while codeblocks without `{% target %}` are ignored. If multiple blocks use `active`, the last `active` note receives focus.
  - **Without `{% target %}`:** All `rhizome` and `rhizome-sample` codeblocks combine into one new note (`untitled.md`, `untitled 1.md`, …) separated by blank lines, sharing `@input`, `{% heading %}` depth, staged `{% frontmatter %}`, and `{% cursor %}` selections.
- **Insert from template:** Templates appear in the **Insert from template** picker only when they contain at least one codeblock without `{% target %}`. For each editor selection in top-to-bottom order, Rhizome resets `@input` and `@created`, stages any `{% target %}` companion notes, merges any non-target `{% frontmatter %}` onto the active note, and applies all replacements in one undo step (`Cmd+Z` / `Ctrl+Z`).
- **Frontmatter-only `"prepend"` and `"append"` updates:** When an update block outputs empty body text (updating only YAML via `{% frontmatter %}`), Rhizome updates the YAML frontmatter without adding blank lines to the note body.
- **Automatic table-pipe escaping on inline `◊` spans:** When a one-time template outputs a single-line `` `◊ ...` `` inline expression inside a Markdown table row, Rhizome escapes unescaped `|` filter pipes as `\|` automatically so the table column stays intact (leaving already escaped `\|`, non-`◊` code spans, fenced code blocks, and `{% raw %}` blocks unchanged).
- **Pre-flight conflict check:** Before writing any files, Rhizome verifies that no parent folder segment is occupied by an existing file and that paths never escape into `<Rhizome folder>/logs/`, `.obsidian`, or `..`. Existing parent folder capitalization on disk is preserved automatically.

### Append-to-marker example

**Existing note: `Logs/2026-W51.md`**

```markdown
# Week 51 Log

%% ◊append — entries %%
```

**Template: `Rhizome/templates/Quick Log.md`**

````markdown
```rhizome active
{%- prompt "Shipped docs pipeline" as entry -%}
{%- target "Logs/2026-W51", mode: "append", marker: "entries" -%}
- {{ @now | date: "HH:mm" }} — {{ @input.entry }}
```
````

**Resulting `Logs/2026-W51.md` after running Create new note from template:**

```markdown
# Week 51 Log

- 14:30 — Shipped docs pipeline
%% ◊append — entries %%
```

---

## Staging YAML frontmatter (`{% frontmatter %}`)

Stage one or more YAML keys onto the target note (or onto the active note during **Insert from template**):

```text
{% frontmatter "active" as status, @today as started, ["project", "q4"] as tags %}
```

When omitted, `as <key>` defaults to the final property segment (for example, `{% frontmatter this.properties.owner %}` stages `owner`). Staged keys are visible immediately on `this.properties` and `@frontmatter` for the rest of the render pass and are written atomically through Obsidian's frontmatter API.

---

## Cursor placement and companion notes (`{% cursor %}`, `@created`)

`{% cursor %}` positions editor selections after a template finishes writing, while `@active` and `@created` connect companion blocks in multi-block templates:

- **`{% cursor %}` and `{% cursor <expr> %}`:** Places a collapsed cursor—or outputs `<expr>` and selects it so you can type over it immediately. Multiple `{% cursor %}` tags create multiple editor selections in document order.
- **`@active` vs. `this`:** Inside `{% target %}` blocks, `this` refers to the destination note being created or updated, while `@active` holds the note that was focused when you ran the command.
- **`@created`:** Each non-skipped `{% target %}` block appends its staged note to `@created`, allowing a companion block in **Insert from template** to link the newly created note in place:

````markdown
```rhizome closed
{%- target ("Tasks/" | append: @selection) -%}
# {{ @selection }}

Source: {{ @active | wikilink }}
Clipped context: {{ @clipboard }}
```

```rhizome
- {{ @created[0] | wikilink }} — {% cursor "Add due date" %}
```
````

---

## Interactive inputs (`{% prompt %}`, `{% suggest %}`, `@input`)

<!-- ◊doc-screenshot: interactive-prompt-and-suggest-modals -->

`{% prompt %}` and `{% suggest %}` pause template evaluation to collect structured form inputs or fuzzy selections into `@input.*` before writing any files:

**Syntax:**

```text
{% prompt "Untitled" as title, multiline: "" as summary, date: @today as due %}
{% suggest query.projects as project %}
{% suggest ["research", "draft", "review"] as labels, multiple: true %}
```

- **`{% prompt [<type>:] <default> as <VarPath>, ... %}`:** Opens one **Template inputs** modal for all unskipped fields in that tag (`text:` default, `multiline:`, `number:`, `checkbox:`, `date:`, `datetime:`). Dotted paths format into readable labels (`meeting.title` → `Meeting → Title`).
- **`{% suggest <candidates> as <VarPath> [, multiple: <bool>] %}`:** Opens a fuzzy picker over `<candidates>`. Note candidates bind the full note record to `@input.<VarPath>`. With `multiple: true`, toggle checkmarks with `Enter` or `Tab` (keeping `Space` free for filtering) and confirm with `Cmd+Enter` / `Ctrl+Enter` or **Submit**.
- **Shared `@input`, cancellation, and loop guard:** Answers persist in `@input.<VarPath>` across blocks, partials, and layouts for the entire run. Pressing `Escape` or **Cancel** aborts with zero vault edits. `{% prompt %}` and `{% suggest %}` cannot appear inside `{% for %}` loops.
- **Testing inputs without creating files:** While viewing a note inside `<Rhizome folder>/templates/`, `partials/`, or `layouts/`, run **Collect template inputs** from the Command Palette to test `@input` branches in memory, and **Reset template preview inputs** to clear them.

### Interactive meeting-note example

````markdown
```rhizome active
{%- query projects -%}
  #project
{%- endquery -%}
{%- prompt "Kickoff Notes" as meeting.title, date: @today as meeting.date -%}
{%- suggest query.projects as meeting.project -%}
{%- target ("Meetings/" | append: @input.meeting.title) -%}
{%- frontmatter @input.meeting.date as date, (@input.meeting.project | wikilink) as project -%}
# {{ @input.meeting.title }}

Project: {{ @input.meeting.project | wikilink }}
```
````
