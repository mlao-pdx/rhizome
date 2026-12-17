---
◊Rhizome:
  "001": "Do not index or query."
---

# Property types and coercion

Rhizome lets you compare numbers, checkboxes, dates, and text across YAML frontmatter and inline properties without forcing you to configure every property in advance—while still honoring the property types you set in Obsidian.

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

- Consistent frontmatter numbers (`priority: 1` on [[Examples/Project Atlas|Project Atlas]]) establish `priority` as a number for inline occurrences across the vault.
- On [[Examples/Project Borealis|Project Borealis]], `%%.priority:: TBD%%` cannot be read as a number, so Rhizome marks that occurrence **invalid** (allowing `.priority is invalid` to find it, while preserving `"TBD"` if you display `{{ note.properties.priority }}`).
- If different notes use `date` and `datetime` in frontmatter for the same key, Rhizome widens the shared type to `datetime`; if notes mix numbers and arbitrary text in frontmatter, Rhizome widens the key to `text`.
- When frontmatter defines a property as a list of text or mixed items (`multitext`), inline values and inline `[...]` lists keep each item's individual number, checkbox, or date type rather than converting numbers to strings.

### Priority 3 — Automatic per-value detection

When a property appears only inline (or in frontmatter without conflicting types):

- **Numbers:** `1`, `-12`, `4.8` become `number` (as in `%%.edition:: 1%%` on [[Examples/Book - Designing Data-Intensive Applications|Designing Data-Intensive Applications]]).
- **Leading-zero codes stay text:** Values with leading zeros such as `code: "007"` or `%%.catalogId:: 0042%%` stay `text` so identifiers never lose their leading zeros.
- **Checkboxes:** `true` and `false` become boolean `checkbox` values (`%%.reprint:: false%%` in inline properties; unquoted `true` / `false` in YAML frontmatter).
- **Dates and timestamps:** Day-precision ISO values (`2026-10-12`, `2026-11-28T09:30`) become `date` or `datetime`.
- **Inline `[...]` lists:** Comma-separated scalar lists on Rhizome inline properties (`%%.items:: [42, "007", 2026-10-12, true]%%`) preserve unquoted numbers, booleans, and ISO dates while keeping quoted strings such as `"007"` and `"42"` as `text`.

---

## Consistent values in templates

Whether a property was written in YAML frontmatter or inline inside a `%%` comment, Rhizome exposes the exact same typed value on `note.properties.<key>`:

- Numbers sort numerically in `| sort:` and calculate cleanly in expressions.
- Checkboxes work directly in `{% if note.properties.finished %}`.
- Dates format directly with `| date: "YYYY-MM-DD"`.
- Blank values (`""`, `null`, `Null`, `NULL`) become `null`.
- Mistyped values keep their raw text fallback when rendered in output so your prose is never silently blanked out.

---

## How values compare in queries and expressions

- **Numbers, checkboxes, and dates:** Unassigned properties compare naturally against typed values (`4.8 > 4.3` and `"4.8" > 4.3` both match; `34 == "34"` matches).
- **Leading-zero strings and non-numeric placeholders:** Comparing `"007" == 7` or `"TBD" > 0` (or using `"TBD"` in arithmetic like `.budget * 1.1` or date shifts like `.start + 3w` when `start` is `"soon"`) evaluates to **invalid** rather than matching `!=` or halting the template.
- **Date containment (`==`):** `A == B` checks whether `A` falls inside `B` (`2026-10-12 == 2026-10` and `@today == 2026-Q4` are `true`, whereas `2026-10 == 2026-10-12` is `false`).
- **Text checks (`contains` and `matches`):** Numbers and booleans convert to text (`4.8` → `"4.8"`, `true` → `"true"`) when tested with `contains` or `matches`.

> [!tip] Finding unexpected type mismatches
> Switch any codeblock fence to `rhizome-sample` to see warnings whenever a note's property value could not be converted during a query comparison or date calculation.
