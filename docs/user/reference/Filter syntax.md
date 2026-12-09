---
◊Rhizome:
  "001": "Do not index or query."
---

# Filter syntax

Rhizome uses the same filter expressions inside `{% query <name> %} ... {% endquery %}`, collection filters (`| where:`, `| reject:`), conditionals (`{% if %}`), and `◊` inline expressions.

See [[Explanation/How missing and invalid properties behave|How missing and invalid properties behave]] for why missing and mistyped properties stay out of `!=` and `not` results, and [[Reference/Property types and coercion|Property types and coercion]] for how property types are determined.

---

## Note fields and selectors

### File metadata (`file.*`)

Every indexed note provides these built-in `file.*` fields:

| Field            | Type       | Description and example                                                               |
| :--------------- | :--------- | :------------------------------------------------------------------------------------ |
| `file.path`      | `text`     | Vault-relative path (`"Documentation/Examples/Project Atlas.md"`).                    |
| `file.parent`    | `text`     | Parent folder path (`"Documentation/Examples"`, or `""` at the vault root).           |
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
- **Contextual or alternate classifiers:** `.(rating > clarity)`, `.(rating > (clarity | depth))`, `.(* > Chapter 1)` (see [[Reference/Classifier syntax|Classifier syntax]])

---

## Combining conditions and operator precedence

An empty `{% query %}` body matches every indexed note in the vault. Non-empty queries evaluate operators from loosest to tightest:

1. `or` — matches when either side matches.
2. `and` (or whitespace between adjacent clauses) — matches when both sides match (`#project .status == "active"` is equivalent to `#project and .status == "active"`).
3. `not` — flips `true` and `false` while keeping missing and invalid user properties unselected.
4. Comparisons (`==`, `!=`, `<`, `<=`, `>`, `>=`, `contains`, `matches`) and `is [not] ...` state checks.
5. `+`, `-` — numeric addition/subtraction, date/time duration shifts, and subtracting two dates to measure an elapsed duration (put spaces around `-`, such as `.score - 5 > 0` or `.due - .start >= 2w`).
6. `*`, `/`, `%` — numeric multiplication, division, and remainder, scaling durations by numbers (`3w * 2`), and dividing two durations to cancel units into a number (`(this.properties.storyDate - .born) / 1y >= 25`). Division or remainder by `0` (or `0d`) leaves the condition unselected rather than failing.

Wrap sub-expressions in `(...)` to override precedence:

```liquid
{% query active_or_urgent %}
  file.parent == "Documentation/Examples"
  and (#project/active or (.due <= 2027-01-01 and .status != "archived"))
{% endquery %}
```

Against `Documentation/Examples/`, `query.active_or_urgent` matches [[Examples/Project Atlas|Project Atlas]].

---

## Comparisons, arithmetic, and dates

| Operator                | Supported values                                                            | Behavior                                                                                                                                                   |
| :---------------------- | :-------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `==`, `!=`              | `null`, `boolean`, `number`, dates/times, durations, `text`, `[[wikilink]]` | Typed equality, date interval containment (`left` falls within `right`), duration equality, and negation (`a != b` means `not (a == b)`).                  |
| `<`, `<=`, `>`, `>=`    | `number`, dates/times, durations, `text`                                    | Numeric, chronological, duration, or alphabetical ordering (not allowed on `null` or checkboxes).                                                          |
| `contains`              | `text` or `[[wikilink]]`                                                    | Case-sensitive substring match on text, or item match on multi-value lists.                                                                                |
| `matches`               | `/pattern/imsu`                                                             | Regular expression match supporting `i` (ignore case), `m`, `s`, and `u` flags.                                                                            |
| `+`, `-`, `*`, `/`, `%` | `number`, `date ± duration`, `date - date`, or duration scaling/ratios      | Compare computed values across fields, such as `(.done / .total) * 100 >= 80`, `.due - .start >= 2w`, or `(this.properties.storyDate - .born) / 1y >= 25`. |

### Dates, periods, and relative `@` anchors

Write dates and periods directly without quotes:

- **Calendar literals:** years (`2026`), months (`2026-12`), quarters (`2026-Q4`), ISO weeks (`2026-W49`), dates (`2026-12-15`), and timestamps (`2026-11-28T09:30`).
- **Relative `@` anchors:** `@now`, `@today`, `@yesterday`, `@tomorrow`, `@thisweek`, `@lastweek`, `@nextweek`, `@thismonth`, `@lastmonth`, `@nextmonth`, `@thisquarter`, `@thisyear`, and weekday anchors.
- **Duration offsets:** Shift any `@` anchor or `YYYY-MM-DD` date with `y` (years), `q` (quarters), `mo` (months), `w` (weeks), `d` (days), `h` (hours), `min` or `m` (minutes), `s` (seconds), or `ms` (milliseconds)—either compact (`@today+7d`, `2026-12-06-14d`) or spaced (`@now - 30min`).
- **Elapsed durations (`date - date`) and unit ratios:** Subtract two dates or timestamps (`@today - .created > 30d`, `.due - .start >= 1mo`) to produce a duration, scale durations by numbers (`(.due - .start) * 2`), or divide by a duration unit (`(this.properties.storyDate - .born) / 1y >= 25`) to convert an elapsed span into a plain number. Calendar-only dates measure whole calendar days without daylight-saving distortion, and comparing `(.due - .start) >= 1mo` honors exact calendar month and leap-year lengths.

