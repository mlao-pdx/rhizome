# Sets, ranges, and intervals

Rhizome uses one shared set of operators—`in`, `contains`, `overlaps`, and `==` / `!=`—across `[...]` lists, note collections (`tags`, `aliases`, `cssclasses`, multi-value properties), numeric `a..b` ranges, and calendar date windows (`2026-Q4`, `@thisweek`, `(@today - 7d)..@today`).

Every operator below works identically inside `{% query %}` blocks, collection filters (`| where:`, `| reject:`, `| has:`), conditionals (`{% if %}`), and inline `` `◊ ...` `` expressions.

---

## Operator summary by value shape

`==`, `in` / `contains`, and `overlaps` test distinct relationships depending on whether you compare sets, numeric ranges, date windows, or text:

| Expression                                | Meaning                                                                                     | Example                               |
| :---------------------------------------- | :------------------------------------------------------------------------------------------ | :------------------------------------ |
| `x in [...]` / `[...] contains x`         | Scalar `x` matches at least one item in the list.                                           | `.status in ["active", "review"]`     |
| `setA in setB` / `setB contains setA`     | Every non-empty item in `setA` appears in `setB` (subset / superset).                       | `["work", "q4"] in tags`              |
| `setA == setB`                            | `setA` and `setB` contain the exact same distinct items (`[]` equals `[]`).                 | `tags == ["project", "active"]`       |
| `setA overlaps setB`                      | `setA` and `setB` share at least one item in common.                                        | `tags overlaps ["urgent", "blocked"]` |
| `n in low..high` / `low..high contains n` | Number (or narrower numeric range) falls inside `[low, high]`.                              | `.priority in 1..3`                   |
| `r1 overlaps r2` (numeric)                | Two numeric ranges share at least one number (`r1.low <= r2.high` and `r2.low <= r1.high`). | `1..5 overlaps 5..10`                 |
| `d in window` / `window contains d`       | Date or timestamp `d` falls completely inside `window`.                                     | `file.created in @today`              |
| `d1 == d2`                                | Both dates or periods have identical start and end boundaries.                              | `.due == @today`                      |
| `w1 overlaps w2` (date/time)              | Two date or time windows share at least one instant.                                        | `.sprint overlaps 2026-Q4`            |
| `sub in text` / `text contains sub`       | Case-sensitive substring match on plain text.                                               | `"sync" in .summary`                  |

---

## List literals (`[...]`) and note collections

Write square-bracket `[...]` lists directly in queries and templates—including strings, numbers, dates, booleans, property paths, and `[[WikiLink]]` note targets:

- **Trailing commas are allowed:** `["draft", "active",]`
- **WikiLinks inside lists:** Both `[ [[Atlas]], [[Beacon]] ]` and compact `[[[Atlas]], [[Beacon]]]` parse each `[[...]]` item as a note link inside an outer list.
- **No nested lists in queries:** Lists inside `{% query %}` are flat one-dimensional sets; nested `[[1, 2]]` lists report a syntax error.
- **Mixed-type lists:** A single-type list such as `[1, 2, 3]` checks that the compared property is compatible with numbers. A mixed list such as `[1, "high"]` compares each item against compatible values without marking non-matching types as errors.

### Multi-note set example

**Note: `Projects/Atlas.md`**

```markdown
---
tags: [project, q4, active]
status: active
lead: '[[Ada Lovelace]]'
---
```

**Note: `Projects/Borealis.md`**

```markdown
---
tags: [project, backlog]
status: draft
lead: '[[Grace Hopper]]'
---
```

**Query block:**

````markdown
```rhizome
{%- query focus -%}
  tags contains ["project", "q4"]
  and .status in ["active", "review"]
  and .lead in [[[Ada Lovelace]], [[Alan Turing]]]
{%- endquery -%}
{{ query.focus | list: (@item | wikilink) }}
```
````

**Rendered output:**

```markdown
- [[Projects/Atlas|Atlas]]
```

---

## Numeric ranges (`a..b`)

Write `low..high` without spaces around `..` to represent a closed numeric interval `[low, high]`:

- **Containment (`in` / `contains`):** `5 in 1..10` and `2..8 in 1..10` are `true` (decimals such as `5.5 in 1..10` also match because `1..10` is a continuous range, not a pre-expanded integer list).
- **Exact bounds (`==`):** `1..10 == 1..10` is `true`, whereas `5 == 1..10` is `false` (and raises a warning suggesting `5 in 1..10`).
- **Looping and filter pipelines on integer ranges:** Whenever both endpoints are whole integers (`1..12`, `-5..5`, up to `10,000` steps), `low..high` works directly in `{% for n in 1..5 %}` **and** across collection, projection, rollup, and sampling filters (`| map:`, `| pick:`, `| where:`, `| reject:`, `| has:`, `| unique`, `| window`, `| sort`, `| group:`, `| cumulative:`, `| pivot:`, `| sum`, `| avg`, `| min`, `| max`, `| size`, `| first`, `| last`, `| reverse`, `| slice:`, `| concat:`, `| list`, `| sentence`, `| spawn`, and `| draw`), binding `@item` to each integer and `@index` to `0..count - 1`. Non-integer endpoints such as `1.5..4.5` stay continuous intervals on `in`, `overlaps`, `| min`, and `| max`, and report a clear hint (`Use integer endpoints '1..5' ... or '~1.5, 4.5~'`) if piped into sequence-only filters or `{% for %}`.
- **Reversed endpoints:** Writing `10..1` is rejected with a fix suggestion (`Use 1..10`).

---

## Date windows, spacing, and range precedence

Unspaced `..` binds tighter than `*`, `/`, `%`, and `+`, `-`, and binary `+` and `-` always require spaces on both sides:

- **Spaced date math:** Write `@today - 7d`, `@today + 2w`, and `2026-12-01 + 14d` (compact `@today-7d` and `@today+7d` are syntax errors).
- **Parenthesize shifted range endpoints:** Because `..` binds tighter than `+` and `-`, wrap arithmetic endpoints in parentheses:

```text
(@today - 7d)..@today
@today..(@today + 14d)
```

### Multi-note date-window example

**Note: `Sprints/Sprint 18.md`**

```markdown
---
tags: [sprint]
window: 2026-12-10..2026-12-24
---
```

**Note: `Sprints/Sprint 16.md`**

```markdown
---
tags: [sprint]
window: 2026-11-01..2026-11-14
---
```

**Query block (evaluated on `2026-12-17`):**

````markdown
```rhizome
{%- query active_sprints -%}
  #sprint and .window overlaps (@today - 7d)..(@today + 7d)
{%- endquery -%}
{{ query.active_sprints | list: (@item | wikilink) }}
```
````

**Rendered output:**

```markdown
- [[Sprints/Sprint 18|Sprint 18]]
```

**Related:** [Query syntax](query-syntax.md), [Nullable comparison operators](nullable-operators.md), [Why intervals and sets separate `==`, `in`, and `overlaps`](../explanation/intervals-and-containment.md).
