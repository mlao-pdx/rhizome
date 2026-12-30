# How codeblocks power live views and templates

In Rhizome, live dashboards inside your everyday notes and reusable note generators inside `<Rhizome folder>/templates/` are not two separate file formats. Both are standard Markdown notes containing fenced `rhizome` (or `rhizome-sample`) codeblocks—and **where the note lives in your vault** determines whether a codeblock renders a live view or generates files on demand.

See [Codeblocks and inline expressions](../reference/codeblocks-and-inline-expressions.md) for fence syntax and [One-time template tags](../reference/one-time-template-tags.md) for `{% target %}`, `{% frontmatter %}`, `{% prompt %}`, and multi-block invocation rules.

---

## Viewing never writes; commands write on demand

The foundational safety guarantee across Rhizome is simple: **opening, viewing, or switching panes on a note never creates, edits, or deletes vault files.**

- **In normal vault notes:** Every [`rhizome`](../reference/codeblocks-and-inline-expressions.md#rhizome-codeblock) codeblock and [`` `◊ ...` `` inline expression](../reference/codeblocks-and-inline-expressions.md#inline-expression) renders a read-only live view inside Obsidian's DOM. When you edit a property or check off a task elsewhere in your vault, open views refresh automatically in memory while your raw `.md` file on disk stays untouched. One-time tags ([`{% target %}`](../reference/one-time-template-tags.md#target), [`{% frontmatter %}`](../reference/one-time-template-tags.md#frontmatter), [`{% prompt %}`](../reference/one-time-template-tags.md#prompt), [`{% cursor %}`](../reference/one-time-template-tags.md#cursor)) are ignored inside normal vault notes so pasting a template snippet into a regular note can never overwrite files by accident.
- **In `<Rhizome folder>/templates/`:** Opening a template note directly renders an **in-memory simulated preview**—showing you the staged target path, staged YAML frontmatter, and rendered body without writing anything to disk. You can even run [**Collect template inputs**](../reference/commands-and-settings.md#collect-template-inputs) from the Command Palette to test `{% prompt %}` and [`{% suggest %}`](../reference/one-time-template-tags.md#suggest) branches interactively before ever creating a real note.
- **When you invoke a template command:** Files are created or updated **only** when you explicitly trigger [**Create new note from template**](../reference/commands-and-settings.md#create-new-note-from-template), [**Create new note from chosen template**](../reference/commands-and-settings.md#create-new-note-from-chosen-template), [**Insert from template**](../reference/commands-and-settings.md#insert-from-template), or [**Create new note from unresolved link**](../reference/commands-and-settings.md#create-new-note-from-unresolved-link). Canceling an input modal (`Escape`) aborts the run cleanly with zero vault changes.

---

## Why templates are Markdown notes with codeblocks inside them

Many template plugins treat an entire `.md` file in your templates folder as raw template code—meaning every word in the file gets stamped into your new note, and you cannot document _how_ the template works inside the file itself.

Rhizome flips that design: inside `<Rhizome folder>/templates/`, `partials/`, and `layouts/`, **only the `rhizome` (and `rhizome-sample`) codeblocks execute** when the template, partial, or layout runs. Everything outside those codeblocks—YAML frontmatter, headings, explanatory prose, usage notes, and non-Rhizome example fences—is ignored during execution.

````markdown
# Weekly Review Template

Creates `Reviews/YYYY-Www.md` and rolls up completed tasks from the current ISO week.

```rhizome active
{%- query done_this_week -%}
  tasks { done and ended in @thisweek }
{%- endquery -%}
{%- target ("Reviews/" | append: (@today | date: "YYYY-[W]WW")) -%}
{%- frontmatter "review" as type, @today as created -%}
# Week {{ @today | date: "WW, YYYY" }}

Completed across {{ query.done_this_week | size }} notes:

{{ query.done_this_week | list: (@item | wikilink) }}
{% cursor %}
```
````

That structure gives you three practical benefits:

1. **Self-documenting templates and partials:** You can explain required parameters, folder mappings, and design choices in normal Markdown prose right above the codeblock.
2. **Live inline debugging with `rhizome-sample` and `{% mock %}`:** Switching the block's opening fence to `rhizome-sample` (or adding `{% mock %}` inside a partial in `partials/` or a wrapper in `layouts/`) previews the output and query walkthrough live inside the template file itself—and `-sample` still runs normally when you invoke the template!
3. **Multi-note and companion workflows in one file:** A single template in `templates/` can hold multiple `rhizome` codeblocks—for example, a `closed` `{% target %}` block that creates a new task note on disk, followed by a second block without `{% target %}` that replaces your current editor selection with `{{ @created[0] | wikilink }}` in one undo step.

---

## How output adapts between live views and written Markdown

Because you write the same filters in both live dashboards and one-time templates, Rhizome automatically adapts each filter's output to fit the destination:

| Feature                                 | In a live view (`rhizome` / `` `◊ ...` ``)                    | Written to disk by a one-time template                                                                            |
| :-------------------------------------- | :------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------------------- |
| **`\| icon` and `\| smallcaps`**        | Renders theme-aware inline SVG or styled small-caps spans     | Writes clean `` `◊ "..." \| icon` `` or `` `◊ "..." \| smallcaps` `` spans (no raw `<svg>` or `<span>` HTML)      |
| **Uncertain `~...~` ranges & plots**    | Renders live sparklines, micro-bars, and interactive charts   | Freezes scenario distributions via `\| dist` / `\| cmp` inline expressions so the saved note stays self-contained |
| **`\| content` transclusion**           | Strips nested `rhizome` blocks to prevent infinite live loops | Preserves nested `rhizome` blocks and pins `from "<source-path>"` so copied blocks keep resolving accurately      |
| **Inline `` `◊` `` inside pipe tables** | Evaluates directly inside the rendered table                  | Escapes unescaped `\|` pipes as `\\                                                                               | ` automatically so Markdown table columns never split on disk |

Notes inside `<Rhizome folder>` (`Rhizome/` by default) are also excluded from vault queries and `{% export %}` indexing automatically, so sample frontmatter or mock tasks inside your templates never pollute live dashboards in the rest of your vault.
