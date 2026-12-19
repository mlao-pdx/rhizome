# One-time template tags

One-time templates live inside `<Rhizome folder>/templates/` and create or update vault notes when you run **Create new note from template**, **Create new note from chosen template**, **Create new note from unresolved link**, or **Insert from template**.

---

## Summary of one-time tags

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

```liquid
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

```liquid
{% frontmatter "active" as status, @today as started, ["project", "q4"] as tags %}
```

When omitted, `as <key>` defaults to the final property segment (for example, `{% frontmatter this.properties.owner %}` stages `owner`). Staged keys are visible immediately on `this.properties` and `@frontmatter` for the rest of the render pass and are written atomically through Obsidian's frontmatter API.

---

## Cursor placement and companion notes (`{% cursor %}`, `@created`)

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

**Syntax:**

```liquid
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
