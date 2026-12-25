# Exports and imports

Share derived values, calculated rollups, and uncertain `~...~` estimates across `rhizome` codeblocks, inline `◊` expressions, and `{% query %}` filters—within the same note or across your entire vault—without duplicating formulas or modifying files on disk.

!!! note "Read-only in-memory evaluation and local storage"

    `{% export %}` and `{% import %}` never modify your vault files. Rhizome indexes exported path declarations in your local browser storage (IndexedDB) alongside your note scan cache and evaluates upstream `rhizome` codeblocks in memory on demand when an import is read.

---

## Publishing values (`{% export %}`)

**Purpose:** Publish a computed value from a live `rhizome` codeblock under a vault-wide `<ExportPath>` so other codeblocks, inline `◊` expressions, and queries can read it reactively.

**Syntax:**

```liquid
{% export <Expr> as <ExportPath> %}
{% export <Ident> %}
```

Inside a `{% rhizome %}` script block, omit the outer `{% ... %}` delimiters:

```liquid
{% rhizome
  assign (@today + 14d) as sprintEnd
  export sprintEnd as project.sprintEnd
%}
```

**Options and parameters:**

- **`<Expr> as <ExportPath>`:** Evaluates any Rhizome expression (numbers, text, booleans, dates, durations, `[...]` lists, `a..b` ranges, `~...~` uncertain estimates, or parenthesized query rollups such as `(query.tasks | size)`) and publishes it under `<ExportPath>` (`project.finish`, `team.velocity`, `metrics["q1 pace"]`). Wrap expressions that contain `|` filter pipes or binary operators in parentheses `(...)`.
- **`<Ident>` shorthand:** Writing `{% export finish %}` on a local variable or property path is shorthand for `{% export finish as finish %}`. Computed expressions (`(@today + 14d)`, `(items | size)`) require an explicit `as <ExportPath>` target.

**Default behavior:**

- `{% export %}` is silent: it produces zero Markdown output of its own while allowing surrounding Markdown in the same codeblock to render normally.
- In a `rhizome-sample` workbench, `{% export %}` evaluates locally so **Template Walkthrough** can preview the exported value without registering it across the vault until you change the fence to `rhizome`.

**Constraints:**

- **Top-level placement only:** `{% export %}` must appear at the root level of a `rhizome` (or `rhizome-sample`) codeblock—or as a top-level line of a root `{% rhizome %}` script block. Placing `{% export %}` inside `{% if %}`, `{% for %}`, `{% capture %}`, `{% callout %}`, `{% heading %}`, `{% block %}`, or inside a `{% render %}` partial or `{% layout %}` file reports a syntax error. To export a conditional value, compute it first (for example with `| choose:`) and export once at top level.
- **Pure reactive codeblocks only:** A codeblock that uses `{% export %}` cannot combine it with one-time note-editing or interactive tags (`{% target %}`, `{% frontmatter %}`, `{% cursor %}`, `{% prompt %}`, `{% suggest %}`).
- **Inline `◊` spans are read-only:** Inline expressions cannot publish exports (`@export` is rejected with a syntax error).
- **No intra-block duplicates or prefix collisions:** A single codeblock cannot declare the same `<ExportPath>` twice or export both a scalar (`project`) and a nested key (`project.finish`).

---

## Reading exported values (`{% import %}` and `@import.*`)

**Purpose:** Read an exported value or namespace group inside templates, inline `◊` spans, and `{% query %}` filters.

**Syntax:**

```liquid
{% import <ExportPath> %}
{% import <ExportPath> as <Ident> %}
{{ @import.<ExportPath> }}
```

| Surface                     | How to read an export                                                                                    |
| :-------------------------- | :------------------------------------------------------------------------------------------------------- |
| Scoped template tag         | `{% import project.finish %}` (binds `finish`) or `{% import project.finish as deadline %}`              |
| Namespace group import      | `{% import project %}` (binds frozen object `{ finish, velocity, ... }` so `{{ project.finish }}` works) |
| Direct template expression  | `{{ @import.project.finish \| date: "YYYY-MM-DD" }}`, `{{ @import.metrics["q1 pace"] }}`                 |
| Inline `◊` expression       | `` Target date: `◊ @import.project.finish \| date: "YYYY-MM-DD"` ``                                      |
| `{% query %}` filter clause | `.due <= @import.project.finish`, `(.days <= @import.budget.days) >= 80%`                                |

**Unresolved paths:**

