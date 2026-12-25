# Rhizome documentation

Rhizome indexes note properties, tags, tasks, headings, links, and prose blocks in your Obsidian vault, then lets you query, format, and generate Markdown using one consistent language.

## Documentation sections

### Build with AI

Use [Build with AI](ai-guide.md) to write live queries, inline expressions, and one-time templates—or convert existing Dataview, Templater, and QuickAdd snippets—using pre-filled Duck.ai links or any assistant that reads Markdown. Every page on this site also publishes a clean `.md` copy and [`llms.txt`](https://mlao-pdx.github.io/rhizome/llms.txt) index.

### Reference

Complete, copyable guides for every shipped command, setting, tag, filter, operator, and inline syntax form:

- [Glossary](reference/glossary.md) — Plain-language definitions of Rhizome terms.
- [Inline properties](reference/inline-properties.md) — Comment-wrapped `.`, `!`, and `~` properties, `- key:: value` list properties, `◊prepend` / `◊append` position markers, and legacy Dataview fields.
- [Inline property editing and sidebar](reference/inline-property-editing-and-sidebar.md) — Live Preview badges and hidden `!` navigation, prose authoring commands, editor quick fixes, and the read-only **Inline properties** sidebar.
- [Classifier syntax](reference/classifier-syntax.md) — Grouping and scoping properties with contexts (`>`), alternates (`|`), parentheses, and `.(...)` selectors.
- [Property types and coercion](reference/property-types-and-coercion.md) — How Obsidian property types, frontmatter values, and inline values determine numbers, dates, checkboxes, and text.
- [Note and collection fields](reference/note-and-collection-fields.md) — Built-in `file.*` metadata including `file.nnOrder` custom note order, collections (`tags`, `tasks`, `headings`, `links`, `backlinks`), and `.prop` selectors.
- [Filter syntax](reference/filter-syntax.md) — Boolean logic, comparisons, date math, missing/invalid checks, linked-note traversal, and `search(...)`.
- [Sets, ranges, and intervals](reference/sets-and-intervals.md) — `[...]` list literals, `a..b` numeric and date ranges, and `in`, `contains`, `overlaps`, and `==` rules.
- [Nullable comparison operators](reference/nullable-operators.md) — Side-placed `?` operators (`?<=`, `?!=`, `?in`, `<=?`, `?==?`) that let missing or empty properties pass cleanly.
- [Uncertain values and forecasting](reference/uncertain-values-and-forecasting.md) — `~low, high~` ranges, `~p%~` events, confidence thresholds, rollups, `| estimate`, `| choose:`, and uncertain `{% if %}` branches.
- [Uncertain visualizations and sensitivity drivers](reference/uncertain-visualizations-and-drivers.md) — Automatic inline sparklines and micro-bars, interactive `| plot` charts, `| drivers` sensitivity cards, and `| dist` / `| cmp` sketches.
- [Codeblocks and inline expressions](reference/codeblocks-and-inline-expressions.md) — Fence options (`rhizome`, `rhizome-sample`, `from`, `active`, `closed`), inline `◊` spans, and editor autocomplete.
- [Variables and system values](reference/variables-and-system-values.md) — Reserved `this` and `query` keywords, `@` system values, and `@template.folders.*` fallback order.
- [Template tags](reference/template-tags.md) — Queries, conditionals, loops, variables, headings, callouts, script blocks, partials (`{% render %}`), and layouts (`{% layout %}`).
- [One-time template tags](reference/one-time-template-tags.md) — Creating and updating notes with `{% target %}`, `{% frontmatter %}`, `{% cursor %}`, `{% prompt %}`, and `{% suggest %}`.
- [Template filters](reference/template-filters.md) — Formatting dates, durations, numbers, links, embeds, Lucide icons (`| icon`), cleaned note prose (`| content`), groups, pivots, tables, and lists.
- [Formatting and typography](reference/formatting-and-typography.md) — Null-safe inline marks (`| highlight`, `| italic`, `| bold`, `| strike`), `| smallcaps`, `| nowrap`, centered `| banner` headers, and CMoS `| typography` with `rhizome.typography.*` house styles.
- [Commands and settings](reference/commands-and-settings.md) — Command Palette actions, unresolved-link note creation, and **Settings → Rhizome** options.

### Concept explanations

Mental models and design rationale behind how Rhizome behaves in real vaults:

- [How missing and invalid properties behave](explanation/missing-and-invalid-values.md) — Why missing or mistyped properties stay out of `!=` and `not` results instead of flooding your queries with unrelated notes.
- [Why intervals and sets separate `==`, `in`, and `overlaps`](explanation/intervals-and-containment.md) — Why exact bounds (`==`), containment (`in`), and shared intersection (`overlaps`) have distinct operators across dates, numbers, and lists.
- [Why inline properties use comments](explanation/why-inline-properties-use-comments.md) — How wrapping inline metadata in `%%...%%` comments keeps Reading view, PDF exports, and published sites clean.
- [Reading sample walkthroughs](explanation/reading-sample-walkthroughs.md) — How to inspect `Sample preview`, `Template Walkthrough`, `Query` walkthroughs, `Things to Check`, and `Concepts Reference` inside a `rhizome-sample` block.
- [Estimating with calibrated ranges](explanation/estimating-with-ranges.md) — Why `90%` (`P5`–`P95`) ranges beat single-number padding, how independent items diversify, and how `| estimate` learns from your vault history.
- [Reading forecast charts and sensitivity drivers](explanation/reading-forecast-charts-and-drivers.md) — How to read density curves, wall spikes, and the four diagnostic patterns in `| drivers` Tornado and Decision-Flip cards.
