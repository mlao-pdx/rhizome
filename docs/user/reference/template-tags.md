# Template tags

These tags work across live `rhizome` codeblocks, `rhizome-sample` workbenches, and one-time templates. For tags specific to creating or updating notes (`{% target %}`, `{% frontmatter %}`, `{% cursor %}`, `{% prompt %}`, `{% suggest %}`), see [One-time template tags](one-time-template-tags.md).

---

## Core tags and script blocks

| Tag or construct                                                                     | Purpose                                                                                                                                                                                                                                                                                              |
| :----------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{% query <name> [, cutoff: <N>] %}...{% endquery %}`                                | Runs a vault query and stores matched notes in `query.<name>` (default cutoff `5000`; `cutoff: 0` disables the limit).                                                                                                                                                                               |
| `{% if <cond> %} / {% elsif <cond> %} / {% else %} / {% endif %}`                    | Conditional branching (use `{% if not (...) %}` for negated conditions; uncertain conditions split active branches into `[!uncertain]` callouts or inline pills—see [Uncertain values and forecasting](uncertain-values-and-forecasting.md#conditional-scenario-selection-choose-and-uncertain-if)). |
| `{% case <expr> %} / {% when <val> %} / {% endcase %}`                               | Multi-branch value matching.                                                                                                                                                                                                                                                                         |
| `{% for <item> in <list> %}...{% endfor %}`                                          | Loops over an array with `@loop` counters, `{% break %}`, and `{% continue %}`.                                                                                                                                                                                                                      |
| `{% assign <var> = <expr> %}` / `{% capture <var> %}...{% endcapture %}`             | Stores a value or rendered block in a local variable.                                                                                                                                                                                                                                                |
| `{% export <expr> [as <path>] %}` / `{% import <path> [as <var>] %}`                 | Publishes a top-level derived value from a `rhizome` codeblock or imports an exported value or namespace group into scope (see [Exports and imports](exports-and-imports.md)).                                                                                                                       |
| `{% echo <expr> %}`                                                                  | Outputs an expression (useful inside `{% rhizome %}` script blocks).                                                                                                                                                                                                                                 |
| `{% render "partial", key: <expr> %}`                                                | Renders the single `rhizome` (or `rhizome-sample`) codeblock in `<Rhizome folder>/partials/<name>.md` inside an isolated variable scope (`this`, `query`, and `@*` stay accessible).                                                                                                                 |
| `{% layout "frame", key: <expr> %}` / `{% block <name> %}...{% endblock %}`          | Wraps template output in the single `rhizome` (or `rhizome-sample`) codeblock from `<Rhizome folder>/layouts/<name>.md`.                                                                                                                                                                             |
| `{% heading <level \| "demote" \| "promote"> %}...{% endheading %}`                  | Adjusts heading levels produced by `\| heading` and `\| content` relative to the surrounding section.                                                                                                                                                                                                |
| `{% callout [<type> [, <title>]] [, fold: "open" \| "closed"] %}...{% endcallout %}` | Wraps rendered content in an Obsidian `> [!type]` callout (defaulting to `note`, with `+` for `"open"`, `-` for `"closed"`, and nested callout support).                                                                                                                                             |
| `{% raw %}...{% endraw %}`                                                           | Outputs `{{` and `{%` characters literally without evaluating them.                                                                                                                                                                                                                                  |
| `{% # comment text %}`                                                               | Inline template or query comment that produces zero output.                                                                                                                                                                                                                                          |
| `{% rhizome ... %}`                                                                  | Multi-line script tag allowing tagless lines (`assign`, `export`, `import`, `echo`, `if`, `for`, `query ... endquery`, and `#` comments).                                                                                                                                                            |

!!! note "Retired Liquid tags"

    Standard Liquid's `{% unless %}`, `{% comment %}...{% endcomment %}`, `{% include %}`, `{% liquid %}`, `{% cycle %}`, `{% tablerow %}`, `{% increment %}`, and `{% decrement %}` are retired in favor of `{% if not (...) %}`, `{% # ... %}`, `{% render %}`, `{% rhizome %}`, and `{% for %}` with `@loop`.

---

## Loops, callouts, and `{% rhizome %}` script blocks

### Self-contained example

````markdown
```rhizome
{%- rhizome
  # Compute summary lines without repeating tag delimiters
  assign milestones = ["Alpha", "Beta", "GA"]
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

```liquid
{% render "project-card", item: note, showStatus: true %}
{% layout "report-shell" %}{% block body %}...{% endblock %}
```

### Structure and authoring rules

- **One fenced codeblock per file:** Every note in `<Rhizome folder>/partials/` or `<Rhizome folder>/layouts/` must contain one closed `rhizome` (or `rhizome-sample`) fenced codeblock. Notes with zero or multiple Rhizome codeblocks—or an unclosed fence—report an error in the editor and in any template that loads them.
- **Self-documenting notes:** YAML frontmatter, headings, prose, Obsidian comments, and non-Rhizome code fences (such as ` ```liquid ` or ` ```markdown ` examples) outside that single codeblock are ignored when `{% render %}` or `{% layout %}` loads the file.
- **Standalone preview:** Opening a partial or layout note directly in Obsidian previews its codeblock as a simulated new note (`rhizome-sample` opens the full sample workbench). Adding `from "<vault-relative-path>"` or `active` / `closed` on a partial or layout fence applies only while viewing that file directly—callers strip those fence options so the caller's `this`, `{% target %}`, and tab focus stay intact.
- **Isolated local scope:** `{% render %}` runs in an isolated variable scope: pass caller variables explicitly as `key: <expr>`, while `this`, `query`, and `@*` values remain available automatically.
- **Picker exclusion:** Partials and layouts do not appear in the template picker for **Create new note from template**, **Create new note from unresolved link**, or **Insert from template** (only notes in `<Rhizome folder>/templates/` appear there).

### Multi-note partial example

**Note: `Rhizome/partials/project-card.md`**

````markdown
---
description: Compact bullet row for a project note
---

# Project card partial

```rhizome-sample from "Projects/Atlas"
- {{ item | wikilink }} ({{ item.properties.status | default: "open" }})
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
{% render "project-card", item: p %}
{% endfor -%}
```
````

**Rendered output:**

```markdown
- [[Projects/Atlas|Atlas]] (active)
```

**Related:** [Partial](glossary.md#partial), [Layout](glossary.md#layout), [Reading sample walkthroughs](../explanation/reading-sample-walkthroughs.md).
