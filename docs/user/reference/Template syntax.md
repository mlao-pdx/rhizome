---
◊Rhizome:
  "001": "Do not index or query."
---

# Template syntax

Rhizome uses one template language across live `rhizome` codeblocks, interactive `rhizome-sample` workbenches, `◊` inline expressions, and one-time templates that create or update notes.

See [[Reference/Filter syntax|Filter syntax]] for query expressions and [[Reference/Glossary|Glossary]] for definitions of Rhizome terms.

---

## Built-in keywords and `@` system values

### `this` and `query`

- **`this`:** Read-only snapshot of the host note (`this.file.basename`, `this.tags`, `this.properties.status`, `this.(rating > clarity)`). If no host note exists—or if a `from "<path>"` note does not exist on disk yet—`this.file` is `null` and collections/properties are empty.
- **`query`:** Read-only map of results from `{% query <name> %}` blocks in the current template (`query.projects`, `query.projects | size`).
- Both `this` and `query` are reserved keywords and cannot be overwritten by `{% assign %}`, `{% for %}`, or `as` aliases. If your note has a YAML frontmatter key literally named `this` or `query`, read it via `.this` / `.query` or `properties.this` / `properties.query`.

### Read-only `@` values

Every `@`-prefixed name is read-only and provided by Rhizome (user variables cannot start with `@`):

| Name                                                                                                   | Value                                                                                                                                                                                                                                                                    |
| :----------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@now`, `@today`, `@yesterday`, `@tomorrow`, `@thisweek`, `@thismonth`, `@thisquarter`, `@thisyear`, … | Relative dates and times pinned to a single timestamp for the entire render pass.                                                                                                                                                                                        |
| `@vault`, `@tz`, `@language`, `@platform.isDesktop`, `@platform.isMobile`                              | Current vault name, timezone (`America/Los_Angeles`, etc.), interface language, and device flags.                                                                                                                                                                        |
| `@trigger`, `@template`, `@target`, `@frontmatter`                                                     | Active execution mode, template path, staged output note path, and staged YAML frontmatter.                                                                                                                                                                              |
| `@active`                                                                                              | Snapshot of the note focused in your workspace when you ran a one-time template command or activated an unresolved link (`null` when no Markdown note was focused, on `001`-excluded notes, or inside live views).                                                       |
| `@created`                                                                                             | Ordered list of notes created or updated by earlier `{% target %}` blocks during **Create new note from template**, for the current selection in **Insert from template**, or simulated by **Collect template inputs** (`[]` in un-seeded live views).                   |
| `@selection`                                                                                           | Selected text for the editor selection currently being evaluated in **Insert from template**, or the first editor selection in **Create new note from template** and **Create new note from unresolved link** (`""` for a collapsed cursor or inside live views).        |
| `@selections`                                                                                          | Array of selected text strings across all editor selections captured in document order when a one-time template command starts (`""` for each collapsed cursor; `[]` when no Markdown editor was active or inside live views).                                           |
| `@clipboard`                                                                                           | Plain text read once from the system clipboard when referenced by **Create new note from template**, **Create new note from unresolved link**, or **Insert from template** (`""` when unreferenced, unavailable, or inside live views, which never read your clipboard). |
| `@loop`                                                                                                | Loop counters and neighbors inside `{% for %}` (`index`, `index0`, `rindex`, `first`, `last`, `length`, `prev`, `next`, `parentloop`).                                                                                                                                   |
| `@item`                                                                                                | The current element inside collection filters such as `\| where:`, `\| map:`, `\| pick:`, and `\| list:`.                                                                                                                                                                |
| `@prev`, `@next`                                                                                       | The previous and next sequence elements inside collection filters after `\| window` (`null` at sequence boundaries or when unpinned).                                                                                                                                    |
| `@input`                                                                                               | Read-only record of user answers collected by `{% prompt %}` and `{% suggest %}` during **Create new note from template**, **Create new note from unresolved link**, **Insert from template**, or **Collect template inputs** (`{}` in un-seeded live views).            |

---

## Codeblocks and opening fence options

````markdown
```rhizome
{%- query projects -%}
  file.parent == "Documentation/Examples" and #project
{%- endquery -%}
{{ query.projects | sort: .due asc | list: (@item | wikilink) }}
```
````

Rendered output against `Documentation/Examples/`:

```markdown
- [[Documentation/Examples/Project Atlas|Project Atlas]]
- [[Documentation/Examples/Project Borealis|Project Borealis]]
```

### Fence options

````text
```rhizome [from "<vault-relative-path>"] [active | closed]
```rhizome-sample [from "<vault-relative-path>"] [active | closed]
````

- **`rhizome` vs. `rhizome-sample`:** `rhizome` renders clean live output (with a hover **Copy Markdown** button). `rhizome-sample` opens the authoring workbench inside your note, showing a bounded `Sample preview` (highlighting empty, blank, or failed output) above `Template Walkthrough`, per-query `Query` walkthroughs, and nested `Concepts Reference` cards (see [[Explanation/Reading sample walkthroughs|Reading sample walkthroughs]]).
- **`from "<vault-relative-path>"`:** Pins `this` across the entire block to another note in your vault (for example, `from "Documentation/Examples/Project Atlas"`—`.md` is added automatically if omitted).
  - Cannot be combined with `{% target %}` in the same codeblock.
  - If the referenced file does not exist yet, the block renders cleanly with `this.file == null` instead of failing, and `rhizome-sample` notes the missing target.
- **`active` or `closed`:** Controls tab focus when a one-time template creates a note (`active` focuses the new note; `closed` writes the file without opening a tab; omitting both opens the note in a background tab).

---

## Inline ◊ expressions

Write an inline code span starting with `◊` followed by a space to render a live value inline in both Live Preview and Reading view:

```markdown
Status: `◊ this.properties.status | upper`
Incoming links: `◊ this.backlinks | size`
Last updated: `◊ this.file.modified | date: "YYYY-MM-DD"`
```

- Inline `◊` expressions can read `this.*`, `@*` values, and formatting/collection filters.
- Vault-wide `{% query %}` blocks are codeblock-only; `query` is empty (`{}`) inside inline spans.

---

## Template tags and script blocks

| Tag or construct                                                                     | Purpose                                                                                                                                                                                   |
| :----------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{% query <name> [, cutoff: <N>] %}...{% endquery %}`                                | Runs a vault query and stores matched notes in `query.<name>` (default cutoff `5000`; `cutoff: 0` disables the limit).                                                                    |
| `{% if <cond> %} / {% elsif <cond> %} / {% else %} / {% endif %}`                    | Conditional branching (use `{% if not (...) %}` for negated conditions).                                                                                                                  |
| `{% case <expr> %} / {% when <val> %} / {% endcase %}`                               | Multi-branch value matching.                                                                                                                                                              |
| `{% for <item> in <list> %}...{% endfor %}`                                          | Loops over an array with `@loop` counters, `{% break %}`, and `{% continue %}`.                                                                                                           |
| `{% assign <var> = <expr> %}` / `{% capture <var> %}...{% endcapture %}`             | Stores a value or rendered block in a local variable.                                                                                                                                     |
| `{% echo <expr> %}`                                                                  | Outputs an expression (useful inside `{% rhizome %}` script blocks).                                                                                                                      |
| `{% render "partial", key: <expr> %}`                                                | Renders the single `rhizome` (or `rhizome-sample`) codeblock in `<Rhizome folder>/partials/<name>.md` inside an isolated variable scope (`this`, `query`, and `@*` stay accessible).      |
| `{% layout "frame", key: <expr> %}` / `{% block <name> %}...{% endblock %}`          | Wraps template output in the single `rhizome` (or `rhizome-sample`) codeblock from `<Rhizome folder>/layouts/<name>.md`.                                                                  |
| `{% heading <level \| "demote" \| "promote"> %}...{% endheading %}`                  | Adjusts heading levels produced by `\| heading` and `\| content` relative to the surrounding section.                                                                                     |
| `{% callout [<type> [, <title>]] [, fold: "open" \| "closed"] %}...{% endcallout %}` | Wraps rendered content in an Obsidian `> [!type]` callout (defaulting to `note`, with `+` for `"open"`, `-` for `"closed"`, and nested callout support).                                  |
| `{% cursor [<expr>] %}`                                                              | Places a cursor (or selects the rendered `<expr>` text) in the editor when a one-time template runs; live codeblocks render `<expr>` in place without moving your cursor.                 |
| `{% prompt [<type>:] <default> as <VarPath>, ... %}`                                 | Opens a form modal collecting scalar values (`text`, `multiline`, `number`, `checkbox`, `date`, `datetime`) into `@input.<VarPath>`.                                                      |
| `{% suggest <candidates> as <VarPath> [, multiple: <bool>] %}`                       | Opens a fuzzy single-select or multi-select picker modal over `<candidates>` and stores the chosen item(s) in `@input.<VarPath>`.                                                         |
| `{% target <path> [, mode: <expr>, marker: <expr>] %}`                               | Sets the output `.md` path when running a one-time template, with optional `mode:` (`"create"`, `"if_missing"`, `"prepend"`, `"append"`, or `["prepend", "append"]`) and `marker:` label. |
| `{% frontmatter <expr> [as <key>], ... %}`                                           | Stages YAML frontmatter keys to be written atomically when a one-time template runs.                                                                                                      |
| `{% raw %}...{% endraw %}`                                                           | Outputs `{{` and `{%` characters literally without evaluating them.                                                                                                                       |
| `{% # comment text %}`                                                               | Inline template or query comment that produces zero output.                                                                                                                               |
| `{% rhizome ... %}`                                                                  | Multi-line script tag allowing tagless lines (`assign`, `echo`, `if`, `for`, `query ... endquery`, and `#` comments).                                                                     |

