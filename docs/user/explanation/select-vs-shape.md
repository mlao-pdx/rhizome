# How queries, tags, and templates fit together

In many Obsidian setups, querying your vault and templating new notes live in two separate plugins with incompatible syntax—one language for dashboards and tables, and another for creating notes, prompts, and frontmatter. Rhizome unifies both jobs around a single division of labor: **queries select notes from your vault index**, and **templates shape those notes into Markdown**.

See [Query syntax](../reference/query-syntax.md) for the complete query operator catalog, [Template tags](../reference/template-tags.md) for tag reference, and [How filter pipelines shape data](filter-pipelines.md) for step-by-step pipeline transformations.

---

## Tags (`{% ... %}`) vs. expressions (`{{ ... }}`) vs. filters (`|`)

If you are coming from plain Markdown, Dataview, or Templater, the first thing you notice in a `rhizome` codeblock is two kinds of curly-brace delimiters alongside vertical `|` pipes. Each delimiter answers a different question:

````markdown
```rhizome-sample
{%- query active_projects -%}
  #project and .status == "active"
{%- endquery -%}
{%- assign (query.active_projects | size) as total -%}

Active projects ({{ total }}):

{{ query.active_projects
   | sort: .due asc
   | pick: (@item | wikilink) as Project, .owner as Owner, .due as Due
   | table }}
```
````

### Tags (`{% ... %}`): control flow, queries, and actions

Tags never print a value by themselves (except [`{% echo %}`](../reference/template-tags.md#echo)). Instead, they set up data or control how the template runs:

- **Selecting vault notes:** [`{% query %}`](../reference/template-tags.md#query) searches the in-memory vault index and binds the matched notes to `query.<name>`.
- **Structuring output and variables:** [`{% assign %}`](../reference/template-tags.md#assign) and [`{% capture %}`](../reference/template-tags.md#capture) save intermediate values; [`{% if %}`](../reference/template-tags.md#if) and [`{% for %}`](../reference/template-tags.md#for) branch or loop when prose layout requires it; [`{% callout %}`](../reference/template-tags.md#callout), [`{% heading %}`](../reference/template-tags.md#heading), [`{% render %}`](../reference/template-tags.md#render), and [`{% layout %}`](../reference/template-tags.md#layout) wrap or reuse Markdown sections.
- **Sharing or writing notes:** [`{% export %}`](../reference/exports-and-imports.md#export) and [`{% import %}`](../reference/exports-and-imports.md#import) share computed values across notes in memory, while one-time tags ([`{% target %}`](../reference/one-time-template-tags.md#target), [`{% frontmatter %}`](../reference/one-time-template-tags.md#frontmatter), [`{% prompt %}`](../reference/one-time-template-tags.md#prompt), [`{% suggest %}`](../reference/one-time-template-tags.md#suggest), [`{% cursor %}`](../reference/one-time-template-tags.md#cursor)) create or update notes when you invoke a template command.

Adding `-` inside either side of a tag (`{%-` or `-%}`) strips surrounding blank lines and indentation so control tags do not leave accidental empty paragraphs in your Markdown output (toggleable via [**Toggle template whitespace trimming**](../reference/commands-and-settings.md#toggle-template-whitespace-trimming)).

### Expressions (`{{ ... }}` and `` `◊ ...` ``): output values

Double curly braces `{{ ... }}` inside a [codeblock](../reference/codeblocks-and-inline-expressions.md#rhizome-codeblock)—and [`` `◊ ...` `` inline spans](../reference/codeblocks-and-inline-expressions.md#inline-expression) in normal note prose—evaluate a value or pipeline and insert the result directly into the rendered Markdown. Anything outside `{% ... %}` and `{{ ... }}` inside a codeblock is ordinary Markdown text emitted verbatim.

### Filters (`| name`): transform data left to right

Whenever an expression contains `|`, the value on the left flows into the filter on the right (`value | filterA | filterB`). Instead of writing nested loops to sort, group, total, and format a table, you chain readable steps from raw notes down to finished Markdown.

---

## Why selection (`{% query %}`) and shaping (`|`) stay separate

Keeping vault selection inside `{% query %}` and presentation inside `{{ query.<name> | ... }}` solves three recurring pain points in growing vaults:

1. **Fast index scans first, rich formatting second:** `{% query %}` runs directly against Rhizome's cached vault index—evaluating `#tags`, `.property` comparisons, `in` calendar windows, `->` link hops, and `search(...)` phrases before any Markdown rendering begins. Always narrow notes inside `{% query %}` rather than running an empty query and filtering your entire vault later.
2. **One query can feed multiple views:** Because `query.active_projects` is a normal list of note records in scope, a single query at the top of a dashboard can feed a summary count (`{{ query.active_projects | size }}`), a sensitivity forecast (`{{ query.active_projects | sum: .effort | plot }}`), and a sorted table (`{{ query.active_projects | sort: .due | table }}`) without scanning your vault three times.
3. **Reusable presentation in `partials/` and `layouts/`:** Partials and layouts cannot declare `{% query %}` blocks of their own. Keeping queries in the root note or template makes partials pure formatting building blocks that you can preview standalone with `{% mock %}` and reuse across both live dashboards and one-time note templates.

---

## One shared expression grammar everywhere

Although selection and shaping have distinct jobs, **you never have to learn two expression syntaxes**. The exact same operators, date anchors, and property rules work identically across `{% query %}`, `| where:` / `| reject:` / `| has:`, `{% if %}`, and `` `◊ ...` ``:

- **Same property and field paths:** `file.modified`, `prose.words`, `.status`, `."due date"`, and contextual `.(rating > clarity)` mean the same thing in a query and in a filter argument.
- **Same interval and set operators:** `file.modified in @thisyear..@today`, `.priority in 1..3`, and `tags overlaps ["work", "q4"]` work inside `{% query %}` and inside `| where: (...)` alike.
- **Same missing and invalid value safety:** Missing or mistyped optional properties stay out of `!=` and `<` matches in both queries and `| where:` unless you opt them in with `is missing`, `is null`, or a nullable `?` operator such as `.due ?<= @today` (see [How missing and invalid properties behave](missing-and-invalid-values.md)).

When passing an expression that uses operators or inner `|` pipes into a comma-separated tag or filter argument, wrap that sub-expression in parentheses `(...)`—for example, `| where: (.due <= @today + 7d)` or `{% assign (query.projects | size) as count %}`—so Rhizome knows where the expression ends and the next argument begins.
