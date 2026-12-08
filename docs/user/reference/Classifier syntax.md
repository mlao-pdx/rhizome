---
◊Rhizome:
  "001": "Do not index or query."
---

# Classifier syntax

A **classifier** lets a single YAML frontmatter key or inline property header attach ordered **contexts** (`>`) or record multiple **alternate** properties (`|`) at once.

---

## Where classifiers work

1. **Inline property headers:** Everything before `::` in `%%.header:: value%%`, `%%!header:: value%%`, `%%~header::%%value%%%%`, and `- header:: value`.
2. **YAML frontmatter keys:** Quoted or unquoted YAML keys—for example, `"rating > (clarity | depth)": 4.8` in [[Examples/Book - Thinking in Systems|Thinking in Systems]]. (If a frontmatter key contains unmatched parentheses, Rhizome falls back safely to treating the raw text as a plain property name.)
3. **Query and template selectors:** `.(...)` and `properties.(...)`—for example, `.(rating > clarity)` or `this.(rating)`.

---

## Combining contexts (`>`), alternates (`|`), and groups (`(...)`)

Operators bind from tightest to loosest:

| Priority | Operator      | Syntax                | What it produces                                                                     |
| :------: | :------------ | :-------------------- | :----------------------------------------------------------------------------------- |
|  **1**   | **Group**     | `( ... )`             | Groups contexts or alternates together. Parentheses must be balanced.                |
|  **2**   | **Word join** | `due\ (date \| time)` | Joins adjacent text onto each option inside parentheses (`due date` and `due time`). |
|  **3**   | **Context**   | `key > context`       | Attaches one or more ordered context labels onto the property key.                   |
|  **4**   | **Alternate** | `A \| B` (or `A \\    | B`)                                                                                  | Records the same value under every listed property or context branch. |

### Examples

| Written header                      | Indexed property key(s) and context(s)                                                                |
| :---------------------------------- | :---------------------------------------------------------------------------------------------------- |
| `rating > pacing`                   | Key `rating` with context `["pacing"]`                                                                |
| `rating > (clarity \| depth)`       | Key `rating` with context `["clarity"]`, and key `rating` with context `["depth"]`                    |
| `(plot \| prose) > Act 1 > Scene 2` | Key `plot` with contexts `["Act 1", "Scene 2"]`, and key `prose` with contexts `["Act 1", "Scene 2"]` |
| `due\ (date \| time)`               | Key `due date` (no contexts), and key `due time` (no contexts)                                        |

---

## Spaces, special characters, and escaping

- **Spaces:** Spaces inside multi-word names (`due date`, `Chapter 1`) are kept, while extra spaces around `(`, `)`, `>`, and `|` are trimmed (`( clarity | depth )` produces `clarity` and `depth`). When joining a prefix to a parenthesized group, escape the space before `(` (`due\ (date | time)`—without `\ `, `due (date)` trims to `duedate`).
- **Colons (`:` and `\::`):** A single colon needs no escape (`Chapter 3: Fall`). Inside inline properties, escape a literal double colon as `\::` so it is not read as the `::` separator (`%%.Re\::: ok%%` indexes key `Re:` with value `"ok"`).
- **Pipes inside Markdown tables (`\|`):** Both `|` and `\|` act as the alternate operator so you can write classifiers inside Markdown pipe tables without breaking table columns. Property and context names cannot contain a literal pipe character.
- **Escaping `(`, `)`, `>`, and `\`:** Prefix any of these characters with `\` (`\(`, `\)`, `\>`, `\\`) to include it as literal text in a name.
- **Expansion limit:** A single property header may expand to at most **32** combinations; duplicate context names within one chain are collapsed in first-seen order.

---

## Selecting contextual properties in queries and templates (`.(...)`)

Wrap a classifier pattern in `.(...)` (or `properties.(...)`) to read or filter contextual properties:

```liquid
{% query high_clarity_books %}
  file.parent == "Documentation/Examples"
  and .(rating > clarity) >= 4.7
{% endquery %}
```

Result: matches [[Examples/Book - Thinking in Systems|Thinking in Systems]] (`4.8`) and [[Examples/Book - Designing Data-Intensive Applications|Designing Data-Intensive Applications]] (`4.7`).

### How context and wildcard (`*`) matching works

- **Prefix and subsequence matching (case-insensitive):**
  - `.(rating)` matches bare `rating` **and** any contextual `rating` (such as `rating > clarity` or `rating > Act 1 > pacing`).
  - `.(rating > pacing)` matches both `rating > pacing` and `rating > Act 1 > pacing` (contexts match in order, skipping intermediate labels).
- **Wildcard `*` slots:** Use `*` to match any property key or require at least one context:
  - `.(* > Chapter 1)` matches _any_ property tagged with context `Chapter 1` (such as `highlight > Chapter 1` in [[Examples/Book - Thinking in Systems|Thinking in Systems]]).
  - `.(rating > *)` matches `rating` entries that have at least one context, ignoring plain uncontextualized `rating` values.

> [!tip] Projecting contextual properties into tables
> Because a classifier selector like `.(rating > clarity)` has no single property name, give it a column title with `as` when using `| pick`:
>
> ```liquid
> {{ query.high_clarity_books | pick: file.basename as Book, .(rating > clarity) as Clarity | table }}
> ```
