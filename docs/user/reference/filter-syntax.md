# Filter syntax

Rhizome uses the same filter expressions inside `{% query <name> %} ... {% endquery %}`, collection filters (`| where:`, `| reject:`), conditionals (`{% if %}`), and `◊` inline expressions.

See [How missing and invalid properties behave](../explanation/missing-and-invalid-values.md) for why missing and mistyped properties stay out of `!=` and `not` results, and [Property types and coercion](property-types-and-coercion.md) for how property types are determined.

---

## Note fields and selectors

### File metadata (`file.*`)

Every indexed note provides these built-in `file.*` fields:

| Field            | Type       | Description and example                                                               |
| :--------------- | :--------- | :------------------------------------------------------------------------------------ |
| `file.path`      | `text`     | Vault-relative path (`"Projects/Project Atlas.md"`).                                  |
| `file.parent`    | `text`     | Parent folder path (`"Projects"`, or `""` at the vault root).                         |
| `file.name`      | `text`     | Filename with extension (`"Project Atlas.md"`).                                       |
| `file.basename`  | `text`     | Filename without extension (`"Project Atlas"`).                                       |
| `file.extension` | `text`     | Lowercase extension without the leading dot (`"md"`).                                 |
| `file.created`   | `datetime` | Creation timestamp to the minute (`"2026-12-08T09:30"`) in your active timezone.      |
| `file.modified`  | `datetime` | Last-modified timestamp to the minute (`"2026-12-08T14:15"`) in your active timezone. |
| `file.size`      | `number`   | File size in bytes (`0` or greater).                                                  |

### Built-in note collections

| Collection      | Item fields or matching behavior                                                                                                                                    |
| :-------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `tags` (`#tag`) | Lowercased tags without `#` from frontmatter and note prose. Writing `#project` matches `#project` and any nested tag such as `#project/active` (case-insensitive). |
| `aliases`       | Frontmatter note aliases.                                                                                                                                           |
| `cssclasses`    | Frontmatter CSS classes.                                                                                                                                            |
| `headings`      | `{ text, level, origin }`                                                                                                                                           |
| `tasks`         | `{ text, status, symbol, done, priority, due, scheduled, start, created, completed, cancelled, repeat, id, dependsOn, tags, origin }`                               |
| `links`         | Outgoing links: `{ target, path, subpath, label, source, property, origin }`                                                                                        |
| `embeds`        | Embedded files and notes: `{ target, path, subpath, label, source, property, origin }`                                                                              |
| `blocks`        | Block IDs (`^id`): `{ id, origin }`                                                                                                                                 |
| `backlinks`     | Incoming links from other indexed notes: `{ path, count, origin }`                                                                                                  |

### User properties

Select frontmatter and inline properties with a leading dot or `properties.`:

- **Standard names:** `.status`, `properties.status`
- **Names with spaces or punctuation:** `."due date"`, `.'due date'`, `properties."due date"`
- **Contextual or alternate classifiers:** `.(rating > clarity)`, `.(rating > (clarity | depth))`, `.(* > Chapter 1)` (see [Classifier syntax](classifier-syntax.md))

---

## Combining conditions and operator precedence

An empty `{% query %}` body matches every indexed note in the vault. Non-empty queries evaluate operators from loosest to tightest:

1. `or` — matches when either side matches.
2. `and` (or whitespace between adjacent clauses) — matches when both sides match (`#project .status == "active"` is equivalent to `#project and .status == "active"`).
3. `not` — flips `true` and `false` while keeping missing and invalid user properties unselected.
4. Comparisons (`==`, `!=`, `<`, `<=`, `>`, `>=`, `in`, `contains`, `overlaps`, `matches`, plus [nullable `?` variants](nullable-operators.md)) and `is [not] ...` state checks.
5. `+`, `-` — numeric addition/subtraction, date/time duration shifts, and subtracting two dates to measure an elapsed duration (always put spaces around binary `+` and `-`, such as `.score - 5 > 0`, `@today + 7d`, or `.due - .start >= 2w`).
6. `*`, `/`, `%` — numeric multiplication, division, and remainder, scaling durations by numbers (`3w * 2`), and dividing two durations to cancel units into a number (`(this.properties.storyDate - .born) / 1y >= 25`). Division or remainder by `0` (or `0d`) leaves the condition unselected rather than failing.
7. `..` — tight unspaced numeric or date ranges (`1..10`, `2026-01..2026-03`, `(@today - 7d)..@today`).

### Comparison operators

