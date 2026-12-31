# Glossary

Canonical plain-language definitions of terms used across Rhizome's interface and documentation.

### Active note

The note focused in your Obsidian workspace when you run a one-time template command (`@active`; `null` when no Markdown note is focused or inside live codeblocks and `◊` inline expressions). See [Variables and system values](variables-and-system-values.md#read-only-system-values).

### Bare list property

An unordered, non-task Markdown list item containing `::` (such as `- risk:: low`) that indexes as a property while remaining visible as a normal bullet in Reading view. See [Inline properties](inline-properties.md#bare-list-properties).

### Classifier

The property header before `::` (or in a YAML frontmatter key) that names a property and optional contexts (`rating > clarity`), plus alternates (`highlight > (Chapter 1 | systems)`) on `~` paired properties and `.(...)` selectors. See [Classifier syntax](classifier-syntax.md).

### Codeblock

A fenced `rhizome` or `rhizome-sample` Markdown code block. Renders a read-only live view inside normal vault notes, or creates and updates notes when invoked from `<Rhizome folder>/templates/`, `partials/`, and `layouts/`. See [Codeblocks and inline expressions](codeblocks-and-inline-expressions.md).

### Confidence threshold

An explicit percentage requirement placed on a parenthesized uncertain comparison—such as `(.finish <= 2027-03-15) >= 85%`—overriding the default `>= 50%` match rule. See [Uncertain values and forecasting](uncertain-values-and-forecasting.md#querying-and-comparing-uncertain-values).

### Context

An ordered qualifier attached to a property key with `>`—for example, `Chapter 1` in `highlight > Chapter 1`—allowing you to filter either all `.(highlight)` entries or specific `.(highlight > Chapter 1)` entries.

### Exported value

A derived value or uncertain range published in memory at the top level of a `rhizome` codeblock via [`{% export %}`](exports-and-imports.md#export) and read across codeblocks, inline `◊` expressions, and `{% query %}` conditions via [`{% import %}`](exports-and-imports.md#import) or `@import.<path>`. See [Exports and imports](exports-and-imports.md).

### Fan chart

A multi-step trajectory chart rendered when a sequence of steps (such as [`| cumulative`](filters-reshape-and-content.md#cumulative)) is piped into [`| plot`](filters-render-and-charts.md#plot) (`x:`, `y:`), shading the `90%` outer band and `50%` inner band around the `50/50` center path across time or milestones (and frozen in one-time templates via [`| fan`](filters-render-and-charts.md#fan)). See [Uncertain visualizations and sensitivity drivers](uncertain-visualizations-and-drivers.md#distribution-charts-plot).

### Filter pipeline

A left-to-right chain of `| name` stages inside `{{ ... }}` or `` `◊ ...` `` that narrows, orders, reshapes, groups, summarizes, formats, or renders data without nested loops. See [How filter pipelines shape data](../explanation/filter-pipelines.md) and the [A–Z lookup index](lookup-index.md).

### Folder template

A mapping configured in **Settings → Rhizome → Folder templates** that associates a vault folder (and its subfolders, unless overridden by a deeper subfolder mapping) with a template in `<Rhizome folder>/templates/` for [**Create new note from template**](commands-and-settings.md#create-new-note-from-template) and [**Create new note from unresolved link**](commands-and-settings.md#create-new-note-from-unresolved-link). See [Commands and settings](commands-and-settings.md#settings).

### Host note

The note represented by `this` inside an inline `◊` expression or `rhizome` codeblock. Defaults to the note containing the expression or block unless overridden with `from "<path>"` on the opening fence. See [Codeblocks and inline expressions](codeblocks-and-inline-expressions.md#rhizome-codeblock).

### House style

Vault-wide prose typography preferences exported under `rhizome.typography.*` (`quotes`, `ellipsis`, `dashes`, `nbsp`, `hairspace`, `markdown`) and inherited automatically whenever [`| typography`](formatting-and-typography.md#typography) runs without overriding that option. See [`| typography`](formatting-and-typography.md#typography).

### Inline expression

An inline code span starting with `◊` followed by a space and an expression (such as `` `◊ @today` ``) that renders a single live value in Live Preview and Reading view. See [Inline expression](codeblocks-and-inline-expressions.md#inline-expression).

### Inline property

Metadata written inside a note's body using Obsidian comments (`%%.key:: value%%`, `%%!key:: value%%`, `%%~key::%%text%%%%`), a bare list item (`- key:: value`), or a legacy Dataview field (`[key:: value]`). See [Inline properties](inline-properties.md).

### Inline properties sidebar

The read-only **Inline properties** pane opened in Obsidian's right sidebar via **Show inline properties**, listing the open Markdown note's live `Line`, `Key`, `Contexts`, and `Value` rows, highlighting the cursor's current line, and jumping the cursor into any property when selected. See [Inline property editing and sidebar](inline-property-editing-and-sidebar.md#inline-properties-sidebar).

### Invalid

The state of a user property whose written text cannot be converted to its expected type—such as `%%.priority:: TBD%%` when `priority` is a number—or an `@import.<path>` reference with clashing owners or an import cycle. Invalid values do not match `==` or `!=`; match them explicitly with `is invalid`. See [How missing and invalid properties behave](../explanation/missing-and-invalid-values.md).

### Layout

A reusable presentation wrapper note in `<Rhizome folder>/layouts/` containing one fenced `rhizome` (or `rhizome-sample`) codeblock, invoked with [`{% layout %}`](template-tags.md#layout) and [`{% block %}`](template-tags.md#block) while ignoring surrounding documentation prose.

### Mock value

A preview-only variable binding declared with [`{% mock %}`](template-tags.md#mock) inside a partial (`partials/`) or layout (`layouts/`) note so the file renders realistic sample output when opened directly, while doing nothing when invoked by a caller via [`{% render %}`](template-tags.md#render) or [`{% layout %}`](template-tags.md#layout).

### Nullable operator

A comparison operator with `?` placed on its left side (`?<=`, `?!=`, `?in`, `?matches`), right side (`<=?`, `in?`), or both sides (`?<=?`, `?==?`) so a missing or blank value on the `?` side passes as `true` while mistyped values remain excluded. See [Nullable comparison operators](nullable-operators.md).

### Partial

A reusable presentation snippet note in `<Rhizome folder>/partials/` containing one fenced `rhizome` (or `rhizome-sample`) codeblock, rendered with [`{% render %}`](template-tags.md#render) in its own isolated variable scope while ignoring surrounding documentation prose.

### Position marker

A standalone Obsidian comment line beginning with `◊prepend` or `◊append` (for example, `%% ◊append — log %%`) that marks where a one-time template inserts new entries inside an existing note. See [Inline properties](inline-properties.md#position-markers).

### Prose hierarchy

The built-in `prose` object on every note (`prose.words`, `prose.sentences`, `prose.paragraphs`, `prose.sentenceWords`, and `prose.paragraphSentences`), counting visible prose words, sentences, and blocks while skipping frontmatter, code blocks, comments, `#tags`, task checklists, display math, and embeds. See [Note and collection fields](note-and-collection-fields.md#prose-counts-and-pacing-prose).

### Query

A `{% query <name> %}...{% endquery %}` block in a root note or template that selects matching vault notes from Rhizome's index and stores them at `query.<name>`. See [Query syntax](query-syntax.md).

### Rhizome folder

The vault folder configured in **Settings → Rhizome → Rhizome folder** (`Rhizome` by default) that holds `templates/`, `partials/`, `layouts/`, plus optional `calibration/` decks and frontmatter-free diagnostic `logs/`. Rhizome creates `templates/`, `partials/`, and `layouts/` inside this folder automatically when confirmed or changed, and excludes notes inside it from vault queries.

### Template command (`RhizomeCommand`)

An optional YAML frontmatter property (`"create"`, `"insert"`, or `["create", "insert"]`) on a template in `<Rhizome folder>/templates/` that registers dedicated Command Palette entries with rename-stable command IDs so user-assigned hotkeys survive file renames and subfolder moves. See [Reserved frontmatter properties](commands-and-settings.md#rhizomecommand).

### Sample workbench

The interactive authoring view activated by changing a codeblock fence from `rhizome` to `rhizome-sample`, displaying a bounded `Sample preview` above `Template Walkthrough`, `Query` walkthroughs, `Things to Check` diagnostics, and nested `Concepts Reference` cards. See [Reading sample walkthroughs](../explanation/reading-sample-walkthroughs.md).

### Sensitivity driver

An upstream uncertain property, local variable, or `| estimate` forecast ranked by `| drivers` according to its rank-correlation share (`share`) and outcome shift (`when low` vs. `when high`). See [Uncertain visualizations and sensitivity drivers](uncertain-visualizations-and-drivers.md#sensitivity-analysis-drivers).

### Target note

The vault note created or updated by a [`{% target %}`](one-time-template-tags.md#target) block when you run [**Create new note from template**](commands-and-settings.md#create-new-note-from-template) or [**Insert from template**](commands-and-settings.md#insert-from-template) (or the new note created when **Create new note from template** runs a template without `{% target %}`).

### Template tag

A `{% ... %}` construct inside a `rhizome` codeblock that controls structure, queries, variable bindings, cross-note exports/imports, reusable partials/layouts, or one-time note actions. See [Template tags](template-tags.md) and [One-time template tags](one-time-template-tags.md).

### Temporal anchor

A read-only `@` date or time keyword—such as `@today`, `@now`, `@thisweek`, or `@thisquarter`—pinned to a single timestamp for the duration of a render pass. See [Query syntax](query-syntax.md#dates-periods-and-relative-anchors).

### Uncertain range

An estimate written in `~...~`—such as `~4d, 6d, 15d~`, `~0|10, 25~`, or `~75%~`—representing a smooth symmetric or skewed `90%` (`P5`–`P95`) curve or scenario probability propagated across `2,520` paired scenarios. See [Uncertain values and forecasting](uncertain-values-and-forecasting.md).

### Unlinked mention

A whole-word occurrence of a note's `file.basename` or frontmatter `aliases` inside another searchable note that does not yet link to or embed that note, exposed as `{ path }` entries on `mentions` and traversed with `mentions <-` (incoming) and `mentions ->` (outgoing). See [Note and collection fields](note-and-collection-fields.md#unlinked-mentions-mentions).

### Vacuous

The state of an optional user property that is absent from a note or set to an empty value (`""`, `null`, `[]`). Vacuous properties do not match `==` or `!=`; check for them with `is missing` or `is null`. See [How missing and invalid properties behave](../explanation/missing-and-invalid-values.md).
