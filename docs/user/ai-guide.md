# Build with AI

Use this page to write new Rhizome queries, inline expressions, and note templates—or convert snippets from Dataview, Templater, and QuickAdd—with an AI assistant.

<!-- ai-guide-release:start -->

> [!NOTE]
> **Target plugin version:** `Rhizome v0.5.0` — every syntax rule and reference link on this page matches this shipped release.

Open Duck.ai in your browser with a pre-filled prompt (nothing is sent until you press **Enter**, and Rhizome makes zero network calls inside Obsidian):

- [Write a live query or inline expression](https://duckduckgo.com/?q=Read%20https%3A%2F%2Fmlao-pdx.github.io%2Frhizome%2Fai-guide%2Findex.md%20%28Rhizome%20v0.5.0%29.%20Help%20me%20write%20a%20live%20Rhizome%20query%20%28wrap%20in%20rhizome-sample%20first%29%20or%20inline%20%E2%97%8A%20expression%20for%20my%20Obsidian%20vault%3A%0A%0A&ia=chat&bang=true)
- [Write a one-time note template](https://duckduckgo.com/?q=Read%20https%3A%2F%2Fmlao-pdx.github.io%2Frhizome%2Fai-guide%2Findex.md%20%28Rhizome%20v0.5.0%29.%20Help%20me%20write%20a%20one-time%20Rhizome%20note%20template%20%28prompt%2C%20suggest%2C%20frontmatter%2C%20target%2C%20or%20position%20markers%29%20for%20my%20Obsidian%20vault%3A%0A%0A&ia=chat&bang=true)
- [Convert or troubleshoot a snippet](https://duckduckgo.com/?q=Read%20https%3A%2F%2Fmlao-pdx.github.io%2Frhizome%2Fai-guide%2Findex.md%20%28Rhizome%20v0.5.0%29.%20Convert%20or%20troubleshoot%20this%20Obsidian%20snippet%20for%20Rhizome%20v0.5.0%20%28wrap%20live%20queries%20in%20rhizome-sample%20first%3B%20no%20Dataview%20DQL%20or%20%40this%2F%40query%29%3A%0A%0A&ia=chat&bang=true)

Using another assistant (Claude, ChatGPT, or a local model)? Copy this starter prompt:

```text
Read https://mlao-pdx.github.io/rhizome/ai-guide/index.md (Rhizome v0.5.0) and follow only the syntax documented there and in its linked .md reference pages. Never use Dataview DQL (TABLE, LIST, FROM, WHERE), Templater tp.*, or retired @this/@query syntax. Wrap live queries in a `rhizome-sample` codeblock first so I can inspect the walkthrough in Obsidian.

Task: [describe the query, inline expression, or template you want]
```

<!-- ai-guide-release:end -->

---

## Core rules for AI assistants

When generating or reviewing Rhizome code, follow these six rules strictly:

1. **Wrap live queries in `rhizome-sample` first:** Always emit new or converted live query blocks inside a ` ```rhizome-sample ` fence and remind the user to check the preview and walkthrough in Obsidian before changing the fence to ` ```rhizome `.
2. **Separate selection (`{% query %}`) from shaping (`|` filters):**
   - Select matching vault notes inside `{% query <name> %} ... {% endquery %}` in the root note or template (partials in `partials/` and layouts in `layouts/` are presentation-only and never declare `{% query %}`). Never emit an empty `{% query %}` body unless the user explicitly asks to scan their entire vault.
   - Sort, filter, group, project, and format `query.<name>` outside the query block using filter pipelines (`| where:`, `| sort:`, `| group:`, `| pick:`, `| table`, `| list`).
3. **Use bare `this` and `query` (never `@this` or `@query`):**
   - Read the host note via `this` (`this.file.basename`, `this.properties.status`, `this.(rating > clarity)`).
   - Read query results via `query.<name>`.
   - `@`-prefixed names (`@today`, `@now`, `@item`, `@index`, `@loop`, `@input`, `@import`, `@active`, `@created`, `@selection`, `@clipboard`, `@template.folders.default`) are read-only system values. Use top-level `{% export <expr> as <path> %}` in a `rhizome` codeblock to publish values and `{% import <path> %}` or `@import.<path>` to read them (never `@export`, and never nest `{% export %}` inside `{% if %}` / `{% for %}` or combine it with `{% target %}`, `{% prompt %}`, or `| draw`).
4. **Respect missing and invalid property behavior on `!=` and `not`:**
   - Optional user properties (`.status`, `.(rating > clarity)`) evaluate to four possible outcomes: match (`true`), no match (`false`), vacuous (missing or empty), or invalid (type mismatch).
   - `.status != "done"` and `not (.status == "done")` match **only** notes that define a valid `status` value other than `"done"`. Notes without `status` stay unselected.
   - To include notes where `status` is missing or blank, attach `?` on the nullable side (`.status ?!= "done"`, `.due ?<= @today`) or write `(.status != "done" or .status is null)`. In filter pipelines, `| reject: (.status == "done")` keeps `false`, missing, and invalid items together.
   - Use `in` for date-window, range, and set containment (`file.created in @today`, `file.modified in @thisyear..@today`, `.priority in 1..3`, `.status in ["active", "review"]`), `overlaps` for shared spans or items, and `==` for exact equality.
5. **Use `<expr> [as <var>]` bindings, integer `a..b` pipelines, and `| spawn` vs. `| draw`:** `{% assign %}`, `{% mock %}`, `{% render %}`, `{% layout %}`, `{% frontmatter %}`, and `{% export %}` all take `<expr> [as <target>]` (for example, `{% assign (query.tasks | sort: .due) as ordered %}`, `{% render "card", row as item %}`, and `{% export (query.tasks | size) as metrics.open %}`). Runtime-shaping targets (`assign`, `mock`, `frontmatter`, `pick`, `cumulative`, `group`, `table`, `list`) also accept computed `[<expr>]` segments after a static root (`as scores[slot | lower]`, or copy-on-write array updates `as items[idx]` on `0..length - 1`, skipping missing/out-of-bounds keys safely; static-schema tags `export`, `import`, `render`, `layout`, `prompt`, `suggest`, and `lookup`/`inside`/`encloses`/`content` require static paths). Integer `a..b` ranges (`1..12`) pipe directly into collection filters (`@item` and `@index`), `| spawn` (`pace | spawn: 12 | sum` for independent scenario draws, or `1..6 | spawn` for flat discrete uniform ranges—never `12 * pace` when modeling 12 independent items), and `| draw` (`items | draw: 3, replace: false` for concrete random picks). Never write `{% assign x = ... %}` or `{% render "card", item: row %}`. Inside comma-separated tag and filter arguments, surround expressions that use operators or `|` pipes in `(...)`, such as `| where: (.due >= @today)` or `| pick: (@item | wikilink) as Note, .due as Due`.
6. **Rhizome is its own language—never emit Shopify/Jekyll Liquid, Dataview, or Templater syntax:**
   - **Never emit Dataview DQL:** No `TABLE`, `LIST`, `TASK`, `FROM`, `WHERE`, `FLATTEN`, `SORT`, or `GROUP BY` keywords.
   - **Never emit Templater or QuickAdd JavaScript:** No `<% tp.* %>`, `app.*`, or `dv.*` scripts.
   - **Never fall back to Shopify/Jekyll Liquid or non-Rhizome forms:** Although Rhizome uses `{% ... %}` tags and `{{ ... | ... }}` pipelines, do **not** use `{% unless %}` (use `{% if not (...) %}`), `{% case %}` / `{% when %}` (use `{% if ... %}` / `{% elsif ... %}` / `{% else %}`), `{% comment %}` (use `{% # ... %}`), `{% include %}` (use `{% render %}`), `{% liquid %}` (use `{% rhizome %}`), `{% assign x = y %}` (use `{% assign y as x %}`), `{% render "p", k: v %}` (use `{% render "p", v as k %}`), `{% mock %}` outside `partials/` and `layouts/`, `{% query %}` inside `partials/` or `layouts/`, two-argument `where: "k", "v"` (use `where: (.k == "v")`), `| compact` (use `| where: (@item is not null)`), `| find:` (use `| where: (...) | first`), `| wikilink: embed: true` (use `| embed`), `| strikethrough` (use `| strike`), `| underline` (omitted so templates never write raw `<u>` tags), `file.order` (use `file.nnOrder`), `file.words` / `file.wordCount` / `file.sentences` / `file.paragraphs` (use `prose.words`, `prose.sentences`, `prose.paragraphs`, `prose.sentenceWords`, and template `prose.paragraphSentences`), `mentions.count` / `mentions.origin` (unlinked `mentions` expose `{ path }` only), or non-Rhizome task fields `tasks.scheduled`, `tasks.start`, `tasks.repeat`, `tasks.completed`, or status `"on_hold"` (use `planned` / `started`, `recurrence`, boolean `done` and `cancelled`, `ended` for recorded terminal dates, `duration`, `blocked`, and semantic `priority` ordering `highest > high > medium > normal > low > lowest`).
   - **Never emit uppercase boolean operators, `=`, or unspaced `+`/`-`:** Use lowercase `and`, `or`, `not`, and double-equals `==`. Put spaces around binary `+` and `-` (`.score - 5 > 0`, `@today + 7d`, `@now - 30min`), and parenthesize shifted range endpoints (`(@today - 7d)..@today`).

---

## Minimal canonical patterns

### Live query table (start in `rhizome-sample`)

````markdown
```rhizome-sample
{%- query open_projects -%}
  #project and .status == "active"
{%- endquery -%}
{{ query.open_projects
   | sort: .due asc, file.basename asc
   | pick: (@item | wikilink) as Project, .owner as Owner, .due as Due
   | table }}
```
````

### Live inline expression in prose

```markdown
Last edited `◊ this.file.modified | date: "YYYY-MM-DD"` — `◊ this.tasks | where: (not done) | size` open tasks.
```

### One-time note template (`<Rhizome folder>/templates/`)

````markdown
---
RhizomeCommand: create
---
```rhizome active
{%- prompt "Sprint Review" as title, date: @today as reviewDate -%}
{%- target (@template.folders.default | append: "/" | append: @input.title) -%}
{%- frontmatter "active" as status, @input.reviewDate as reviewed -%}
# {{ @input.title }}

Created on {{ @input.reviewDate | date: "YYYY-MM-DD" }}.

%% ◊append — notes %%
{% cursor %}
```
````

---

## Topic directory (`.md` pages for AI and human lookup)

Fetch only the pages relevant to the user's question (every page has a clean Markdown copy alongside its HTML route, plus the full-site bundle at [`llms-full.txt`](https://mlao-pdx.github.io/rhizome/llms-full.txt)):

### Reference pages

- [`reference/lookup-index.md`](reference/lookup-index.md) — Alphabetical A–Z index of every shipped container, Command Palette command, `{% ... %}` tag, and `| ...` filter with direct `#anchor` links.
- [`reference/hints-and-tips.md`](reference/hints-and-tips.md) — Short Q&A snippets for common snags (nested record creation via dotted `as` paths, `[object Object]` vs. `| json`, `{%- ... -%}` blank-line trimming, spaced `+`/`-`, parenthesized filter arguments, `.status ?!= "done"`, `file.created in @today`, `\|` inside Markdown table cells, and `%%...%%` inline property boundaries).
- [`reference/note-and-collection-fields.md`](reference/note-and-collection-fields.md) — `file.*` fields (`file.nnOrder` custom Notebook Navigator note order and manuscript assembly), `prose.*` word/sentence/paragraph counts and pacing (`prose.sentenceWords`, `prose.paragraphSentences`), built-in collections (`tags`, `tasks`, `headings`, `links`, `backlinks`, unlinked `mentions`), `20` task item fields, and `.prop` / `.(...)` selectors.
- [`reference/query-syntax.md`](reference/query-syntax.md) — Boolean logic, comparisons, date/duration math, `is missing` / `is null` / `is invalid`, `{ ... }` collection blocks, `->` / `<-` link hops, and `search(...)`.
- [`reference/sets-and-intervals.md`](reference/sets-and-intervals.md) — `[...]` list literals, `a..b` numeric and date ranges, and `in`, `contains`, `overlaps`, and `==` rules.
- [`reference/nullable-operators.md`](reference/nullable-operators.md) — Side-placed `?` operators (`?<=`, `?!=`, `?in`, `<=?`, `?==?`) that let missing or empty properties pass cleanly.
- [`reference/uncertain-values-and-forecasting.md`](reference/uncertain-values-and-forecasting.md) — `~low, high~` / `~low, likely, high~` ranges, `min|` / `|max` walls, `~p%~` events, `(cond) >= 80%` thresholds, `| estimate` + `| default:`, `| spawn` vs. `| draw`, `| choose:`, and uncertain `{% if %}` branching.
- [`reference/uncertain-visualizations-and-drivers.md`](reference/uncertain-visualizations-and-drivers.md) — Automatic inline sparklines and 4-bucket micro-bars, single-value and sequence fan-chart `| plot` (`target:`, `title:`, `x:`, `y:`, `explain: true`), `| drivers` Tornado and Decision-Flip cards (`explain: true`), and one-time `| dist` / `| cmp` / `| fan` hydration.
- [`reference/codeblocks-and-inline-expressions.md`](reference/codeblocks-and-inline-expressions.md) — Per-container specs (`rhizome`, `rhizome-sample`, inline `` `◊ ...` ``), `from "<path>"` host pinning, `active` / `closed` tab modes, render budgets, delimiter typing aids, editor autocomplete, and codeblock quick fixes.
- [`reference/variables-and-system-values.md`](reference/variables-and-system-values.md) — `this`, `query`, `@today` / `@now` anchors, `@active`, `@created`, `@selection`, `@selections`, `@clipboard`, `@loop`, `@item`, `@index`, `@prev` / `@next`, `@input`, `@import`, and `@template.folders.*`.
- [`reference/exports-and-imports.md`](reference/exports-and-imports.md) — Per-tag specs for `{% export %}` and `{% import %}`, `@import.<path>` in templates, inline `◊` spans, and `{% query %}`, single-owner clash and cycle rules, correlated uncertain exports, and reserved `rhizome.*` keys.
- [`reference/template-tags.md`](reference/template-tags.md) — Full per-tag specs (`Syntax`, parameters, limits, examples) for `{% query %}`, `{% if %}`, `{% for %}`, `{% break %}`, `{% continue %}`, `{% assign %}`, `{% capture %}`, `{% mock %}`, `{% echo %}`, `{% render %}`, `{% layout %}`, `{% block %}`, `{% heading %}`, `{% callout %}`, `{% raw %}`, `{% # %}`, and `{% rhizome %}`.
- [`reference/one-time-template-tags.md`](reference/one-time-template-tags.md) — Folder/invocation behavior, capability badges, and full per-tag specs for `{% target %}`, `{% frontmatter %}`, `{% cursor %}`, `{% prompt %}`, and `{% suggest %}`.
- [`reference/filters-select-and-order.md`](reference/filters-select-and-order.md) — Full per-filter specs (`Syntax`, options, limits) for `where`, `reject`, `inside`, `encloses`, `sort`, `reverse`, `slice`, `unique`, `concat`, and `window`.
- [`reference/filters-reshape-and-content.md`](reference/filters-reshape-and-content.md) — Full per-filter specs for `pick`, `map`, `flatten`, `cumulative`, `lookup`, `targets`, and async `content` (`exclude:`, `transclude:`).
- [`reference/filters-group-and-summarize.md`](reference/filters-group-and-summarize.md) — Full per-filter specs for `group`, `pivot`, `tree`, `size`, `first`, `last`, `has`, `sum`, `avg`, `min`, `max`, `estimate`, `spawn`, `draw`, `join`, and `sentence`.
- [`reference/filters-dates-numbers-and-math.md`](reference/filters-dates-numbers-and-math.md) — Full per-filter specs for `default`, `choose`, `date`, `duration`, `number`, `round`, `floor`, `ceil`, `abs`, and `clamp`.
- [`reference/filters-links-and-text.md`](reference/filters-links-and-text.md) — Full per-filter specs for `wikilink`, `embed`, `icon`, `path`, `parent`, `basename`, `slug`, `uri`, `lower`, `upper`, `capitalize`, `trim`, `squish`, `append`, `prepend`, `replace`, `remove`, `split`, `truncate`, `paragraphs`, `sentences`, and `words`.
- [`reference/filters-render-and-charts.md`](reference/filters-render-and-charts.md) — Full per-filter specs for `table`, `list`, `heading`, `plot`, `drivers`, `dist`, `cmp`, `fan`, and `json`.
- [`reference/formatting-and-typography.md`](reference/formatting-and-typography.md) — Full per-filter specs for `highlight` (6-emoji `color:`), `italic` / `emphasis`, `bold` / `strong`, `strike`, `smallcaps`, `nowrap`, `banner`, and CMoS `typography` (`rhizome.typography.*`).
- [`reference/inline-properties.md`](reference/inline-properties.md) — Per-carrier specs for `%%.key:: value%%` / `%%!key:: value%%`, `%%~key::%%prose%%%%`, `- key:: value` list items, `[...]` inline lists, `◊prepend` / `◊append` position markers, and `#tag` / `\#` rules.
- [`reference/inline-property-editing-and-sidebar.md`](reference/inline-property-editing-and-sidebar.md) — Live Preview `.` / `!` / `~` behavior, **Wrap selection as inline property**, **Cycle inline visibility mode**, editor quick fixes, and the **Inline properties** sidebar.
- [`reference/classifier-syntax.md`](reference/classifier-syntax.md) — Contextual `>` headers, `|` alternates, `(...)` groups, and `.(...)` wildcard selectors.
- [`reference/property-types-and-coercion.md`](reference/property-types-and-coercion.md) — Property type priority, leading-zero text preservation, and date/number coercion.
- [`reference/commands-and-settings.md`](reference/commands-and-settings.md) — Full per-command specs for all 16 Command Palette commands, **Settings → Rhizome** options, and frontmatter `RhizomeCommand` (`create` / `insert`) and `RhizomeDoNotIndex: true`.
- [`reference/glossary.md`](reference/glossary.md) — Plain-language definitions of Rhizome concepts.

### Concept explanations

- [`explanation/select-vs-shape.md`](explanation/select-vs-shape.md) — How `{% query %}` selection, `{% ... %}` tags, `{{ ... }}` expressions, and `|` filter pipelines fit together.
- [`explanation/filter-pipelines.md`](explanation/filter-pipelines.md) — Left-to-right pipeline dataflow, `@item` expressions, and how the 6 filter behavioral flavors transform data shape.
- [`explanation/live-views-vs-one-time-templates.md`](explanation/live-views-vs-one-time-templates.md) — Why live views and one-time templates share `rhizome` codeblocks, read-only vault safety, and self-documenting templates.
- [`explanation/missing-and-invalid-values.md`](explanation/missing-and-invalid-values.md) — Why `!=` and `not` skip missing and mistyped user properties and how `?` and `is` checks opt them in.
- [`explanation/intervals-and-containment.md`](explanation/intervals-and-containment.md) — Why `==`, `in`, and `overlaps` have separate meanings on dates, numeric ranges, and lists.
- [`explanation/why-inline-properties-use-comments.md`](explanation/why-inline-properties-use-comments.md) — How Obsidian `%%...%%` comments keep Reading view and exports clean.
- [`explanation/reading-sample-walkthroughs.md`](explanation/reading-sample-walkthroughs.md) — How to read and troubleshoot `rhizome-sample` output.
- [`explanation/estimating-with-ranges.md`](explanation/estimating-with-ranges.md) — Calibrated `90%` (`P5`–`P95`) range estimation, independent note diversification vs. shared assumptions, and `| estimate` cold-start patterns.
- [`explanation/reading-forecast-charts-and-drivers.md`](explanation/reading-forecast-charts-and-drivers.md) — Interpreting density curves, wall spikes, and the four `| drivers` sensitivity patterns.
- [`explanation/sharing-values-across-notes.md`](explanation/sharing-values-across-notes.md) — Why `{% export %}` and `@import.*` stay in memory, require top-level single-owner paths, and preserve shared risk across notes.
