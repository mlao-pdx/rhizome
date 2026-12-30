# Filters: select, order, and window

These ten filters narrow, deduplicate, slice, combine, reorder, or attach neighbor context to lists **without changing the shape of each item**. Because note and task records pass through intact, built-in fields (`file.basename`, `tags`, `prose.words`) and user properties (`.due`, `.(rating > clarity)`) continue working in downstream filter stages.

Inside comma-separated filter arguments, wrap sub-expressions containing comparison/math operators or inner `|` pipes in parentheses `(...)`. Look up any filter alphabetically in the [A–Z lookup index](lookup-index.md), or read [How filter pipelines shape data](../explanation/filter-pipelines.md).

---

## `| where`

Keeps items in an array or integer range (`a..b`) whose condition evaluates to `true`, skipping `false`, missing (`null` / blank), and mistyped (`invalid`) items.

```text
{{ <items> | where: (<conditionExpr>) }}
```

- **Input, output, and parameters:**
  - Accepts an array or safe-integer range (`1..10`); non-array / `null` inputs return `[]`.
  - `<conditionExpr>` _(required, 1 positional argument; 2-argument `"key", "val"` is retired):_ Evaluated per item with `@item` bound to the current element, `@index` (`0..length - 1`), and `@prev` / `@next` when preceded by [`| window`](#window). Bare `.prop` reads `item.properties.prop` on notes or `item.prop` on records; uncertain comparisons match when `>= 50%` unless given an explicit `(cond) >= 80%` threshold.
- **Surfaces and limits:** Synchronous across codeblocks, inline `` `◊ ...` `` spans, and nested filter expressions. Async [`| content`](filters-reshape-and-content.md#content) and block-level [`| banner`](formatting-and-typography.md#banner) / [`| plot`](filters-render-and-charts.md#plot) cannot run inside `<conditionExpr>`. Preserves [`| window`](#window) neighbor links across surviving items.

````markdown
```rhizome
{{ [1, 2, 3, 4, 5] | where: (@item >= 3) | join: ", " }}
```
````

**Rendered output:**

```markdown
3, 4, 5
```

**See also:** [`| reject`](#reject), [`| has`](filters-group-and-summarize.md#has), [How missing and invalid properties behave](../explanation/missing-and-invalid-values.md).

---

## `| reject`

Keeps every item in an array or integer range that [`| where`](#where) would drop—retaining `false`, missing (`null` / blank), and `invalid` items so `where` and `reject` partition any list completely without losing unannotated notes.

```text
{{ <items> | reject: (<conditionExpr>) }}
```

- **Input, output, and parameters:** Accepts an array or safe-integer range (`a..b`); returns `[]` on `null` or non-arrays. Takes `1` positional `<conditionExpr>` (binding `@item`, `@index`, `@prev`, and `@next`).
- **Surfaces and limits:** Synchronous across codeblocks, inline `` `◊ ...` `` spans, and nested filter expressions; forwards [`| window`](#window) neighbor links.

````markdown
```rhizome
{{ ["active", null, "done"] | reject: (@item == "done") | json }}
```
````

**Rendered output:**

```markdown
[
  "active",
  null
]
```

**See also:** [`| where`](#where), [Nullable comparison operators](nullable-operators.md).

---

## `| inside`

Keeps spanned note items (`tasks`, `links`, `embeds`, `blocks`, `headings`) enclosed within at least one container span (such as filtered `headings`) in the same note—or attaches the nearest enclosing container onto each item when `as <field>` is supplied.

```text
{{ <spannedItems> | inside: <containersExpr> [, direct: <bool>] }}
{{ <spannedItems> | inside: <containersExpr> as <staticPath> [, direct: <bool>] }}
```

- **Input, output, and options:**
  - `<spannedItems>` / `<containersExpr>`: Single spanned item or (nested) array of spanned note items carrying source byte spans (`headings`, `tasks`, `links`, `embeds`, `blocks` from the same vault note). Non-spanned or `null` inputs return `[]`.
  - Without `as`: Filters `<spannedItems>` to items enclosed inside at least one container in `<containersExpr>`.
  - With `as <staticPath>`: Keeps all input items on a shallow copy and attaches the nearest (narrowest) enclosing container at `<staticPath>` (`null` when outside all containers; static path only, cannot overwrite built-in note keys).
  - `direct:` _(optional boolean, default `false`):_ Restricts matches to direct children where no narrower container from `<containersExpr>` sits in between.
- **Surfaces and limits:** Synchronous across codeblocks and inline `` `◊ ...` `` spans. Compares spans strictly within the same `filePath` (never across transcluded notes).

**Note: `Plan.md`**

````markdown
## Q1 Goals

- [ ] Ship schema

## Backlog

- [ ] Icebox cleanup

```rhizome
{%- assign (this.headings | where: (text == "Q1 Goals")) as q1 -%}
{{ this.tasks | inside: q1 | map: text | join: ", " }}
```
````

**Rendered output:**

```markdown
Ship schema
```

**See also:** [`| encloses`](#encloses), [Note and collection fields](note-and-collection-fields.md).

---

## `| encloses`

Keeps container spans (such as `headings`) that enclose at least one candidate item (`tasks`, `links`, `blocks`) in the same note—or attaches the array of enclosed items onto each container when `as <field>` is supplied.

```text
{{ <containers> | encloses: <itemsExpr> [, direct: <bool>] }}
{{ <containers> | encloses: <itemsExpr> as <staticPath> [, direct: <bool>] }}
```

- **Input, output, and options:**
  - Without `as`: Keeps containers in `<containers>` enclosing `>= 1` item from `<itemsExpr>`.
  - With `as <staticPath>`: Keeps all containers and attaches their enclosed items array (`[]` when none) at `<staticPath>` (static path only).
  - `direct:` _(optional boolean, default `false`):_ Matches or attaches only items whose narrowest enclosing container in `<containers>` is that exact container (preventing an `H1` from duplicating tasks already under a child `H2` in `<containers>`).
- **Surfaces and limits:** Synchronous across codeblocks and inline `` `◊ ...` `` spans; same-note spans only.

**Note: `Plan.md`** (using the `Q1 Goals` and `Backlog` headings above, where only `Q1 Goals` has an open `#urgent` task):

````markdown
```rhizome
{%- assign (this.tasks | where: (not done)) as openTasks -%}
{{ this.headings | encloses: openTasks as sectionTasks, direct: true | pick: text as Section, (sectionTasks | size) as Open | table }}
```
````

**Rendered output:**

```markdown
| Section  | Open |
| -------- | ---- |
| Q1 Goals | 2    |
| Backlog  | 1    |
```

**See also:** [`| inside`](#inside), [`| heading`](filters-render-and-charts.md#heading).

---

## `| sort`

Orders an array or integer range (`a..b`) by one or more key expressions using `@language`-aware natural sorting (`"Ch 2"` before `"Ch 10"`), placing missing, `null`, `""`, `[]`, and `invalid` values last regardless of `asc` or `desc`.

```text
{{ <items> | sort }}
{{ <items> | sort asc | desc }}
{{ <items> | sort: <keyExpr> [asc | desc], ... [, exact: <bool>] }}
```

- **Input, output, and options:**
  - Zero arguments (`| sort`) or bare direction (`| sort desc` / `| sort: @item desc`) sorts scalar items directly.
  - `<keyExpr> [asc | desc]` _(1 or more positional keys, default `asc` per key; do not quote property names):_ Evaluates `<keyExpr>` per item (`@item`, `@index`, `@prev`, `@next`). Uncertain values sort by median (`.p50`), then `.p95`, then `.p5`; semantic task priorities order `highest > high > medium > normal > low > lowest`.
  - `exact:` _(optional boolean, default `false`):_ Switches text comparison from case-insensitive natural numeric order to strict case-sensitive character code order.
- **Surfaces and limits:** Synchronous across codeblocks, inline `` `◊ ...` `` spans, and nested filter expressions. Stable on ties; forwards [`| window`](#window) neighbor links from original positions.

````markdown
```rhizome
{{ ["Ch 10", "Ch 2", "Ch 1"] | sort | join: ", " }}
```
````

**Rendered output:**

```markdown
Ch 1, Ch 2, Ch 10
```

**See also:** [`| reverse`](#reverse), [`file.nnOrder`](note-and-collection-fields.md#custom-note-order-filennorder).

---

## `| reverse`

Reverses the order of items in an array or integer range (`a..b`), returning a new array without mutating the input.

```text
{{ <items> | reverse }}
```

- **Input, output, and limits:** Accepts an array or safe-integer range (`1..4 | reverse` → `[4, 3, 2, 1]`); non-array / `null` inputs return `[]`. Takes zero arguments and works across all surfaces.

````markdown
```rhizome
{{ 1..4 | reverse | join: ", " }}
```
````

**Rendered output:**

```markdown
4, 3, 2, 1
```

**See also:** [`| sort`](#sort), [`| slice`](#slice).

---

## `| slice`

Extracts a contiguous sub-array (or substring) starting at `0`-based `<offset>` (negative offsets count from the end) with optional `<length>` (default `1`).

```text
{{ <itemsOrString> | slice: <offset> [, <length>] }}
```

- **Input, output, and parameters:**
  - Accepts an array, safe-integer range (`a..b`), or string.
  - `<offset>` _(required integer):_ `0`-based start index (`-2` starts two elements from the end).
  - `<length>` _(optional non-negative integer, default `1`):_ Number of elements or characters to keep (`| slice: 0, 5` keeps the first `5` items).
- **Surfaces and limits:** Synchronous across codeblocks, inline `` `◊ ...` `` spans, and nested filter expressions. Use `| slice` inside `{% for x in (items | slice: 0, 5) %}` instead of retired `limit`/`offset` loop keywords.

````markdown
```rhizome
{{ ["a", "b", "c", "d", "e"] | slice: 1, 3 | join: ", " }}
```
````

**Rendered output:**

```markdown
b, c, d
```

**See also:** [`| first`](filters-group-and-summarize.md#first), [`| last`](filters-group-and-summarize.md#last).

---

## `| unique`

Removes duplicate items in first-seen order across the whole item—or by an optional `<keyExpr>` evaluated per item.

```text
{{ <items> | unique }}
{{ <items> | unique: <keyExpr> }}
```

- **Input, output, and parameters:**
  - Accepts an array or integer range (`a..b`); `null` or non-arrays return `[]`.
  - `<keyExpr>` _(optional, at most `1` unquoted expression):_ Deduplicates items by canonical value equality (matching equivalent dates, durations, numbers, and case-sensitive strings while keeping the first matching item).
- **Surfaces and limits:** Synchronous across all surfaces; preserves [`| window`](#window) neighbor links. Calling `| unique` over raw unprojected uncertain values throws an error (sort or project a crisp property or `.p50` first).

````markdown
```rhizome
{{ ["ops", "dev", "ops", "qa"] | unique | join: ", " }}
```
````

**Rendered output:**

```markdown
ops, dev, qa
```

**See also:** [`| flatten`](filters-reshape-and-content.md#flatten), [`| map`](filters-reshape-and-content.md#map).

---

## `| concat`

Returns a new array combining the elements of `<leftItems>` followed by `<rightItems>`.

```text
{{ <leftItems> | concat: <rightItems> }}
```

- **Input, output, and parameters:**
  - Unwraps arrays and safe-integer ranges (`1..3 | concat: 4..5` → `[1, 2, 3, 4, 5]`).
  - `null` or missing inputs on either side are treated as `[]`; non-array scalars are wrapped as single-element `[scalar]` arrays—making `arr | concat: [newItem]` the canonical way to append to an array.
- **Surfaces and limits:** Synchronous across codeblocks, inline `` `◊ ...` `` spans, and nested filter expressions.

````markdown
```rhizome
{{ ["Alpha", "Beta"] | concat: ["GA"] | join: " -> " }}
```
````

**Rendered output:**

```markdown
Alpha -> Beta -> GA
```

**See also:** [`| flatten`](filters-reshape-and-content.md#flatten), [`{% assign %}`](template-tags.md#assign).

---

## `| window`

Pins each element's immediate sequence neighbors (`@prev` and `@next`, with `null` at sequence ends) onto a shallow copy of the array so downstream item filters (`where`, `reject`, `pick`, `map`, `group`, `cumulative`) can compare consecutive steps.

```text
{{ <items> | window }}
```

- **Input, output, and behavior:**
  - Takes zero arguments; accepts an array or safe-integer range (`a..b`), returning `[]` on `null` or non-arrays.
  - Downstream [`| where`](#where), [`| reject`](#reject), [`| sort`](#sort), and [`| unique`](#unique) forward the pinned `@prev` / `@next` references from when `| window` ran (re-pipe `| window` after `| sort` when you want neighbors in the newly sorted order).
- **Surfaces and limits:** Synchronous across all surfaces. Attaches neighbors via internal metadata without adding visible keys to [`| table`](filters-render-and-charts.md#table) or [`| json`](filters-render-and-charts.md#json).

````markdown
```rhizome
{{ [10, 14, 13, 20]
   | window
   | where: (@prev is not null and @item > @prev)
   | join: ", " }}
```
````

**Rendered output:**

```markdown
14, 20
```

**See also:** [`@prev` and `@next`](variables-and-system-values.md#read-only-system-values), [`| cumulative`](filters-reshape-and-content.md#cumulative).
