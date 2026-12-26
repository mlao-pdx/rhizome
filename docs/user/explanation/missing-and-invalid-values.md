# How missing and invalid properties behave

In a spreadsheet or database table, every row has the same columns. In an Obsidian vault, project trackers, book notes, recipes, and daily logs live side by side without a shared schema. Treating every comparison as strictly `true` or `false` causes unexpected results as soon as you negate a filter with `!=` or `not`.

Rhizome keeps queries accurate in organic vaults by distinguishing **built-in note fields** (which every note has) from **user properties** (which may be missing or contain placeholder text).

---

## Why strict true/false logic breaks on `!=` and `not`

Suppose your vault contains these four notes:

- `Projects/Atlas.md` sets `priority: 1`.
- `Projects/Orion.md` sets `priority: 3`.
- `Projects/Borealis.md` is still being triaged and sets `%%.priority:: TBD%%`.
- `Notes/Sourdough Starter.md` does not use `priority` at all.

Now suppose you ask for notes where **priority is not 1** (`.priority != 1` or `not (.priority == 1)`):

- Under strict **two-state (`true` / `false`) logic**, `.priority == 1` is `false` on `Sourdough Starter.md` and on `"TBD"`. Negating `false` flips both of them to `true`—flooding your project view with bread recipes and untriaged placeholders.
- In **Rhizome**, only `Projects/Orion.md` (`priority: 3`) matches. Notes without `priority` are treated as [vacuous](../reference/glossary.md#vacuous) (missing), and `"TBD"` is treated as [invalid](../reference/glossary.md#invalid)—neither of which flips to a match when negated.

---

## Built-in fields vs. user properties

Built-in fields exist on every Markdown note, whereas optional user properties may be absent or contain freeform placeholder text:

| Category                 | Fields                                                                                                                                                         | Possible outcomes                                                                    | Why                                                                                          |
| :----------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------- |
| **Built-in note fields** | `file.*`, `tags` (`#tag`), `aliases`, `cssclasses`, `headings`, `tasks`, `links`, `embeds`, `blocks`, `backlinks`, `search(...)`, and link arrows (`->`, `<-`) | Match (`true`), No match (`false`)                                                   | Every note always has file metadata, a tag list, a link list, and body text—even when empty. |
| **User properties**      | `.prop`, `properties.prop`, `.(...)` classifiers, and optional task fields such as `tasks.due`                                                                 | Match (`true`), No match (`false`), Vacuous (missing/empty), Invalid (type mismatch) | User properties are optional per note and may hold freeform placeholders.                    |

Because `tags` is a built-in collection on every note, `not #project/active` matches every note that does not carry `#project/active` (including notes with zero tags). Because `.priority` is an optional user property, `not (.priority == 1)` matches only notes that define a valid numeric `priority` other than `1`.

---

## How the four outcomes filter notes

Each outcome determines whether a note is kept or skipped by `{% query %}`, `| where:`, and `| reject:`:

| Outcome                | When it happens                                                                                                                                                                             | Kept by `{% query %}` and `\| where:` | Kept by `\| reject:` |
| :--------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :-----------------------------------: | :------------------: |
| **Match (`true`)**     | At least one valid value satisfies the condition.                                                                                                                                           |                **Yes**                |          No          |
| **No match (`false`)** | Valid value(s) exist (or a built-in list is empty) and none satisfy the condition.                                                                                                          |                  No                   |       **Yes**        |
| **Vacuous**            | The user property is missing on the note, every occurrence is empty (`null`, `""`, `[]`), or an `@import.<path>` has no exporting codeblock in the vault.                                   |                  No                   |       **Yes**        |
| **Invalid**            | A property value could not be converted to the expected type (such as `"TBD"` compared as a number) and no other occurrence matched, or an `@import.<path>` has clashing owners or a cycle. |                  No                   |       **Yes**        |

!!! tip "Splitting a list cleanly without losing notes"

    Piping a list into `| where: (.priority == 1)` keeps matching notes, while `| reject: (.priority == 1)` keeps everything else (`false`, vacuous, and invalid) so every note lands in one of the two buckets. By contrast, `| where: (.priority != 1)` keeps only notes with a valid non-`1` priority.

---

## Combining conditions with `not`, `and`, and `or`

Boolean operators preserve missing and invalid states so negations and compound rules stay honest:

- **`not` and `!=`:** Flip `true` ↔ `false`, while leaving **vacuous** and **invalid** unchanged (`a != b` means `not (a == b)`). When you want missing or blank properties to pass a comparison directly, attach `?` to the nullable side—such as `.priority ?!= 1` or `.due ?<= @today` (see [Nullable comparison operators](../reference/nullable-operators.md)).
- **`and`:** Requires both sides to match. A definitive `false` rules the note out immediately (`false and invalid` is `false`); otherwise, **invalid** takes precedence over **vacuous** so mistyped data stays visible in diagnostics.
- **`or`:** Matches as soon as either side is `true` (`true or invalid` is `true`); if neither side matches, **invalid** again takes precedence over **vacuous**.
- **Notes with multiple values for the same property:** Empty occurrences are ignored when at least one non-empty value exists, and remaining values combine with `or`. On a note with `"rating > clarity": 4.8` and `"rating > pacing": 4.5`, `.(rating) != 4.8` matches because `4.5 != 4.8` is `true`.

---

## Checking for missing or invalid values explicitly

When you _want_ to find untriaged notes or audit mistyped properties, use `is` (or `is not`) to turn any property state into a direct `true` / `false` check:

**Note: `Projects/Borealis.md`**

```markdown
---
tags: [project]
---

%%.priority:: TBD%%
```

**Note: `Projects/Zephyr.md`**

```markdown
---
tags: [project]
---

Kickoff scope still open.
```

**Query block:**

````markdown
```rhizome
{%- query needs_triage -%}
  #project and (.priority is missing or .priority is invalid)
{%- endquery -%}
{{ query.needs_triage | list: (@item | wikilink) }}
```
````

**Rendered output:**

```markdown
- [[Projects/Borealis|Borealis]]
- [[Projects/Zephyr|Zephyr]]
```

See [Query syntax](../reference/query-syntax.md#checking-missing-empty-or-invalid-properties) for the complete table of `is` checks (`is missing`, `is null`, `is present`, `is valid`, `is invalid`), and switch any codeblock fence to `rhizome-sample` to inspect skipped notes.