| Operator                | Supported values                                                                                                 | Behavior                                                                                                                                                   |
| :---------------------- | :--------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `==`, `!=`              | `null`, `boolean`, `number`, dates/times, durations, `text`, `[[wikilink]]`, `[...]`                             | Exact value, interval-bound, or set equality, and negation (`a != b` means `not (a == b)`).                                                                |
| `<`, `<=`, `>`, `>=`    | `number`, dates/times, durations, `text`                                                                         | Numeric, chronological, duration, or alphabetical ordering (not allowed on `null`, checkboxes, or `[...]` lists).                                          |
| `in`, `contains`        | `[...]` lists, collections, `a..b` ranges, date windows, or `text`                                               | Set membership or subset (`in` / `contains`), numeric or date-window containment (`file.created in @today`, `.priority in 1..3`), or substring match.      |
| `overlaps`              | `[...]` lists, collections, `a..b` ranges, or date windows                                                       | Matches when two sets share at least one item or two numeric/date intervals share at least one point.                                                      |
| `?==`, `?!=`, `?<=`, …  | Any comparison above (`28` side-placed `?` variants; see [Nullable comparison operators](nullable-operators.md)) | Lets missing or blank values on the `?`-marked side pass as `true` while keeping mistyped values excluded.                                                 |
| `matches`, `?matches`   | `/pattern/imsu`                                                                                                  | Regular expression match supporting `i` (ignore case), `m`, `s`, and `u` flags.                                                                            |
| `+`, `-`, `*`, `/`, `%` | `number`, `date ± duration`, `date - date`, or duration scaling/ratios                                           | Compare computed values across fields, such as `(.done / .total) * 100 >= 80`, `.due - .start >= 2w`, or `(this.properties.storyDate - .born) / 1y >= 25`. |

### Multi-note filter example

**Note: `Projects/Atlas.md`**

```markdown
---
tags: [project/active]
status: active
start: 2026-11-01
due: 2026-12-20
---
```

**Note: `Projects/Archive 2025.md`**

```markdown
---
tags: [project]
status: archived
start: 2025-01-10
due: 2025-01-15
---
```

**Query block:**

````markdown
```rhizome
{%- query active_long_projects -%}
  (#project/active or .due <= 2027-01-01)
  and .status != "archived"
  and (.due - .start) >= 2w
{%- endquery -%}
{{ query.active_long_projects | list: (@item | wikilink) }}
```
````

**Rendered output:**

```markdown
- [[Projects/Atlas|Atlas]]
```

---

## Dates, periods, and relative anchors

Write dates and periods directly without quotes:

- **Calendar literals:** years (`2026`), months (`2026-12`), quarters (`2026-Q4`), ISO weeks (`2026-W49`), dates (`2026-12-15`), and timestamps (`2026-11-28T09:30`).
- **Relative `@` anchors:** `@now`, `@today`, `@yesterday`, `@tomorrow`, `@thisweek`, `@lastweek`, `@nextweek`, `@thismonth`, `@lastmonth`, `@nextmonth`, `@thisquarter`, `@thisyear`, and weekday anchors.
- **Duration offsets:** Shift any `@` anchor or `YYYY-MM-DD` date using spaced `+` or `-` with `y` (years), `q` (quarters), `mo` (months), `w` (weeks), `d` (days), `h` (hours), `min` or `m` (minutes), `s` (seconds), or `ms` (milliseconds)—for example `@today + 7d`, `2026-12-06 - 14d`, or `@now - 30min`. When building a `..` range with shifted endpoints, wrap the arithmetic in parentheses (`(@today - 7d)..@today`).
- **Elapsed durations (`date - date`) and unit ratios:** Subtract two dates or timestamps (`@today - .created > 30d`, `.due - .start >= 1mo`), scale durations (`(.due - .start) * 2`), or divide by a duration unit (`(this.properties.storyDate - .born) / 1y >= 25`). Calendar-only dates measure whole calendar days without daylight-saving distortion, and `(.due - .start) >= 1mo` honors exact calendar month and leap-year lengths.

!!! note "Exact date equality (`==`) vs. containment (`in`) and `overlaps`"

    `A in B` checks whether `A` fits completely inside `B` (`2026-12-15 in 2026-Q4` and `file.created in @today` are `true`), `A overlaps B` checks whether two windows share any time, and `A == B` checks exact boundary equality (see [Sets, ranges, and intervals](sets-and-intervals.md)).

---

## Checking missing, empty, or invalid properties

Every `is` and `is not` check produces a definite `true` or `false`:

| Check        | User property (`.prop` / `.(...)`)                                                                    | Built-in list (`tags`, `tasks`, …) |
| :----------- | :---------------------------------------------------------------------------------------------------- | :--------------------------------- |
| `is missing` | Property key does not appear on the note.                                                             | List is empty (`0` items).         |
| `is present` | Property key is written on the note (even if blank or invalid).                                       | List has at least `1` item.        |
| `is null`    | Property is missing or all occurrences are blank (`null`, `""`, `[]`).                                | List is empty (`0` items).         |
| `is valid`   | At least one non-blank value converted cleanly to its expected type.                                  | List has at least `1` item.        |
| `is invalid` | At least one occurrence failed type conversion (such as `priority:: TBD` when `priority` is numeric). | Always `false`.                    |

