# Commands and settings

Rhizome ships zero default hotkeys so your existing keyboard shortcuts stay untouched; bind any command in Obsidian's **Settings → Hotkeys**, or open the Command Palette (`Ctrl+P` / `Cmd+P`) and search for **Rhizome**. Look up any command, tag, filter, or container alphabetically in the [A–Z lookup index](lookup-index.md).

---

## **Create new note from template**

Creates or updates one or more vault notes from a template in `<Rhizome folder>/templates/`, using any configured [folder template](glossary.md#folder-template) for the destination folder before falling back to the template picker.

- **Availability:** Always active from the Command Palette or any bound hotkey.
- **Behavior and options:**
  - Resolves your destination folder from **Default new-note folder** and **Fallback new-note folder** (`@template.folders.default`).
  - If that destination folder (or its deepest mapped parent folder) has a mapping under **Settings → Rhizome → Folder templates**, runs that mapped template immediately; if no mapping applies (or if the mapped file was moved or deleted), opens a fuzzy template picker over `<Rhizome folder>/templates/`.
  - Runs under Rhizome's long-form render budget (`30,000 ms` / `128 MB` / `16 MiB` on desktop; `15,000 ms` / `64 MB` / `8 MiB` on mobile).
- **Limits and edge cases:** Templates without [`{% target %}`](one-time-template-tags.md#target) combine all blocks into `Untitled.md` (`Untitled 1.md`, …); templates with `{% target %}` run each target block in order while ignoring non-target blocks. Canceling [`{% prompt %}`](one-time-template-tags.md#prompt) or [`{% suggest %}`](one-time-template-tags.md#suggest) leaves your vault untouched.

````markdown
```rhizome active
{%- prompt "Sprint Kickoff" as title -%}
{%- target (@template.folders.default | append: "/" | append: @input.title) -%}
# {{ @input.title }}
```
````

**See also:** [**Create new note from chosen template**](#create-new-note-from-chosen-template), [`{% target %}`](one-time-template-tags.md#target), [`@template.folders.*`](variables-and-system-values.md#default-folder-fallback-order-templatefolders).

---

## **Create new note from chosen template**

Opens the fuzzy template picker over `<Rhizome folder>/templates/` unconditionally, bypassing any [folder template](glossary.md#folder-template) mapped to your destination folder.

- **Availability:** Always active.
- **Behavior and limits:** Identical execution, multi-block rules, tab-focus fence flags (`active` / `closed`), and long-form render budget as [**Create new note from template**](#create-new-note-from-template), except the picker always opens so you can choose a different template on the spot.

**See also:** [**Create new note from template**](#create-new-note-from-template), [Settings](#settings).

---

## **Create new note from unresolved link**

Creates a missing `.md` note at the exact target path of an unresolved internal `[[WikiLink]]` or `[Label](Path/To%20Note.md)` link so the link resolves in place.

- **Availability:** Active from the Command Palette when the editor cursor sits inside an unresolved internal Markdown note link; also triggered by clicking/tapping an unresolved link in Reading view or collapsed Live Preview, `Cmd+Click` / `Ctrl+Click` in Source mode or expanded Live Preview, or right-clicking an unresolved link in the editor context menu (which also adds **Create new note from unresolved link with chosen template** when a folder template matches).
- **Behavior and options:**
  - Path-qualified links (`[[Projects/Sub/Note]]`) create that exact `.md` path (preserving existing parent folder capitalization on disk); bare links (`[[Note]]`) place `<Note>.md` inside `@template.folders.default`.
  - Lists only **single-note templates** (`0` `{% target %}` blocks joined together, or exactly `1` `{% target %}` block whose `{% target %}` path is overridden by the link target).
  - When `<Rhizome folder>/templates/` has zero single-note templates and no folder template matches, clicking/tapping delegates directly to Obsidian's built-in new-note flow.
- **Limits and edge cases:** Ignores embeds (`![[...]]`), external URLs, same-note `#Heading` / `#^block-id` links, and non-Markdown extensions (`.canvas`, `.base`, `.pdf`, images). Never appends numeric `" 1"` suffixes—if an existing file blocks a parent folder, shows a notice with zero disk changes. Uses the `5,000 ms` interactive render budget.

**Template (`Rhizome/templates/Project.md`):**

````markdown
```rhizome active
{%- frontmatter "active" as status, @today as started -%}
# {{ this.file.basename }}

Created from {{ @active | wikilink }}.
```
````

**Created note after activating `[[Projects/Orion]]` in `Roadmap.md`:**

```markdown
---
status: active
started: 2026-12-17
---

# Orion

Created from [[Roadmap|Roadmap]].
```

**See also:** [`@active`](variables-and-system-values.md#read-only-system-values), [`{% frontmatter %}`](one-time-template-tags.md#frontmatter), [How template blocks behave when invoked](one-time-template-tags.md#how-template-blocks-behave-when-invoked).

---

## **Insert from template**

Evaluates an eligible template across every active cursor or selection in the current Markdown editor and applies all text replacements, companion target notes, and frontmatter updates in one undo step.

- **Availability:** Active whenever a Markdown (`.md`) editor is focused.
- **Behavior and options:**
  - Opens a picker showing templates in `<Rhizome folder>/templates/` that contain **at least one block without [`{% target %}`](one-time-template-tags.md#target)** (folder mappings are ignored).
  - Evaluates once per editor selection in top-to-bottom order, binding `@selection` to the current selection, `@selections` to all selections, and `this` to the active note (unless pinned by `from "<path>"`).
  - In mixed templates, `{% target %}` blocks create or update companion notes first and populate `@created` before non-target blocks replace the selection; non-target [`{% frontmatter %}`](one-time-template-tags.md#frontmatter) merges into the active note.
- **Limits and edge cases:** All editor replacements collapse into a single `Cmd+Z` / `Ctrl+Z` undo transaction; canceling any modal aborts the entire run cleanly. Uses the `5,000 ms` interactive render budget.

**See also:** [`{% cursor %}`](one-time-template-tags.md#cursor), [`@created` and `@selection`](variables-and-system-values.md#read-only-system-values).

---

## **Insert inline expression**

Inserts an [inline `◊` expression](codeblocks-and-inline-expressions.md#inline-expression) at the cursor—or wraps the current selection—inside any Markdown editor.

- **Availability:** Active whenever a Markdown editor is focused.
- **Behavior and limits:** On an empty cursor, inserts `` `◊ ` `` (consuming an adjacent auto-paired closing backtick) with the cursor placed after the space; on a non-empty selection `<sel>`, wraps it as `` `◊ <sel>` `` (automatically using `N + 1` backticks when `<sel>` already contains backticks).

**See also:** [Inline expression](codeblocks-and-inline-expressions.md#inline-expression), [`| icon`](filters-links-and-text.md#icon).

---

## **Insert uncertain range**

Opens a guided visual builder to insert a new calibrated `~...~` uncertain range or event probability—or edit an existing `~...~` literal under the cursor—with a live density curve preview.

- **Availability:** Active in a Markdown editor whenever the cursor sits in an expression, YAML/inline property value slot, or normal prose (inactive inside non-Rhizome code blocks, plain comments, or math).
- **Behavior and limits:** Prompts **Low** (`P5`) and **High** (`P95`) `90%` bounds first, with optional **Likely** peak, expandable **Hard limits** (`min|` / `|max`), or `~p%~` event mode. In plain prose outside a codeblock or inline property, wraps the inserted literal in `` `◊ ...` `` automatically (escaping `|` walls as `\|` on Markdown table rows). Verifies the underlying slice has not changed before replacing text.

**See also:** [Uncertain values and forecasting](uncertain-values-and-forecasting.md), [**Calibrate 90% range estimation**](#calibrate-90-range-estimation).

---

## **Calibrate 90% range estimation**

Opens an offline `10`-question calibration trainer so you can practice setting `90%` (`P5`–`P95`) confidence intervals without overconfidence or excessively wide bounds.

- **Availability:** Always active.
- **Behavior and options:**
  - Reads Markdown notes inside `<Rhizome folder>/calibration/` lazily when opened, using the first `| Question | Answer | Unit |` table in each note (`Unit` is optional; malformed rows are skipped with an inline notice).
  - When no valid calibration note exists yet, the **Question set** selector stays disabled on the `200` built-in default questions, and **Create DefaultQuestions.md** exports those `200` questions—along with authoring guidelines—to `<Rhizome folder>/calibration/DefaultQuestions.md` so you can edit, prune, or share sets.
  - When valid notes exist in `<Rhizome folder>/calibration/`, preselects your last-chosen valid set (or `DefaultQuestions.md` on first use) and offers **All calibration notes** once two or more sets exist.
- **Limits and edge cases:** Seen questions (matched across sets by question and unit text), your last-selected question set, and rolling `10`-question round accuracy are saved locally per device and vault (never modifying vault files unless you select **Create DefaultQuestions.md**), with zero network requests.

**See also:** [Estimating with calibrated ranges](../explanation/estimating-with-ranges.md), [**Insert uncertain range**](#insert-uncertain-range).

---

## **Wrap selection as inline property**

Wraps each selected single-line prose span in a [`~` paired inline property](inline-properties.md#paired-prose-properties) (`%%~::%%<selection>%%%%`) in one undo step.

- **Availability:** Active in a Markdown editor when at least one non-empty single-line selection sits outside YAML frontmatter, code blocks, inline code, and existing `%%` comments (or inserts `%%.%%` with the cursor after `.` on an empty cursor).
- **Behavior and limits:** Places the cursor right before `::` (`%%~|::%%`) so you can type the property key or classifier immediately; inserts a protective space before `%%%%` automatically when the selected text ends with `%` (`50% %%%%`).

**See also:** [Inline property editing and sidebar](inline-property-editing-and-sidebar.md#prose-authoring-commands), [**Cycle inline visibility mode**](#cycle-inline-visibility-mode).

---

## **Cycle inline visibility mode**

Cycles every Rhizome comment property or standalone [position marker](inline-properties.md#position-markers) touched by a cursor or selection through its visibility modes in one undo step.

- **Availability:** Active in a Markdown editor when a cursor or selection touches a Rhizome comment property (`~`, `.`, `!`) or standalone position marker (`plain`, `.`, `!`).
- **Behavior and limits:** Cycles inline properties through `~` → `.` → `!` → `~` (inserting protective spaces on trailing `%` values and escaping/unescaping `(`, `)`, and `|` across `.`/`!` ↔ `~`), and position markers through `plain` → `.` → `!` → `plain`. Multi-entry `~` headers using `|` alternates stay untouched and show an explanatory notice.

**See also:** [Single inline properties](inline-properties.md#single-inline-properties), [Paired prose properties](inline-properties.md#paired-prose-properties).

---

## **Toggle plain comment collapsing in Live Preview**

Flips **Collapse plain comments in Live Preview** on or off and refreshes all open Markdown editors immediately.

- **Availability:** Always active.
- **Behavior and limits:** Persists the updated toggle in **Settings → Rhizome**; when enabled, single-line plain `%% ... %%` comments fold to a `%%` badge and unsigiled `◊prepend` / `◊append` position markers fold to a `◊` badge in Live Preview (leaving multi-line block comments and comments with lint hints expanded).

**See also:** [Collapsing plain comments in Live Preview](inline-property-editing-and-sidebar.md#collapsing-plain-comments-in-live-preview).

---

## **Show inline properties**

Opens or focuses the read-only **Inline properties** pane in Obsidian's right sidebar for the active Markdown note.

- **Availability:** Always active.
- **Behavior and limits:** Lists live `Line`, `Key`, `Contexts`, and `Value` rows across `.`, `!`, `~`, bare `- key:: value`, and Dataview fields (omitting position markers), highlights the cursor's current line, and jumps the editor cursor directly into any property when selected.

**See also:** [Inline properties sidebar](inline-property-editing-and-sidebar.md#inline-properties-sidebar).

---

## **Collect template inputs**

Runs [`{% prompt %}`](one-time-template-tags.md#prompt) and [`{% suggest %}`](one-time-template-tags.md#suggest) modals in memory for the open authoring file so live previews display `@input` answers and simulated `@created` notes without creating or modifying vault files.

- **Availability:** Active when the focused note is an indexed `.md` file inside `<Rhizome folder>/templates/`, `partials/`, or `layouts/`.
- **Behavior and limits:** Stores collected `@input` values and simulated `@created` targets in memory for that file path until cleared by [**Reset template preview inputs**](#reset-template-preview-inputs) or plugin unload; writes zero files to disk.

**See also:** [**Reset template preview inputs**](#reset-template-preview-inputs), [`{% mock %}`](template-tags.md#mock).

---

## **Reset template preview inputs**

Clears stored in-memory preview answers for the active template, partial, or layout and refreshes its open preview panes.

- **Availability:** Active when the focused note resides in `<Rhizome folder>/templates/`, `partials/`, or `layouts/` and currently holds a stored [**Collect template inputs**](#collect-template-inputs) snapshot.
- **Behavior and limits:** Removes only the in-memory preview snapshot for that file path; never touches files on disk.

**See also:** [**Collect template inputs**](#collect-template-inputs).

---

## **Toggle template whitespace trimming**

Adds or removes symmetric `-` whitespace-trimming markers on the `{{ ... }}` output expression or `{% ... %}` tag under the cursor while preserving your relative cursor position.

- **Availability:** Active in a Markdown editor when the cursor sits inside or touches a `{{ ... }}` or `{% ... %}` tag inside a top-level `rhizome` or `rhizome-sample` codeblock (outside `{% raw %}`, script interiors, and query bodies).
- **Behavior and limits:** Cycles `{{ expr }}` ↔ `{{- expr -}}` and `{% tag %}` ↔ `{%- tag -%}` (normalizing one-sided `{{- expr }}` to symmetric `{{- expr -}}` first) in a single undo step.

**See also:** [Hints and tips — Extra blank lines](hints-and-tips.md#why-are-there-extra-blank-lines-in-my-rendered-output), [Template tags](template-tags.md).

---

## **Toggle sample workbench**

Flips the opening fence language of the current top-level codeblock between `rhizome` and `rhizome-sample` without moving your cursor or altering fence options.

- **Availability:** Active in a Markdown editor when the cursor sits anywhere inside a top-level `rhizome` or `rhizome-sample` fenced codeblock (including inside `templates/`, `partials/`, and `layouts/`).
- **Behavior and limits:** Preserves `from "<path>"`, `active` / `closed` flags, block body text, and exact cursor/selection offsets in one undo step.

**See also:** [`rhizome` codeblock](codeblocks-and-inline-expressions.md#rhizome-codeblock), [`rhizome-sample` codeblock](codeblocks-and-inline-expressions.md#rhizome-sample-codeblock).

---

## **Toggle block comment**

Comments or uncomments the current line or selected lines inside a `rhizome` or `rhizome-sample` codeblock using the comment syntax matching the cursor's zone.

- **Availability:** Active inside the body of a top-level `rhizome` or `rhizome-sample` codeblock (outside fence lines and `{% raw %}` spans).
- **Behavior and limits:** Inside a [`{% rhizome %}`](template-tags.md#rhizome) script block (outside nested `query ... endquery`), toggles `# ` line prefixes; inside outer template lines and [`{% query %}`](template-tags.md#query) bodies, wraps or unwraps each selected line in [`{% # ... %}`](template-tags.md#inline-comment) in a single undo step.

**See also:** [`{% # %}` inline comment](template-tags.md#inline-comment), [`{% rhizome %}`](template-tags.md#rhizome).

---

## **Format codeblock**

Formats expressions, pipelines, script blocks, and queries inside the current `rhizome` or `rhizome-sample` codeblock to a `70`-character width with `2`-space indentation, leaving all surrounding Markdown prose and [`{% raw %}`](template-tags.md#raw) content untouched.

- **Availability:** Active in a Markdown editor when the cursor sits inside a closed top-level `rhizome` or `rhizome-sample` codeblock that contains no syntax errors.
- **Behavior and limits:** Formats only `{{ ... }}` output expressions, `{% ... %}` tag headers, [`{% rhizome %}`](template-tags.md#rhizome) script blocks, and [`{% query %}`](template-tags.md#query) bodies in a single undo step—aligning multi-stage `|` filter pipelines and `and` / `or` clauses as leading lines, placing argument commas at the end of wrapped lines, normalizing smart double quotes, and collapsing multiple blank lines inside script and query bodies down to one. Outer Markdown text and blank lines between tags are never modified.

**Note: `Overview.md` (before formatting)**

````markdown
```rhizome
# Summary

{{ [10, 25, 40] | where: (@item >= 20) | reverse | join: ", " }}
```
````

**After running Format codeblock:**

````markdown
```rhizome
# Summary

{{ [10, 25, 40]
  | where: (@item >= 20)
  | reverse
  | join: ", "
}}
```
````

**Rendered output:**

```markdown
# Summary

40, 25
```

**See also:** [**Auto-format codeblocks**](#settings), [`rhizome` codeblock](codeblocks-and-inline-expressions.md#rhizome-codeblock).

---

## Settings

Configure Rhizome under **Settings → Rhizome**:

| Setting                                          | Default                          | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| :----------------------------------------------- | :------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Rhizome folder**                               | `Rhizome`                        | Vault-relative root folder holding `templates/`, `partials/`, `layouts/`, `calibration/`, and `logs/`. On first install, Rhizome opens **Settings → Rhizome** so you can confirm or change this path; confirming or switching it creates `<Rhizome folder>/templates/`, `partials/`, and `layouts/` automatically without moving files from any previous folder (`calibration/` and `logs/` are created on demand). Notes inside this folder are excluded from vault queries. |
| **Default new-note folder**                      | **Notebook Navigator selection** | Highest-priority location used when creating new notes from templates (**Notebook Navigator selection**, **Obsidian Files setting**, **Active note folder**, or **Fallback folder**, falling back down the list in order).                                                                                                                                                                                                                                                    |
| **Fallback new-note folder**                     | `Vault root (/)`                 | Vault-relative folder used when higher-priority folder sources do not resolve to a location (leave empty or enter `/` for the vault root; non-existent subfolders are created when a template saves a note).                                                                                                                                                                                                                                                                  |
| **Folder templates**                             | _(empty)_                        | Maps non-root vault folders (sorted naturally) to templates in `<Rhizome folder>/templates/`. Subfolders inherit their deepest mapped parent folder; if a mapped template is later moved or deleted, Rhizome shows a notice and opens the template picker.                                                                                                                                                                                                                    |
| **Excluded folders**                             | _(empty)_                        | Vault-relative folder prefixes excluded from indexing and queries.                                                                                                                                                                                                                                                                                                                                                                                                            |
| **Rebuild index**                                | _(button)_                       | Clears the cached metadata index and re-scans all notes in the vault.                                                                                                                                                                                                                                                                                                                                                                                                         |
| **Collapse plain comments in Live Preview**      | Off                              | Replaces single-line plain Markdown comments with a compact `%%` badge (and plain `◊prepend` / `◊append` position markers with a `◊` badge) and hover preview while editing in Live Preview.                                                                                                                                                                                                                                                                                  |
| **Auto-format codeblocks**                       | Off                              | Formats expressions, script blocks, and queries automatically when the cursor exits a modified delimiter or codeblock (one undo step reverts the formatting without re-triggering).                                                                                                                                                                                                                                                                                           |
| **Diagnostics → Write diagnostic logs to vault** | Off                              | Writes shape-redacted 6-column local troubleshooting logs to `<Rhizome folder>/logs/` and shows a floating **Diagnostic logging on** bar while active so you can add step markers (written verbatim), reveal logs, or select **Turn off logging** (select **Clear logs** once if upgrading with older `v0.4.0` logs).                                                                                                                                                         |
| **Diagnostics → Reveal log folder**              | _(button)_                       | Opens the logs folder in Notebook Navigator (when active) or Obsidian's file explorer.                                                                                                                                                                                                                                                                                                                                                                                        |
| **Diagnostics → Clear logs**                     | _(button)_                       | Deletes all diagnostic log files in the logs folder and removes the folder if empty.                                                                                                                                                                                                                                                                                                                                                                                          |

---

## `RhizomeCommand`

Registers dedicated Command Palette commands for a template inside `<Rhizome folder>/templates/` so you can run that template directly—or bind a shortcut to it in Obsidian's **Settings → Hotkeys**—without opening the template picker. `RhizomeCommand` is matched case-insensitively (also accepting `rhizome-command`), omitted from `.properties` views, and skipped when [`{% frontmatter %}`](one-time-template-tags.md#frontmatter) clones a source note.

- **Values:** `"create"`, `"insert"`, or `["create", "insert"]` (matched case-insensitively).
- **Registered commands:**
  - `"create"` registers **Create new note from template: `<template path>`**, running [**Create new note from template**](#create-new-note-from-template) directly on that template (skipping **Folder templates** and the template picker).
  - `"insert"` registers **Insert from template: `<template path>`**, active whenever a Markdown editor is focused and running [**Insert from template**](#insert-from-template) directly on that template.
- **Hotkeys and renames:** Rhizome never assigns default hotkeys. Each template's command keeps a stable internal ID when you rename the file, move it into a subfolder under `templates/`, or copy your templates into a new **Rhizome folder** before restarting Obsidian, so shortcuts assigned in **Settings → Hotkeys** stay intact (switching to a **Rhizome folder** that omits those templates warns you before clearing their saved shortcut IDs on the next restart or **Rebuild index**).
- **Editor checks:** Unrecognized mode values (with 1-click quick fixes on single-letter typos), `"insert"` on a template whose codeblocks all use [`{% target %}`](one-time-template-tags.md#target), or `RhizomeCommand` placed outside `<Rhizome folder>/templates/` show a non-blocking editor warning.

**Template: `Rhizome/templates/Quick/Daily.md`**

````markdown
---
RhizomeCommand:
  - create
  - insert
---
```rhizome active
{%- target ("Journal/" | append: (@today | date: "YYYY-MM-DD")) -%}
# {{ @today | date: "YYYY-MM-DD" }}
```

```rhizome
- Logged at {{ @now | date: "HH:mm" }}
```
````

**Registered Command Palette entries:**

- **Create new note from template: Quick/Daily**
- **Insert from template: Quick/Daily**

---

## `RhizomeDoNotIndex`

Excludes an individual Markdown note from Rhizome's index and template pickers without moving it into **Excluded folders**. `RhizomeDoNotIndex` is matched case-insensitively (also accepting `rhizome-do-not-index`), omitted from `.properties` views, and skipped when [`{% frontmatter %}`](one-time-template-tags.md#frontmatter) clones a source note.

- **Values:** `true` (YAML checkbox `true` or `"true"`, matched case-insensitively).
- **Behavior:** Excludes the note from vault queries, backlinks, unlinked mentions, [`{% export %}`](exports-and-imports.md#export) indexing, [`| content`](filters-reshape-and-content.md#content) reads, [`{% target %}`](one-time-template-tags.md#target) edits, inline property Live Preview badges and sidebar rows, and—when placed on a file inside `templates/`, `partials/`, or `layouts/`—hides that file from template pickers, `RhizomeCommand` registration, partial/layout loading, and single-codeblock lint checks.
