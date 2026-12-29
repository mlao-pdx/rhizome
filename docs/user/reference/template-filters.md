# Template filters

Filters transform, sort, group, summarize, and render values from left to right after `|`. Inside comma-separated filter arguments, wrap sub-expressions containing comparison/math operators or inner `|` pipes in parentheses `(...)`:

````markdown
```rhizome
{%- query projects -%}
  #project
{%- endquery -%}
{{ query.projects
   | where: (.due >= @today)
   | sort: .due asc
   | pick: (@item | wikilink) as Project, .status as Status, .due as Due
   | table }}
```
````

See [How filter pipelines shape data](../explanation/filter-pipelines.md) for how data flows across the six behavioral groups below, [Formatting and typography](formatting-and-typography.md) for inline marks and CMoS typography, and [Uncertain visualizations and sensitivity drivers](uncertain-visualizations-and-drivers.md) for forecast charts.

---

## 1. Narrow, order, and peek (`List` -> `List` of same items)

These filters keep, drop, reorder, or attach neighbor context to items in a list **without changing the shape of each item**. Because note objects stay intact, fields such as `.due`, `file.basename`, and `tags` keep working in downstream pipes:

| Filter        | Example                                                  | Behavior                                                                                                                                                                   |
| :------------ | :------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `\| where`    | `notes \| where: (.priority == 1)`                       | Keeps items whose parenthesized condition evaluates to `true` (skipping `false`, missing, and invalid items).                                                              |
| `\| reject`   | `notes \| reject: (.status == "done")`                   | Keeps items that do not match—including `false`, missing, and invalid items—making `where` and `reject` a complete split.                                                  |
| `\| inside`   | `tasks \| inside: headings`                              | Keeps spanned items (`tasks`, `links`, `blocks`) enclosed within container spans in the same note (`direct: true` for innermost; `as <field>` attaches container instead). |
| `\| encloses` | `headings \| encloses: tasks`                            | Keeps container spans (`headings`) that enclose at least one candidate item (`direct: true` for direct children; `as <field>` attaches enclosed items instead).            |
| `\| sort`     | `notes \| sort: .priority asc, file.basename asc`        | Orders items ascending (`asc`) or descending (`desc`), placing missing and blank values last (`exact: true` for strict character order).                                   |
| `\| reverse`  | `items \| reverse`                                       | Reverses the order of items in an array.                                                                                                                                   |
| `\| slice`    | `notes \| slice: 0, 5`                                   | Keeps a sub-range (`start, length`) of an array or string.                                                                                                                 |
| `\| unique`   | `items \| unique` / `notes \| unique: .owner`            | Deduplicates items in first-seen order across the whole item or an optional key expression.                                                                                |
| `\| concat`   | `openTasks \| concat: blockedTasks`                      | Appends another array onto the current array.                                                                                                                              |
| `\| window`   | `rows \| window \| where: (.val > @prev.properties.val)` | Pins `@prev` and `@next` sequence neighbors (`null` at list ends) for downstream item filters without mutating records.                                                    |

---

## 2. Reshape, enrich, and link (`List` -> `New records or unpacked items`)

These filters transform **what each item looks like**—projecting clean columns, extracting sub-fields, unpacking nested lists, joining across collections, or attaching running totals and note prose:

| Filter          | Example                                                | Behavior                                                                                                                                                                   |
| :-------------- | :----------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `\| pick`       | `notes \| pick: (@item \| wikilink) as Note, .status`  | Projects selected expressions into new records (omitting `as` uses the final field segment, such as `status`).                                                             |
| `\| map`        | `notes \| map: tags`                                   | Evaluates one expression per item (`@item` refers to the current element) and returns the resulting array.                                                                 |
| `\| flatten`    | `notes \| map: tags \| flatten`                        | Unpacks nested arrays by `1` level (or `N` levels via `flatten: 2`) while skipping `null` entries.                                                                         |
| `\| cumulative` | `rows \| cumulative: sum: .words as runningWords`      | Returns copies of each record with running step metrics (`sum:`, `count:`, `avg:`, `min:`, `max:`) attached in sequence order.                                             |
| `\| lookup`     | `tasks \| lookup: query.people, .assignee as lead`     | Joins items against another collection on a foreign key (`by:` defaults to `file.path`), returning matched records or attaching them via `as <field>`.                     |
| `\| targets`    | `note \| targets` / `notes \| targets: "up"`           | Extracts deduplicated resolved vault target paths from outgoing `links` on a note, link list, or note array (optionally scoped to one frontmatter/inline link property).   |
| `\| content`    | `notes \| content: "*" as body, exclude: ["comments"]` | Reads Markdown note prose on demand (`codeblock`-only), attaching cleaned sections onto records when `as <field>` is supplied (or returning joined Markdown without `as`). |

