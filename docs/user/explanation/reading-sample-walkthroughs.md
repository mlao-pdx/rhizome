# Reading sample walkthroughs

Changing a codeblock fence from `rhizome` to `rhizome-sample` turns that block into an interactive authoring workbench right inside your note—without writing or modifying any files in your vault. Instead of guessing why a note did not match or why a template produced unexpected output, you can read how Rhizome ran your template and queries step by step.

See [Codeblocks and inline expressions](../reference/codeblocks-and-inline-expressions.md#rhizome-sample-codeblock) for opening fence options (`from`, `active`, `closed`) and [How missing and invalid properties behave](missing-and-invalid-values.md) for background on missing and mistyped property values.

<!-- ◊doc-screenshot: sample-workbench-overview -->

---

## Two regions: preview on top, walkthroughs below

Every `rhizome-sample` block has two sections:

1. **Sample preview (top):** Shows the rendered Markdown output for a fast, representative sample of your matching notes (up to `100` notes per query, preserving linked notes across queries so joins and lookups still resolve). In templates inside `<Rhizome folder>/templates/`, header pills also preview the staged `Target:` path, `Tab:` mode, and a collapsible `Simulated Frontmatter (YAML)` block.
2. **Walkthrough callouts (bottom):** Explains what the template and each query did, ordered from overview down to reference details:
   - **Template Walkthrough** — Whole-template summary, step-by-step template walkthrough, and template-level checks.
   - **Query `<name>`** — One callout per `{% query %}` block in the order Rhizome runs them, showing query metadata, line-numbered query code, plain-language matching rules, and unusable property values.
   - **Concepts Reference** — Collapsible background cards for only the language features your codeblock used.

### Self-contained workbench example

````markdown
```rhizome-sample
{%- query active_projects -%}
  #project and .priority <= 2
{%- endquery -%}
{{ query.active_projects | sort: .priority asc | list: (@item | wikilink) }}
```
````

---

## Why errors float open while healthy sections stay collapsed

When everything works, walkthrough callouts start collapsed (`-`) so your note stays compact until you select a section to inspect it.

Whenever something prevents normal output, Rhizome opens (`+`) a red error callout right where you are looking:

- **Empty or blank sample preview:** If a template produces `0` characters (`Empty sample output`) or only spaces and line breaks (`Blank sample output (whitespace only)`), `Sample preview` tells you immediately—including the exact character and line counts when unstripped newlines around `{% assign %}` or `{% if %}` tags produced blank lines.
- **Unavailable sample preview:** If a syntax or runtime problem stops rendering, `Sample preview` shows `Sample preview unavailable` with the problem and a **Fix** suggestion, and floats the failing `Template Walkthrough` or `Query <name>` callout to the top of the stack directly underneath.

---

## Reading the Template Walkthrough

Opening **Template Walkthrough** shows up to three sections:

- **Summary:** Three concise sentences stating how the block ran (live codeblock vs. simulated new note, surrounding heading level, and any pinned `from "..."` host note), how many queries and notes participated, and how much output the sample produced compared with full-scale render limits.
- **Steps:** A numbered `1.`, `2.`, `3.` walkthrough of your template in reading order:
  - Multi-stage filter pipelines (`| where`, `| sort`, `| group`, `| pick`, `| table`, `| content`) show the pipeline snippet followed by numbered sub-steps explaining each stage in plain English.
  - Loops (`{% for %}`) appear once rather than repeating for every item, annotated with a `[~...]` size badge when a step accounts for at least 10% of the output so you can spot heavy sections at a glance.
  - Reusable partials (`{% render %}`) include a nested isolated-scope card listing passed `<expr> [as <var>]` inputs, shadowed names, and any outer variables that were not passed in (which evaluate to `null` inside the partial; `{% mock %}` preview inputs inside the partial are skipped during caller renders).
  - Layouts (`{% layout %}`) show the outer frame alongside passed inputs and which `{% block %}` slots were overridden by your template.
- **Things to Check:** Appears only when Rhizome spots something worth reviewing—such as a missing `from "..."` note, an unrecognized icon name falling back to a help icon, an unexpected parameter passed to `{% render %}` or `{% layout %}`, a note embed cycle in `| content`, or a query whose matches exceed its `cutoff:` limit in full renders—each paired with a concrete **Fix** line.

---

## Reading a Query walkthrough

Each **Query `<name>`** callout breaks a `{% query %}` block into four parts:

1. **Header bullets (`Defined`, `Timing`, `Results`, `Date & Time Reference`):** Shows where the query was declared, whether it runs before the template or inline against a staged `this` note, how many notes matched vs. were sampled, and the exact timestamp and timezone used for `@today` and `@now`.
2. **Query Code:** Displays your query once with `1 |`, `2 |` line numbers matching any diagnostic line references below.
3. **How Notes Match:** Translates every filter condition into plain-language numbered steps:
   - Shows how each property's type was chosen (configured in Obsidian, shared from frontmatter across your vault, or assessed automatically per value).
   - Reads contextual selectors such as `.(Frodo > Climax)` key-first (_"the `.Frodo` property under context `Climax`"_).
   - Expands date windows (`@today`, `2026-Q4`, `@today - 3w`) into exact local calendar boundaries.
   - Explains `search(...)` phrases word by word, including how ignored filler words (such as `"the"` or `"of"` in `"the art of the deal"`) still reserve word-position slots when checking phrase order and `near:` spans.
4. **Things to Check:** Lists syntax or type mismatches with inline highlights, warns if a path filter points inside your excluded `<Rhizome folder>`, and groups **Unusable Property Values** across your vault (for example, `"TBD"` on `Projects/Borealis.md` when comparing `.priority` as a number) with direct note links and a `.<property> is invalid` cleanup tip.

---

## Exploring Concepts Reference

At the bottom of the stack, **Concepts Reference** collects short reference cards—such as _Missing, Empty & Unusable Property Values_, _Contextual Properties (`.(Key > Context)`)_, _Whole-Word Block Search (`search(...)`)_, and _Date & Time Windows_ (complete with a visual timeline anchored to today's date). Each topic is its own nested collapsible callout, so you can open a single concept in Live Preview or Reading view without scrolling past unrelated topics.