> [!note] Retired Liquid tags
> Standard Liquid's `{% unless %}`, `{% comment %}...{% endcomment %}`, `{% include %}`, `{% liquid %}`, `{% cycle %}`, `{% tablerow %}`, `{% increment %}`, and `{% decrement %}` are retired in favor of `{% if not (...) %}`, `{% # ... %}`, `{% render %}`, `{% rhizome %}`, and `{% for %}` with `@loop`.

### Reusable partials and layouts

**Purpose:** Share snippets across templates and live codeblocks (`<Rhizome folder>/partials/`) or wrap output in a common outer frame (`<Rhizome folder>/layouts/`) while documenting each file in normal Markdown.

**Syntax:**

```liquid
{% render "project-card", item: note, showStatus: true %}
{% layout "report-shell" %}{% block body %}...{% endblock %}
```

**Structure and authoring:**

- **One fenced codeblock per file:** Every note in `<Rhizome folder>/partials/` or `<Rhizome folder>/layouts/` must contain one closed `rhizome` (or `rhizome-sample`) fenced codeblock. Notes with zero or multiple Rhizome codeblocks—or an unclosed fence—report an error in the editor and in any template that loads them.
- **Self-documenting notes:** YAML frontmatter, headings, prose, Obsidian comments, and non-Rhizome code fences (such as ` ```liquid ` or ` ```markdown ` examples) outside that single codeblock are ignored when `{% render %}` or `{% layout %}` loads the file.
- **Standalone preview:** Opening a partial or layout note directly in Obsidian previews its codeblock as a simulated new note (`rhizome-sample` opens the full sample workbench). Adding `from "<vault-relative-path>"` or `active` / `closed` on a partial or layout fence applies only while viewing that file directly—callers strip those fence options so the caller's `this`, `{% target %}`, and tab focus stay intact.

**Default behavior and constraints:**

- `{% render %}` runs in an isolated local variable scope: pass caller variables explicitly as `key: <expr>`, while `this`, `query`, and `@*` values remain available automatically.
- Partials and layouts do not appear in the template picker for **Create new note from template**, **Create new note from unresolved link**, or **Insert from template** (only notes in `<Rhizome folder>/templates/` appear there).
- Diagnostics and query definitions inside a partial or layout report their line number in the `.md` file on disk, counting any frontmatter and documentation lines above the codeblock.
- Adding `"001"` under `◊Rhizome` in a partial or layout note's YAML frontmatter excludes that file from loading and editor checks.

**Example:**

`<Rhizome folder>/partials/project-card.md`:

````markdown
---
description: Compact bullet row for a project note
---

# Project card partial

Pass `item` (a note record):

```liquid
{% render "project-card", item: note %}
```

```rhizome-sample from "Documentation/Examples/Project Atlas"
- {{ item | wikilink }} ({{ item.properties.status | default: "open" }})
```
````

Caller block:

````markdown
```rhizome
{%- query projects -%}
  file.parent == "Documentation/Examples" and #project
{%- endquery -%}
{% for p in query.projects %}{% render "project-card", item: p %}
{% endfor %}
```
````

Rendered output:

```markdown
- [[Documentation/Examples/Project Atlas|Project Atlas]] (active)
- [[Documentation/Examples/Project Borealis|Project Borealis]] (active)
```

**Related:** [[Reference/Glossary#Partial|Partial]], [[Reference/Glossary#Layout|Layout]], [[Explanation/Reading sample walkthroughs|Reading sample walkthroughs]].

### Cursor placement and one-time context (`{% cursor %}`, `@active`, `@created`, `@selection`, `@selections`, `@clipboard`)

When you run **Create new note from template** or **Insert from template**, Rhizome provides cursor placement, editor selections, and clipboard access that stay inert inside live views:

- **`{% cursor %}` and `{% cursor <expr> %}`:**
  - `{% cursor %}` places a collapsed cursor at that exact spot in the rendered output.
  - `{% cursor <expr> %}` outputs `<expr>` and selects it so you can type over the default immediately (for example, `# {% cursor "Untitled Scene" %}`).
  - Multiple `{% cursor %}` tags—including inside `{% for %}` loops, `{% render %}` partials, `{% layout %}` blocks, and nested `{% callout %}` blocks—create multiple editor selections in document order.
  - During **Insert from template**, all replaced editor selections and resulting `{% cursor %}` ranges are applied in one undo step (`Cmd+Z` / `Ctrl+Z`), defaulting to collapsed cursors at the end of each inserted span when no `{% cursor %}` tag was used. During **Create new note from template** (or when an **Insert from template** run includes an `active` `{% target %}` block), selections are placed in whichever target note opens in the active tab.
- **`@selection`, `@selections`, and `@clipboard`:**
  - In **Insert from template**, Rhizome captures every cursor or selection in the active Markdown editor from top to bottom, exposing the full list as `@selections` and the current selection's text as `@selection`.
  - When a template references `@clipboard` (directly or inside a partial or layout), Rhizome reads your system clipboard text once at the start of the run. Templates that do not mention `@clipboard`—as well as live codeblocks, `◊` inline expressions, and **Collect template inputs**—never access the system clipboard.
- **`@active` vs. `this`:** Inside `{% target %}` blocks, `this` refers to the destination note being created or updated, while `@active` preserves a read-only snapshot of the note that was focused when you ran the command (`@active.file.basename`, `@active.properties.project`, `@active.(Role > Lead)`). Inside non-target blocks during **Insert from template**, `this` refers to the active note (including any YAML properties staged by earlier `{% frontmatter %}` tags in the same run) unless pinned with `from "<path>"`.
- **`@created` across multi-note and companion-note templates:** Each non-skipped `{% target %}` block adds its staged note (including any collision-renamed path such as `Scene 1.md` and merged frontmatter/inline properties) to `@created`, letting a hub block or an inserted snippet link notes created earlier in the same pass:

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

### Target paths and folder fallback order (`{% target %}`, `@template.folders`)

**Purpose:** Choose where **Create new note from template** saves or updates each note, using `@template.folders.*` to place notes in your preferred folder with a predictable fallback order.

**Syntax:**

```liquid
{% target <path> [, mode: <expr>, marker: <expr>] %}
{{ @template.folders.default }}
```

**Options and parameters:**

- **`<path>`:** Vault-relative note path string (leading `/` is stripped, repeated `/` separators collapse, and `.md` is added if omitted, so `{{ @template.folders.default }}/Kickoff` resolves to `Kickoff.md` at the vault root or `<folder>/Kickoff.md` inside a subfolder).
- **`mode:`** _(optional, default `"create"`):_
  - `"create"` — Creates a new note; if a note or folder already occupies that exact path, Rhizome appends ` 1`, ` 2`, and so on (`Kickoff 1.md`).
  - `"if_missing"` — Creates the note only when no note exists at `<path>`, skipping the block otherwise.
  - `"prepend"`, `"append"`, or `["prepend", "append"]` — Inserts rendered content into an existing note (at a matching [[Reference/Glossary#Position marker|position marker]] when present, or at the top/bottom of the note body), creating the note first if it does not exist yet.
- **`marker:`** _(optional string or array of strings):_ Targets named `%% ◊prepend — <label> %%` or `%% ◊append — <label> %%` [[Reference/Glossary#Position marker|position markers]] when `mode:` is `"prepend"` or `"append"`.
- **`@template.folders.*` values** (each resolves to a vault-relative folder path without leading or trailing `/`, or `""` for the vault root):

| Value                                 | How it resolves                                                                                                                                                                                                |
| :------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@template.folders.notebookNavigator` | Folder selected in the Notebook Navigator plugin when enabled; otherwise falls back to `@template.folders.obsidianFiles`.                                                                                      |
| `@template.folders.obsidianFiles`     | Folder from Obsidian's **Settings → Files and links → Default location for new notes** when set to a custom folder or to the current file's folder while a note is open; otherwise falls back to `activeNote`. |
| `@template.folders.activeNote`        | Parent folder of `@active` (`""` when `@active` is at the vault root); falls back to `@template.folders.fallback` when no note was focused.                                                                    |
| `@template.folders.fallback`          | Folder configured in **Settings → Rhizome → Fallback new-note folder** (`""` for the vault root when left empty or set to `/`).                                                                                |
| `@template.folders.default`           | Starts at the source selected in **Settings → Rhizome → Default new-note folder** and steps down through the remaining sources above.                                                                          |

**Default behavior and constraints:**

- **Multi-block templates in Create new note from template:**
  - **Templates with `{% target %}` blocks:** Each codeblock containing `{% target %}` runs in document order to create or update its own target note, while any codeblocks in that template without `{% target %}` are ignored. If multiple notes use `active` on their opening fence, the last `active` note receives focus.
  - **Templates without `{% target %}`:** All `rhizome` and `rhizome-sample` codeblocks in the template combine into one new note (`untitled.md`, `untitled 1.md`, and so on) separated by blank lines (`\n\n`). Later blocks share `@input` answers, continue `{% heading %}` depth from earlier blocks, see YAML properties staged by earlier `{% frontmatter %}` tags on `this` and `@frontmatter`, preserve `{% cursor %}` selections across the joined body, and combine fence tab options (`active` wins if any block uses `active`; `closed` applies only when every block uses `closed`; otherwise the note opens in a background tab).
- **Multi-block templates in Insert from template:**
  - Templates in `<Rhizome folder>/templates/` appear in the **Insert from template** picker only when they contain at least one codeblock without `{% target %}`.
  - For each editor selection in top-to-bottom order, Rhizome resets `@input` and `@created`, stages any `{% target %}` blocks in document order, and joins all non-target blocks with blank lines (`\n\n`) relative to the heading level above that selection. Any `{% frontmatter %}` tags in non-target blocks merge onto the active note's YAML frontmatter and keep your placed `{% cursor %}` selections aligned. If any block fails or you press `Escape` in a prompt, Rhizome cancels before changing your note or vault.
- **Frontmatter-only `"prepend"` and `"append"` updates:** When a `"prepend"` or `"append"` block targeting an existing note outputs empty body text—for example, updating YAML properties via `{% frontmatter %}` with no body prose—Rhizome updates the YAML properties without inserting blank lines or position markers into the note body, placing any active-tab cursor at the start of the body after the YAML header.
- **Unopinionated Obsidian Files defaults defer down the list:** When Obsidian's **Default location for new notes** is set to **Vault folder** (Obsidian's factory default), left unset, set to **In the folder specified below** with an empty path, or set to **Same folder as current file** when no note is open, `@template.folders.obsidianFiles` defers to `@template.folders.activeNote` and then `@template.folders.fallback`. When a note at the vault root (such as `Home.md`) is open, `activeNote` resolves to `""` (vault root) rather than falling through to `fallback`.
- **Protected folders are skipped:** Any candidate folder inside **Rhizome folder** (`templates/`, `partials/`, `layouts/`, `logs/`), Obsidian's `.obsidian` configuration folder, or hidden dot-folders is skipped on every step of the fallback order. Note paths inside `<Rhizome folder>/logs/`, `.obsidian`, or relative `..` segments are rejected.
- **Case-matched folders and missing subfolders:** If a parent folder already exists in your vault with different letter casing (for example, `Projects/2026` on disk when a template writes `"projects/2026/sprint-1/Kickoff"`), Rhizome adopts the existing `Projects/2026` casing in `this.file.path` and `@target` and creates only the missing `sprint-1` subfolder when saving. Multiple blocks in the same template run share the first block's casing for newly created subfolders.
- **Blocked parent or target paths:** Before writing any files, Rhizome checks that no parent folder segment is already occupied by an existing file (or by a note targeted in an earlier block of the same template), and that no existing folder occupies the destination `.md` path in `"if_missing"`, `"prepend"`, or `"append"` mode. If a conflict is found, the template aborts with an error message before changing your vault.

**Example:**

````markdown
```rhizome active
{%- target (@template.folders.default | append: "/Sprint Notes") -%}
# {{ this.file.basename }}

Saved in: `{{ this.file.parent | default: "/" }}`
```
````

Result when **Fallback new-note folder** is `Inbox/Drafts` and no note is open: creates `Inbox/Drafts/Sprint Notes.md` (creating `Inbox/Drafts` if needed) with `Saved in: Inbox/Drafts`.

**Related:** [[Reference/Glossary#Target note|Target note]], [[Reference/Glossary#Rhizome folder|Rhizome folder]], [[Reference/Glossary#Position marker|Position marker]].

### Interactive inputs and preview testing (`{% prompt %}`, `{% suggest %}`, `@input`)

%% ◊ doc-screenshot: interactive-prompt-and-suggest-modals %%

**Purpose:** Collect structured values or fuzzy selections from the user when running **Create new note from template** or **Insert from template**, or test interactive branches while authoring templates, partials, and layouts.

**Syntax:**

```liquid
{% prompt "Untitled" as title, multiline: "" as summary, date: @today as due %}
{% suggest query.projects as project %}
{% suggest ["research", "draft", "review"] as labels, multiple: true %}
```

**Options and parameters:**

- **`{% prompt [<type>:] <default> as <VarPath>, ... %}`:** Opens one **Template inputs** modal containing every unskipped field in that tag:
  - `text:` (default when `<type>:` is omitted) — Single-line text input (`""` when `<default>` is `null`); focuses and selects the first text field on open. Press `Enter` to submit.
  - `multiline:` — Multi-line text area (`""` when `<default>` is `null`). `Enter` inserts a line break; press `Cmd+Enter` / `Ctrl+Enter` or select **Submit** to confirm.
  - `number:` — Numeric input (`null` when left blank; inline error keeps the modal open if non-numeric text is entered).
  - `checkbox:` — Boolean toggle (`true` or `false`).
  - `date:` — Calendar date picker (`"YYYY-MM-DD"`, or `null` when left blank).
  - `datetime:` — Local date-and-time picker (`"YYYY-MM-DDTHH:mm"` or `"YYYY-MM-DDTHH:mm:ss"`, or `null` when left blank).
- **`{% suggest <candidates> [, ...] [, multiple: <bool>] %}`:** Opens one fuzzy picker per `<candidates> as <VarPath>` argument:
  - Note candidates display each note's basename above its parent folder path while binding the full note record to `@input.<VarPath>` (so `@input.project | wikilink` and `@input.project.properties.status` work directly).
  - Single-select (`multiple` omitted or `false`) requires at least one candidate and binds the chosen item to `@input.<VarPath>`.
  - Multi-select (`multiple: true`) accepts zero or more candidates: use `ArrowUp` / `ArrowDown` to move the highlight, press `Enter` or `Tab` (or select a row) to toggle checkmarks while keeping `Space` free for filtering text, and press `Cmd+Enter` / `Ctrl+Enter` or select **Submit** to return a list in candidate order.
- **Humanized labels:** Dotted `<VarPath>` names format automatically into readable modal labels (`scene.actNumber` displays as `Scene → Act number`).

**Default behavior and constraints:**

- **Shared `@input` state across blocks, partials, and layouts:** Answers persist in `@input.<VarPath>` for the entire template run. If a later block or partial prompts for a `<VarPath>` that was already answered with a compatible type (or a valid candidate in `{% suggest %}`), Rhizome reuses the existing answer instead of opening another modal.
- **Cancellation:** Pressing `Escape` or selecting **Cancel** on any modal aborts the entire template run with zero files created and zero editor changes.
- **No prompts inside loops:** `{% prompt %}` and `{% suggest %}` are allowed inside `{% if %}` / `{% case %}` branches, `{% render %}` partials, and `{% layout %}` frames, but cannot appear inside `{% for %}` loops (or partials called from inside a `{% for %}` loop).
- **Layouts that collect inputs:** When a `{% layout %}` runs `{% prompt %}` or `{% suggest %}`, place any child expressions that read `@input.*` inside named `{% block %}` tags so the layout collects those answers first.

**Previewing inputs while authoring:**

- Live codeblocks never open modals automatically (`@input` defaults to `{}`).
- While viewing or editing a note inside `<Rhizome folder>/templates/`, `<Rhizome folder>/partials/`, or `<Rhizome folder>/layouts/` (in either Live Preview or Reading view), run **Collect template inputs** from the command palette to answer its modals in memory without creating or editing any vault files.
- Open previews for that note refresh in place with your `@input` answers and any simulated `@created` notes from earlier `{% target %}` blocks. Re-running **Collect template inputs** pre-fills your previous answers; running **Reset template preview inputs** (or closing all tabs for that note) clears the preview state.

**Example:**

````markdown
```rhizome active
{%- query projects -%}
  file.parent == "Documentation/Examples" and #project
{%- endquery -%}
{%- prompt "Kickoff Notes" as meeting.title, date: @today as meeting.date -%}
{%- suggest query.projects as meeting.project -%}
{%- target ("Meetings/" | append: @input.meeting.title) -%}
{%- frontmatter @input.meeting.date as date, (@input.meeting.project | wikilink) as project -%}
# {{ @input.meeting.title }}

Project: {{ @input.meeting.project | wikilink }}
```
````

**Related:** [[Reference/Glossary#Rhizome folder|Rhizome folder]], [[Reference/Glossary#Target note|Target note]], [[Explanation/Reading sample walkthroughs|Reading sample walkthroughs]].

---

## Formatting and collection filters

Inside comma-separated filter arguments, wrap sub-expressions containing operators or inner `|` pipes in parentheses `(...)`:

```liquid
{{ query.projects
   | where: (.due >= @today)
   | pick: (@item | wikilink) as Project, .status as Status, .due as Due
   | table }}
```

Commonly used Rhizome filters:

| Filter                                        | Example                                                    | Result                                                                                                                                                                                             |
| :-------------------------------------------- | :--------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `\| date`                                     | `this.file.modified \| date: "YYYY-MM-DD"`                 | Formats dates/timestamps using Moment tokens (`YYYY-MM-DD`, `HH:mm`) or presets (`"iso"`, `"short"`, `"medium"`, `"long"`, `"full"`), with optional `tz:`.                                         |
| `\| duration`                                 | `(due - start) \| duration: "y/mo", style: "long"`         | Formats elapsed durations (`date - date` or duration literals) across `{y, q, mo, w, d, h, min, s, ms}` units with `style: "compact" \| "short" \| "long" \| "digital"`, localized to `@language`. |
| `\| number`                                   | `0.724 \| number: 1, style: "percent"`                     | Formats numbers via `@language` grouping/decimals with optional fixed decimals (`0..20`), `style: "decimal" \| "percent" \| "compact"`, `currency: "<ISO-4217>"`, and `sign: "always"`.            |
| `\| wikilink`                                 | `note \| wikilink`                                         | Formats a note, link, or path as `[[Path\|Basename]]` (with optional custom label and `subpath:` for `#...`).                                                                                      |
| `\| embed`                                    | `"Doc.pdf" \| embed: page: 3, size: 400`                   | Formats clean Obsidian embeds (`![[Path]]`, `![[Img\|400]]`, `![[Doc.pdf#page=3&height=400]]`, or `![Alt\|400](https://...)`) without adding filename aliases.                                     |
| `\| icon`                                     | `"alert-triangle" \| icon: size: 1.25, color: "warning"`   | Renders a theme-aware Lucide icon (with optional `size:` in `0..10` `em` and `color:` theme token; emits a standalone `` `◊ "<name>" \| icon...` `` span when a one-time template creates a note). |
| `\| content`                                  | `note \| content: "Scene", exclude: ["title", "comments"]` | Reads Markdown note prose on demand (stripping YAML frontmatter, expanding `.md` note embeds, and optionally attaching cleaned sections via `as <field>` across note arrays).                      |
| `\| path` / `\| parent` / `\| basename`       | `note \| basename`                                         | Extracts the vault path (`path`), parent folder (`parent`), or filename without extension (`basename`).                                                                                            |
| `\| slug` / `\| uri`                          | `"My Note (Draft)" \| uri`                                 | Formats a lowercase hyphenated slug (`slug`) or Markdown-safe URI encoding (`uri`, or `uri: mode: "full"` for full URLs).                                                                          |
| `\| paragraphs` / `\| sentences` / `\| words` | `text \| words \| size`                                    | Splits text on blank-line paragraph breaks (`paragraphs`) or `@language`-aware sentence and word boundaries (`sentences`, `words`).                                                                |
| `\| where` / `\| reject` / `\| has`           | `notes \| where: (.priority == 1)`                         | Takes one condition: keeps matching items (`where`), keeps non-matching, missing, and invalid items (`reject`), or returns `true` if any item matches (`has`).                                     |
| `\| map` / `\| flatten` / `\| unique`         | `notes \| map: tags \| flatten \| unique`                  | Evaluates an expression per item (`map`), flattens nested arrays by `1` level or `N` levels (`flatten: 2`) while skipping `null`, and deduplicates items (`unique`).                               |
| `\| sort`                                     | `notes \| sort: .priority asc, file.basename asc`          | Sorts items ascending (`asc`) or descending (`desc`), placing missing/empty values last (`exact: true` for strict code-point order).                                                               |
| `\| group`                                    | `notes \| group: .status, sum: .hours, count: .done`       | Groups items into `{ name, items, size }` buckets (with nested `groups` for multiple keys) and attaches optional `sum:`, `count:`, `avg:`, `min:`, and `max:` rollups.                             |
| `\| pivot`                                    | `notes \| pivot: .status, .priority, empty: 0`             | Cross-tabulates rows by columns into plain records ready for `\| table` (defaulting to item counts, with optional `sum:`, `count:`, `avg:`, `min:`, `max:`, or `value:` and array fan-out).        |
| `\| window`                                   | `rows \| window \| where: (.val > @prev.properties.val)`   | Pins `@prev` and `@next` sequence neighbors for downstream item filters without adding extra fields to records.                                                                                    |
| `\| sum` / `\| avg` / `\| min` / `\| max`     | `notes \| avg: (.completed - .started)`                    | Reduces an array of numbers or durations to a total (`sum`), mean (`avg`), minimum (`min`), or maximum (`max`); `min` and `max` also work on dates.                                                |
| `\| cumulative`                               | `rows \| cumulative: sum: .words as runningWords`          | Returns a copy of each record with running step metrics (`sum:`, `count:`, `avg:`, `min:`, `max:`) attached across the list.                                                                       |
| `\| pick`                                     | `notes \| pick: file.basename as Name, .status`            | Projects selected fields into clean records (omitting `as` uses the final field name, such as `status`).                                                                                           |
| `\| slice`                                    | `notes \| slice: 0, 5`                                     | Takes a sub-range (`start, length`) of an array or string.                                                                                                                                         |
| `\| table`                                    | `groups \| table`                                          | Renders records as an escaped Markdown pipe table (omitting `items` and `groups` automatically when given `\| group` buckets).                                                                     |
| `\| list`                                     | `this.tasks \| list`                                       | Renders an array, `\| group` tree, or `tasks` list as a Markdown list (formatting tasks as `- [<symbol>] <text>` and accepting `"-"`, `"1."`, `"- [ ]"`, `"- [x]"`, and `"..."` in `markers:`).    |
| `\| heading`                                  | `groups \| heading: file.basename, level: 2`               | Renders `\| group` buckets or scalar values as contextual Markdown headings (`level: 1..6 \| "demote" \| "promote"`, falling back to lists past `H6`).                                             |
| `\| json`                                     | `this.properties \| json`                                  | Outputs JSON for inspecting exact data shapes while authoring.                                                                                                                                     |

### Icons and theme colors (`| icon`)

**Purpose:** Render any Lucide icon bundled with Obsidian inline in prose, headings, callouts, lists, or Markdown tables while matching your active light or dark theme.

**Syntax:**

```liquid
{{ <iconName> | icon }}
{{ <iconName> | icon: size: <number>, color: "<token>" }}
```

- **Icon names:** Pass a Lucide icon name such as `"star"`, `"book-open"`, or `"alert-triangle"` (whitespace and a leading `"lucide-"` prefix are trimmed automatically, and arrays of icon names are formatted item by item). Missing or blank values (`null` or `""`) produce empty output (`""`). Unrecognized non-blank names render a `"circle-help"` fallback icon and add a warning in `rhizome-sample`.
- **`size:`** _(optional, default `1`):_ A number greater than `0` and up to `10` (in `em` units relative to the surrounding text, centered on the capital-letter height).
- **`color:`** _(optional, default inherits surrounding text color):_ One of `15` theme-aware color tokens:
  - **Theme text (`7` tokens):** `"normal"`, `"muted"` (also accepts `"dimmed"`), `"faint"`, `"accent"`, `"error"`, `"warning"`, `"success"`.
  - **Theme color (`8` tokens):** `"red"`, `"orange"`, `"yellow"`, `"green"`, `"cyan"`, `"blue"`, `"purple"`, `"pink"`.
- **Live views vs. one-time templates:** Inside live `rhizome` codeblocks and `◊` inline expressions, `| icon` renders inline SVG graphics directly (without adding words to `| words` counts or breaking `| table` columns). When you run **Create new note from template**, **Create new note from unresolved link**, or **Insert from template**, `| icon` writes a self-contained `` `◊ "<name>" | icon` `` inline expression instead of raw SVG markup so your Markdown stays readable on disk.
- **Naming a column in `| pick`:** Wrap the icon pipeline in parentheses before `as`, such as `(.statusIcon | icon) as Status`.

```liquid
{{ query.projects
   | pick: ("folder" | icon: color: "accent") as Type, (@item | wikilink) as Project
   | table }}
```

Result: renders a two-column table with an accent-colored folder icon next to each project link.

### Note content and manuscript cleanup (`| content`)

**Purpose:** Read cleaned Markdown prose from one note or an array of notes inside `rhizome` and `rhizome-sample` codeblocks—either returning text directly or attaching extracted sections as fields on each note record for word counts, summaries, and compiled manuscripts.

**Syntax:**

```liquid
{{ note | content }}
{{ note | content: "Section", "^block-id", exclude: ["title", "comments", /\[TODO[^\]]*\]/i], transclude: false }}
{% assign scenes = query.scenes | content: "Prose" as prose, "Notes" as notes, exclude: ["comments", "properties"] %}
```

**Options and parameters:**

- **Section and block selectors** _(optional positional arguments; omit or pass `"*"` for the full body):_
  - `"Heading"`, `"#Heading"`, or `"#Parent#Child"` extracts that heading and everything nested beneath it across `H1`–`H6` (matching heading text regardless of `#` count; multiple leading hashes such as `"##Heading"` are rejected).
  - `"^block-id"` or `"#^block-id"` extracts the paragraph, list item, table, callout, or codeblock carrying that Obsidian block ID and removes the matched `^block-id` token.
  - Passing multiple selectors without `as` joins non-empty sections with a blank line (`\n\n`).
  - Adding `as <field>` to every selector attaches the cleaned text onto a copy of each note record (reading each note from disk once per filter call).
- **`transclude:`** _(optional, default `true` unless `"embeds"` is excluded):_ Inlines embedded Markdown notes (`![[Note]]`, `![[Note#Heading]]`, `![[Note#^block-id]]`) up to `5` levels deep while skipping circular embeds with a warning in `rhizome-sample`. Unresolved note embeds and non-Markdown embeds (`.png`, `.pdf`, `.canvas`) remain intact. Pass `transclude: false` to keep raw `![[...]]` embeds untouched.
- **`exclude:`** _(optional rule or `[...]` array of rules):_ Strips elements after selecting sections and expanding transclusions:

| Rule in `exclude:`             | What it removes or unwraps                                                                                                                               |
| :----------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"title"`                      | Only an opening heading at the very top of the extracted content (after leading blank lines and stripped metadata), keeping all later headings intact.   |
| `"#Heading"` / `"#Parent#Sub"` | Matching `H1`–`H6` heading sections and their nested subheadings.                                                                                        |
| `"^block-id"`                  | The specific block carrying `^block-id`.                                                                                                                 |
| `"blockids"`                   | All `^block-id` anchor tokens while keeping the blocks themselves.                                                                                       |
| `"comments"`                   | Obsidian `%%...%%` and HTML `<!--...-->` comments (unwrapping `~` inline-property markers while keeping the prose inside them).                          |
| `"properties"`                 | Inline `.`, `!`, and standalone `- key:: value` properties plus `[key:: value]` and `(key:: value)` fields (unwrapping `~` markers while keeping prose). |
| `"codeblocks"` / `"```lang"`   | All fenced and indented code blocks (`"codeblocks"`), or fenced code blocks for one language such as `"```dataview"`.                                    |
| `"callouts"` / `"[!type]"`     | All Obsidian `> [!type]` callouts (`"callouts"`) or one callout type such as `"[!warning]"` (keeping plain `> ` blockquotes).                            |
| `"embeds"`                     | All `![[...]]` and `![...](...)` embeds.                                                                                                                 |
| `"links"`                      | Unwraps `[Label](url)` and `[[Path\|Alias]]` links to their Reading view display text (`Label`, `Alias`, `Note`, or `Note > Section`).                   |
| `"tags"`                       | Inline `#tags` along with a preceding space or tab.                                                                                                      |
| `"tasks"`                      | Markdown `- [ ]` / `- [x]` task items (keeping regular bulleted and numbered list items).                                                                |
| `"footnotes"`                  | Inline `[^id]` and `^[...]` footnote references as well as `[^id]:` footnote definitions.                                                                |
| `"tables"`                     | Markdown pipe tables.                                                                                                                                    |
| `/pattern/imsu`                | Regular expression patterns run last in order across remaining prose outside fenced, indented, and inline code spans.                                    |

**Default behavior and constraints:**

- YAML frontmatter is always removed, runs of `3` or more blank lines collapse to a single blank line, and surviving headings shift automatically inside `{% heading %}` blocks.
- Inline `` `◊ ...` `` expressions inside source and transcluded notes evaluate against their own source note's `this` context.
- Live `rhizome` codeblocks strip embedded `rhizome` and `rhizome-sample` fences so live views do not nest; one-time templates preserve unexcluded fences and add `from "<source-note-path>"` automatically when `from` is absent so `this` stays bound to the original note.
- `| content` runs inside `rhizome` and `rhizome-sample` codeblocks only—not inside inline `` `◊ ...` `` spans or inside filter arguments such as `| where: (@item | content ...)`. Enrich records first with `| content: "*" as prose` and then filter, map, or tabulate `prose`.

**Example:**

```liquid
{%- query chapters -%}
  file.parent == "Documentation/Examples"
{%- endquery -%}
{%- assign withProse = query.chapters | content: "*" as prose, exclude: ["title", "comments", "properties"] -%}
{{ withProse | pick: (@item | wikilink) as Note, (prose | words | size) as Words | table }}
```

Result: renders a two-column table listing each note link alongside its cleaned prose word count.

**Related:** [[Reference/Filter syntax|Filter syntax]], [[Reference/Glossary|Glossary]].

> [!note] Retired filters and forms
> Standard Liquid and earlier pre-release filters `agg`, `merge`, `prune`, `body`, `locations`, `find`, `compact`, `percent`, `int`, `subpath`, `extension`, `segments`, `push`, `pop`, `shift`, `unshift`, `sample`, `url_decode`, `uri: mode: "decode"`, `wikilink` `embed: true`, `content` `heading:` / `language:`, `slug` options, `heading` `as` aliases, and two-argument `where: k, v` / `reject: k, v` / `has: k, v` are retired:
>
> - For note body extraction, section slicing, and record enrichment, use `| content` (passing section names positionally and language-specific code exclusions via `exclude: ["```<lang>"]`).
> - For totals, bucket summaries, cross-tabulations, and running totals, use `| sum`, `| avg`, `| min`, `| max`, `| group` rollups (`sum:`, `count:`, `avg:`, `min:`, `max:`), `| pivot`, or `| cumulative`.
> - For percentages, localized numbers, and integer rounding, use `| number: style: "percent"` (or infix `val / total * 100 | round: 1`), `| number`, and `| round`, `| floor`, or `| ceil`.
> - For note, image, PDF, or Canvas embeds, use `| embed` instead of `wikilink` with `embed: true`.
> - For note provenance across an array of notes, read `.locations` directly and flatten (`query.notes.locations.tags | flatten`).
> - For link subpaths, file extensions, and path segments, read `.subpath`, `file.extension`, and `| path | split: "/"`.
> - For single-match lookup and null removal, use `| where: (...) | first` and `| where: (@item is not null)`.

---

## Editor autocomplete

While editing Markdown notes in Live Preview or Source mode, Rhizome provides inline autocomplete popups for expressions, Lucide icons, and theme colors:

| What you type                                      | Where it triggers                                                   | What selecting an item inserts                                                                        |
| :------------------------------------------------- | :------------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------- |
| `` `lo `` or `` `loz ``                            | Note prose, headings, lists, callouts, and Markdown table cells     | `` `◊ ` `` with the cursor placed inside the inline expression.                                       |
| `` `ic ``, `` `ico ``, or `` `icon <search> ``     | Note prose, headings, lists, callouts, and Markdown table cells     | `` `◊ "<icon>" \| icon` `` (automatically escaping the pipe as `\|` inside Markdown table cells).     |
| `icon` or `icon <search>`                          | Start of an expression inside `` `◊ ...` `` or `rhizome` codeblocks | `"<icon>" \| icon` (or `"<icon>" \\                                                                   | icon` inside a Markdown table inline expression). |
| `"<search>" \| icon`                               | Inside the quotes before `\| icon`                                  | Replaces the quoted name with the selected Lucide icon name.                                          |
| `color: ` or `color: "<search>"` inside `\| icon:` | After `color:` in an `\| icon:` filter                              | Inserts `"<token>"` with live theme-text and theme-color swatches (matching `"dimmed"` to `"muted"`). |

---

## Commands

Open the Obsidian Command Palette (`Ctrl+P` / `Cmd+P`) and search for **Rhizome**:

| Command                                  | When available                                                           | Behavior                                                                                                                                                                                                                                                                                    |
| :--------------------------------------- | :----------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Create new note from template**        | Always                                                                   | Runs the matching [[Reference/Glossary#Folder template\|folder template]] for the destination folder (or its nearest mapped parent folder) when configured; otherwise opens the template picker.                                                                                            |
| **Create new note from chosen template** | Always                                                                   | Always opens the template picker to choose a template from `<Rhizome folder>/templates/`, even when the destination folder has a [[Reference/Glossary#Folder template\|folder template]].                                                                                                   |
| **Create new note from unresolved link** | Cursor inside an unresolved internal Markdown note link                  | Creates the missing `.md` note from a single-note template (using any matching [[Reference/Glossary#Folder template\|folder template]] for the destination folder, or opening the template picker).                                                                                         |
| **Insert from template**                 | Active Markdown editor                                                   | Prompts you to choose an eligible template (containing at least one block without `{% target %}`), evaluates it across every active cursor or selection in one undo step, and applies any companion `{% target %}` notes and `{% frontmatter %}` updates (never applying folder templates). |
| **Insert inline expression**             | Active Markdown editor                                                   | Inserts an inline `◊` expression wrapper at the cursor with autocomplete.                                                                                                                                                                                                                   |
| **Collect template inputs**              | Active note in `<Rhizome folder>/templates/`, `partials/`, or `layouts/` | Runs `{% prompt %}` and `{% suggest %}` modals in memory so live previews display `@input` answers and simulated `@created` notes without creating or editing vault files.                                                                                                                  |
| **Reset template preview inputs**        | Active template, partial, or layout with stored preview inputs           | Clears the stored preview answers for the active file and refreshes its open previews.                                                                                                                                                                                                      |

### Creating notes from unresolved links

**Purpose:** Create a missing `.md` note directly from an unresolved `[[WikiLink]]` or `[Label](Path/To%20Note.md)` link using a Rhizome template so the link resolves in place.

**Ways to run:**

- **Click or tap:** Select an unresolved internal Markdown note link in Reading view or collapsed Live Preview (on desktop or mobile).
- **Modifier click:** `Cmd+Click` (`Ctrl+Click` on Windows and Linux) an unresolved link in Source mode or when your cursor is already inside an expanded link in Live Preview (a plain click inside an expanded link moves the cursor without running a template).
- **Editor context menu:** Right-click an unresolved link to select **Create new note from unresolved link**. When the destination folder matches a [[Reference/Glossary#Folder template|folder template]], the menu also offers **Create new note from unresolved link with chosen template** to open the template picker directly.
- **Command Palette:** Place the cursor inside an unresolved link and run **Create new note from unresolved link**.

**Default behavior and constraints:**

- **Destination path:** Path-qualified links (`[[Projects/Sub/Note]]` or `[Spec](Docs/Spec%20Note.md)`) create that exact `.md` path, reusing the capitalization of any existing parent folders on disk and creating missing subfolders automatically. Bare links (`[[Note]]`) combine `<Note>.md` with **Default new-note folder** and **Fallback new-note folder**.
- **Single-note templates only:** The template picker lists only templates that create one note—either one or more blocks without `{% target %}` (joined with a blank line) or a single `{% target %}` block (whose `{% target %}` tag is ignored so the note is created at the link's exact path). Multi-note templates are omitted; if a [[Reference/Glossary#Folder template|folder template]] points to a multi-note or missing template, Rhizome shows a notice and opens the template picker.
- **Fallback when you have no single-note templates:** If `<Rhizome folder>/templates/` contains no eligible single-note templates and no folder template matches, clicking or tapping an unresolved link delegates to Obsidian's built-in new-note creation without showing an error. Running **Create new note from unresolved link** from the Command Palette or editor context menu shows an explanatory notice instead.
- **Links ignored by Rhizome:** Embeds (`![[...]]` and `![...](...)`), external URLs (`https://`, `mailto:`, `obsidian://`), same-note links (`[[#Heading]]`, `[[#^block-id]]`, `[Section](#heading)`), and non-Markdown file links (`.canvas`, `.base`, `.pdf`, images, audio, video, and other attachments) are left to Obsidian.
- **No numeric `" 1"` suffixes:** Rhizome never renames the destination note with `" 1"` when creating from an unresolved link. If an existing file blocks a parent folder or a folder already exists at the target `.md` path, Rhizome shows a notice and makes zero changes to your vault.
- **Tab focus:** Follows the template's fence option (`active` focuses the new note and places any `{% cursor %}` selections, `closed` saves the note on disk without opening a tab, and omitting both opens the note in a background tab while keeping your current note focused).

---

## Settings

Configure Rhizome under **Settings → Rhizome**:

| Setting                                          | Default                          | Description                                                                                                                                                                                                                                                |
| :----------------------------------------------- | :------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Rhizome folder**                               | `Rhizome`                        | Vault-relative root folder holding `templates/`, `partials/`, `layouts/`, and `logs/`. Notes inside this folder are excluded from vault queries.                                                                                                           |
| **Default new-note folder**                      | **Notebook Navigator selection** | Highest-priority location used when creating new notes from templates (**Notebook Navigator selection**, **Obsidian Files setting**, **Active note folder**, or **Fallback folder**, falling back down the list in order).                                 |
| **Fallback new-note folder**                     | `Vault root (/)`                 | Vault-relative folder used when higher-priority folder sources do not resolve to a location (leave empty or enter `/` for the vault root; non-existent subfolders are created when a template saves a note).                                               |
| **Folder templates**                             | _(empty)_                        | Maps non-root vault folders (sorted naturally) to templates in `<Rhizome folder>/templates/`. Subfolders inherit their deepest mapped parent folder; if a mapped template is later moved or deleted, Rhizome shows a notice and opens the template picker. |
| **Excluded folders**                             | _(empty)_                        | Vault folders excluded from indexing and queries (sorted in natural folder order).                                                                                                                                                                         |
| **Rebuild index**                                | _(button)_                       | Clears the cached metadata index and re-scans all notes in the vault.                                                                                                                                                                                      |
| **Diagnostics → Write diagnostic logs to vault** | Off                              | Writes local troubleshooting logs to `<Rhizome folder>/logs/` (reminding you on startup if left enabled).                                                                                                                                                  |
| **Diagnostics → Reveal log folder**              | _(button)_                       | Reveals the logs folder in Notebook Navigator or Obsidian's file explorer.                                                                                                                                                                                 |
| **Diagnostics → Clear logs**                     | _(button)_                       | Deletes all diagnostic log files and removes the empty `logs/` folder.                                                                                                                                                                                     |
