# Codeblocks and inline expressions

Rhizome runs inside two standard Markdown containers so your notes stay plain text even if the plugin is disabled: multi-line `rhizome` and `rhizome-sample` fenced codeblocks for queries, multi-step pipelines, exports, and note templates, and compact `` `◊ ...` `` inline code spans for live values inside prose. Look up any container, tag, filter, or command alphabetically in the [A–Z lookup index](lookup-index.md), or read [How codeblocks power live views and templates](../explanation/live-views-vs-one-time-templates.md) for the design model.

---

## `rhizome` codeblock

A fenced `rhizome` codeblock evaluates queries, tags, expressions, and filter pipelines—rendering a read-only live view inside normal vault notes, or generating and updating notes when stored inside `<Rhizome folder>/templates/`, `partials/`, or `layouts/`.

````text
```rhizome [from "<vault-relative-path>"] [active | closed]
<body>
```
````

### Folder roles and render budgets

Where the file lives in your vault determines how a `rhizome` codeblock runs when you open the note directly versus when you invoke a template command:

| Note location                                       | Allowed blocks         | Viewing the note directly                                                                                                                                                                 | Invocation role                                                                                          |
| :-------------------------------------------------- | :--------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------- |
| **Normal vault note**                               | Any number             | Read-only live view (`this` is the note itself, or the `from` note). One-time tags (`target`, `frontmatter`, `prompt`, `cursor`) do nothing.                                              | Indexed for [`{% query %}`](template-tags.md#query) and [`{% export %}`](exports-and-imports.md#export). |
| **`<Rhizome folder>/templates/`**                   | `1` or more            | Simulated in-memory preview (`this`, `@target`, and `@frontmatter` update in memory). Run [**Collect template inputs**](commands-and-settings.md#collect-template-inputs) to test modals. | Listed in template pickers and **Folder templates**; surrounding prose is ignored during runs.           |
| **`<Rhizome folder>/partials/`** and **`layouts/`** | **Exactly `1`** closed | Standalone preview backed by [`{% mock %}`](template-tags.md#mock) inputs; `0` or `2+` blocks report an error.                                                                            | Loaded via [`{% render %}`](template-tags.md#render) or [`{% layout %}`](template-tags.md#layout).       |

- **Fence options:**
  - `from "<vault-relative-path>"` _(optional):_ Pins `this` across the block to another vault note (`.md` is added if omitted). Cannot be combined with [`{% target %}`](one-time-template-tags.md#target) in the same block. If the target note does not exist yet, `this.file` evaluates to `null`. When loaded via `{% render %}` or `{% layout %}`, fence options on the partial or layout file are ignored.
  - `active` or `closed` _(optional, mutually exclusive):_ Controls tab focus when a one-time template creates a note (`active` focuses the new note and places [`{% cursor %}`](one-time-template-tags.md#cursor) selections; `closed` saves the file on disk without opening a tab; omitting both opens a background tab).
- **Surfaces and limits:**
  - Must sit at the top level of the Markdown document (`0..3` leading spaces; code fences nested inside blockquotes or list items are treated as literal Markdown examples and never executed).
  - Interactive renders (live codeblocks, inline `◊` spans, [**Insert from template**](commands-and-settings.md#insert-from-template), [**Create new note from unresolved link**](commands-and-settings.md#create-new-note-from-unresolved-link), and **Collect template inputs**) enforce a `5,000 ms` time limit, `32 MB` memory budget, and `3.25 MiB` (`3,407,872` characters) output cap.
  - Long-form [**Create new note from template**](commands-and-settings.md#create-new-note-from-template) runs raise limits to `30,000 ms` / `128 MB` / `16 MiB` on desktop and `15,000 ms` / `64 MB` / `8 MiB` on mobile (pausing the timer while [`{% prompt %}`](one-time-template-tags.md#prompt) or [`{% suggest %}`](one-time-template-tags.md#suggest) modals wait for input).
  - Healthy live blocks show a hover **Copy Markdown** button in Reading view and collapsed Live Preview; blocks inside `templates/`, `partials/`, and `layouts/` display [capability badges](one-time-template-tags.md#codeblock-capability-badges-in-live-preview-and-source-mode).

### Self-contained example

**Note: `Projects/Atlas.md`** (`tags: [project]`, `status: active`, `due: 2026-12-20`) and **Note: `Projects/Borealis.md`** (`tags: [project]`, `status: active`, `due: 2027-01-15`):

````markdown
```rhizome
{%- query projects -%}
  #project and .status == "active"
{%- endquery -%}
{{ query.projects | sort: .due asc | list: (@item | wikilink) }}
```
````

**Rendered output:**

```markdown
- [[Projects/Atlas|Atlas]]
- [[Projects/Borealis|Borealis]]
```

**See also:** [`rhizome-sample` codeblock](#rhizome-sample-codeblock), [**Toggle sample workbench**](commands-and-settings.md#toggle-sample-workbench), [One-time template tags](one-time-template-tags.md#how-template-blocks-behave-when-invoked).

---

## `rhizome-sample` codeblock

A fenced `rhizome-sample` codeblock runs the exact same query and template engine as [`rhizome`](#rhizome-codeblock) while opening Rhizome's interactive [sample workbench](glossary.md#sample-workbench) directly inside your note so you can inspect matched notes, missing/invalid exclusions, and plain-language walkthroughs before publishing a live view or running a template.

````text
```rhizome-sample [from "<vault-relative-path>"] [active | closed]
<body>
```
````

- **Parameters and behavior:**
  - Accepts the identical `from "<vault-relative-path>"`, `active`, and `closed` fence options as `rhizome`.
  - Displays a bounded **Sample preview** above expandable **Template Walkthrough**, per-query **Query `<name>`** walkthroughs, **Things to Check** warnings (such as empty or blank previews, cold-start [`| estimate`](filters-group-and-summarize.md#estimate) fallbacks, borderline `40%–60%` uncertain query matches, unresolved `@import.*` paths, or inactive `file.nnOrder`), and nested **Concepts Reference** cards.
  - Evaluates [`{% export %}`](exports-and-imports.md#export) locally for walkthrough inspection **without** publishing the export to the vault-wide index until you switch the fence to `rhizome` (for example with [**Toggle sample workbench**](commands-and-settings.md#toggle-sample-workbench)).
  - During one-time template execution (**Create new note from template**, **Insert from template**, **Create new note from unresolved link**), `rhizome-sample` and `rhizome` blocks behave identically.
- **Surfaces and limits:** Top-level Markdown fences only (`0..3` leading spaces); shares the `5,000 ms` / `32 MB` / `3.25 MiB` interactive render budget.

### Self-contained example

**Note: `Projects/Atlas.md`** (`status: active`, `owner: Ada Lovelace`):

````markdown
```rhizome-sample from "Projects/Atlas"
**{{ this.file.basename }}** — {{ this.properties.status }} ({{ this.properties.owner }})
```
````

**Rendered output (Sample preview section):**

```markdown
**Atlas** — active (Ada Lovelace)
```

**See also:** [Reading sample walkthroughs](../explanation/reading-sample-walkthroughs.md), [`rhizome` codeblock](#rhizome-codeblock), [**Toggle sample workbench**](commands-and-settings.md#toggle-sample-workbench).

---

## Inline expression

An inline code span beginning with `◊` followed by at least one space evaluates a single expression or filter pipeline in memory and renders its live result inline in both Live Preview and Reading view.

```text
`◊ <expression> [| <filter> ...]`
``◊ <expression>``
```

- **Input, output, and scope:**
  - Reads `this.*` (the note containing the span), read-only `@*` system values (`@today`, `@now`, `@vault`, `@tz`, `@language`, `@platform.*`, and `@import.*`), literals (`~...~` uncertain ranges, `[...]` lists, `a..b` intervals), boolean/comparison/arithmetic expressions, and synchronous filter pipelines.
  - Multi-backtick inline code spans (` ``◊ ...`` `) work automatically when the expression itself contains backticks.
  - Inside Markdown pipe-table cells, write `\|` for filter pipes and uncertain walls (`~0\|10, 20~`) when typing in Source mode so the table cell does not split; typing `|` inside an inline `◊` span on a table row escapes it to `\|` automatically, and one-time templates escape table-row `◊` pipes automatically when writing notes.
  - Live Preview caches inline evaluations per `(note, expression, host/import state)` so random picks such as `` `◊ items | draw` `` stay stable while you type elsewhere in the note.
- **Surfaces and limits:**
  - Ignored inside YAML frontmatter, fenced or indented code blocks, `%%...%%` and `<!--...-->` comments, and `$...$` / `$$...$$` math.
  - Tags (`{% ... %}`), vault-wide `{% query %}` blocks (`query` is `{}`), `@export`, async [`| content`](filters-reshape-and-content.md#content), and block-level [`| banner`](formatting-and-typography.md#banner) / [`| plot`](filters-render-and-charts.md#plot) are codeblock-only and report a syntax diagnostic if used inside `` `◊ ...` ``.
  - Shares the `5,000 ms` / `32 MB` / `3.25 MiB` interactive render budget.

### Self-contained example

**Note: `Projects/Atlas.md`** (`status: active`):

```markdown
Status: `◊ this.properties.status | upper` · Incoming links: `◊ this.backlinks | size`
```

**Rendered output:**

```markdown
Status: ACTIVE · Incoming links: 0
```

**See also:** [**Insert inline expression**](commands-and-settings.md#insert-inline-expression), [`| icon`](filters-links-and-text.md#icon), [Variables and system values](variables-and-system-values.md).

---

## Typing aids and editor autocomplete

While editing Markdown notes in Live Preview or Source mode, Rhizome provides context-aware delimiter pairing, `Tab` delimiter-hopping, `Backspace` empty-pair cleanup, one-click diagnostic quick fixes, and instant in-memory autocomplete across codeblocks, inline `◊` expressions, and inline property comments—without interfering with ordinary Markdown prose.

### Delimiter pairing, auto-close, and Tab navigation

- **Paired delimiters:** Typing `{{`, `{%`, `{%-`, `{% #`, `~...~`, `/.../` regex delimiters (inside queries), or `.(...)` classifier selectors inserts the matching closing delimiter automatically and skips over an existing closer when you type it manually.
- **Inline property openers:** Typing `.` or `!` immediately after `%%` expands to `%%.|::%%` or `%%!|::%%`; typing `~` immediately after `%%` expands to `%%~|::%%%%%%` so you can type the property name, press `Tab` to jump into the value or prose slot, and press `Tab` again to exit the comment.
- **Paired block tags on `Enter`:** Pressing `Enter` right after an unclosed `{% query %}`, `{% if %}`, `{% for %}`, `{% capture %}`, `{% heading %}`, `{% callout %}`, `{% block %}`, or `{% raw %}` tag inserts the matching `{% end<tag> %}` line (and `endquery` inside [`{% rhizome %}`](template-tags.md#rhizome) scripts) with your cursor indented in between.
- **Markdown table pipe escaping:** Typing `|` inside an inline `` `◊ ...` `` expression on a Markdown table row inserts `\|` automatically so the table cell does not split.
- **`Tab` hopping and `Backspace` cleanup:** When no autocomplete popup is open, pressing `Tab` steps out of the current delimiter (`}}`, `%}`, `~`, `)`, `::`, `%%`, or closing backtick); pressing `Backspace` inside an empty paired opener removes both halves together.

### Editor autocomplete

Autocomplete suggestions read exclusively from Rhizome's in-memory index with zero disk reads on keystrokes, and never open when you type periods in plain Markdown sentences or comments:

| Context                                                                  | What appears in the popup                                                                                                                   |
| :----------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------ |
| **Opening code fence** (` ```rhizom `, `from ""`)                        | `rhizome`, `rhizome-sample`, `from ""` (chaining into vault `.md` note paths), `active`, and `closed`.                                      |
| **Prose shortcuts** (`` `lo ``, `` `ic ``, `icon <search>`)              | Inserts `` `◊ ` `` or `` `◊ "<icon>" \| icon` `` and searches bundled Lucide icons or the `15` theme color swatches.                        |
| **Tags, filters, options, and `@` values** (`{% `, `\| `, `@`, `this.`)  | Folder-aware tags, pipeline-aware filters (such as `\| default: ~, , ~` after `\| estimate`), unused named options, and built-in fields.    |
| **Vault properties** (`.`, `properties.`, `.(...)`, `%%.`, `%%!`, `%%~`) | Indexed property names with Obsidian property-type icons, ranking properties on `this` first and quoting `"space key"` names after `.`.     |
| **Classifier contexts** (`>` inside `.(key > )` or inline properties)    | Existing `>` context labels used with that property key (or all vault contexts after `* >`).                                                |
| **Partials and layouts** (`{% render %}`, `{% layout %}`, `{% block %}`) | Files in `partials/` and `layouts/` (plus bare `none`), `as` parameter names showing `{% mock %}` defaults, and layout `{% block %}` slots. |
| **Exports and system settings** (`{% import %}`, `@import.`, `rhizome.`) | Live exported paths and namespaces (showing the owning `[[Note]]`) plus reserved `rhizome.typography.*` and `rhizome.calendar.*` keys.      |
| **Target paths and markers** (`{% target "" %}`, `marker: ""`)           | Vault `.md` note paths, folder prefixes ending with `/`, and matching `◊prepend` / `◊append` marker labels from the target note.            |
| **Local block symbols** (`query.`, `@input.`, assigned variables)        | Declared `{% query %}` names, `@input.*` paths across the template and its layout, and variables bound above the cursor.                    |
| **Subpaths, `#tags`, callouts, and `Intl` codes**                        | Static `#Heading` / `^block-id` subpaths (`\| content`, `subpath:`), `#tags`, callout types (`{% callout %}`), timezones, and currencies.   |

### Codeblock and expression quick fixes

Hover any underlined diagnostic inside a codeblock or inline `◊` expression (once your cursor moves off the active token) to apply one-click editor fixes—such as replacing retired `@this` / `@query` prefixes, removing `properties.` before built-in scopes like `tags` or `file.*`, adding `| default:` after `| estimate`, inserting missing required [`{% render %}`](template-tags.md#render) arguments, or switching `!=` to nullable `?!=`.

**See also:** [**Format codeblock**](commands-and-settings.md#format-codeblock), [**Toggle template whitespace trimming**](commands-and-settings.md#toggle-template-whitespace-trimming), [**Toggle sample workbench**](commands-and-settings.md#toggle-sample-workbench), [**Toggle block comment**](commands-and-settings.md#toggle-block-comment), [Inline property prose commands](inline-property-editing-and-sidebar.md#prose-authoring-commands), [Inline property quick fixes](inline-property-editing-and-sidebar.md#editor-diagnostics-and-quick-fixes).