- When no `rhizome` codeblock in the vault exports `<ExportPath>`, reading it via `{% import %}` or `@import.<ExportPath>` evaluates to `null` ([vacuous](glossary.md#vacuous) in filters—skipped by strict comparisons unless guarded with `?`, or handled in output with `| default:`).
- In `rhizome-sample`, **Template Walkthrough → Things to Check** lists any unresolved import paths so typos are easy to spot before publishing.

### Multi-note example

**Note: `Planning/Roadmap.md`**

````markdown
```rhizome
{%- assign 2027-03-15 as cutoff -%}
{%- export cutoff as project.cutoff -%}
Cutoff date: {{ cutoff | date: "YYYY-MM-DD" }}
```
````

**Note: `Tasks/Launch Checklist.md`**

```markdown
---
tags: [milestone]
due: 2027-03-01
---
```

**Note: `Dashboards/Release Status.md`**

````markdown
Target window closes on `◊ @import.project.cutoff | date: "YYYY-MM-DD"`.

```rhizome
{%- import project.cutoff as deadline -%}
{%- query due_before_cutoff -%}
  #milestone and .due <= @import.project.cutoff
{%- endquery -%}
Milestones due by {{ deadline | date: "YYYY-MM-DD" }}:
{{ query.due_before_cutoff | list: (@item | wikilink) }}
```
````

**Rendered output in `Dashboards/Release Status.md`:**

```markdown
Target window closes on 2027-03-15.

Milestones due by 2027-03-15:
- [[Tasks/Launch Checklist|Launch Checklist]]
```

---

## Single-owner rule, clashes, and cycles

Every `<ExportPath>` has at most **one** owning `rhizome` codeblock across your vault:

- **Duplicate or prefix clashes:** If two codeblocks export the same `<ExportPath>` (such as `project.cutoff` in two notes), or one exports a scalar (`project`) while another exports a nested key (`project.cutoff`), both codeblocks highlight a warning naming the conflicting note and line (`[[Planning/Roadmap]] (line 3)`).
- **Import cycles:** If codeblocks form a dependency loop (`Note A` imports `b.cost` while `Note B` imports `a.cost`), Rhizome detects the cycle without freezing and highlights the full loop trace on each participating `{% export %}`.
- **Safe conflict behavior:** A clashing or cyclic `<ExportPath>` evaluates to [invalid](glossary.md#invalid) in queries and conditionals (`@import.project.cutoff is invalid` is `true`, `@import.project.cutoff is null` is `false`, and `?` nullable operators do **not** treat it as missing), and renders empty in template output with a warning. Healthy sibling keys under the same namespace (`project.velocity`) continue working unaffected.

---

## Correlated uncertain ranges and cross-note `| drivers`

When a `rhizome` codeblock exports an [uncertain range](glossary.md#uncertain-range) (`~...~` or `| estimate`), Rhizome preserves its scenario identity across every downstream note and renames:

- **Shared upstream factors stay correlated:** If `Assumptions.md` exports `~0.7, 1.0, 1.5~ as team.pace` and both `Backend.md` and `Frontend.md` divide their work by `@import.team.pace`, summing `@import.backend.days + @import.frontend.days` in a roll-up note aligns all `2,000` scenarios on the same `team.pace` draws instead of canceling out shared risk.
- **Cross-note `| drivers` attribution:** Piping a roll-up forecast into `| drivers` traces variance all the way back to the upstream note and export path (`[[Assumptions|team.pace]]`), and renaming `Assumptions.md` updates those links automatically without changing forecast numbers.

---

## Reserved `rhizome.*` system namespace

Paths starting with `rhizome.` are reserved for vault-level Rhizome configuration so user exports never collide with future language settings:

| Domain                 | Reserved paths                                                                                                                                                                                  |
| :--------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rhizome.calendar.*`   | `workdays`, `hemisphere`, `seasons`, `observedHolidays`, `holidays.<name>`, and 2-level custom categories `<category>.<name>`                                                                   |
| `rhizome.tasks.*`      | `briefing`                                                                                                                                                                                      |
| `rhizome.typography.*` | `quotes`, `ellipsis`, `dashes`, `nbsp`, `hairspace`, `markdown` (inherited automatically by [`\| typography`](formatting-and-typography.md#manuscript-polish-typography-and-rhizometypography)) |
| `rhizome.docx.*`       | `paperSize`, `endMark`                                                                                                                                                                          |

Exporting a scalar directly to `as rhizome` or `as rhizome.<domain>`—or mistyping a reserved key such as `rhizome.calender.workdays`—reports an editor error, with a one-click **Change to 'rhizome.calendar.workdays'** quick fix for single-character typos:

````markdown
```rhizome
{%- export ["Mon", "Tue", "Wed", "Thu", "Fri"] as rhizome.calendar.workdays -%}
{%- export [true, "Ser ", " II"] as rhizome.typography.nbsp -%}
{%- export "A4" as rhizome.docx.paperSize -%}
```
````

If a `rhizome.*` export has a conflict or wrong value type at runtime, Rhizome falls back to the built-in default for that single setting while keeping valid sibling settings active.

**Related:** [Sharing values across notes without hidden coupling](../explanation/sharing-values-across-notes.md), [Formatting and typography](formatting-and-typography.md), [Variables and system values](variables-and-system-values.md), [Template tags](template-tags.md), [Uncertain visualizations and sensitivity drivers](uncertain-visualizations-and-drivers.md).
