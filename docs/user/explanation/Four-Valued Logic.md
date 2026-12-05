---
◊Rhizome:
  "001": "Do not index or query."
---

# Four-Valued Logic

In a traditional relational database, every row conforms to a fixed table schema. In an organic Obsidian vault, recipes, reading highlights, engineering projects, and daily logs share the same folder tree without a global schema. Applying classical two-valued logic (`true` / `false`) to user properties in such a vault produces silent false positives—especially under negation (`!=` and `not`).

Rhizome solves this by separating **Closed-World (`2VL`)** structural metadata from **Open-World (`4VL`)** user properties using a prioritized Kleene/Belnap four-valued logic.

---

## 1. Why Two-Valued Logic Breaks in Organic Vaults

Suppose your vault contains 500 notes:

- [[Examples/Project Atlas|Project Atlas]] sets `priority: 1`.
- Another project sets `priority: 3`.
- [[Examples/Project Borealis|Project Borealis]] is still being triaged and sets `%%.priority:: TBD%%`.
- The remaining 497 notes (books, research logs, recipes) do not mention `priority` at all.

If you ask for notes where **priority is not 1** (`.priority != 1` or `not (.priority == 1)`):

- Under naive **two-valued logic**, `.priority == 1` evaluates to `false` on all 497 unrelated notes and on `"TBD"`, so `not false` flips all 498 of them to **`true`**—flooding your project table with book reviews and malformed placeholders.
- Under Rhizome's **four-valued logic**, only notes with a valid non-`1` priority (`priority: 3`) evaluate to `TRUE`. Unrelated notes lacking `priority` evaluate to **`VACUOUS`**, and `"TBD"` evaluates to **`INVALID`**—neither of which flips to `TRUE` when negated.

---

## 2. Closed-World (`2VL`) vs. Open-World (`4VL`)

| Domain           | Fields                                                                                                                                | Truth Values                          | Rationale                                                                                                      |
| :--------------- | :------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------ | :------------------------------------------------------------------------------------------------------------- |
| **Closed-World** | `file.*`, `tags`, `aliases`, `cssclasses`, `headings`, `tasks`, `links`, `embeds`, `blocks`, `backlinks`, `search(...)`, graph arrows | `TRUE`, `FALSE`                       | Every note possesses a complete, well-defined file stat, tag set, link list, and prose body (even when empty). |
| **Open-World**   | `.prop`, `properties.prop`, `.(<Classifier>)`, and nullable sub-fields on collection items (`tasks.due`)                              | `TRUE`, `FALSE`, `VACUOUS`, `INVALID` | User properties are optional per note and may contain unparsed placeholders or type mismatches.                |

Because `tags` is Closed-World, `not #project/active` cleanly matches every note that does not carry `#project/active` (including notes with zero tags). Because `.priority` is Open-World, `not (.priority == 1)` matches only notes that have a valid `.priority` unequal to `1`.

---

## 3. The Four Epistemic Truth States

|   State   | Epistemic Meaning                                                                                                | Kept by `{% query %}` / `\| where:` | Kept by `\| reject:` |
| :-------: | :--------------------------------------------------------------------------------------------------------------- | :---------------------------------: | :------------------: |
|  `TRUE`   | At least one valid coerced value satisfies the predicate.                                                        |               **Yes**               |          No          |
|  `FALSE`  | Valid value(s) exist (or a Closed-World set is empty) and none satisfy the predicate.                            |                 No                  |       **Yes**        |
| `VACUOUS` | Open-World property is absent or all occurrences are vacuous (`null`, `""`, `[]`).                               |                 No                  |       **Yes**        |
| `INVALID` | Open-World occurrence failed normalization (Rung 1/2) or target coercion (Rung 3) and no sibling matched `TRUE`. |                 No                  |       **Yes**        |

Notice how `| where:` and `| reject:` form an **exact partition** of any note array: `| where: expr` retains `{TRUE}`, while `| reject: expr` retains `{FALSE, VACUOUS, INVALID}` so no note is ever silently lost when splitting a list into matching vs. non-matching buckets. By contrast, `| where: "not (" + expr + ")"` retains only `{TRUE}` after `not`—which corresponds strictly to notes whose original predicate was `FALSE`!

---

## 4. Truth Tables (`not`, `and`, `or`)

### Negation (`not` and `!=`)

`not` swaps `TRUE` ↔ `FALSE` and preserves both epistemic uncertainty states. `a != b` is defined identically as `not (a == b)`:

| Input (`x`) |  `not x`  |
| :---------: | :-------: |
|   `TRUE`    |  `FALSE`  |
|   `FALSE`   |  `TRUE`   |
|  `VACUOUS`  | `VACUOUS` |
|  `INVALID`  | `INVALID` |

### Conjunction (`and`)

`FALSE` dominates (`FALSE and INVALID` is `FALSE` because the note is already definitively ruled out), and `INVALID` takes priority over `VACUOUS` so data errors remain visible over mere absence:

|   `and`   |  `TRUE`   | `FALSE` | `VACUOUS` | `INVALID` |
| :-------: | :-------: | :-----: | :-------: | :-------: |
|  `TRUE`   |  `TRUE`   | `FALSE` | `VACUOUS` | `INVALID` |
|  `FALSE`  |  `FALSE`  | `FALSE` |  `FALSE`  |  `FALSE`  |
| `VACUOUS` | `VACUOUS` | `FALSE` | `VACUOUS` | `INVALID` |
| `INVALID` | `INVALID` | `FALSE` | `INVALID` | `INVALID` |

### Disjunction (`or`)

Exact De Morgan dual of `and` (`TRUE` dominates; `INVALID` takes priority over `VACUOUS`):

|   `or`    | `TRUE` |  `FALSE`  | `VACUOUS` | `INVALID` |
| :-------: | :----: | :-------: | :-------: | :-------: |
|  `TRUE`   | `TRUE` |  `TRUE`   |  `TRUE`   |  `TRUE`   |
|  `FALSE`  | `TRUE` |  `FALSE`  | `VACUOUS` | `INVALID` |
| `VACUOUS` | `TRUE` | `VACUOUS` | `VACUOUS` | `INVALID` |
| `INVALID` | `TRUE` | `INVALID` | `INVALID` | `INVALID` |

### Multi-Occurrence Properties

When a note defines multiple occurrences of the same property (for example, `rating > clarity: 4.8` and `rating > pacing: 4.5` on [[Examples/Book - Thinking in Systems|Thinking in Systems]]):

- Vacuous (`null`) occurrences act as neutral identity elements whenever at least one non-null occurrence exists.
- Non-null occurrences combine via `or` (`or4VL`)—including for `!=` (`.(rating) != 4.8` is `TRUE` because `4.5 != 4.8` is `TRUE`).

---

## 5. Bridging Back to Two-Valued Logic (`is [not] ...`)

Whenever you _want_ to include notes with missing or malformed properties—for example, surfacing untriaged projects or auditing broken data—use Rhizome's crisp two-valued epistemic operators (`is missing`, `is present`, `is null`, `is valid`, `is invalid`):

```liquid
{% query needs_triage %}
  file.parent == "Documentation/Examples"
  and #project
  and (.priority is missing or .priority is invalid)
{% endquery %}
```

Because `is missing` and `is invalid` always evaluate to `TRUE` or `FALSE`, combining them with boolean operators gives you explicit, unambiguous control over absent and malformed values.