---

## 3. Group, cross-tabulate, and build trees (`List` -> `Buckets, matrix, or tree`)

These filters reorganize flat item lists into grouped buckets, two-dimensional summary tables, or parent-child hierarchies ready for `| table`, `| list`, or `| heading`:

| Filter     | Example                                                    | Behavior                                                                                                                                                                          |
| :--------- | :--------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `\| group` | `notes \| group: .status, sum: .hours, count: .done`       | Groups items into `{ name, items, size }` buckets (with nested `groups` for multiple keys) and attaches optional `sum:`, `count:`, `avg:`, `min:`, and `max:` rollups.            |
| `\| pivot` | `notes \| pivot: .status, .priority, empty: 0`             | Cross-tabulates rows by columns into plain records ready for `\| table` (defaulting to counts, with optional `sum:`, `count:`, `avg:`, `min:`, `max:`, or `value:`).              |
| `\| tree`  | `notes \| tree: .parentNote, roots: (.parentNote is null)` | Builds `{ item, children, depth, size }` hierarchies from parent links (`id:` defaults to `file.path`; capped at `64` levels and `10,000` nodes), rendered natively by `\| list`. |

---

## 4. Summarize and forecast (`List` -> `Single value or ~range~`)

These filters collapse a list of notes, numbers, durations, or strings down to a single summary value, boolean check, prose list, or calibrated uncertain forecast:

| Filter                    | Example                                                  | Behavior                                                                                                                                                                                           |
| :------------------------ | :------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `\| size`                 | `this.backlinks \| size`                                 | Returns the number of items in an array or characters in a string (`0` when `null`).                                                                                                               |
| `\| first` / `\| last`    | `notes \| where: (.status == "open") \| first`           | Returns the first or last item of an array (`null` when empty).                                                                                                                                    |
| `\| has`                  | `this.tasks \| has: (not done and due <= @today)`        | Returns `true` if at least one item in the list satisfies the parenthesized condition (`false` otherwise).                                                                                         |
| `\| sum` / `\| avg`       | `notes \| sum: .hours` / `notes \| avg: (.end - .start)` | Sums or averages numbers or durations across a list (preserving `~...~` uncertain ranges and independent note diversification).                                                                    |
| `\| min` / `\| max`       | `notes \| min: .due` / `[0, slack] \| max`               | Returns the minimum or maximum across numbers, durations, or dates (including `~...~` uncertain ranges).                                                                                           |
| `\| estimate`             | `query.done \| estimate: .days \| default: ~2d, 5d~`     | Fits a calibrated single-item uncertain forecast from `3+` historical numbers or durations (`null` when `< 3` items; see [Uncertain values and forecasting](uncertain-values-and-forecasting.md)). |
| `\| spawn`                | `pace \| spawn: 12 \| sum` / `1..6 \| spawn`             | Produces `1` (or `<count>`) independent uncertain scenario draws from an uncertain value, flat integer range (`a..b`), or quantitative list.                                                       |
| `\| draw`                 | `items \| draw: 3, replace: false`                       | Picks `1` (or `<count>`) concrete random value(s) from an uncertain value, integer range (`a..b`), or list using browser cryptographic randomness (disallowed inside `{% export %}`).              |
| `\| join` / `\| sentence` | `tags \| join: ", "` / `authors \| sentence`             | Joins non-empty items with a literal separator (`join`) or localized conjunction prose (`"Ada, Grace, and Alan"`, or custom connector `sentence: "or"`).                                           |

---

## 5. Format single values, math, and prose (`Value` -> `Formatted value`)

Use scalar filters to format dates, numbers, links, icons, math, and text—either at the end of an inline `` `◊ ...` `` expression or inside `pick:` / `list:` item expressions such as `(@item | wikilink)`.

### Dates, numbers, math, defaults, and scenario choices

