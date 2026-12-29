# Template tags

These tags work across live `rhizome` codeblocks, `rhizome-sample` workbenches, and one-time templates. For tags specific to creating or updating notes (`{% target %}`, `{% frontmatter %}`, `{% cursor %}`, `{% prompt %}`, `{% suggest %}`), see [One-time template tags](one-time-template-tags.md).

---

## Core tags and script blocks

Tags (`{% ... %}`) control query execution, branching, looping, variable bindings, cross-note exports/imports, and reusable partials or layouts. Adding `-` inside a tag delimiter (`{%-` or `-%}`) trims surrounding blank lines and whitespace from the rendered output:

| Tag or construct                                                                          | Purpose                                                                                                                                                                                                                                                                                              |
| :---------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{% query <name> [, cutoff: <N>] %}...{% endquery %}`                                     | Runs a vault query in a root note or template and stores matched notes in `query.<name>` (default cutoff `5000`; `cutoff: 0` disables the limit; not allowed inside `partials/` or `layouts/`).                                                                                                      |
| `{% if <cond> %} / {% elsif <cond> %} / {% else %} / {% endif %}`                         | Conditional branching (use `{% if not (...) %}` for negated conditions; uncertain conditions split active branches into `[!uncertain]` callouts or inline pills—see [Uncertain values and forecasting](uncertain-values-and-forecasting.md#conditional-scenario-selection-choose-and-uncertain-if)). |
| `{% for <item> in <list> %}...{% endfor %}`                                               | Loops over an array with `@loop` counters, `{% break %}`, and `{% continue %}`.                                                                                                                                                                                                                      |
| `{% assign <expr> [as <var>], ... %}` / `{% capture <var> %}...{% endcapture %}`          | Stores one or more values (including nested `meta.status` paths and omitted-`as` property shorthand) or a rendered block in local variables.                                                                                                                                                         |
| `{% mock <expr> [as <var>], ... %}`                                                       | Declares standalone preview inputs inside `<Rhizome folder>/partials/` or `layouts/`; skipped with zero cost when invoked by a caller via `{% render %}` or `{% layout %}`.                                                                                                                          |
| `{% export <expr> [as <path>] %}` / `{% import <path> [as <var>] %}`                      | Publishes a top-level derived value from a `rhizome` codeblock or imports an exported value or namespace group into scope (see [Exports and imports](exports-and-imports.md)).                                                                                                                       |
| `{% echo <expr> %}`                                                                       | Outputs an expression (useful inside `{% rhizome %}` script blocks).                                                                                                                                                                                                                                 |
| `{% render "partial" [, <expr> [as <var>], ...] %}`                                       | Renders the single `rhizome` (or `rhizome-sample`) codeblock in `<Rhizome folder>/partials/<name>.md` inside an isolated variable scope (`this`, `query`, and `@*` stay accessible).                                                                                                                 |
| `{% layout "frame" [, <expr> [as <var>], ...] %}` / `{% block <name> %}...{% endblock %}` | Wraps template output in the single `rhizome` (or `rhizome-sample`) codeblock from `<Rhizome folder>/layouts/<name>.md` (or disables wrapping with `{% layout none %}`).                                                                                                                             |
| `{% heading <level \| "demote" \| "promote"> %}...{% endheading %}`                       | Adjusts heading levels produced by `\| heading` and `\| content` relative to the surrounding section.                                                                                                                                                                                                |
| `{% callout [<type> [, <title>]] [, fold: "open" \| "closed"] %}...{% endcallout %}`      | Wraps rendered content in an Obsidian `> [!type]` callout (defaulting to `note`, with `+` for `"open"`, `-` for `"closed"`, and nested callout support).                                                                                                                                             |
| `{% raw %}...{% endraw %}`                                                                | Outputs `{{` and `{%` characters literally without evaluating them.                                                                                                                                                                                                                                  |
| `{% # comment text %}`                                                                    | Inline template or query comment that produces zero output.                                                                                                                                                                                                                                          |
| `{% rhizome ... %}`                                                                       | Multi-line script tag allowing tagless lines (`assign`, `mock`, `export`, `import`, `echo`, `if`, `for`, `render`, `layout`, `query ... endquery`, and `#` comments).                                                                                                                                |

---

## Loops, callouts, and `{% rhizome %}` script blocks

Combine `{% rhizome %}` script blocks with `{% callout %}` and `{% for %}` when computing variables and formatting structured Markdown blocks:

### Self-contained example

````markdown
```rhizome
{%- rhizome
  # Compute summary lines without repeating tag delimiters
  assign ["Alpha", "Beta", "GA"] as milestones
-%}
{%- callout "tip", "Release stages", fold: "open" -%}
{%- for stage in milestones %}
{{ @loop.index }}. **{{ stage }}**{% if @loop.last %} (final){% endif %}
{%- endfor %}
{%- endcallout -%}
```
````

**Rendered output:**

```markdown
> [!tip]+ Release stages
> 1. **Alpha**
> 2. **Beta**
> 3. **GA** (final)
```

---

## Reusable partials and layouts

**Purpose:** Share snippets across templates and live codeblocks (`<Rhizome folder>/partials/`) or wrap output in a common outer frame (`<Rhizome folder>/layouts/`) while documenting each file in normal Markdown.

**Syntax:**

```text
{% assign 42 as count, this.properties.owner, (items | sort: .due) as ordered %}
{% mock this as item, "compact" as opts.mode %}
{% render "project-card", note as item, showStatus, "compact" as opts.mode %}
{% layout "report-shell", "Q4 Summary" as header.title %}{% block body %}...{% endblock %}
{% layout none %}
```

### Structure, `{% mock %}`, and parameter rules

- **Unified `<expr> [as <var>]` bindings and dynamic bracket keys:** `{% assign %}`, `{% mock %}`, `{% render %}`, and `{% layout %}` all bind values using `<expr> [as <var>]`. Wrap sub-expressions with `|` filter pipes or operators in parentheses `(...)`. When `<expr>` is a variable or property path (`showStatus`, `this.properties.owner`), omitting `as` binds the final property segment (`showStatus`, `owner`). Dotted and quoted paths (`opts.mode`, `meta["q4 goal"]`) build nested records automatically. In runtime-shaping positions (`{% assign %}`, `{% mock %}`, `{% frontmatter %}`, `| pick:`, `| cumulative:`, `| group:`, `| table:`, and `| list:`), target paths after a static root identifier also accept computed `[<expr>]` segments (`as scores[slot | lower]`, `as byDate[@today]`, `as items[idx]`): on plain objects they write string, number, or date keys, and on existing arrays they update slot `0..length - 1` on a fresh copy without mutating shared arrays (safely skipping missing keys or out-of-bounds indices with a `Things to Check` notice in `rhizome-sample`; use `| concat:` to append new elements). Fixed-contract constructs (`{% export %}`, `{% import %}`, `{% render %}`, `{% layout %}`, `{% prompt %}`, `{% suggest %}`, `| lookup:`, `| inside:`, `| encloses:`, and `| content:`) require static target paths known before execution.
- **One fenced codeblock per file:** Every note in `<Rhizome folder>/partials/` or `<Rhizome folder>/layouts/` must contain one closed `rhizome` (or `rhizome-sample`) fenced codeblock. Notes with zero or multiple Rhizome codeblocks—or an unclosed fence—report an error in the editor and in any template that loads them.
- **Presentation-only (`{% query %}` stays in the root):** Partials and layouts format data passed to them and cannot declare `{% query %}` blocks of their own. Declare `{% query <name> %}` in the root note or template (`query.<name>` stays readable inside partials and layouts, or pass slices via `{% render %}`) or read shared vault values via `@import.<path>`.
- **Self-documenting notes:** YAML frontmatter, headings, prose, Obsidian comments, and non-Rhizome code fences (such as ` ```markdown ` or ` ```text ` examples) outside that single codeblock are ignored when `{% render %}` or `{% layout %}` loads the file.
- **Standalone preview and `{% mock %}`:** Opening a partial or layout note directly in Obsidian previews its codeblock standalone (`rhizome-sample` opens the full sample workbench). Inside `partials/` and `layouts/` (and nowhere else), `{% mock <expr> [as <var>], ... %}` supplies realistic preview inputs while viewing that file directly—with or without `from "<vault-relative-path>"` and during **Collect template inputs**—and is skipped completely when a caller invokes the file via `{% render %}` or `{% layout %}`.
- **Isolated vs. shared scope and call-site checks:** `{% render %}` runs in an isolated variable scope (`this`, `query`, and `@*` stay accessible), while `{% layout %}` shares the caller's outer variables. On `{% render %}`, omitting a parameter read inside the partial without a `| default:` or `{% if %}` guard reports an error; on both `{% render %}` and `{% layout %}`, passing an argument name that is neither read nor declared in `{% mock %}` highlights a warning so parameter typos stand out immediately.
- **Picker exclusion:** Partials and layouts do not appear in the template picker for **Create new note from template**, **Create new note from unresolved link**, or **Insert from template** (only notes in `<Rhizome folder>/templates/` appear there).

### Multi-note partial example

**Note: `Rhizome/partials/project-card.md`**

````markdown
---
description: Compact bullet row for a project note
---

# Project card partial

```rhizome-sample from "Projects/Atlas"
{%- mock this as item, true as showStatus -%}
- {{ item | wikilink }}{% if showStatus %} ({{ item.properties.status | default: "open" }}){% endif %}
```
````

**Note: `Projects/Atlas.md`**

```markdown
---
tags: [project]
status: active
---
```

**Caller block:**

````markdown
```rhizome
{%- query projects -%}
  #project
{%- endquery -%}
{%- for p in query.projects -%}
{% render "project-card", p as item, true as showStatus %}
{% endfor -%}
```
````

**Rendered output:**

```markdown
- [[Projects/Atlas|Atlas]] (active)
```

**Related:** [Partial](glossary.md#partial), [Layout](glossary.md#layout), [Mock value](glossary.md#mock-value), [Reading sample walkthroughs](../explanation/reading-sample-walkthroughs.md).
