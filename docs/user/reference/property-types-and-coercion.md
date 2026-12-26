# Property types and coercion

Rhizome lets you compare numbers, checkboxes, dates, and text across YAML frontmatter and inline properties without forcing you to configure every property in advance—while honoring the property types you set in Obsidian.

---

## How Rhizome determines a property's type

Rhizome checks three sources in priority order (without ever modifying your vault's `.obsidian/types.json` file):

| Priority | Source                                                                                    | How values are handled                                                                                                                                                                                                         |
| :------: | :---------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|  **1**   | **Obsidian property type** (set in Obsidian's **Properties** UI / `.obsidian/types.json`) | Applies across both frontmatter and inline properties. Comparing against an incompatible literal (such as `.due > 42` when `due` is a **Date**) is flagged immediately in the editor; mistyped note values become **invalid**. |
|  **2**   | **Frontmatter-to-inline consistency** (for properties without an Obsidian type)           | When notes define a property in YAML frontmatter with a consistent type (for example, `priority: 1`), inline occurrences of that same property inherit that type expectation. Inline values never override frontmatter types.  |
|  **3**   | **Automatic per-value detection** (when neither 1 nor 2 applies)                          | Recognizes numbers, `true`/`false` checkboxes, and ISO dates/timestamps on each occurrence, keeping everything else (including leading-zero codes like `0042`) as `text`.                                                      |

### Priority 1 — Explicit Obsidian property types

When you assign a property type in Obsidian (`text`, `multitext` / **List**, `number`, `checkbox`, `date`, or `datetime`), Rhizome enforces that type everywhere that property name appears—including contextual classifiers such as `"rating > clarity"` (matched by base key `rating`, case-insensitively).

- **List (`multitext`) properties:** Non-empty scalar occurrences (such as `%%.authors:: Ada Lovelace%%`) are wrapped as a 1-item list (`["Ada Lovelace"]`) so **List** properties always expose an array across frontmatter and inline occurrences.
- **Literal `>` in typed property names:** If you assign an Obsidian type to a property whose literal name contains `>` (such as `A > B`), Rhizome keeps `A > B` as a single frontmatter property name without splitting on `>`.

### Priority 2 — Frontmatter-to-inline consistency

If you have not assigned an explicit Obsidian type to a property:

- Consistent frontmatter numbers (`priority: 1`) establish `priority` as a number for inline occurrences across the vault.
- An inline placeholder such as `%%.priority:: TBD%%` cannot be read as a number, so Rhizome marks that occurrence [invalid](glossary.md#invalid) (allowing `.priority is invalid` to find it, while preserving `"TBD"` when rendered in output).
- If different notes use `date` and `datetime` in frontmatter for the same key, Rhizome widens the shared type to `datetime`; if notes mix numbers and arbitrary text in frontmatter, Rhizome widens the key to `text`.
- When frontmatter defines a property as a list of text or mixed items (`multitext`), inline values and inline `[...]` lists keep each item's individual number, checkbox, or date type rather than converting numbers to strings.

### Priority 3 — Automatic per-value detection

When a property appears only inline (or in frontmatter without conflicting types):

- **Numbers:** `1`, `-12`, `4.8` become `number` (`%%.edition:: 1%%`).
- **Leading-zero codes stay text:** Values with leading zeros such as `code: "007"` or `%%.catalogId:: 0042%%` stay `text` so identifiers never lose their leading zeros.
- **Checkboxes:** `true` and `false` become boolean `checkbox` values (`%%.reprint:: false%%` in inline properties; unquoted `true` / `false` in YAML frontmatter).
- **Dates and timestamps:** Day-precision ISO values (`2026-10-12`, `2026-11-28T09:30`) become `date` or `datetime`.
- **Inline `[...]` lists:** Comma-separated scalar lists on Rhizome inline properties (`%%.items:: [42, "007", 2026-10-12, true]%%`) preserve unquoted numbers, booleans, and ISO dates while keeping quoted strings such as `"007"` and `"42"` as `text`.

---

## Multi-note coercion example

The example below shows how frontmatter numbers propagate type expectations to inline occurrences while leading-zero identifiers remain text:

**Note: `Projects/Atlas.md`**

```markdown
---
tags: [project]
priority: 1
---

%%.catalogId:: 0042%%
```

**Note: `Projects/Borealis.md`**

```markdown
---
tags: [project]
---

Waiting on Q1 budget sign-off. %%.priority:: TBD%%
```

**Query block:**

````markdown
```rhizome
{%- query valid_projects -%}
  #project and .priority <= 2
{%- endquery -%}
{%- query needs_cleanup -%}
  #project and .priority is invalid
{%- endquery -%}
Valid: {{ query.valid_projects | map: (@item | basename) | join: ", " }}
Needs cleanup: {{ query.needs_cleanup | map: (@item | basename) | join: ", " }} ({{ query.needs_cleanup[0].properties.priority }})
Catalog ID kept as text: {{ query.valid_projects[0].properties.catalogId }}
```
````

**Rendered output:**

```markdown
Valid: Atlas
Needs cleanup: Borealis (TBD)
Catalog ID kept as text: 0042
```

---

## Consistent values in templates and comparisons

Whether a property was written in YAML frontmatter or inline inside a `%%` comment, Rhizome exposes the same typed value on `note.properties.<key>`:

- **Numbers, checkboxes, and dates:** Unassigned properties compare naturally against typed values (`4.8 > 4.3` and `"4.8" > 4.3` both match; `34 == "34"` matches). Checkboxes work directly in `{% if note.properties.finished %}`, and dates format directly with `| date: "YYYY-MM-DD"`.
- **Leading-zero strings and non-numeric placeholders:** Comparing `"007" == 7` or `"TBD" > 0` (or using `"TBD"` in arithmetic like `.budget * 1.1` or date shifts like `.start + 3w` when `start` is `"soon"`) evaluates to **invalid** rather than matching `!=` or halting the template.
- **Exact date equality (`==`) vs. containment (`in`):** `A == B` checks exact start-and-end boundary equality (`2026-10-12 == 2026-10-12`), while `A in B` checks whether `A` falls inside a broader calendar window (`2026-10-12 in 2026-10` and `@today in 2026-Q4` are `true`; see [Sets, ranges, and intervals](sets-and-intervals.md)).
- **Text checks (`contains` and `matches`):** Numbers and booleans convert to text (`4.8` → `"4.8"`, `true` → `"true"`) when tested with `contains` or `matches`.

!!! tip "Finding unexpected type mismatches"

    Switch any codeblock fence to `rhizome-sample` to see warnings whenever a note's property value could not be converted during a query comparison or date calculation. See [Reading sample walkthroughs](../explanation/reading-sample-walkthroughs.md).
