# Why intervals and sets separate `==`, `in`, and `overlaps`

In everyday conversation, _"created today"_ and _"created equals today"_ sound interchangeable. In a query language that works with timestamps, calendar months, numeric ranges, and multi-tag lists, overloading `==` to mean both **is identical to** and **falls inside** creates subtle bugs as soon as expressions compose.

Rhizome gives each relationship its own operator so every expression stays predictable:

- **`==`** means **exact equality** (same start and end boundaries, or the exact same set of items).
- **`in` / `contains`** means **containment** (a point or narrower window fits completely inside a broader range or set).
- **`overlaps`** means **shared intersection** (two windows share at least one instant, or two sets share at least one item).

---

## Why overloading `==` for containment breaks down

Every calendar expression in Rhizome represents a time window rather than a bare string:

- `2026-12-17T14:30` is a one-minute window (`14:30:00` to `14:31:00`).
- `@today` (`2026-12-17`) is a full local day (`00:00` to next midnight).
- `2026-Q4` spans October 1 through December 31.

If `A == B` meant _"window `A` fits inside window `B`"_, two expectations of equality would break immediately:

1. **Equality would stop being symmetric:** `@today == 2026-Q4` would be `true` (today fits inside Q4), while `2026-Q4 == @today` would be `false` (Q4 does not fit inside one day). Swapping the two sides of `==` would change the answer.
2. **Stored range properties could not distinguish exact match from sub-range:** Suppose a sprint note stores `window: 2026-12-01..2026-12-14` and a milestone note stores `window: 2026-12-05`. Asking `.window == 2026-12-01..2026-12-14` would match the single-day milestone alongside the two-week sprint, leaving no way to ask for the exact sprint window.

Separating `==` from `in` and `overlaps` removes both traps while making queries read like plain English.

---

## Choosing the right operator for dates and numeric ranges

Suppose today is `2026-12-17` and your vault has three notes:

**Note: `Logs/Morning Standup.md`**

```markdown
---
tags: [log]
logged: 2026-12-17T09:15
---
```

**Note: `Sprints/Sprint 18.md`**

```markdown
---
tags: [sprint]
window: 2026-12-10..2026-12-24
---
```

**Note: `Deadlines/Tax Filing.md`**

```markdown
---
tags: [deadline]
due: 2026-12-17
---
```

Compare how the three operators behave against `@today` (`2026-12-17`):

| Question you are asking                               | Query                     | What matches and why                                                                                                                |
| :---------------------------------------------------- | :------------------------ | :---------------------------------------------------------------------------------------------------------------------------------- |
| Which notes have a day-precision date equal to today? | `.due == @today`          | `Tax Filing.md` (`2026-12-17` has the exact same day boundaries as `@today`).                                                       |
| Which timestamps or dates fall inside today?          | `.logged in @today`       | `Morning Standup.md` (`09:15` sits inside `2026-12-17`).                                                                            |
| Which multi-day windows are active today?             | `.window overlaps @today` | `Sprint 18.md` (`2026-12-10..2026-12-24` crosses `2026-12-17`, even though the two-week sprint does not fit _inside_ a single day). |

````markdown
```rhizome
{%- query active_today -%}
  .due == @today or .logged in @today or .window overlaps @today
{%- endquery -%}
{{ query.active_today | list: (@item | wikilink) }}
```
````

**Rendered output:**

```markdown
- [[Deadlines/Tax Filing|Tax Filing]]
- [[Logs/Morning Standup|Morning Standup]]
- [[Sprints/Sprint 18|Sprint 18]]
```

> [!TIP]
> If you write `file.created == @today` (comparing a minute-precision timestamp to a whole day with `==`) or `.score == 1..10`, Rhizome highlights the clause in the editor and suggests `file.created in @today` or `.score in 1..10`.

---

## The same three questions on lists and tags

The exact same three operators apply to `[...]` lists and multi-value note collections (`tags`, `aliases`, multi-value properties):

- **Exact set (`==`):** `tags == ["project", "active"]` matches notes whose tags are those two items and nothing else (`tags == []` matches notes with zero tags).
- **Containment (`in` / `contains`):** `.status in ["active", "review"]` checks whether a single status is one of the allowed choices; `tags contains ["project", "q4"]` checks whether the note carries **all** listed tags (potentially alongside others).
- **Any shared item (`overlaps`):** `tags overlaps ["urgent", "blocked"]` matches notes carrying **at least one** of those tags.

See [Sets, ranges, and intervals](../reference/sets-and-intervals.md) for the complete reference table and [Nullable comparison operators](../reference/nullable-operators.md) for combining `?in`, `?contains`, and `?overlaps` with optional properties.
