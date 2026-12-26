# Classifier syntax

A [classifier](glossary.md#classifier) lets a single YAML frontmatter key or inline property header attach ordered [contexts](glossary.md#context) (`>`) or record multiple alternate properties (`|`) at once.

---

## Where classifiers work

Context paths (`>`) work across every property carrier, while parenthesized groups (`(...)`) and alternates (`|`) apply specifically to `~` paired prose properties and `.(...)` selectors:

| Location                                                                    | Supported operators                               | How parentheses and pipes behave                                                                                                                                                                                     |
| :-------------------------------------------------------------------------- | :------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **YAML frontmatter keys** (`"rating > clarity": 4.8`)                       | `>` contexts and `\` escapes                      | `(` `)` and `\|` stay literal text (`Cost (USD)`, `A \| B`). If a property name containing `>` has an explicit type in Obsidian's **Properties** UI, Rhizome keeps that exact key verbatim without splitting on `>`. |
| **Single inline properties** (`%%.header:: value%%`, `%%!header:: value%%`) | `>` contexts and `\` escapes                      | `(` `)` and `\|` stay literal text (`%%.Cost (USD):: 50%%`).                                                                                                                                                         |
| **Bare list properties** (`- header:: value`)                               | `>` contexts and `\` escapes                      | Balanced `(...)` and `\|` stay literal text (`- Cost (USD) > Q1:: 50`). An unclosed `(` before `::` (`- (status:: active)`) leaves the line for legacy Dataview detection.                                           |
| **Paired prose properties** (`%%~header::%%value%%%%`)                      | `( ... )`, `\ (`, `>`, `\|`, and `\` escapes      | Full grouping and alternates record one prose span under up to **32** keys or contexts at once.                                                                                                                      |
| **Query and template selectors** (`.(...)`, `properties.(...)`)             | `( ... )`, `\ (`, `>`, `\|`, `*`, and `\` escapes | Full grouping, alternates, and `*` wildcards match bare or contextual properties across all carriers.                                                                                                                |

---

## Combining contexts (`>`), alternates (`|`), and groups (`(...)`)

On `~` paired prose properties and inside `.(...)` selectors, operators bind from tightest to loosest:

| Priority | Operator      | Syntax                | What it produces                                                                     |
| :------: | :------------ | :-------------------- | :----------------------------------------------------------------------------------- |
|  **1**   | **Group**     | `( ... )`             | Groups contexts or alternates together. Parentheses must be balanced.                |
|  **2**   | **Word join** | `due\ (date \| time)` | Joins adjacent text onto each option inside parentheses (`due date` and `due time`). |
|  **3**   | **Context**   | `key > context`       | Attaches one or more ordered context labels onto the property key.                   |
|  **4**   | **Alternate** | `A \| B`              | Records the same value under every listed property or context branch.                |

### Header expansion examples

| Written header                       | Carrier                      | Indexed property key(s) and context(s)                                                                |
| :----------------------------------- | :--------------------------- | :---------------------------------------------------------------------------------------------------- |
| `rating > pacing`                    | YAML, `.`, `!`, `~`, or `- ` | Key `rating` with context `["pacing"]`                                                                |
| `Cost (USD) > Q1`                    | YAML, `.`, `!`, or `- `      | Key `Cost (USD)` with context `["Q1"]`                                                                |
| `highlight > (Chapter 1 \| systems)` | `~` pair                     | Key `highlight` with context `["Chapter 1"]`, and key `highlight` with context `["systems"]`          |
| `(plot \| prose) > Act 1 > Scene 2`  | `~` pair                     | Key `plot` with contexts `["Act 1", "Scene 2"]`, and key `prose` with contexts `["Act 1", "Scene 2"]` |
| `due\ (date \| time)`                | `~` pair                     | Key `due date` (no contexts), and key `due time` (no contexts)                                        |

---

## Spaces, special characters, and escaping

Property names and contexts preserve multi-word phrases while giving you backslash escapes when literal punctuation appears inside a header:

- **Spaces:** Spaces inside multi-word names (`due date`, `Chapter 1`) are kept, while extra spaces around `>` (and around `(`, `)`, and `|` on `~` headers and `.(...)` selectors) are trimmed. On `~` headers and `.(...)` selectors, escape the space before `(` (`due\ (date | time)`) when joining a prefix to a parenthesized group, or escape `\(`, `\)`, and `\|` (`.(Cost \(USD\))`) to match literal parentheses or pipes.
- **Colons (`:` and `\::`):** A single colon needs no escape (`Chapter 3: Fall`). Inside inline properties, escape a literal double colon as `\::` so it is not read as the `::` separator (`%%.Re\::: ok%%` indexes key `Re:` with value `"ok"`).
- **Pipes inside Markdown tables (`\|`):** On `~` headers and `.(...)` selectors, both `|` and `\|` act as the alternate operator so you can write classifiers inside Markdown pipe tables without breaking table columns.
- **Escaping `>` and `\`:** Prefix `>` or `\` with `\` (`\>`, `\\`) to include it as literal text in any property or context name.
- **Expansion limit:** A `~` header or `.(...)` selector may expand to at most **32** combinations; duplicate context names within one chain are collapsed in first-seen order.

---

## Selecting contextual properties in queries and templates

Wrap a classifier pattern in `.(...)` (or `properties.(...)`) to read or filter contextual properties across notes.

### Multi-note example

**Note: `Reading/Thinking in Systems.md`**

```markdown
---
tags: [book]
"rating > clarity": 4.8
"rating > pacing": 4.5
---

%%~highlight > (Chapter 1 | systems)::%%Feedback loops govern long-term system resilience.%%%%
```

**Note: `Reading/Designing Data-Intensive Applications.md`**

```markdown
---
tags: [book]
"rating > clarity": 4.7
"rating > pacing": 4.2
---

Replication lag requires explicit read-your-writes guarantees.
```

**Query block:**

````markdown
```rhizome
{%- query high_clarity -%}
  #book and .(rating > clarity) >= 4.7
{%- endquery -%}
{{ query.high_clarity
   | sort: .(rating > clarity) desc
   | pick: (@item | wikilink) as Book, .(rating > clarity) as Clarity
   | table }}
```
````

**Rendered output:**

```markdown
| Book                                                                                    | Clarity |
| --------------------------------------------------------------------------------------- | ------- |
| [[Reading/Thinking in Systems\|Thinking in Systems]]                                    | 4.8     |
| [[Reading/Designing Data-Intensive Applications\|Designing Data-Intensive Applications]] | 4.7     |
```

### How context and wildcard (`*`) matching works

- **Prefix and subsequence matching (case-insensitive):**
  - `.(rating)` matches bare `rating` **and** any contextual `rating` (such as `rating > clarity` or `rating > Act 1 > pacing`).
  - `.(rating > pacing)` matches both `rating > pacing` and `rating > Act 1 > pacing` (contexts match in order, skipping intermediate labels).
- **Wildcard `*` slots:** Use `*` to match any property key or require at least one context:
  - `.(* > Chapter 1)` matches _any_ property tagged with context `Chapter 1` (such as `highlight > Chapter 1` in `Reading/Thinking in Systems.md`).
  - `.(rating > *)` matches `rating` entries that have at least one context, ignoring plain uncontextualized `rating` values.

!!! tip "Projecting contextual properties into tables"

    Because a classifier selector like `.(rating > clarity)` has no single property name, give it a column title with `as` when using `| pick`, as shown in `.(rating > clarity) as Clarity` above.
