# Hints and tips

Quick answers and copyable snippets for common authoring snags across queries, filter pipelines, templates, and inline Markdown containers. For conceptual background on how Rhizome works, see [How queries, tags, and templates fit together](../explanation/select-vs-shape.md) and [How missing and invalid properties behave](../explanation/missing-and-invalid-values.md).

---

## Records, lists, and blank lines

When building structured values or inspecting rendered output, these idioms keep records, arrays, and line breaks predictable.

### How do I create an object literal, and why do I see `[object Object]`?

Rhizome uses `[...]` for list literals (`{ ... }` is reserved for collection blocks such as `tasks { not done }`). Build nested records by writing dotted or bracketed `as` target paths in `{% assign %}` (or `{% mock %}` / `{% render %}`).

Printing a whole note, group bucket, or custom record directly (`{{ obj }}`) outputs `[object Object]` because it is still a structured record rather than Markdown text, and printing an unformatted array (`{{ items }}`) concatenates its elements directly. Pipe into `| json` to inspect exact fields while debugging, or read a field or terminal formatter (`{{ obj.one }}`, `{{ items | join: ", " }}`, `{{ project | wikilink }}`, `| table`, `| list`):

````markdown
```rhizome
{%- rhizome
  # Build a nested record via dotted `as` paths
  assign "thing" as obj.one,
    "foo" as obj.inner.one,
    "bar" as obj.inner.two
  assign ["Alpha", "Beta", "GA"] as items
-%}
{%- # Inspect record fields with | json; format arrays explicitly -%}
{{ obj | json }}

Stages: {{ items | join: ", " }}
```
````

**Rendered output:**

```markdown
{
  "one": "thing",
  "inner": {
    "one": "foo",
    "two": "bar"
  }
}

Stages: Alpha, Beta, GA
```