| Filter                              | Example                                             | Behavior                                                                                                                                                            |
| :---------------------------------- | :-------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `\| default`                        | `.owner \| default: "Unassigned"`                   | Returns the fallback value when the input is `null`, missing, `false`, or `""`.                                                                                     |
| `\| choose`                         | `cond \| choose: ~6d, 10d~, ~2d, 4d~`               | Selects `<whenTrue>` or `<whenFalse>` per scenario across an uncertain condition (or directly on a crisp condition).                                                |
| `\| date`                           | `this.file.modified \| date: "YYYY-MM-DD"`          | Formats dates/timestamps with Moment tokens (`YYYY-MM-DD`, `HH:mm`) or presets (`"iso"`, `"short"`, `"medium"`, `"long"`, `"full"`) and optional `tz:`.             |
| `\| duration`                       | `(due - start) \| duration: "y/mo", style: "long"`  | Formats elapsed durations across `{y, q, mo, w, d, h, min, s, ms}` units with `style: "compact" \| "short" \| "long" \| "digital"` in `@language`.                  |
| `\| number`                         | `0.724 \| number: 1, style: "percent"`              | Formats numbers (and uncertain labels) with fixed decimals (`0..20`), `style: "decimal" \| "percent" \| "compact"`, `currency: "<ISO-4217>"`, and `sign: "always"`. |
| `\| round` / `\| floor` / `\| ceil` | `(done / total * 100) \| round: 1`                  | Rounds to `N` decimals (`round`, default `0`) or whole integers (`floor`, `ceil`), lifting cleanly across `~...~` uncertain ranges.                                 |
| `\| abs` / `\| clamp`               | `delta \| abs` / `score \| clamp: min: 0, max: 100` | Takes absolute value (`abs`) or clamps a number/uncertain range to named `min:` and/or `max:` bounds (`clamp`).                                                     |

### Links, icons, paths, and text transforms

| Filter                                                     | Example                                                              | Behavior                                                                                                                                                                                                            |
| :--------------------------------------------------------- | :------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `\| wikilink`                                              | `note \| wikilink` / `note \| wikilink: "Read", subpath: "#Summary"` | Formats a note, link, or path as `[[Path\|Basename]]` (with optional custom label and `subpath:`).                                                                                                                  |
| `\| embed`                                                 | `"Doc.pdf" \| embed: page: 3, size: 400`                             | Formats Obsidian embeds (`![[Path]]`, `![[Img\|400]]`, `![[Doc.pdf#page=3&height=400]]`, or `![Alt\|400](https://...)`).                                                                                            |
| `\| icon`                                                  | `"alert-triangle" \| icon: size: 1.25, color: "warning"`             | Renders a theme-aware Lucide icon in live views and emits `` `◊ "<name>" \| icon...` `` in one-time templates.                                                                                                      |
| `\| path` / `\| parent` / `\| basename`                    | `note \| basename`                                                   | Extracts the vault path (`path`), parent folder (`parent`), or filename without extension (`basename`).                                                                                                             |
| `\| slug` / `\| uri`                                       | `"My Note (Draft)" \| uri`                                           | Formats a lowercase hyphenated slug (`slug`) or Markdown-safe `%28`/`%29` URI encoding (`uri`, or `uri: mode: "full"`).                                                                                             |
| `\| lower` / `\| upper` / `\| capitalize`                  | `.status \| upper`                                                   | Converts text to lowercase (`lower`), uppercase (`upper`), or leading-capital case (`capitalize`).                                                                                                                  |
| `\| trim` / `\| squish`                                    | `text \| trim: side: "right"` / `text \| squish`                     | Trims outer whitespace (`trim`, optional `side: "left" \| "right"`) or collapses internal whitespace and line breaks into single spaces (`squish`).                                                                 |
| `\| append` / `\| prepend`                                 | `folder \| append: "/" \| append: title`                             | Concatenates text after (`append`) or before (`prepend`) the input string.                                                                                                                                          |
| `\| replace` / `\| remove`                                 | `title \| replace: "_", " ", at: "first"`                            | Replaces or removes literal substrings across all matches or at `at: "first" \| "last"`.                                                                                                                            |
| `\| split` / `\| paragraphs` / `\| sentences` / `\| words` | `text \| words \| size`                                              | Splits on a delimiter (`split`) or on paragraph breaks and `@language`-aware sentence/word boundaries (`paragraphs`, `sentences`, `words`).                                                                         |
| `\| truncate`                                              | `summary \| truncate: 20, by: "words", ellipsis: "…"`                | Shortens text by character count (default `50`) or `by: "words"` (default `15`) with configurable `ellipsis:`.                                                                                                      |
| `\| highlight` / `\| italic` / `\| bold` / `\| strike`     | `.note \| highlight: color: "yellow"`                                | Wraps non-empty text in `==...==` (with 6 emoji colors), `*...*` (`emphasis`/`italic`), `**...**` (`strong`/`bold`), or `~~...~~` (`""` when empty; see [Formatting and typography](formatting-and-typography.md)). |
| `\| smallcaps` / `\| nowrap` / `\| typography`             | `sceneProse \| typography`                                           | Renders small caps, binds non-breaking spaces (`nowrap`), or applies CMoS quotes, primes, dashes, ellipses, and `rhizome.typography.*` house styles.                                                                |

