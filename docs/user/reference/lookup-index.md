# A–Z lookup index

Find any Rhizome container, Command Palette command, template tag, or pipeline filter alphabetically without guessing which category owns it. Every entry links directly to its full syntax, parameter, and limits specification.

---

## Codeblocks, inline expressions, and inline property containers

Rhizome code and metadata live inside seven standard Markdown containers across your notes:

| Container                                                                                   | Syntax                                  | Summary                                                                                         |
| :------------------------------------------------------------------------------------------ | :-------------------------------------- | :---------------------------------------------------------------------------------------------- |
| [Bare list properties](inline-properties.md#bare-list-properties)                           | `- key:: value`                         | Visible Markdown bullet item indexed as a note property.                                        |
| [Inline expression](codeblocks-and-inline-expressions.md#inline-expression)                 | `` `◊ <expr>` ``                        | Live single-value expression rendered inline in Live Preview and Reading view.                  |
| [Paired prose properties](inline-properties.md#paired-prose-properties)                     | `%%~classifier::%%prose%%%%`            | Indexes a visible sentence or phrase under one or more classifier contexts.                     |
| [Position markers](inline-properties.md#position-markers)                                   | `%% ◊append — label %%`                 | Standalone comment line marking where one-time `"prepend"` / `"append"` templates insert text.  |
| [`rhizome` codeblock](codeblocks-and-inline-expressions.md#rhizome-codeblock)               | ` ```rhizome `                          | Multi-line block for read-only live dashboards, `{% export %}` values, or one-time templates.   |
| [`rhizome-sample` codeblock](codeblocks-and-inline-expressions.md#rhizome-sample-codeblock) | ` ```rhizome-sample `                   | Interactive authoring workbench showing a bounded sample preview and plain-English walkthrough. |
| [Single inline properties](inline-properties.md#single-inline-properties)                   | `%%.key:: value%%` / `%%!key:: value%%` | Mid-paragraph metadata hidden in Reading view (`.` badge vs. `!` hidden in Live Preview).       |

---

## Commands (A–R)

Open the Obsidian Command Palette (`Ctrl+P` / `Cmd+P`) to run any command below (bind optional shortcuts in **Settings → Hotkeys**):

| Command                                                                                                   | Availability                          | Summary                                                                                     |
| :-------------------------------------------------------------------------------------------------------- | :------------------------------------ | :------------------------------------------------------------------------------------------ |
| [**Calibrate 90% range estimation**](commands-and-settings.md#calibrate-90-range-estimation)              | Always                                | Offline `10`-question trainer for practicing calibrated `90%` (`P5`–`P95`) bounds.          |
| [**Collect template inputs**](commands-and-settings.md#collect-template-inputs)                           | `templates/`, `partials/`, `layouts/` | Runs `{% prompt %}` and `{% suggest %}` in memory to preview `@input` without disk writes.  |
| [**Create new note from chosen template**](commands-and-settings.md#create-new-note-from-chosen-template) | Always                                | Opens the template picker unconditionally, bypassing folder mappings.                       |
| [**Create new note from template**](commands-and-settings.md#create-new-note-from-template)               | Always                                | Runs the matching folder template or opens the template picker to create/update notes.      |
| [**Create new note from unresolved link**](commands-and-settings.md#create-new-note-from-unresolved-link) | Cursor on unresolved `.md` link       | Creates the missing `.md` note at the link's exact path from a single-note template.        |
| [**Cycle inline visibility mode**](commands-and-settings.md#cycle-inline-visibility-mode)                 | Cursor on Rhizome inline comment      | Cycles comment properties through `~` → `.` → `!` → `~` in one undo step.                   |
| [**Format codeblock**](commands-and-settings.md#format-codeblock)                                         | Valid Rhizome codeblock               | Formats `{{ }}`, `{% %}`, `{% rhizome %}`, and `{% query %}` to `70` columns in one undo.   |
| [**Insert from template**](commands-and-settings.md#insert-from-template)                                 | Active Markdown editor                | Evaluates a template across every active selection and applies companion notes in one undo. |
| [**Insert inline expression**](commands-and-settings.md#insert-inline-expression)                         | Active Markdown editor                | Inserts `` `◊ ` `` or wraps the current selection as an inline expression.                  |
| [**Insert uncertain range**](commands-and-settings.md#insert-uncertain-range)                             | Active Markdown editor                | Guided builder/editor for `~low, high~` ranges, `min\|` / `\|max` walls, and `~p%~` events. |
| [**Reset template preview inputs**](commands-and-settings.md#reset-template-preview-inputs)               | Authoring file with stored inputs     | Clears stored in-memory `@input` preview answers and refreshes open previews.               |

---

## Commands (S–Z)

These six commands inspect inline properties or toggle editor display and codeblock syntax in one undo step:

| Command                                                                                                                         | Availability               | Summary                                                                                   |
| :------------------------------------------------------------------------------------------------------------------------------ | :------------------------- | :---------------------------------------------------------------------------------------- |
| [**Show inline properties**](commands-and-settings.md#show-inline-properties)                                                   | Always                     | Opens the read-only **Inline properties** right-sidebar pane with click-to-jump rows.     |
| [**Toggle block comment**](commands-and-settings.md#toggle-block-comment)                                                       | Inside Rhizome codeblock   | Wraps/unwraps `{% # ... %}` comments (or `# ` inside `{% rhizome %}` script blocks).      |
| [**Toggle plain comment collapsing in Live Preview**](commands-and-settings.md#toggle-plain-comment-collapsing-in-live-preview) | Always                     | Toggles Live Preview badge folding on plain single-line `%% ... %%` comments.             |
| [**Toggle sample workbench**](commands-and-settings.md#toggle-sample-workbench)                                                 | Inside Rhizome codeblock   | Flips the opening fence between `rhizome` and `rhizome-sample` in place.                  |
| [**Toggle template whitespace trimming**](commands-and-settings.md#toggle-template-whitespace-trimming)                         | Cursor on `{{` or `{%` tag | Cycles symmetric `-` whitespace trimming (`{{ ... }}` ↔ `{{- ... -}}`).                   |
| [**Wrap selection as inline property**](commands-and-settings.md#wrap-selection-as-inline-property)                             | Active Markdown editor     | Wraps selected single-line prose in `%%~::%%...%%%%` with the cursor on the property key. |

Templates in `<Rhizome folder>/templates/` can also register per-template **Create new note from template: `<path>`** and **Insert from template: `<path>`** commands via frontmatter [`RhizomeCommand`](commands-and-settings.md#rhizomecommand), and any note can opt out of indexing with [`RhizomeDoNotIndex: true`](commands-and-settings.md#rhizomedonotindex).

---

## Template tags (A–H)

Tags (`{% ... %}`) control branching, loops, bindings, reusable blocks, and note actions inside [`rhizome`](codeblocks-and-inline-expressions.md#rhizome-codeblock) and [`rhizome-sample`](codeblocks-and-inline-expressions.md#rhizome-sample-codeblock) codeblocks:

| Tag                                                          | Kind          | Summary                                                                                  |
| :----------------------------------------------------------- | :------------ | :--------------------------------------------------------------------------------------- |
| [`{% # %}`](template-tags.md#inline-comment)                 | Comment       | Author-only template or query comment producing zero output.                             |
| [`{% assign %}`](template-tags.md#assign)                    | Single tag    | Binds `<expr> [as <varPath>]` into local variables, nested paths, or array slots.        |
| [`{% block %}`](template-tags.md#block)                      | Paired block  | Declares or fills a named replaceable content slot for `{% layout %}`.                   |
| [`{% break %}`](template-tags.md#break)                      | Loop control  | Exits the innermost `{% for %}` loop immediately.                                        |
| [`{% callout %}`](template-tags.md#callout)                  | Paired block  | Wraps rendered content in an Obsidian `> [!type]` callout (`fold: "open" \| "closed"`).  |
| [`{% capture %}`](template-tags.md#capture)                  | Paired block  | Renders inner template text into a string variable.                                      |
| [`{% continue %}`](template-tags.md#continue)                | Loop control  | Skips to the next iteration of the innermost `{% for %}` loop.                           |
| [`{% cursor %}`](one-time-template-tags.md#cursor)           | One-time tag  | Places an editor cursor or text selection when a one-time template runs.                 |
| [`{% echo %}`](template-tags.md#echo)                        | Single tag    | Evaluates and outputs an expression (especially inside `{% rhizome %}` script blocks).   |
| [`{% export %}`](exports-and-imports.md#export)              | Top-level tag | Publishes a computed value or `~...~` range from a `rhizome` block under `<ExportPath>`. |
| [`{% for %}`](template-tags.md#for)                          | Paired block  | Iterates over an array or integer range (`a..b`) with `@loop` metadata and `{% else %}`. |
| [`{% frontmatter %}`](one-time-template-tags.md#frontmatter) | One-time tag  | Stages YAML frontmatter properties onto the target or active note.                       |
| [`{% heading %}`](template-tags.md#heading)                  | Paired block  | Sets or shifts contextual heading depth (`1..6`, `"demote"`, `"promote"`).               |

---

## Template tags (I–Z)

These eleven tags handle conditionals, cross-note imports, layouts, standalone mocks, interactive modals, queries, raw text, partials, script blocks, and target files:

| Tag                                                  | Kind            | Summary                                                                                           |
| :--------------------------------------------------- | :-------------- | :------------------------------------------------------------------------------------------------ |
| [`{% if %}`](template-tags.md#if)                    | Paired block    | Branches on conditions (`elsif`, `else`), emitting `[!uncertain]` callouts on uncertain odds.     |
| [`{% import %}`](exports-and-imports.md#import)      | Single tag      | Imports a vault `<ExportPath>` or namespace group into local scope (`@import.<path>`).            |
| [`{% layout %}`](template-tags.md#layout)            | Top-level tag   | Wraps template output inside `<Rhizome folder>/layouts/<name>.md` (`{% layout none %}`).          |
| [`{% mock %}`](template-tags.md#mock)                | Preview tag     | Supplies standalone preview inputs inside `partials/` and `layouts/` (`0` cost on callers).       |
| [`{% prompt %}`](one-time-template-tags.md#prompt)   | Interactive tag | Opens a form modal collecting typed scalar fields into `@input.<varPath>`.                        |
| [`{% query %}`](template-tags.md#query)              | Paired block    | Selects vault notes into `query.<name>` (root notes and `templates/` only; `cutoff: 5000`).       |
| [`{% raw %}`](template-tags.md#raw)                  | Paired block    | Emits literal `{{` and `{%` text without template evaluation.                                     |
| [`{% render %}`](template-tags.md#render)            | Single tag      | Renders `<Rhizome folder>/partials/<name>.md` in an isolated variable scope.                      |
| [`{% rhizome %}`](template-tags.md#rhizome)          | Script tag      | Multi-line delimiter-free script block supporting bare tag statements and `#` comments.           |
| [`{% suggest %}`](one-time-template-tags.md#suggest) | Interactive tag | Opens a single- or multi-select (`multiple: true`) fuzzy picker into `@input.<varPath>`.          |
| [`{% target %}`](one-time-template-tags.md#target)   | One-time tag    | Sets output `.md` path, `mode:` (`"create"`, `"if_missing"`, `"prepend"`, `"append"`), `marker:`. |

---

## Filters (A–C)

Pipeline filters run left-to-right after `|` inside `{{ ... }}`, `{% echo %}`, `{% assign %}`, and `` `◊ ...` `` expressions:

| Filter                                                       | Group          | Summary                                                                                  |
| :----------------------------------------------------------- | :------------- | :--------------------------------------------------------------------------------------- |
| [`\| abs`](filters-dates-numbers-and-math.md#abs)            | Math           | Non-negative magnitude (`\|x\|`) across numbers, durations, and `~...~` ranges.          |
| [`\| append`](filters-links-and-text.md#append)              | Text           | Appends a suffix string onto the end of text.                                            |
| [`\| avg`](filters-group-and-summarize.md#avg)               | Summarize      | Arithmetic mean across numbers or durations (preserving `~...~` scenarios).              |
| [`\| banner`](formatting-and-typography.md#banner)           | Formatting     | Joins non-empty lines into a centered header block (`codeblock`-only).                   |
| [`\| basename`](filters-links-and-text.md#basename)          | Path           | Extracts filename without folder or extension.                                           |
| [`\| bold`](formatting-and-typography.md#bold)               | Formatting     | Null-safe `**...**` strong emphasis wrapper (alias of `\| strong`).                      |
| [`\| capitalize`](filters-links-and-text.md#capitalize)      | Text           | Uppercases the first character and lowercases the rest.                                  |
| [`\| ceil`](filters-dates-numbers-and-math.md#ceil)          | Math           | Rounds numbers or `~...~` scenarios up (`+∞`) to whole integers.                         |
| [`\| choose`](filters-dates-numbers-and-math.md#choose)      | Conditional    | Selects `<whenTrue>` or `<whenFalse>` per scenario across crisp or uncertain conditions. |
| [`\| clamp`](filters-dates-numbers-and-math.md#clamp)        | Math           | Constrains numbers or `~...~` scenarios to named `min:` and/or `max:` bounds.            |
| [`\| cmp`](filters-render-and-charts.md#cmp)                 | Forecast       | Reconstructs a frozen 4-bucket uncertain comparison badge (`early:`, `late:`, `both:`).  |
| [`\| concat`](filters-select-and-order.md#concat)            | Select & order | Appends another array or integer range onto an array.                                    |
| [`\| content`](filters-reshape-and-content.md#content)       | Reshape        | Reads and cleans note prose on demand (`exclude:`, `transclude:`; `codeblock`-only).     |
| [`\| cumulative`](filters-reshape-and-content.md#cumulative) | Reshape        | Attaches running `sum:`, `count:`, `avg:`, `min:`, `max:` step totals onto records.      |

---

## Filters (D–G)

Filters from `date` through `group` cover temporal/duration formatting, forecast hydration, sensitivity drivers, historical estimation, and grouping:

| Filter                                                      | Group           | Summary                                                                                            |
| :---------------------------------------------------------- | :-------------- | :------------------------------------------------------------------------------------------------- |
| [`\| date`](filters-dates-numbers-and-math.md#date)         | Dates & numbers | Formats dates/timestamps with Moment tokens or presets and optional `tz:`.                         |
| [`\| default`](filters-dates-numbers-and-math.md#default)   | Defaults        | Returns fallback value on `null`, missing, `""`, `[]`, or `false` (`allowFalse:`).                 |
| [`\| dist`](filters-render-and-charts.md#dist)              | Forecast        | Reconstructs a frozen `44`-char Base64 uncertain distribution sketch.                              |
| [`\| draw`](filters-group-and-summarize.md#draw)            | Forecast        | Picks `1` or `<count>` cryptographic random values (`replace:`; not in `{% export %}`).            |
| [`\| drivers`](filters-render-and-charts.md#drivers)        | Forecast        | Ranks sensitivity factors as a Tornado/Decision-Flip card (`versus:`, `explain:`) or rows.         |
| [`\| duration`](filters-dates-numbers-and-math.md#duration) | Dates & numbers | Formats elapsed durations across `9` units (`style: "compact" \| "short" \| "long" \| "digital"`). |
| [`\| embed`](filters-links-and-text.md#embed)               | Links & embeds  | Formats Obsidian `![[...]]` and `![alt](url)` embeds (`subpath:`, `size:`, `page:`, `alt:`).       |
| [`\| emphasis`](formatting-and-typography.md#emphasis)      | Formatting      | Null-safe `*...*` emphasis wrapper (alias of `\| italic`).                                         |
| [`\| encloses`](filters-select-and-order.md#encloses)       | Select & order  | Keeps or enriches container spans enclosing candidate items in the same note (`direct:`).          |
| [`\| estimate`](filters-group-and-summarize.md#estimate)    | Forecast        | Fits a single-item uncertain forecast from `3+` historical numbers or durations.                   |
| [`\| fan`](filters-render-and-charts.md#fan)                | Forecast        | Reconstructs a frozen multi-step trajectory funnel sketch for `\| plot`.                           |
| [`\| first`](filters-group-and-summarize.md#first)          | Summarize       | Returns the first element of an array, `a..b` range, or string (`null` when empty).                |
| [`\| flatten`](filters-reshape-and-content.md#flatten)      | Reshape         | Unpacks nested arrays by `1` or `<depth>` levels while skipping `null`.                            |
| [`\| floor`](filters-dates-numbers-and-math.md#floor)       | Math            | Rounds numbers or `~...~` scenarios down (`-∞`) to whole integers.                                 |
| [`\| group`](filters-group-and-summarize.md#group)          | Group           | Buckets items into `{ name, items, size }` with optional `sum:`/`count:`/`avg:`/`min:`/`max:`.     |

---

## Filters (H–M)

Filters from `has` through `min` handle list membership, headings, colored highlights, icons, spatial containment, JSON debugging, lists, lookups, and math bounds:

| Filter                                                   | Group          | Summary                                                                                       |
| :------------------------------------------------------- | :------------- | :-------------------------------------------------------------------------------------------- |
| [`\| has`](filters-group-and-summarize.md#has)           | Summarize      | Returns `true` when at least one item satisfies `<conditionExpr>`.                            |
| [`\| heading`](filters-render-and-charts.md#heading)     | Render         | Renders titles or `\| group` buckets as contextual `#`..`######` headings (`level:`).         |
| [`\| highlight`](formatting-and-typography.md#highlight) | Formatting     | Null-safe `==...==` highlight with optional `6`-color circle emoji (`color:`).                |
| [`\| icon`](filters-links-and-text.md#icon)              | Links & icons  | Renders a theme-aware Lucide icon (`size: 0..10`, `color:` across `15` theme tokens).         |
| [`\| inside`](filters-select-and-order.md#inside)        | Select & order | Keeps or enriches spanned items enclosed within container spans (`direct:`).                  |
| [`\| italic`](formatting-and-typography.md#italic)       | Formatting     | Null-safe `*...*` emphasis wrapper (alias of `\| emphasis`).                                  |
| [`\| join`](filters-group-and-summarize.md#join)         | Summarize      | Joins array or `a..b` elements with a literal separator string.                               |
| [`\| json`](filters-render-and-charts.md#json)           | Render         | Pretty-prints any value or record as formatted JSON for inspection.                           |
| [`\| last`](filters-group-and-summarize.md#last)         | Summarize      | Returns the final element of an array, `a..b` range, or string (`null` when empty).           |
| [`\| list`](filters-render-and-charts.md#list)           | Render         | Renders arrays, `\| group` buckets, `\| tree` nodes, or tasks as Markdown lists (`markers:`). |
| [`\| lookup`](filters-reshape-and-content.md#lookup)     | Reshape        | Joins items against another collection on a foreign key (`by:` defaults to `file.path`).      |
| [`\| lower`](filters-links-and-text.md#lower)            | Text           | Converts text to lowercase.                                                                   |
| [`\| map`](filters-reshape-and-content.md#map)           | Reshape        | Evaluates one expression per element (`@item`, `@index`) into an array.                       |
| [`\| max`](filters-group-and-summarize.md#max)           | Summarize      | Largest number, longest duration, or latest date across items or `~...~` scenarios.           |
| [`\| min`](filters-group-and-summarize.md#min)           | Summarize      | Smallest number, shortest duration, or earliest date across items or `~...~` scenarios.       |

---

## Filters (N–R)

Filters from `nowrap` through `round` cover non-breaking glue, localized numbers, prose segmentation, record projection, cross-tabulation, density/fan charts, and rounding:

| Filter                                                  | Group           | Summary                                                                                    |
| :------------------------------------------------------ | :-------------- | :----------------------------------------------------------------------------------------- |
| [`\| nowrap`](formatting-and-typography.md#nowrap)      | Formatting      | Replaces spaces outside HTML tags with non-breaking spaces (`\u00A0`).                     |
| [`\| number`](filters-dates-numbers-and-math.md#number) | Dates & numbers | Formats numbers and uncertain labels (`0..20` decimals, `style:`, `currency:`, `sign:`).   |
| [`\| paragraphs`](filters-links-and-text.md#paragraphs) | Text            | Splits Markdown text on blank-line boundaries into trimmed paragraphs.                     |
| [`\| parent`](filters-links-and-text.md#parent)         | Path            | Extracts the vault-relative parent folder path.                                            |
| [`\| path`](filters-links-and-text.md#path)             | Path            | Extracts the vault-relative file path (stripping `#subpath`).                              |
| [`\| pick`](filters-reshape-and-content.md#pick)        | Reshape         | Projects `<expr> [as <targetPath>]` fields into fresh records.                             |
| [`\| pivot`](filters-group-and-summarize.md#pivot)      | Group           | Cross-tabulates `<rowExpr>` by `<colExpr>` into table-ready records (`empty:`).            |
| [`\| plot`](filters-render-and-charts.md#plot)          | Forecast        | Renders a block-level density/odds chart or multi-step fan funnel (`target:`, `explain:`). |
| [`\| prepend`](filters-links-and-text.md#prepend)       | Text            | Prepends a prefix string onto the front of text.                                           |
| [`\| reject`](filters-select-and-order.md#reject)       | Select & order  | Keeps items that do not match `<conditionExpr>` (including missing and invalid items).     |
| [`\| remove`](filters-links-and-text.md#remove)         | Text            | Removes literal substring matches (`at: "first" \| "last"`).                               |
| [`\| replace`](filters-links-and-text.md#replace)       | Text            | Replaces literal substring matches (`at: "first" \| "last"`).                              |
| [`\| reverse`](filters-select-and-order.md#reverse)     | Select & order  | Reverses the order of an array or integer range (`a..b`).                                  |
| [`\| round`](filters-dates-numbers-and-math.md#round)   | Math            | Rounds numbers or `~...~` scenarios to `<precision>` decimal places (default `0`).         |

---

## Filters (S–T)

Filters from `sentence` through `tree` handle prose lists, slicing, small caps, independent QMC spawning, tables, and hierarchical trees:

| Filter                                                   | Group          | Summary                                                                                    |
| :------------------------------------------------------- | :------------- | :----------------------------------------------------------------------------------------- |
| [`\| sentence`](filters-group-and-summarize.md#sentence) | Summarize      | Formats items as `@language` conjunction prose (`"Ada, Grace, and Alan"`).                 |
| [`\| sentences`](filters-links-and-text.md#sentences)    | Text           | Segments text into `@language`-aware sentences.                                            |
| [`\| size`](filters-group-and-summarize.md#size)         | Summarize      | Element count of an array/`a..b` range or character length of a string (`0` on `null`).    |
| [`\| slice`](filters-select-and-order.md#slice)          | Select & order | Keeps `<length>` items/characters starting at `0`-based `<offset>`.                        |
| [`\| slug`](filters-links-and-text.md#slug)              | Text           | Formats a lowercase ASCII hyphenated slug.                                                 |
| [`\| smallcaps`](formatting-and-typography.md#smallcaps) | Formatting     | Renders `120%` `all-small-caps` in live views and `` `◊ ... \| smallcaps` `` in templates. |
| [`\| sort`](filters-select-and-order.md#sort)            | Select & order | Natural `@language` sort across `<keyExpr> [asc \| desc]` (`exact: true`, missing last).   |
| [`\| spawn`](filters-group-and-summarize.md#spawn)       | Forecast       | Draws `1` or `0..10,000` independent uncertain scenarios from `~...~`, `a..b`, or lists.   |
| [`\| split`](filters-links-and-text.md#split)            | Text           | Splits text on a literal delimiter string.                                                 |
| [`\| squish`](filters-links-and-text.md#squish)          | Text           | Collapses internal whitespace and line breaks into single spaces.                          |
| [`\| strike`](formatting-and-typography.md#strike)       | Formatting     | Null-safe `~~...~~` strikethrough wrapper.                                                 |
| [`\| strong`](formatting-and-typography.md#strong)       | Formatting     | Null-safe `**...**` strong emphasis wrapper (alias of `\| bold`).                          |
| [`\| sum`](filters-group-and-summarize.md#sum)           | Summarize      | Sums numbers or durations across items (preserving `~...~` scenarios and diversification). |
| [`\| table`](filters-render-and-charts.md#table)         | Render         | Renders records as a Markdown pipe table (`left:`, `center:`, `right:`).                   |
| [`\| targets`](filters-reshape-and-content.md#targets)   | Reshape        | Extracts resolved vault `.md` paths from outgoing `links` (optional property name).        |

---

## Filters (T–Z)

The final eleven filters cover trees, text trimming, truncation, CMoS manuscript typography, deduplication, casing, URI encoding, WikiLinks, neighbor windows, and word tokenization:

| Filter                                                     | Group          | Summary                                                                                   |
| :--------------------------------------------------------- | :------------- | :---------------------------------------------------------------------------------------- |
| [`\| tree`](filters-group-and-summarize.md#tree)           | Group          | Builds `{ item, children, depth, size }` trees up to `64` levels and `10,000` nodes.      |
| [`\| trim`](filters-links-and-text.md#trim)                | Text           | Trims outer whitespace (`side: "left" \| "right"`).                                       |
| [`\| truncate`](filters-links-and-text.md#truncate)        | Text           | Shortens text by characters (default `50`) or `by: "words"` (default `15`) + `ellipsis:`. |
| [`\| typography`](formatting-and-typography.md#typography) | Formatting     | Applies CMoS quotes, primes, dashes, ellipses, `nbsp`, and `rhizome.typography.*` styles. |
| [`\| unique`](filters-select-and-order.md#unique)          | Select & order | Deduplicates items in first-seen order across the item or `<keyExpr>`.                    |
| [`\| upper`](filters-links-and-text.md#upper)              | Text           | Converts text to uppercase.                                                               |
| [`\| uri`](filters-links-and-text.md#uri)                  | Text           | Encodes Markdown-safe URI components (`mode: "component" \| "full"`).                     |
| [`\| where`](filters-select-and-order.md#where)            | Select & order | Keeps items whose `<conditionExpr>` evaluates to `true`.                                  |
| [`\| wikilink`](filters-links-and-text.md#wikilink)        | Links & embeds | Formats notes, links, or paths as `[[Path\|Label]]` (`subpath:`).                         |
| [`\| window`](filters-select-and-order.md#window)          | Select & order | Pins `@prev` and `@next` sequence neighbors onto items for downstream filters.            |
| [`\| words`](filters-links-and-text.md#words)              | Text           | Extracts `@language`-aware word tokens while unwrapping highlights and ignoring icons.    |
