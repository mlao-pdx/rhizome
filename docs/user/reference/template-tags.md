# Template tags

Tags (`{% ... %}`) control query execution, conditional branching, loops, variable bindings, reusable partials and layouts, and multi-line script blocks across live [`rhizome`](codeblocks-and-inline-expressions.md#rhizome-codeblock) views, [`rhizome-sample`](codeblocks-and-inline-expressions.md#rhizome-sample-codeblock) workbenches, and one-time templates. Adding `-` inside a tag delimiter (`{%-` or `-%}`) trims surrounding blank lines and whitespace (see [**Toggle template whitespace trimming**](commands-and-settings.md#toggle-template-whitespace-trimming)).

For note-creation and interactive tags ([`{% target %}`](one-time-template-tags.md#target), [`{% frontmatter %}`](one-time-template-tags.md#frontmatter), [`{% cursor %}`](one-time-template-tags.md#cursor), [`{% prompt %}`](one-time-template-tags.md#prompt), [`{% suggest %}`](one-time-template-tags.md#suggest)), see [One-time template tags](one-time-template-tags.md). For cross-note publishing ([`{% export %}`](exports-and-imports.md#export), [`{% import %}`](exports-and-imports.md#import)), see [Exports and imports](exports-and-imports.md). Browse every tag, filter, and command alphabetically in the [A–Z lookup index](lookup-index.md).

---

## `{% query %}`

Selects matching vault notes from Rhizome's in-memory index using [query syntax](query-syntax.md) and binds the matched note array to `query.<name>`.

```text
{% query <name> [, cutoff: <integer>] %}
  <query conditions>
{% endquery %}
```

- **Parameters and options:**
  - `<name>` _(required identifier):_ Non-reserved variable key exposed on `query.<name>`. Duplicate query names within the same block report an error.
  - `cutoff:` _(optional non-negative integer, default `5000`):_ Maximum matched notes forwarded into template rendering (`cutoff: 0` disables the limit; when truncated, Rhizome prepends a warning callout naming the query and line).
  - Empty body: Selecting with an empty query body matches every indexed note in the vault up to `cutoff:` (flagged in `rhizome-sample`).
- **Surfaces and limits:**
  - Allowed at root level inside normal vault notes and `<Rhizome folder>/templates/` (including `query <name> ... endquery` inside a root [`{% rhizome %}`](#rhizome) block).
  - **Disallowed** inside `<Rhizome folder>/partials/` and `layouts/` (which are presentation-only, though `query.<name>` declared by the root caller remains readable) and **disallowed** inside [`{% for %}`](#for) loops.
  - Queries that depend on `this`, `@input`, or an upstream `query.<other>` run automatically in topological wave order.

````markdown
```rhizome
{%- query active_projects, cutoff: 100 -%}
  #project and .status == "active"
{%- endquery -%}
Matched: {{ query.active_projects | size }}
```
````

**Rendered output** (with `2` matching `#project` notes):

```markdown
Matched: 2
```

**See also:** [Query syntax](query-syntax.md), [How queries, tags, and templates fit together](../explanation/select-vs-shape.md), [`query` keyword](variables-and-system-values.md#reserved-keywords-this-and-query).

---

## `{% if %}`

Evaluates one or more boolean, comparison, or uncertain conditions in order (`if`, optional `elsif` branches, optional `else` fallback) and renders the matching branch—or splits uncertain conditions (`0% < odds < 100%`) into scenario-weighted `[!uncertain]` callouts or inline badges.

```text
{% if <condition> %}
  ...
{% elsif <condition> %}
  ...
{% else %}
  ...
{% endif %}
```

- **Input, output, and parameters:**
  - Uses Rhizome's four-state condition rules: missing and mistyped properties do **not** match `!=` or `not (...)` unless guarded with `?` or `is null` / `is invalid`. Negate conditions with `{% if not (...) %}`.
  - **Uncertain conditions (`0% < odds < 100%`):** Block-level `if` emits native Obsidian `[!uncertain]` callouts (expanded `> [!uncertain|true]+ <pct>%` when `>= 50%`, collapsed `> [!uncertain|false]- <pct>%` when `< 50%`); single-line inline `if` emits compact scenario pills. `0%` and `100%` short-circuit cleanly to the winning branch.
- **Surfaces and limits:** Allowed in `rhizome` and `rhizome-sample` codeblocks (and as `if ... elsif ... else ... endif` inside [`{% rhizome %}`](#rhizome)). Not available inside inline `` `◊ ...` `` spans (use [`| choose`](filters-dates-numbers-and-math.md#choose) there).

````markdown
```rhizome
{%- assign "review" as stage -%}
{%- if stage == "done" -%}
Complete
{%- elsif not (stage == "draft") -%}
In review
{%- else -%}
Drafting
{%- endif -%}
```
````

**Rendered output:**

```markdown
In review
```

**See also:** [`| choose`](filters-dates-numbers-and-math.md#choose), [Uncertain `[!uncertain]` callout blocks](uncertain-visualizations-and-drivers.md#uncertain-uncertain-callout-blocks), [How missing and invalid properties behave](../explanation/missing-and-invalid-values.md).

---

## `{% for %}`

Iterates in order over an array or integer range (`a..b`), binding each item to `<item>` and exposing `@loop` counters and neighbors (`index`, `index0`, `rindex`, `rindex0`, `first`, `last`, `length`, `prev`, `next`, `parentloop`) with optional `{% else %}` empty fallback, [`{% break %}`](#break), and [`{% continue %}`](#continue).

```text
{% for <item> in <collectionExpr> %}
  ...
{% else %}
  <rendered when collection is empty or null>
{% endfor %}
```

- **Parameters and behavior:**
  - `<item>` _(required writable identifier):_ Loop variable name (cannot overwrite `this`, `query`, or `@*`).
  - `<collectionExpr>` _(required):_ Array, note collection, or integer range (`1..5`). Wrap filter pipelines in parentheses: `{% for p in (query.projects | sort: .due asc | slice: 0, 5) %}` (use [`| reverse`](filters-select-and-order.md#reverse) and [`| slice`](filters-select-and-order.md#slice) rather than trailing loop modifiers). `null` or empty collections render the optional `{% else %}` branch.
- **Surfaces and limits:** Allowed in all codeblocks (and as `for <item> in <expr> ... endfor` inside [`{% rhizome %}`](#rhizome)). Looping directly over a `~...~` uncertain range is rejected (loop bounds must be deterministic). [`{% query %}`](#query), [`{% export %}`](exports-and-imports.md#export), [`{% prompt %}`](one-time-template-tags.md#prompt), and [`{% suggest %}`](one-time-template-tags.md#suggest) are disallowed inside `for` loops.

````markdown
```rhizome
{%- for step in (1..3 | reverse) %}
{{ @loop.index }}. Countdown {{ step }}
{%- endfor %}
```
````

**Rendered output:**

```markdown
1. Countdown 3
2. Countdown 2
3. Countdown 1
```

**See also:** [`{% break %}`](#break), [`{% continue %}`](#continue), [`@loop`](variables-and-system-values.md#read-only-system-values).

---

## `{% break %}`

Exits the innermost enclosing [`{% for %}`](#for) loop immediately, skipping the rest of the current iteration and all remaining items.

```text
{% break %}
```

- **Parameters and limits:** Takes zero arguments. Valid inside `{% for %}...{% endfor %}` (and as bare `break` inside [`{% rhizome %}`](#rhizome)); has no effect outside a loop.

````markdown
```rhizome
{%- for n in 1..5 -%}
{%- if n == 3 %}{% break %}{% endif -%}
{{ n }}
{%- endfor -%}
```
````

**Rendered output:**

```markdown
12
```

**See also:** [`{% for %}`](#for), [`{% continue %}`](#continue).

---

## `{% continue %}`

Skips the remainder of the current [`{% for %}`](#for) iteration and advances immediately to the next item in the loop.

```text
{% continue %}
```

- **Parameters and limits:** Takes zero arguments. Valid inside `{% for %}...{% endfor %}` (and as bare `continue` inside [`{% rhizome %}`](#rhizome)).

````markdown
```rhizome
{%- for n in 1..4 -%}
{%- if n == 2 %}{% continue %}{% endif -%}
{{ n }}
{%- endfor -%}
```
````

**Rendered output:**

```markdown
134
```

**See also:** [`{% for %}`](#for), [`{% break %}`](#break).

---

## `{% assign %}`

Evaluates one or more expressions from left to right and stores them in local variables, nested object paths, or copy-on-write array slots using `<expr> [as <varPath>]`.

```text
{% assign <expr> [as <varPath>], ... %}
```

- **Parameters and behavior:**
  - Wrap any `<expr>` containing `|` pipes or binary/unary operators in parentheses `(...)`, such as `{% assign (items | size) as total %}`.
  - **Omitted-`as` shorthand:** When `<expr>` is a variable or property path (`this.properties.owner`), omitting `as` binds its leaf segment (`owner`). Literals, classifier selectors, and parenthesized expressions require `as <varPath>`.
  - **Nested and dynamic bracket paths:** Dotted paths (`meta.owner`) create nested records automatically; dynamic bracket segments after a static root (`as scores[slot | lower]`, or `as arr[idx]` on existing array indices `0 <= idx < arr.length`) update a fresh copy without mutating shared arrays (skipping out-of-bounds indices with a `Things to Check` warning in `rhizome-sample`).
- **Surfaces and limits:** Cannot overwrite `this`, `query`, `@*`, or forbidden prototype keys (`__proto__`, `constructor`, `prototype`). Produces zero Markdown output.

````markdown
```rhizome
{%- assign "Atlas" as meta.title, [10, 20] as counts -%}
{%- assign 99 as counts[1] -%}
{{ meta.title }}: {{ counts | join: ", " }}
```
````

**Rendered output:**

```markdown
Atlas: 10, 99
```

**See also:** [`{% capture %}`](#capture), [`{% mock %}`](#mock), [Hints and tips — Creating nested records](hints-and-tips.md#how-do-i-create-an-object-literal-and-why-do-i-see-object-object).

---

## `{% capture %}`

Renders everything between `{% capture <var> %}` and `{% endcapture %}` into a string and stores it in `<var>` without writing to the block's output.

```text
{% capture <ident> %}
  <template content>
{% endcapture %}
```

- **Parameters and limits:** `<ident>` must be a single writable variable name (not a dotted path or reserved keyword). Captures honor the active render output budget (`3.25 MiB` interactive; `8–16 MiB` long-form). Available in outer templates and inside [`{% rhizome %}`](#rhizome) (`capture <ident> ... endcapture`).

````markdown
```rhizome
{%- capture badge -%}[Status: {{ "active" | upper }}]{%- endcapture -%}
Project {{ badge }}
```
````

**Rendered output:**

```markdown
Project [Status: ACTIVE]
```

**See also:** [`{% assign %}`](#assign), [`{% echo %}`](#echo).

---

## `{% mock %}`

Declares realistic preview-only variable bindings inside `<Rhizome folder>/partials/` and `<Rhizome folder>/layouts/` so standalone previews work when you open the partial or layout directly, while doing nothing when a caller invokes the file via [`{% render %}`](#render) or [`{% layout %}`](#layout).

```text
{% mock <expr> [as <varPath>], ... %}
```

- **Parameters and behavior:** Uses the exact same `<expr> [as <varPath>]` binding rules (including nested paths and dynamic bracket keys) as [`{% assign %}`](#assign). Declared `<varPath>` names also power call-site parameter validation on `{% render %}` and `{% layout %}`.
- **Surfaces and limits:** Strictly restricted to notes inside `<Rhizome folder>/partials/` and `<Rhizome folder>/layouts/`; using `{% mock %}` in a normal vault note or `<Rhizome folder>/templates/` reports a syntax error. Skipped at zero runtime cost during caller `{% render %}` / `{% layout %}` execution.

**Note: `Rhizome/partials/badge.md`**

````markdown
```rhizome
{%- mock "Atlas" as label, "active" as state -%}
**{{ label }}** ({{ state }})
```
````

**Rendered output** (when viewing `Rhizome/partials/badge.md` directly):

```markdown
**Atlas** (active)
```

**See also:** [`{% render %}`](#render), [`{% layout %}`](#layout), [Mock value](glossary.md#mock-value).

---

## `{% echo %}`

Evaluates an expression or filter pipeline and writes the result directly to the rendered output—matching `{{ <expr> }}` inside tag-based or [`{% rhizome %}`](#rhizome) script blocks.

```text
{% echo <expr> [| <filter> ...] %}
```

- **Parameters and limits:** Accepts a single expression with optional `|` filter stages (no `as` clause). Empty or `null` results emit `""`. Especially useful inside `{% rhizome ... %}` where `{{ ... }}` delimiters are omitted.

````markdown
```rhizome
{%- rhizome
  assign ["Ada", "Grace"] as authors
  echo authors | sentence
-%}
```
````

**Rendered output:**

```markdown
Ada and Grace
```

**See also:** [`{% rhizome %}`](#rhizome), [Inline expression](codeblocks-and-inline-expressions.md#inline-expression).

---

## `{% render %}`

Loads and renders the single fenced codeblock from `<Rhizome folder>/partials/<name>.md` inside an isolated local variable scope, passing explicit `<expr> [as <varPath>]` arguments.

```text
{% render "<partialPath>" [, <expr> [as <varPath>], ...] %}
```

- **Parameters and behavior:**
  - `"<partialPath>"` _(required string or expression):_ Path relative to `<Rhizome folder>/partials/` (`.md` optional). Surrounding prose and fence flags (`from`, `active`, `closed`) on the partial file are ignored.
  - `<expr> [as <varPath>]` _(optional repeatable bindings):_ Static target paths bound in the partial's isolated scope (omitting `as` on `this.properties.owner` or `item` uses the final segment). Outer local `assign` variables are **not** inherited, while `this`, `query`, and `@*` remain accessible.
- **Surfaces and limits:** Target partial must contain **exactly `1` closed** `rhizome` or `rhizome-sample` codeblock and `0` `{% query %}` blocks. Omitting an unguarded parameter read by the partial reports an error; passing an unused parameter name highlights a warning (with a 1-click typo fix).

**Note: `Rhizome/partials/project-card.md`**

````markdown
```rhizome
{%- mock this as item, true as showStatus -%}
- {{ item | wikilink }}{% if showStatus %} ({{ item.properties.status | default: "open" }}){% endif %}
```
````

**Caller block** (with **Note: `Projects/Atlas.md`** having `tags: [project]`, `status: active`):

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

**See also:** [`{% mock %}`](#mock), [`{% layout %}`](#layout), [Partial](glossary.md#partial).

---

## `{% layout %}`

Wraps the current template's rendered output inside the single fenced codeblock from `<Rhizome folder>/layouts/<name>.md` (or disables layout wrapping with `{% layout none %}`), filling named [`{% block %}`](#block) slots.

```text
{% layout "<layoutPath>" [, <expr> [as <varPath>], ...] %}
{% layout none %}
```

- **Parameters and behavior:**
  - `"<layoutPath>"` or bare `none`: Relative path inside `<Rhizome folder>/layouts/` (`.md` optional), or `none` to disable wrapping.
  - `<expr> [as <varPath>]` _(optional repeatable static bindings):_ Evaluates and binds layout variables; unlike [`{% render %}`](#render), layouts also share the caller's outer variable scope.
- **Surfaces and limits:** Must appear at the top level of a codeblock. Target layout file must contain **exactly `1` closed** codeblock and `0` `{% query %}` blocks. Body storage respects the active render output budget.

**Note: `Rhizome/layouts/report-shell.md`**

````markdown
```rhizome
{%- mock "Summary" as headerTitle -%}
# {{ headerTitle }}

{% block body %}Default body{% endblock %}
```
````

**Caller block:**

````markdown
```rhizome
{%- layout "report-shell", "Q4 Review" as headerTitle -%}
{%- block body -%}All milestones green.{%- endblock -%}
```
````

**Rendered output:**

```markdown
# Q4 Review

All milestones green.
```

**See also:** [`{% block %}`](#block), [`{% mock %}`](#mock), [Layout](glossary.md#layout).

---

## `{% block %}`

Defines a named replaceable content slot inside a layout file (`<Rhizome folder>/layouts/`)—or supplies replacement content for that slot inside a template using [`{% layout %}`](#layout).

```text
{% block <slotName> %}
  <default or replacement content>
{% endblock %}
```

- **Parameters and limits:** `<slotName>` is a single identifier (`body`, `sidebar`, `footer`). When no `{% layout %}` is active (such as when previewing a layout standalone), `{% block %}` renders its inner content in place. Supported in outer templates and inside [`{% rhizome %}`](#rhizome) (`block <slotName> ... endblock`).

````markdown
```rhizome
{%- block summary -%}Standalone default summary.{%- endblock -%}
```
````

**Rendered output:**

```markdown
Standalone default summary.
```

**See also:** [`{% layout %}`](#layout).

---

## `{% heading %}`

Sets or shifts the contextual Markdown heading level (`1..6`, `"demote"`, or `"promote"`) inherited by [`| heading`](filters-render-and-charts.md#heading) and [`| content`](filters-reshape-and-content.md#content) inside its body.

```text
{% heading <1..6 | "demote" | "promote"> %}
  ...
{% endheading %}
```

- **Parameters and behavior:**
  - Accepts an integer `1` through `6` (setting the exact base heading level) or `"demote"` (`+1` deeper, e.g. `H2` → `H3`) / `"promote"` (`-1` shallower, e.g. `H3` → `H2`).
  - By default, a codeblock starts from the level of the nearest Markdown heading above it in the host note (`0` when above all headings, so `"demote"` produces `H1`).
- **Surfaces and limits:** Logical depth tracks cleanly across nested `{% heading %}` tags and multi-block new-note templates; emitted `#` headings clamp to `1..6` (with `| heading` falling back to nested bullets past `H6`). Disallowed around [`{% export %}`](exports-and-imports.md#export).

````markdown
```rhizome
{%- heading 2 -%}
{{ "Overview" | heading }}
{%- heading "demote" -%}
{{ "Details" | heading }}
{%- endheading -%}
{%- endheading -%}
```
````

**Rendered output:**

```markdown
## Overview
### Details
```

**See also:** [`| heading`](filters-render-and-charts.md#heading), [`| content`](filters-reshape-and-content.md#content).

---

## `{% callout %}`

Wraps rendered inner Markdown inside an Obsidian `> [!type]` callout block, prefixing every interior line (including nested callouts and blank lines) with `>` while keeping [`{% cursor %}`](one-time-template-tags.md#cursor) offsets exact.

```text
{% callout [<typeExpr> [, <titleExpr>]] [, fold: "open" | "closed"] %}
  <body Markdown>
{% endcallout %}
```

- **Parameters and options:**
  - `<typeExpr>` _(optional string, default `"note"`):_ Callout identifier such as `"note"`, `"tip"`, `"warning"`, `"info"`, or `"uncertain"`.
  - `<titleExpr>` _(optional string/scalar):_ Custom header title placed after `[!type][+/-]`.
  - `fold:` _(optional `"open"` or `"closed"`):_ Appends `+` (expanded foldable) for `"open"` or `-` (collapsed foldable) for `"closed"`; omitting `fold:` emits a static non-foldable `> [!type]` header.
- **Surfaces and limits:** Available in outer templates and inside [`{% rhizome %}`](#rhizome) (`callout ... endcallout`). Disallowed around [`{% export %}`](exports-and-imports.md#export).

````markdown
```rhizome
{%- callout "tip", "Quick check", fold: "open" -%}
Verify all links before publishing.
{%- endcallout -%}
```
````

**Rendered output:**

```markdown
> [!tip]+ Quick check
> Verify all links before publishing.
```

**See also:** [`{% cursor %}`](one-time-template-tags.md#cursor), [Uncertain `[!uncertain]` callout blocks](uncertain-visualizations-and-drivers.md#uncertain-uncertain-callout-blocks).

---

## `{% raw %}`

Emits literal `{{`, `}}`, `{%`, and `%}` text without parsing or evaluating tags or expressions inside its body, and protects literal pipes in one-time template output.

```text
{% raw %}...{% endraw %}
```

- **Parameters and limits:** Takes zero arguments and supports whitespace-trimming dashes (`{%- raw -%}...{%- endraw -%}`). Available in outer template mode only (not inside [`{% rhizome %}`](#rhizome) script blocks, since `raw` preserves literal delimiters).

````markdown
```rhizome
Literal syntax: {% raw %}{{ this.file.basename }}{% endraw %}
```
````

**Rendered output:**

```markdown
Literal syntax: {{ this.file.basename }}
```

**See also:** [`{% # %}` inline comment](#inline-comment).

---

## `{% # %}` inline comment

Writes an author-only comment inside a template or [`{% query %}`](#query) block that produces zero rendered output and never appears in the final note.

```text
{% # comment text %}
{%- # multi-line or whitespace-trimmed comment -%}
```

- **Parameters and limits:** Everything between `#` and `%}` is ignored by the evaluator (must not contain `%}` inside the comment body). Inside [`{% rhizome %}`](#rhizome) script blocks, write `# comment` at the start of a line instead. Toggle comments quickly with [**Toggle block comment**](commands-and-settings.md#toggle-block-comment).

````markdown
```rhizome
{%- # Internal reminder: keep sorted by due date -%}
Ready
```
````

**Rendered output:**

```markdown
Ready
```

**See also:** [**Toggle block comment**](commands-and-settings.md#toggle-block-comment), [`{% rhizome %}`](#rhizome).

---

## `{% rhizome %}`

Opens a multi-line, delimiter-free script tag where each line is a Rhizome tag statement (`assign`, `mock`, `export`, `import`, `target`, `frontmatter`, `prompt`, `suggest`, `cursor`, `echo`, `render`, `layout`, `if ... endif`, `for ... endfor`, `capture ... endcapture`, `heading ... endheading`, `callout ... endcallout`, `block ... endblock`, `query <name> ... endquery`, and `#` comments) without repeating `{% ... %}` on every line.

```text
{% rhizome
  # Line comment
  assign "Atlas" as title
  echo title
%}
```

- **Parameters and behavior:**
  - Single-tag form closed by `%}` (or `-%}`)—**never** `{% endrhizome %}` (pressing `Enter` inside `{% rhizome %}` expands it with `%}` automatically).
  - Statements spanning multiple lines continue automatically across balanced `(...)` parentheses, `[...]` brackets, and trailing `,`, `|`, `:`, `and`, or `or` tokens.
- **Surfaces and limits:** Outer template mode only (cannot nest `rhizome` inside `rhizome`, and [`{% raw %}`](#raw) stays an outer-template tag).

````markdown
```rhizome
{%- rhizome
  # Build stages and output a numbered callout
  assign ["Alpha", "Beta", "GA"] as stages
  callout "info", "Milestones", fold: "open"
    for stage in stages
      echo (@loop.index | append: ". " | append: stage | append: "\n")
    endfor
  endcallout
-%}
```
````

**Rendered output:**

```markdown
> [!info]+ Milestones
> 1. Alpha
> 2. Beta
> 3. GA
```

**See also:** [`{% assign %}`](#assign), [`{% echo %}`](#echo), [**Toggle block comment**](commands-and-settings.md#toggle-block-comment).