---

## 6. Render blocks and charts (`Shaped data` -> `Markdown or visual`)

Terminal filters sit at the **end** of a pipeline, turning shaped records, groups, trees, or uncertain forecasts into finished Obsidian Markdown or interactive charts:

| Filter                          | Example                                               | Behavior                                                                                                                                                                                                           |
| :------------------------------ | :---------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `\| table`                      | `rows \| table`                                       | Renders records as an escaped Markdown pipe table (omitting `items` and `groups` automatically when given `\| group` buckets).                                                                                     |
| `\| list`                       | `this.tasks \| list`                                  | Renders an array, `\| group` tree, `\| tree` hierarchy, or `tasks` list as a Markdown list (accepting `"-"`, `"1."`, `"- [ ]"`, `"- [x]"`, and `"..."` in `markers:`).                                             |
| `\| heading`                    | `groups \| heading: file.basename, level: 2`          | Renders `\| group` buckets or scalar values as contextual Markdown headings (`level: 1..6 \| "demote" \| "promote"`, falling back to lists past `H6`).                                                             |
| `\| banner`                     | `[title, subtitle] \| banner`                         | Joins non-empty lines with `<br>` inside a centered `.rhizome-banner` or `<center>` header block (`codeblock`-only).                                                                                               |
| `\| plot`                       | `finish \| plot: target: 2027-03-20, explain: true`   | Renders an interactive density/odds chart or multi-step fan funnel (`x:`, `y:`, `target:`, `title:`, `explain:`; see [Uncertain visualizations and sensitivity drivers](uncertain-visualizations-and-drivers.md)). |
| `\| drivers`                    | `(finish <= 2027-03-20) \| drivers: top: 5`           | Renders a Tornado or Decision-Flip sensitivity card (with optional `versus:`, `goal:`, `explain: true`) when output directly, or exposes driver records when piped onward.                                         |
| `\| dist` / `\| cmp` / `\| fan` | `"..." \| dist: "duration", unit: "d"` / `82% \| cmp` | Reconstructs frozen one-time uncertain distributions (`dist`), 4-bucket comparisons (`cmp`), and multi-step trajectory funnels (`fan`) without vault lookups.                                                      |
| `\| json`                       | `query.projects[0] \| json`                           | Outputs formatted JSON so you can inspect the exact fields and data shape at any stage of a pipeline.                                                                                                              |

### End-to-end pipeline example (`| sort` -> `| cumulative` -> `| pick` -> `| table`)

**Note: `Chapters/Ch 1.md`** (`tags: [chapter]`, `words: 2400`) and **Note: `Chapters/Ch 2.md`** (`tags: [chapter]`, `words: 3100`):

````markdown
```rhizome
{%- query chapters -%}
  #chapter
{%- endquery -%}
{{ query.chapters
   | sort: file.basename asc
   | cumulative: sum: .words as runningTotal
   | pick: (@item | wikilink) as Chapter, .words as Words, runningTotal as Cumulative
   | table }}
```
````

**Rendered output:**

```markdown
| Chapter                 | Words | Cumulative |
| ----------------------- | ----- | ---------- |
| [[Chapters/Ch 1\|Ch 1]] | 2400  | 2400       |
| [[Chapters/Ch 2\|Ch 2]] | 3100  | 5500       |
```