> [!TIP]
> Writing `.prop == null` is equivalent to `.prop is null`, and `.prop != null` is equivalent to `.prop is not null`.

---

## Filtering tasks, headings, and linked notes

### Collection `{ ... }` blocks and link traversal (`->`, `<-`)

Attach `{ ... }` to `tasks`, `headings`, `links`, `embeds`, `blocks`, or `backlinks` to require **one single item** to satisfy every condition inside the braces, or follow outgoing (`links ->`, `embeds ->`) and incoming (`backlinks <-`, `links <-`) links across `1` hop or a hop range (`*`, `..3`, `1..2`).

**Note: `Projects/Atlas.md`**

```markdown
- [x] Ship backlink index
- [ ] Audit multi-hop backlink bounds before release
```

**Note: `Projects/Borealis.md`**

```markdown
Depends on [[Projects/Atlas|Project Atlas]].
```

**Query block:**

````markdown
```rhizome
{%- query open_backlink_tasks -%}
  tasks { not done and text contains "backlink" }
{%- endquery -%}
{%- query linked_to_atlas -%}
  links ->1..2 { file.basename == "Atlas" }
{%- endquery -%}
Open task host: {{ query.open_backlink_tasks | map: (@item | basename) | join: ", " }}
Linked upstream: {{ query.linked_to_atlas | map: (@item | basename) | join: ", " }}
```
````

**Rendered output:**

```markdown
Open task host: Atlas
Linked upstream: Borealis
```

You can also point a link arrow directly at `this` (`links -> this`) or at an earlier query (`links -> query.open_backlink_tasks`), and compare fields against exported values from other codeblocks via `@import.<path>` (`.due <= @import.project.cutoff`; see [Exports and imports](exports-and-imports.md)).

---

## Searching note prose (`search(...)`)

Use `search(...)` to match words, phrases, prefix stems (`"stem*"` with at least 2 stem characters), and co-located `#tags` within the **same paragraph, heading, or list item**, with optional word proximity (`near: N`) and typo tolerance (`fuzzy: true`). Frontmatter, code blocks, inline code, math blocks, `%%...%%` comments, and raw link URLs are excluded.

With `fuzzy: true` (default `false`), Rhizome scales typo tolerance automatically by word length on unstarred words—counting character insertions, deletions, substitutions, and adjacent-letter swaps (such as `"neidng"` for `"ending"`) as `1` edit each:

- **2–3 letters:** exact whole-word match only (`0` edits).
- **4–5 letters:** up to `1` edit.
- **6–11 letters:** up to `2` edits.
- **12+ letters:** up to `3` edits when the first letter matches.

!!! important "Migration from earlier versions"

    Earlier pre-releases accepted numeric `fuzzy: 0 | 1 | 2`. Replace `fuzzy: 1` or `fuzzy: 2` with `fuzzy: true`, and remove `fuzzy: 0`.

**Note: `Research/Synaptic Plasticity.md`**

```markdown
Long-term synaptic plasticity strengthens memory consolidation during sleep. #neuroscience/ltp
```

**Query block:**

````markdown
```rhizome
{%- query plasticity_notes -%}
  search("synaptic plasticity", "consolidat*", #neuroscience/ltp, near: 15, fuzzy: true)
{%- endquery -%}
{{ query.plasticity_notes | list: (@item | wikilink) }}
```
````

**Rendered output:**

```markdown
- [[Research/Synaptic Plasticity|Synaptic Plasticity]]
```

---

## Common syntax mistakes and fixes

| Mistake                                   | Use instead                                       |
| :---------------------------------------- | :------------------------------------------------ |
| `AND`, `OR`, `NOT`, or `!` / `-` negation | Lowercase `and`, `or`, `not`                      |
| `.status = "active"`                      | Double equals: `.status == "active"`              |
| `.status == active` (unquoted text)       | Quoted text: `.status == "active"`                |
| `tag:project`                             | `#project`                                        |
| `@this` or `@query.tasks`                 | Bare `this` and `query.tasks`                     |
| `@export.cutoff`                          | Top-level `{% export ... %}` and `@import.cutoff` |
| `file.ext`, `file.ctime`, `file.mtime`    | `file.extension`, `file.created`, `file.modified` |
| `\| where: .status, "open"`               | `\| where: (.status == "open")`                   |
| `\| find: (.status == "open")`            | `\| where: (.status == "open") \| first`          |
| `\| compact`                              | `\| where: (@item is not null)`                   |
| `@today-7d` or `@today..@today+7d`        | `@today - 7d` and `@today..(@today + 7d)`         |
| `file.created == @today`                  | `file.created in @today`                          |
| `search("term", fuzzy: 1)` or `fuzzy`     | `search("term", fuzzy: true)`                     |
