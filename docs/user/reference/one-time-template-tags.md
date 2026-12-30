# One-time template tags

One-time templates live inside `<Rhizome folder>/templates/` and create or update vault notes when you run [**Create new note from template**](commands-and-settings.md#create-new-note-from-template), [**Create new note from chosen template**](commands-and-settings.md#create-new-note-from-chosen-template), [**Create new note from unresolved link**](commands-and-settings.md#create-new-note-from-unresolved-link), or [**Insert from template**](commands-and-settings.md#insert-from-template). Look up any tag, filter, or command alphabetically in the [A–Z lookup index](lookup-index.md).

---

## Codeblocks by note location

Where a note lives in your vault determines how many [`rhizome`](codeblocks-and-inline-expressions.md#rhizome-codeblock) codeblocks it can hold, how surrounding text behaves, and what happens when you open the note directly:

| Note location                                       | Allowed `rhizome` blocks                                | Surrounding Markdown and YAML                                                                                 | Viewing the note directly                                                                                                                                                                                                                   | Eligibility and indexing                                                                                                                                          |
| :-------------------------------------------------- | :------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Normal vault note**                               | Any number                                              | Part of the note; indexed normally unless excluded                                                            | Renders live output in place (`this` is the note itself, or the `from "<path>"` note). One-time tags (`target`, `frontmatter`, `prompt`, `suggest`, `cursor`) do nothing.                                                                   | Indexed for [`{% query %}`](template-tags.md#query) and [`{% export %}`](exports-and-imports.md#export); never shown in template pickers.                         |
| **`<Rhizome folder>/templates/`**                   | `1` or more                                             | Ignored when the template runs (use freely to document the template)                                          | Renders a simulated new-note preview (`this`, `@target`, and `@frontmatter` update in memory unless `from "<path>"` is set). Run [**Collect template inputs**](commands-and-settings.md#collect-template-inputs) to test modals in memory.  | Excluded from queries; listed in template pickers and **Folder templates**.                                                                                       |
| **`<Rhizome folder>/partials/`** and **`layouts/`** | **1 closed block** (`0` or `2+` blocks report an error) | Ignored when loaded by [`{% render %}`](template-tags.md#render) or [`{% layout %}`](template-tags.md#layout) | Simulated standalone preview with [`{% mock %}`](template-tags.md#mock) preview inputs and **Collect template inputs** support. Fence options (`rhizome-sample`, `from "<path>"`, `active`, `closed`) apply **only** when viewing directly. | Presentation-only (`{% query %}` belongs in root notes or `templates/`); excluded from queries and template pickers; loaded via `{% render %}` or `{% layout %}`. |

---

## How template blocks behave when invoked

Inside `<Rhizome folder>/templates/`, a codeblock is a **target block** if it uses [`{% target %}`](#target) directly or loads a partial or layout that uses `{% target %}`. Both `rhizome` and `rhizome-sample` behave identically during one-time runs—`-sample` only opens the [sample workbench](glossary.md#sample-workbench) while viewing a note directly.

| Template structure                                                                  | **Create new note from template** _(or **…chosen template**)_                                                                                                                                                | **Insert from template** _(runs once per cursor or selection in one undo step)_                                                                                                                                               | **Create new note from unresolved link** _(click, `Cmd/Ctrl+Click`, menu, or command)_                                                                |
| :---------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Only blocks without `{% target %}`**                                              | All blocks join (with a blank line) into **one new note** in your default new-note folder (`Untitled.md`), sharing `@input`, [`{% heading %}`](template-tags.md#heading) depth, `frontmatter`, and `cursor`. | All blocks join and **replace each selection** in the active note (`this` is the active note unless `from` is set); `{% frontmatter %}` merges into the active note.                                                          | All blocks join into **one new note at the link's exact path** (`this` is the new note; `@active` is the note containing the link).                   |
| **Only `{% target %}` blocks** _(direct or via partial/layout)_                     | Each block creates or updates its own target note in order (`this` is that target note; appends to `@created`). Untaken `{% if %}` targets and existing `mode: "if_missing"` notes are skipped.              | **Not listed in picker** _(inserting requires at least one block without `{% target %}`)_.                                                                                                                                    | **1 block:** Creates the note at the **link's exact path** (`{% target %}` is ignored so the link resolves).<br/>**2+ blocks:** Not listed in picker. |
| **Mixed template** _(both `{% target %}` blocks and blocks without `{% target %}`)_ | `{% target %}` blocks create or update their notes; **blocks without `{% target %}` are ignored**.                                                                                                           | **Companion workflow:** Each `{% target %}` block creates or updates its note first (populating `@created`), then blocks without `{% target %}` replace the selection so you can link `{{ @created[0] \| wikilink }}` inline. | **Not listed in picker** _(unresolved links accept single-note templates only)_.                                                                      |

!!! tip "Live output vs. written Markdown"

    Filters that render rich interactive widgets in live views—such as [`| icon`](filters-links-and-text.md#icon), uncertain ranges and [`| cmp`](filters-render-and-charts.md#cmp), [`| plot`](filters-render-and-charts.md#plot), [`| drivers`](filters-render-and-charts.md#drivers), and [`| content`](filters-reshape-and-content.md#content)—write clean, portable Markdown or `` `◊ ...` `` inline expressions during one-time template runs.

### Codeblock capability badges in Live Preview and Source mode

<!-- ◊doc-screenshot: template-capability-pills -->

While authoring notes inside `<Rhizome folder>/templates/`, `partials/`, or `layouts/`, Rhizome displays a compact capability pill on each codeblock (at the end of the opening fence line while editing, and in the top-right corner of the collapsed block in Live Preview—including transitive `{% target %}` tags inside partials and layouts). Hover any icon in Obsidian for a plain-English explanation:

| Icon                            | Color             | When it appears and what it means                                                                                                                                                                                                                                                                                                           |
| :------------------------------ | :---------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `file-plus-2`                   | Green (`success`) | Runs in **Create new note from template** (shown on `{% target %}` blocks, and on all blocks when the template has no `{% target %}` blocks).                                                                                                                                                                                               |
| `clipboard-paste`               | Green (`success`) | Runs in **Insert from template** (shown whenever the template includes at least one block without `{% target %}`).                                                                                                                                                                                                                          |
| `link-2`                        | Green (`success`) | Eligible for **Create new note from unresolved link** (single-note templates only).                                                                                                                                                                                                                                                         |
| `scissors-square-dashed-bottom` | Green (`success`) | **Companion extract workflow:** shown alongside `clipboard-paste` in mixed templates that create or update `{% target %}` notes and leave text or a link behind at the cursor.                                                                                                                                                              |
| `file-stack`                    | Amber (`warning`) | **Combined block:** shown on the second and later blocks without `{% target %}` to remind you that they join onto the preceding block rather than creating a separate note.                                                                                                                                                                 |
| `command`                       | Green / Amber     | **Registered command:** shown in `templates/` when frontmatter sets [`RhizomeCommand`](commands-and-settings.md#rhizomecommand) (green on participating blocks naming the registered Command Palette command(s), or amber on all blocks when `RhizomeCommand` has an unrecognized value or `"insert"` has no block without `{% target %}`). |
| `blocks`                        | Red (`error`)     | **Too many codeblocks:** shown on every codeblock in a partial or layout file when more than one Rhizome codeblock is present.                                                                                                                                                                                                              |

---

## `{% target %}`

Sets the vault-relative output `.md` path and edit mode for a codeblock during [**Create new note from template**](commands-and-settings.md#create-new-note-from-template) or companion note creation in [**Insert from template**](commands-and-settings.md#insert-from-template).

```text
{% target <pathExpr> [, mode: <modeExpr>, marker: <markerExpr>] %}
```

- **Parameters and options:**
  - `<pathExpr>` _(required string expression):_ Vault-relative `.md` path (leading `/` is stripped, repeated `/` collapse, `.md` is appended if omitted, and existing parent folder capitalization on disk is reused).
  - `mode:` _(optional, default `"create"`):_
    - `"create"` — Creates a new note; if a file or folder already occupies `<path>`, appends ` 1`, ` 2`, … (`Kickoff 1.md`).
    - `"if_missing"` — Creates the note only when no file exists at `<path>`, skipping the block otherwise.
    - `"prepend"`, `"append"`, or `["prepend", "append"]` — Inserts rendered text into an existing note (at a matching [position marker](inline-properties.md#position-markers) when present, or at the top/bottom of the note body), creating the note first if missing. Empty-body `"prepend"`/`"append"` runs update [`{% frontmatter %}`](#frontmatter) without adding blank lines.
  - `marker:` _(optional string or string array, allowed only when `mode:` is `"prepend"` or `"append"`):_ Targets named `%% ◊prepend — <label> %%` or `%% ◊append — <label> %%` markers.
- **Surfaces and limits:**
  - Produces zero output in normal live vault notes; simulated in memory when viewing `<Rhizome folder>/templates/`.
  - Cannot be combined with fence `from "<path>"` or [`{% export %}`](exports-and-imports.md#export) in the same block.
  - Pre-flight safety rejects paths that traverse `..`, enter `.obsidian` or `<Rhizome folder>/logs/`, or cross an existing file acting as a parent folder—leaving your vault untouched if any check fails.
  - Appends each created or updated note to `@created` and binds `this` inside the block to the target note (`@active` retains the note that was focused when the command started).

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

**Resulting `Logs/2026-W51.md`:**

```markdown
# Week 51 Log

- 14:30 — Shipped docs pipeline
%% ◊append — entries %%
```

**See also:** [Position markers](inline-properties.md#position-markers), [`@template.folders.*`](variables-and-system-values.md#default-folder-fallback-order-templatefolders), [`@created`](variables-and-system-values.md#read-only-system-values).

---

## `{% frontmatter %}`

Stages one or more YAML frontmatter properties onto the target note (or onto the active note during [**Insert from template**](commands-and-settings.md#insert-from-template)) to be written atomically through Obsidian's frontmatter API.

```text
{% frontmatter <expr> [as <varPath>], ... %}
```

- **Parameters and behavior:**
  - Uses `<expr> [as <varPath>]` bindings (omitting `as` on `this.properties.owner` stages `owner`; dotted paths and dynamic bracket keys after a static root build nested YAML maps or update existing array slots).
  - Passing a whole note (`query.notes[0]` or `this`) copies its frontmatter-sourced YAML properties, `tags`, `aliases`, and `cssclasses` while skipping inline body properties and reserved [`RhizomeDoNotIndex`](commands-and-settings.md#rhizomedonotindex) and [`RhizomeCommand`](commands-and-settings.md#rhizomecommand) keys.
  - Staged properties become visible immediately on `this.properties` and `@frontmatter` for the rest of the render pass.
- **Surfaces and limits:** No-op in normal live vault notes; simulated in memory when previewing files in `templates/`, `partials/`, or `layouts/`. Cannot be combined with [`{% export %}`](exports-and-imports.md#export). Serialized YAML obeys the active render output budget.

````markdown
```rhizome
{%- frontmatter "active" as status, @today as started, ["project", "q4"] as tags -%}
Status staged: {{ this.properties.status }}
```
````

**Rendered output** (in template preview):

```markdown
Status staged: active
```

**See also:** [`{% target %}`](#target), [`@frontmatter`](variables-and-system-values.md#read-only-system-values).

---

## `{% cursor %}`

Marks one or more editor cursor or text-selection positions to apply after a one-time template creates, updates, or inserts into an open Markdown note.

```text
{% cursor %}
{% cursor <selectionTextExpr> %}
```

- **Parameters and behavior:**
  - Zero arguments (`{% cursor %}`) places a collapsed caret at that exact character offset.
  - Passing `<selectionTextExpr>` (`{% cursor "Add summary" %}`) writes the rendered text and selects it so typing replaces the placeholder immediately.
  - Multiple `{% cursor %}` tags create multi-cursor selections in document order, tracking offsets accurately through [`{% callout %}`](template-tags.md#callout) `>` prefixes and YAML frontmatter shifts.
- **Surfaces and limits:** In live codeblocks, `{% cursor %}` emits `<selectionTextExpr>` (or `""`) in place without moving your editor cursor. On new notes, focus and selection apply when the block opens in the active tab (`active` fence flag, or **Insert from template**). Cannot be combined with [`{% export %}`](exports-and-imports.md#export).

````markdown
```rhizome
{%- target ("Tasks/" | append: "Follow-up") -%}
- Follow up — {% cursor "Add due date" %}
```
````

**Rendered output** (with `"Add due date"` selected in the editor):

```markdown
- Follow up — Add due date
```

**See also:** [`{% callout %}`](template-tags.md#callout), [**Insert from template**](commands-and-settings.md#insert-from-template).

---

## `{% prompt %}`

Pauses one-time template execution (or [**Collect template inputs**](commands-and-settings.md#collect-template-inputs)) to open a structured **Template inputs** form modal and store user answers under `@input.<varPath>`.

<!-- ◊doc-screenshot: interactive-prompt-and-suggest-modals -->

```text
{% prompt [<type>:] <defaultExpr> as <varPath>, ... %}
```

- **Parameters and field types:**
  - `<type>:` _(optional per field, default `text:`):_ `text:` (single-line string), `multiline:` (multi-line text area), `number:` (finite number), `checkbox:` (`true` / `false`), `date:` (`YYYY-MM-DD`), or `datetime:` (`YYYY-MM-DDTHH:mm`).
  - `<defaultExpr> as <varPath>` _(required static `<varPath>` per field):_ Pre-fills the field with `<defaultExpr>`; dotted paths format into readable labels (`meeting.title` → `Meeting → Title`). If `@input.<varPath>` was already answered earlier in the same run, that field is skipped without re-prompting.
- **Surfaces and limits:**
  - Disallowed inside [`{% for %}`](template-tags.md#for) loops and inside [`{% export %}`](exports-and-imports.md#export) codeblocks.
  - Render-timeout clocks pause while the modal is open. Pressing `Escape` or **Cancel** aborts the entire template run with zero vault changes. In un-seeded live previews, `@input` defaults to `{}`.

````markdown
```rhizome active
{%- prompt "Kickoff Notes" as meeting.title, date: @today as meeting.date -%}
# {{ @input.meeting.title }} ({{ @input.meeting.date | date: "YYYY-MM-DD" }})
```
````

**Rendered output** (after submitting defaults on `2026-12-17`):

```markdown
# Kickoff Notes (2026-12-17)
```

**See also:** [`{% suggest %}`](#suggest), [**Collect template inputs**](commands-and-settings.md#collect-template-inputs), [`@input`](variables-and-system-values.md#read-only-system-values).

---

## `{% suggest %}`

Opens a fuzzy-searchable single-select or multi-select picker modal over `<candidatesExpr>` and stores the chosen item (or array of items) at `@input.<varPath>`.

```text
{% suggest <candidatesExpr> as <varPath> [, multiple: <boolExpr>] %}
```

- **Parameters and options:**
  - `<candidatesExpr> as <varPath>` _(required, static `<varPath>`):_ Array of notes, strings, numbers, dates, or integer ranges (`1..10`). Selecting a note binds the full note record (so `@input.project | wikilink` and `@input.project.properties.owner` work directly).
  - `multiple:` _(optional boolean, default `false`):_ When `true`, lets you toggle multiple items with `Enter` or `Tab` (keeping `Space` free for fuzzy search) and confirm with `Cmd+Enter` / `Ctrl+Enter` or **Submit**, storing an array at `@input.<varPath>`.
- **Surfaces and limits:**
  - Disallowed inside [`{% for %}`](template-tags.md#for) loops and [`{% export %}`](exports-and-imports.md#export) blocks.
  - Skips opening when `@input.<varPath>` is already populated in the same run. Empty candidate lists resolve to `null` (single) or `[]` (`multiple: true`); pressing `Escape` cancels the entire template run with zero disk writes.

````markdown
```rhizome active
{%- suggest ["research", "draft", "review"] as stages, multiple: true -%}
Selected: {{ @input.stages | join: ", " }}
```
````

**Rendered output** (after selecting `"draft"` and `"review"`):

```markdown
Selected: draft, review
```

**See also:** [`{% prompt %}`](#prompt), [**Collect template inputs**](commands-and-settings.md#collect-template-inputs), [**Reset template preview inputs**](commands-and-settings.md#reset-template-preview-inputs).