> [!note] Directional date equality (`==`)
> `A == B` checks whether `A` falls completely inside `B`. For example, `2026-12-15 == 2026-Q4` is `true` (December 15 is inside Q4 2026), whereas `2026-Q4 == 2026-12-15` is `false` (an entire quarter does not fit inside one day).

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

> [!tip] Null shorthand
> Writing `.prop == null` is equivalent to `.prop is null`, and `.prop != null` is equivalent to `.prop is not null`.

---

## Filtering tasks, headings, and linked notes

### Collection `{ ... }` blocks

Attach `{ ... }` to `tasks`, `headings`, `links`, `embeds`, `blocks`, or `backlinks` to match notes where **a single item** satisfies every condition inside the braces at the same time:

```liquid
{% query open_backlink_tasks %}
  file.parent == "Documentation/Examples"
  and tasks { not done and text contains "backlink" }
{% endquery %}
```

Result: matches [[Examples/Project Atlas|Project Atlas]], which has `- [ ] Audit multi-hop backlink bounds before release`.

### Link traversal (`->` and `<-`)

Follow outgoing links (`links ->`, `embeds ->`) or incoming links (`backlinks <-`, `links <-`) across a single hop or a hop range (`*` for 1 or more hops, `..3` for up to 3 hops, `2..4` for 2 to 4 hops):

```liquid
{% query linked_to_atlas %}
  file.parent == "Documentation/Examples"
  and links ->1..2 { file.basename == "Project Atlas" }
{% endquery %}
```

Result: matches sample notes that link directly to [[Examples/Project Atlas|Project Atlas]] (1 hop) or link to a note that links to it (2 hops), such as [[Examples/Project Borealis|Project Borealis]]. You can also point an arrow at `this` (`links -> this`) or at an earlier query (`links -> query.projects`).

---

## Searching note prose (`search(...)`)

Use `search(...)` to match words, phrases, prefix stems, and co-located `#tags` within the **same paragraph, heading, or list item**:

```liquid
{% query plasticity_notes %}
  file.parent == "Documentation/Examples"
  and search("synaptic plasticity", "consolidat*", #neuroscience/ltp, near: 15, fuzzy: 1)
{% endquery %}
```

Result: matches [[Examples/Field Notes - Synaptic Plasticity|Field Notes - Synaptic Plasticity]].

### `search(...)` options and rules

- **Same-block matching:** All terms and `#tags` inside one `search(...)` call must appear in the same prose block. Combine two calls (`search("alpha") and search("beta")`) when terms may appear in separate paragraphs.
- **Prefix wildcards (`"stem*"`):** Add `*` to the end of a stem of at least 2 characters (`"consolidat*"`). Leading wildcards (`"*tion"`) and mid-word wildcards are not supported.
- **Proximity (`near: N`):** Requires all matched terms in the block to span at most `N` words from first to last.
- **Typo tolerance (`fuzzy: 0 | 1 | 2`):** Allows up to `1` or `2` character edits on unstarred whole words.
- **Ignored regions:** Frontmatter, code blocks, inline code, math blocks, `%%...%%` comments, and raw link URLs are excluded from prose search (visible link display text remains searchable).

---

## Common syntax mistakes and fixes

Rhizome highlights syntax mistakes in the editor with specific fix hints:

| Mistake                                   | Use instead                                       |
| :---------------------------------------- | :------------------------------------------------ |
| `AND`, `OR`, `NOT`, or `!` / `-` negation | Lowercase `and`, `or`, `not`                      |
| `.status = "active"`                      | Double equals: `.status == "active"`              |
| `.status == active` (unquoted text)       | Quoted text: `.status == "active"`                |
| `tag:project`                             | `#project`                                        |
| `@this` or `@query.tasks`                 | Bare `this` and `query.tasks`                     |
| `file.ext`, `file.ctime`, `file.mtime`    | `file.extension`, `file.created`, `file.modified` |
| `\| where: .status, "open"`               | `\| where: (.status == "open")`                   |
| `\| find: (.status == "open")`            | `\| where: (.status == "open") \| first`          |
| `\| compact`                              | `\| where: (@item is not null)`                   |
