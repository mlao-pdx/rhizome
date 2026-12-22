# Sharing values across notes without hidden coupling

Once a vault grows beyond single-note queries, you often want one note's calculation—a sprint cutoff date, a team pace factor, or a rolled-up task forecast—to feed another note's dashboard, prose summary, or query filter.

Most tools force a trade-off between **copy-pasting formulas** across notes (which drift out of sync) and **writing derived values back into YAML frontmatter** (which dirties Git history, triggers sync conflicts across devices, and hides where numbers came from). Rhizome's `{% export %}` and `{% import %}` / `@import.*` take a third path: **explicit, single-owner, in-memory dataflow**.

---

## Why exports never write to your files

In Rhizome, your Markdown notes remain the source of truth for authored facts, while derived values stay in memory:

- **Zero file churn:** Editing an upstream `rhizome` codeblock updates dependent views and inline `◊` spans immediately without touching disk timestamps, YAML frontmatter, or Obsidian Sync / Git diffs on downstream notes.
- **Local declaration index:** Rhizome records which `rhizome` codeblocks declare which `<ExportPath>` names inside your local browser storage (IndexedDB) alongside its note scan cache. User exports evaluate in memory only when another view explicitly reads them with `{% import %}` or `@import.*`—with the sole exception of reserved `rhizome.*` settings (`rhizome.calendar.*`, `rhizome.tasks.*`, `rhizome.typography.*`, `rhizome.docx.*`), which Rhizome reads automatically when formatting or calculating those features.
- **Selective updates:** Editing an exporting codeblock refreshes only the views, queries, and inline `◊` spans that import its path, without re-scanning unrelated notes across your vault.

---

## Why `{% export %}` must stay at top level

Rhizome requires every `{% export %}` tag to sit at the root level of a `rhizome` codeblock (never nested inside `{% if %}`, `{% for %}`, or a `{% render %}` partial):

1. **Predictable vault discovery:** Because exports cannot hide inside runtime branches or loops, Rhizome always knows the complete set of exported paths in a note from a fast text scan—before running any queries or Liquid templates.
2. **Conditional values without conditional declarations:** When the _value_ itself depends on a condition or uncertain scenario, compute the value first and export it once at top level:

````markdown
```rhizome
{%- assign ~4d, 7d, 12d~ as rawDays -%}
{%- assign (~30%~ | choose: (rawDays + 3d), rawDays) as buffered -%}
{%- export buffered as release.eta -%}
Estimated duration: {{ buffered }}
```
````

---

## Why clashes and cycles become invalid instead of `null`

In a multi-thousand-note vault, two notes might accidentally export `project.finish`, or two dashboards might import each other in a loop.

If Rhizome silently picked whichever note loaded last—or silently turned the collision into `null`—downstream filters using [nullable `?` operators](../reference/nullable-operators.md) (such as `.due ?<= @import.project.finish`) would treat the broken wire as "no deadline set" and match every note in your vault.

Instead, Rhizome treats ownership clashes and dependency cycles as **[invalid](../reference/glossary.md#invalid)** (the same state used when a numeric property contains `"TBD"`):

- **Strict and `?` filters both stay safe:** Neither `.due <= @import.project.finish` nor `.due ?<= @import.project.finish` matches when `project.finish` has two competing owners or a dependency loop.
- **Explicit checks work when you want them:** `@import.project.finish is invalid` evaluates to `true` (while `is null` is `false`), and sibling keys under the same namespace (`project.velocity`) keep working normally.
- **Actionable editor warnings:** Both owning notes show a warning naming the other note and line (`[[Planning/Q1]] (line 4)`), so you can rename one path and restore a single source of truth.

---

## Preserving shared risk across notes

When two teams depend on the **same** uncertain assumption—such as a shared review bottleneck or staffing multiplier—treating their estimates as independent understates total risk because optimistic draws in one note cancel pessimistic draws in the other.

Exporting an [uncertain range](../reference/glossary.md#uncertain-range) from one upstream note solves both problems at once:

**Note: `Planning/Assumptions.md`**

````markdown
```rhizome
{%- export ~0.7, 1.0, 1.4~ as team.pace -%}
```
````

**Note: `Planning/Backend.md`**

````markdown
```rhizome
{%- export ((10d / @import.team.pace) + ~2d, 5d~) as backend.days -%}
```
````

**Note: `Planning/Frontend.md`**

````markdown
```rhizome
{%- export ((8d / @import.team.pace) + ~1d, 3d~) as frontend.days -%}
```
````

**Note: `Planning/Rollup.md`**

````markdown
```rhizome
{%- assign (@import.backend.days + @import.frontend.days) as total -%}
Total effort: {{ total }}
{{ total | drivers }}
```
````

In `Planning/Rollup.md`, every scenario where `team.pace` is slow slows down **both** `backend.days` and `frontend.days` together, and `{{ total | drivers }}` ranks `[[Planning/Assumptions|team.pace]]` alongside the local backend and frontend ranges—even if you later rename or move `Assumptions.md` to another folder.

**Related:** [Exports and imports](../reference/exports-and-imports.md), [How missing and invalid properties behave](missing-and-invalid-values.md), [Estimating with calibrated ranges](estimating-with-ranges.md).