---

## Icons and theme colors (`| icon`)

`| icon` renders bundled Obsidian Lucide icons sized and colored to match your active theme:

```text
{{ <iconName> | icon }}
{{ <iconName> | icon: size: <number>, color: "<token>" }}
```

- **Icon names:** Pass any bundled Obsidian Lucide icon name (`"star"`, `"book-open"`, `"alert-triangle"`; a `"lucide-"` prefix is trimmed automatically). Missing/blank values output `""`; unrecognized names render `"circle-help"` and warn in `rhizome-sample`.
- **`size:`** _(optional, default `1`):_ `> 0` up to `10` in `em` units.
- **`color:`** _(optional):_ `"normal"`, `"muted"` (or `"dimmed"`), `"faint"`, `"accent"`, `"error"`, `"warning"`, `"success"`, `"red"`, `"orange"`, `"yellow"`, `"green"`, `"cyan"`, `"blue"`, `"purple"`, `"pink"`.
- **Live vs. one-time behavior:** Live views render inline SVG directly (without inflating `| words` counts or breaking `| table` columns). One-time templates emit a clean `` `◊ "<name>" | icon` `` inline expression on disk.

````markdown
```rhizome
{{ ["Atlas", "Borealis"]
   | pick: ("folder" | icon: color: "accent") as Type, @item as Project
   | table }}
```
````

---

## Note content and manuscript cleanup (`| content`)

`| content` reads and cleans Markdown prose from one note or an array of notes on demand inside `rhizome` and `rhizome-sample` codeblocks:

```text
{{ note | content }}
{{ note | content: "Section", "^block-id", exclude: ["title", "comments", /\[TODO[^\]]*\]/i], transclude: false }}
{% assign (query.scenes | content: "Prose" as prose, exclude: ["comments", "properties"]) as scenes %}
```

- **Positional selectors** _(omit or pass `"*"` for the full body):_ `"Heading"`, `"#Heading"`, `"#Parent#Child"` (`H1`–`H6`), or `"^block-id"` / `"#^block-id"`. Adding `as <field>` to every selector attaches cleaned text onto each note record in one disk pass.
- **`transclude:`** _(default `true` unless `"embeds"` is excluded):_ Expands `![[Note]]`, `![[Note#Heading]]`, and `![[Note#^block-id]]` up to `5` levels deep while skipping cycles.
- **`exclude:` rules:**
  - `"title"` — Opening top heading only.
  - `"#Heading"` / `"#Parent#Sub"` — Matching heading sections.
  - `"^block-id"` / `"blockids"` — Specific block or all `^block-id` tokens.
  - `"comments"` — Obsidian `%%...%%` and HTML `<!--...-->` comments (keeping `~` prose).
  - `"properties"` — Inline `.`, `!`, `- key:: value`, `[key:: value]`, and `(key:: value)` fields (keeping `~` prose).
  - `"codeblocks"` / `"```lang"` — All code blocks or one fenced language.
  - `"callouts"` / `"[!type]"` — All callouts or one callout type.
  - `"embeds"`, `"links"` (unwraps to display text), `"tags"`, `"tasks"`, `"footnotes"`, `"tables"`, `"highlights"` (unwraps `==...==` and 6-color `==🔴...==`..`==🟣...==` marks to plain text), and `/pattern/imsu` regular expressions.
- **Constraints:** Runs inside `rhizome` and `rhizome-sample` codeblocks only (not inside inline `` `◊ ...` `` spans or nested filter arguments). Enrich records first with `| content: "*" as bodyText` and then tabulate or measure `bodyText`.

### Multi-note `| content` word-count example

**Note: `Scenes/Opening.md`**

```markdown
---
tags: [scene]
---

# Opening

The harbor fog lifted at dawn. %%.draft:: 2%%
```

**Query block:**

````markdown
```rhizome
{%- query scenes -%}
  #scene
{%- endquery -%}
{%- assign (query.scenes | content: "*" as bodyText, exclude: ["title", "comments", "properties"]) as cleaned -%}
{{ cleaned | pick: (@item | wikilink) as Scene, (bodyText | words | size) as Words | table }}
```
````

**Rendered output:**

```markdown
| Scene                       | Words |
| --------------------------- | ----- |
| [[Scenes/Opening\|Opening]] | 6     |
```
