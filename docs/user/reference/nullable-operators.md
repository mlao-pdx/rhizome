# Nullable comparison operators

Attach `?` to the left side, right side, or both sides of any comparison operator (`?==`, `==?`, `?==?`, `?!=`, `?<=`, `?in`, `?contains`, `?overlaps`, `?matches`, …) to let notes with a **missing or empty** property pass the comparison without wrapping the clause in `(... or .prop is null)`.

Unusable values that fail type conversion (such as `priority:: TBD` when `priority` is a number) still stay excluded even when `?` is present.

---

## Side-placement visual model

Place `?` on the side of the operator whose value is allowed to be missing or blank:

| Form                               | Left side missing/blank | Right side missing/blank | Typical use                                                                                                |
| :--------------------------------- | :---------------------: | :----------------------: | :--------------------------------------------------------------------------------------------------------- |
| `.due ?<= @today`                  |       **Passes**        |         Excluded         | Include notes with no `due` date alongside notes due on or before today.                                   |
| `.due <=? this.properties.cutoff`  |        Excluded         |        **Passes**        | Filter by `this.properties.cutoff` when set; keep all dated notes when `cutoff` is unset on the host note. |
| `.due ?<=? this.properties.cutoff` |       **Passes**        |        **Passes**        | Let either a missing note `due` date or an unset host `cutoff` pass.                                       |
| `.status ?!= "archived"`           |       **Passes**        |         Excluded         | Match every non-archived note, including notes that have not set `status` yet.                             |

---

## Complete operator table (28 nullable forms)

Every comparison operator supports `?` on each side that can hold an optional property:

| Base operator | Left-nullable | Right-nullable                                    | Both-nullable     |
| :------------ | :------------ | :------------------------------------------------ | :---------------- |
| `==`          | `?==`         | `==?`                                             | `?==?`            |
| `!=`          | `?!=`         | `!=?`                                             | `?!=?`            |
| `<`           | `?<`          | `<?`                                              | `?<?`             |
| `<=`          | `?<=`         | `<=?`                                             | `?<=?`            |
| `>`           | `?>`          | `>?`                                              | `?>?`             |
| `>=`          | `?>=`         | `>=?`                                             | `?>=?`            |
| `in`          | `?in`         | `in?`                                             | `?in?`            |
| `contains`    | `?contains`   | `contains?`                                       | `?contains?`      |
| `overlaps`    | `?overlaps`   | `overlaps?`                                       | `?overlaps?`      |
| `matches`     | `?matches`    | _(not supported — regex patterns cannot be null)_ | _(not supported)_ |

---

## Four-step evaluation order

Every comparison (strict or nullable) runs the same four steps in order:

1. **Invalid values block first:** If either side has only mistyped values (such as `"TBD"` compared against a number or date), the comparison does not match—even with `?`.
2. **Unmarked missing/empty values stay unselected:** If a side **without** `?` is missing or blank, the comparison is [vacuous](glossary.md#vacuous) (not selected).
3. **Marked missing/empty values pass:** Otherwise, if a side **with** `?` is missing or blank, the comparison evaluates to `true`.
4. **Present values compare normally:** When both sides have valid values, Rhizome runs the base operator (`<=`, `!=`, `in`, `matches`, and so on).

> [!CAUTION]
> Wrapping a nullable comparison in `not (...)` flips the missing-value pass into an exclusion: `not (.due ?<= @today)` excludes notes where `due` is missing (because `.due ?<= @today` was `true` for them). To find notes that have a `due` date strictly after today, write `.due > @today`.

---

## Multi-note example

This example shows how `?!=` and `?<=` include notes with missing properties while still rejecting mistyped values:

**Note: `Projects/Atlas.md`**

```markdown
---
tags: [project]
status: active
due: 2026-12-10
---
```

**Note: `Projects/Zephyr.md`**

```markdown
---
tags: [project]
---
```

**Note: `Projects/Borealis.md`**

```markdown
---
tags: [project]
status: archived
due: TBD
---
```

**Query block (evaluated on `2026-12-17`):**

````markdown
```rhizome
{%- query actionable -%}
  #project and .status ?!= "archived" and .due ?<= @today
{%- endquery -%}
{{ query.actionable | list: (@item | wikilink) }}
```
````

**Rendered output:**

```markdown
- [[Projects/Atlas|Atlas]]
- [[Projects/Zephyr|Zephyr]]
```

`Atlas` matches on its values, `Zephyr` passes both `?!=` and `?<=` because `status` and `due` are missing, and `Borealis` is excluded (`status` is `"archived"` and `due: TBD` is invalid).

---

## Editor warnings and guardrails

Rhizome flags redundant, contradictory, or ambiguous `?` placements in the editor so nullable queries stay clear:

- **Pairing `?` with `null` is a syntax error:** Writing `.due ?== null` or `.due ?!= null` fails with a direct fix (`Use '.due is null'` or `Use '.due is not null'`).
- **Redundant `?` on fixed values:** Placing `?` next to a literal (`5 ?<= .score` or `.due <=? @today`) or a built-in `file.*` / `tags` field warns that the side can never be null.
- **Contradictory `?` in `and` clauses:** Combining `.due is not null and .due ?<= @today` warns that the earlier clause already requires `.due` to be present.

**Related:** [Query syntax](query-syntax.md), [Sets, ranges, and intervals](sets-and-intervals.md), [How missing and invalid properties behave](../explanation/missing-and-invalid-values.md).
