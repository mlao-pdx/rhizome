---
◊Rhizome:
  "001": "Do not index or query."
---

# How missing and invalid properties behave

In a spreadsheet or database table, every row has the same columns. In an Obsidian vault, project trackers, book notes, recipes, and daily logs live side by side without a shared schema. Treating every comparison as strictly `true` or `false` causes unexpected results as soon as you negate a filter with `!=` or `not`.

Rhizome keeps queries accurate in organic vaults by distinguishing **built-in note fields** (which every note has) from **user properties** (which may be missing or contain placeholder text).

---

## Why strict true/false logic breaks on `!=` and `not`

Suppose your vault has 500 notes:

- [[Examples/Project Atlas|Project Atlas]] sets `priority: 1`.
- Another project sets `priority: 3`.
- [[Examples/Project Borealis|Project Borealis]] is still being triaged and sets `%%.priority:: TBD%%`.
- The other 497 notes (books, field notes, daily logs) do not use `priority` at all.

Now suppose you ask for notes where **priority is not 1** (`.priority != 1` or `not (.priority == 1)`):

- Under strict **two-state (`true` / `false`) logic**, `.priority == 1` is `false` on all 497 unrelated notes and on `"TBD"`. Negating `false` flips all 498 of them to `true`—flooding your project view with book reviews and untriaged placeholders.
- In **Rhizome**, only notes with a valid number unequal to `1` (`priority: 3`) match. Notes without `priority` are treated as **vacuous (missing)**, and `"TBD"` is treated as **invalid**—neither of which flips to a match when negated.

---

## Built-in fields vs. user properties

| Category                 | Fields                                                                                                                                                         | Possible outcomes                                                                    | Why                                                                                          |
| :----------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------- |
| **Built-in note fields** | `file.*`, `tags` (`#tag`), `aliases`, `cssclasses`, `headings`, `tasks`, `links`, `embeds`, `blocks`, `backlinks`, `search(...)`, and link arrows (`->`, `<-`) | Match (`true`), No match (`false`)                                                   | Every note always has file metadata, a tag list, a link list, and body text—even when empty. |
| **User properties**      | `.prop`, `properties.prop`, `.(...)` classifiers, and optional task fields such as `tasks.due`                                                                 | Match (`true`), No match (`false`), Vacuous (missing/empty), Invalid (type mismatch) | User properties are optional per note and may hold freeform placeholders.                    |

Because `tags` is a built-in collection on every note, `not #project/active` matches every note that does not carry `#project/active` (including notes with zero tags). Because `.priority` is an optional user property, `not (.priority == 1)` matches only notes that actually define a valid numeric `priority` other than `1`.

---

## How the four outcomes filter notes

| Outcome                | When it happens                                                                                                                                  | Kept by `{% query %}` and `\| where:` | Kept by `\| reject:` |
| :--------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------- | :-----------------------------------: | :------------------: |
| **Match (`true`)**     | At least one valid value satisfies the condition.                                                                                                |                **Yes**                |          No          |
| **No match (`false`)** | Valid value(s) exist (or a built-in list is empty) and none satisfy the condition.                                                               |                  No                   |       **Yes**        |
| **Vacuous**            | The user property is missing on the note, or every occurrence is empty (`null`, `""`, `[]`).                                                     |                  No                   |       **Yes**        |
| **Invalid**            | A property value could not be converted to the expected type (such as `"TBD"` compared as a number) and no other occurrence on the note matched. |                  No                   |       **Yes**        |

> [!tip] Splitting a list cleanly without losing notes
> Piping a list into `| where: (.priority == 1)` keeps matching notes, while `| reject: (.priority == 1)` keeps everything else (`false`, vacuous, and invalid) so every note lands in one of the two buckets. By contrast, `| where: (.priority != 1)` keeps only notes with a valid non-`1` priority.

---

## Combining conditions with `not`, `and`, and `or`

- **`not` and `!=`:** Flip `true` ↔ `false`, while leaving **vacuous** and **invalid** unchanged (`a != b` means `not (a == b)`).
- **`and`:** Requires both sides to match. A definitive `false` rules the note out immediately (`false and invalid` is `false`); otherwise, **invalid** takes precedence over **vacuous** so mistyped data stays visible in diagnostics.
- **`or`:** Matches as soon as either side is `true` (`true or invalid` is `true`); if neither side matches, **invalid** again takes precedence over **vacuous**.
- **Notes with multiple values for the same property:** Empty occurrences are ignored when at least one non-empty value exists, and remaining values combine with `or`. On [[Examples/Book - Thinking in Systems|Thinking in Systems]] (`rating > clarity: 4.8` and `rating > pacing: 4.5`), `.(rating) != 4.8` matches because `4.5 != 4.8` is `true`.

---

## Checking for missing or invalid values explicitly

When you _want_ to find untriaged notes or audit mistyped properties, use `is` (or `is not`) to turn any property state into a direct `true` / `false` check:

```liquid
{% query needs_triage %}
  #project and (.priority is missing or .priority is invalid)
{% endquery %}
```

- `.priority is missing` — the property key does not appear on the note at all.
- `.priority is null` — the property is missing or blank (`""`, `null`, `[]`).
- `.priority is present` — the property key is written on the note (even if blank or invalid).
- `.priority is valid` — at least one value converted cleanly to its expected type.
- `.priority is invalid` — at least one value failed type conversion (such as `%%.priority:: TBD%%` on [[Examples/Project Borealis|Project Borealis]]).

> [!note] Inspecting unexpected results
> Change a codeblock fence from `rhizome` to `rhizome-sample` to see which notes were skipped due to missing or invalid property values. See [[Reference/Filter syntax#Checking missing, empty, or invalid properties|Filter syntax]] for the complete table of `is` checks.
