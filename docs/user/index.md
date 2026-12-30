# Rhizome documentation

Rhizome combines a vault query engine and a Markdown template engine into one local, offline language for Obsidian. It serves two connected jobs without forcing you to learn separate plugin dialects: **gaining insight into your existing notes** (live inline values, dashboards, prose metrics, and range-based forecasts) and **creating or updating notes** (reusable templates, interactive prompts, frontmatter updates, and position markers).

## Where Rhizome runs in your notes

Every Rhizome snippet lives inside standard Markdown so your files stay readable even if the plugin is disabled. You write Rhizome in two containers depending on scope:

- **Inline expressions (`` `◊ ...` ``):** Type `` `loz `` and press **Enter** anywhere in prose, headings, lists, or table cells to insert a live single-value span—such as `` `◊ @today` `` or `` `◊ this.tasks | where: (not done) | size` ``.
- **Fenced codeblocks (` ```rhizome ` and ` ```rhizome-sample `):** Multi-line blocks hold queries, multi-step pipelines, partials, and Markdown layouts. Inside normal vault notes, codeblocks render **read-only live views** that never modify files on disk; switching the fence to `rhizome-sample` opens an inline workbench with a bounded sample preview and plain-language walkthrough. Inside `<Rhizome folder>/templates/`, those same codeblocks become **one-time note templates** that create or update notes when you run a template command (see [How codeblocks power live views and templates](explanation/live-views-vs-one-time-templates.md)).

## Select, then shape: tags, expressions, and filters

Rhizome keeps vault lookups separate from formatting by pairing **queries** (which select notes from the in-memory index) with **filter pipelines** (which transform and render the matched data):

````markdown
```rhizome-sample
{%- query recent -%}
  file.modified in @thisyear..@today and #project
{%- endquery -%}
{{ query.recent
   | sort: .due asc, file.basename asc
   | pick: (@item | wikilink) as Project, .status as Status, .due as Due
   | table }}
```
````

Three building blocks appear in that snippet, and each has a distinct job across the language:

| Construct      | Delimiters                   | Role in Rhizome                                                                                                                                                               |
| :------------- | :--------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Tag**        | `{% ... %}`                  | Controls structure and actions—running `{% query %}` blocks, `{% if %}` branches, `{% for %}` loops, `{% assign %}` bindings, `{% export %}` values, or `{% target %}` edits. |
| **Expression** | `{{ ... }}` or `` `◊ ...` `` | Evaluates a note field, variable, calculation, or filter pipeline and writes the result into the rendered Markdown.                                                           |
| **Filter**     | `\| name` / `\| name: args`  | Transforms data step by step from left to right—narrowing and sorting lists, reshaping or grouping records, summarizing totals, formatting values, and rendering tables.      |

Read [How queries, tags, and templates fit together](explanation/select-vs-shape.md) for the full mental model, and [How filter pipelines shape data](explanation/filter-pipelines.md) to see how each filter category changes the shape of your data.

## Vault safety and plain Markdown guarantees

Your Markdown notes remain the single source of truth across every feature:

- **Read-only live rendering:** Viewing a note, switching tabs, or evaluating cross-note `{% export %}` and `@import.*` values happens strictly in memory without editing files or YAML frontmatter on disk.
- **Explicit one-time writes:** Files are created or updated only when you run a template command—and canceling an input prompt leaves your vault untouched.
- **Clean fallback everywhere:** Comment-based inline properties (`%%.key:: value%%`, `%%!key:: value%%`, `%%~key::%%prose%%%%`) hide cleanly in Obsidian's Reading view, PDF exports, and Obsidian Publish even without Rhizome installed.

## Where to go next

Use the left navigation bar to browse every page, or jump straight to your goal:

- **Write or convert snippets with AI:** Open [Build with AI](ai-guide.md) for version-matched rules, pre-filled Duck.ai links, and [`llms.txt`](https://mlao-pdx.github.io/rhizome/llms.txt) Markdown twins.
- **Query your vault safely:** Look up operators, intervals, collection `{ ... }` blocks, and `search(...)` in [Query syntax](reference/query-syntax.md), [Note and collection fields](reference/note-and-collection-fields.md), and [How missing and invalid properties behave](explanation/missing-and-invalid-values.md).
- **Look up any command, tag, or filter by name:** Jump straight to full syntax, parameter, and limit specs in the [A–Z lookup index](reference/lookup-index.md), [Filters: select, order, and window](reference/filters-select-and-order.md), [Formatting and typography](reference/formatting-and-typography.md), and [Uncertain values and forecasting](reference/uncertain-values-and-forecasting.md).
- **Create and update notes from templates:** Configure note paths, prompts, partials, and commands in [Codeblocks and inline expressions](reference/codeblocks-and-inline-expressions.md), [Template tags](reference/template-tags.md), [One-time template tags](reference/one-time-template-tags.md), and [Commands and settings](reference/commands-and-settings.md).
- **Record clean inline metadata:** Annotate prose inside Obsidian comments with [Inline properties](reference/inline-properties.md), [Classifier syntax](reference/classifier-syntax.md), and [Why inline properties use comments](explanation/why-inline-properties-use-comments.md).
- **Look up quick fixes or any Rhizome term:** Find short answers to common snags in [Hints and tips](reference/hints-and-tips.md), check plain-language definitions in the [Glossary](reference/glossary.md), or debug a live block with [Reading sample walkthroughs](explanation/reading-sample-walkthroughs.md).