See [`{% assign %}`](template-tags.md#assign), [`| json`](filters-render-and-charts.md#json), and the [A–Z lookup index](lookup-index.md).

### Why are there extra blank lines in my rendered output?

Standalone `{% assign %}`, `{% if %}`, and `{% for %}` tag lines leave their surrounding line breaks in the output. Add `-` inside the delimiters (`{%- ... -%}`)—or run [**Toggle template whitespace trimming**](commands-and-settings.md#toggle-template-whitespace-trimming) from the Command Palette, or group consecutive statements inside one [`{%- rhizome ... -%}`](template-tags.md#rhizome) script block—to trim surrounding blank lines:

````markdown
```rhizome
{%- assign "Atlas" as projectTitle -%}
{%- if projectTitle -%}
Project: **{{ projectTitle }}**
{%- endif -%}
```
````

**Rendered output:**

```markdown
Project: **Atlas**
```

See [`{% rhizome %}`](template-tags.md#rhizome) and [**Toggle template whitespace trimming**](commands-and-settings.md#toggle-template-whitespace-trimming).

---

## Expressions, operators, and property names

Spacing, parentheses, and quoting resolve ambiguities between property names, math operators, and comma-separated arguments.

### Why did `a-b` or `@today+7d` fail to parse?

Because hyphens can appear inside property names and identifiers, binary `+` and `-` require spaces on both sides (`a - b`, `@today + 7d`). When shifting an endpoint of an unspaced `..` range, wrap the date arithmetic in parentheses:

````markdown
```rhizome
{%- query recent_notes -%}
  file.modified in (@today - 7d)..@today and (.score - 5) > 0
{%- endquery -%}
{{ query.recent_notes | size }}
```
````

See [Query syntax](query-syntax.md#dates-periods-and-relative-anchors).

### Why did passing a comparison or pipe into a filter or tag fail?

Inside comma-separated tag and filter arguments, wrap any sub-expression that uses comparison/math operators or inner `|` pipes in parentheses `(...)` so Rhizome knows where that argument ends:

````markdown
```rhizome
{%- query projects -%}
  #project
{%- endquery -%}
{%- assign (query.projects | where: (.due >= @today)) as upcoming -%}
{{ upcoming | pick: (@item | wikilink) as Project, .due as Due | table }}
```
````

See [`| pick`](filters-reshape-and-content.md#pick), [`| where`](filters-select-and-order.md#where), and [How queries, tags, and templates fit together](../explanation/select-vs-shape.md).

### How do I read a property whose name has spaces, punctuation, or `>`?

Quote the field name in leading-dot selectors (`."due date"`), or use bracket notation on variables (`this.properties["due date"]`, `assign 1 as meta["q4 goal"]`). For contextual classifiers (`rating > clarity`), wrap the classifier path in parentheses:

````markdown
```rhizome
- Due date: {{ this.properties["due date"] | default: "Unscheduled" }}
- Clarity: {{ this.(rating > clarity) | default: "Unrated" }}
```
````

See [Classifier syntax](classifier-syntax.md) and [Note and collection fields](note-and-collection-fields.md).

---

## Queries, dates, and property scope

Missing properties, calendar windows, and candidate-item selectors follow consistent rules across queries and pipelines.

### Why didn't `.status != "done"` match notes without a `status` property?

Notes where `status` is missing or blank are neither equal nor unequal—they stay unselected so unannotated notes in your vault do not flood `!=` or `not` results. Add `?` on the nullable side (`.status ?!= "done"`) to let missing or blank values pass, or check `.status is null` explicitly:

````markdown
```rhizome
{%- query open_items -%}
  #project and .status ?!= "done"
{%- endquery -%}
{{ query.open_items | list: (@item | wikilink) }}
```
````

See [Nullable comparison operators](nullable-operators.md) and [How missing and invalid properties behave](../explanation/missing-and-invalid-values.md).

### Why did `file.created == @today` match zero notes?

`file.created` and `file.modified` are minute-precision timestamps, while `@today` (and `2026-12` or `2026-Q4`) is a full calendar window. `==` checks exact boundary equality, whereas `in` checks whether a timestamp or date falls inside the window:

````markdown
```rhizome
{%- query created_today -%}
  file.created in @today
{%- endquery -%}
{{ query.created_today | list: (@item | wikilink) }}
```
````

See [Sets, ranges, and intervals](sets-and-intervals.md) and [Why intervals and sets separate ==, in, and overlaps](../explanation/intervals-and-containment.md).

### When do I write `.status` vs. `this.properties.status`?

Inside `{% query %}` and collection item filters (`| where:`, `| reject:`, `| sort:`, `| pick:`, `| group:`), leading-dot `.status` reads the **candidate note or item** currently being tested. In top-level `{{ ... }}` output, `{% if %}` conditions, or `` `◊ ...` `` inline spans, read the host note via `this.properties.status` (or `this.(...)`):

````markdown
```rhizome
{%- query peer_projects -%}
  #project and .status == this.properties.status and file.path != this.file.path
{%- endquery -%}
Same status ({{ this.properties.status }}): {{ query.peer_projects | size }}
```
````

See [Variables and system values](variables-and-system-values.md#reserved-keywords-this-and-query).

---

## Inline expressions, comments, and live updates

Obsidian's Markdown tables, `%%...%%` comment delimiters, and event-driven rendering have a few quick rules worth keeping handy.

### How do I type `◊` quickly, and why did `|` split my Markdown table column?

Type `` `lo `` or `` `loz `` anywhere in prose or a table cell and press **Enter** to expand `` `◊ ` `` with your cursor inside (or run **Insert inline expression**).

Inside a Markdown pipe table you type by hand, escape every filter pipe inside `` `◊ ...` `` as `\|` so Obsidian does not split the table cell on `|` (typing `` `ic `` or `icon` inside a table cell escapes the pipe automatically):

```markdown
| Note               | Modified                                    |
| :----------------- | :------------------------------------------ |
| `◊ this.file.name` | `◊ this.file.modified \| date: "YYYY-MM-DD"` |
```

See [Inline expression](codeblocks-and-inline-expressions.md#inline-expression).

### Why didn't my inline comment property index?

Check both ends of the `%%...%%` comment:

1. **No space after the opening `%%`:** Write `%%.owner:: Ada%%` or `%%!stage:: Beta%%`. A leading space (`%% .owner:: Ada %%`) marks a normal Obsidian comment rather than a Rhizome property.
2. **Leave a space after a trailing `%`:** Obsidian closes a comment on the first `%%` pair it encounters, so write `%%.progress:: 50% %%` (with a space before the closing `%%`) instead of `50%%%`.

See [Single inline properties](inline-properties.md#single-inline-properties).

### How do I debug a blank or unexpected block, and when does `@today` refresh?

Switch the opening fence from ` ```rhizome ` to ` ```rhizome-sample ` (or run **Toggle sample workbench** inside the block) to inspect a read-only **Sample preview** alongside plain-language **Template Walkthrough** and **Query** diagnostics.

Live blocks never run background timers or polling loops: `@today` and `@now` are pinned per render pass and update automatically when vault notes, metadata, or templates change (or when you reopen the note).

See [Reading sample walkthroughs](../explanation/reading-sample-walkthroughs.md).
