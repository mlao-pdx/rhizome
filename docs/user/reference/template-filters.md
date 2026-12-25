# Template filters

Filters transform, sort, group, and render values after `|`. Inside comma-separated filter arguments, wrap sub-expressions containing operators or inner `|` pipes in parentheses `(...)`:

````markdown
```rhizome
{%- query projects -%}
  #project
{%- endquery -%}
{{ query.projects
   | where: (.due >= @today)
   | pick: (@item | wikilink) as Project, .status as Status, .due as Due
   | table }}
```
````

---

## Filter catalog

| Filter                                                              | Example                                                    | Result                                                                                                                                                                                                                                                                                        |
| :------------------------------------------------------------------ | :--------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `\| date`                                                           | `this.file.modified \| date: "YYYY-MM-DD"`                 | Formats dates/timestamps using Moment tokens (`YYYY-MM-DD`, `HH:mm`) or presets (`"iso"`, `"short"`, `"medium"`, `"long"`, `"full"`), with optional `tz:`.                                                                                                                                    |
| `\| duration`                                                       | `(due - start) \| duration: "y/mo", style: "long"`         | Formats elapsed durations (`date - date` or duration literals) across `{y, q, mo, w, d, h, min, s, ms}` units with `style: "compact" \| "short" \| "long" \| "digital"`, localized to `@language`.                                                                                            |
| `\| number`                                                         | `0.724 \| number: 1, style: "percent"`                     | Formats numbers via `@language` grouping/decimals with optional fixed decimals (`0..20`), `style: "decimal" \| "percent" \| "compact"`, `currency: "<ISO-4217>"`, and `sign: "always"`.                                                                                                       |
| `\| wikilink`                                                       | `note \| wikilink`                                         | Formats a note, link, or path as `[[Path\|Basename]]` (with optional custom label and `subpath:` for `#...`).                                                                                                                                                                                 |
| `\| embed`                                                          | `"Doc.pdf" \| embed: page: 3, size: 400`                   | Formats clean Obsidian embeds (`![[Path]]`, `![[Img\|400]]`, `![[Doc.pdf#page=3&height=400]]`, or `![Alt\|400](https://...)`) without adding filename aliases.                                                                                                                                |
| `\| icon`                                                           | `"alert-triangle" \| icon: size: 1.25, color: "warning"`   | Renders a theme-aware Lucide icon (with optional `size:` in `0..10` `em` and `color:` theme token; emits `` `◊ "<name>" \| icon...` `` when a one-time template creates a note).                                                                                                              |
| `\| highlight`                                                      | `.note \| highlight: color: "yellow"`                      | Wraps non-empty text in native `==...==` or 6-color `==🔴...==`..`==🟣...==` marks with zero HTML tags (`""` when missing; see [Formatting and typography](formatting-and-typography.md#colored-highlights-highlight-color)).                                                                 |
| `\| emphasis` / `\| italic` / `\| strong` / `\| bold` / `\| strike` | `.subtitle \| italic`                                      | Wraps non-empty text in `*...*`, `**...**`, or `~~...~~` while hoisting outer spaces (`""` when missing; see [Formatting and typography](formatting-and-typography.md#inline-text-marks-highlight-emphasis-italic-strong-bold-strike)).                                                       |
| `\| smallcaps` / `\| nowrap`                                        | `"320 bce" \| smallcaps` / `"100 km/h" \| nowrap`          | Renders `120%` `all-small-caps` spans in live views vs. `` `◊ "..." \| smallcaps` `` on disk (`smallcaps`), or binds spaces outside HTML tags as `\u00A0` (`nowrap`; see [Formatting and typography](formatting-and-typography.md#small-caps-and-non-breaking-phrases-smallcaps-nowrap)).     |
| `\| banner`                                                         | `[title, subtitle] \| banner`                              | Joins non-empty lines with `<br>` inside a centered `.rhizome-banner` or `<center>` header block, skipping missing lines (see [Formatting and typography](formatting-and-typography.md#centered-block-headers-banner)).                                                                       |
| `\| typography`                                                     | `sceneProse \| typography`                                 | Polishes prose with CMoS quotes, `6′2″` primes, `.\u00A0.\u00A0.` ellipses, `—`/`–` dashes, `\u00A0` glue, and `* * *` scene breaks using `rhizome.typography.*` defaults (see [Formatting and typography](formatting-and-typography.md#manuscript-polish-typography-and-rhizometypography)). |
| `\| content`                                                        | `note \| content: "Scene", exclude: ["title", "comments"]` | Reads Markdown note prose on demand (stripping YAML frontmatter, expanding `.md` note embeds, and optionally attaching cleaned sections via `as <field>` across note arrays).                                                                                                                 |
| `\| path` / `\| parent` / `\| basename`                             | `note \| basename`                                         | Extracts the vault path (`path`), parent folder (`parent`), or filename without extension (`basename`).                                                                                                                                                                                       |
| `\| slug` / `\| uri`                                                | `"My Note (Draft)" \| uri`                                 | Formats a lowercase hyphenated slug (`slug`) or Markdown-safe URI encoding (`uri`, or `uri: mode: "full"` for full URLs).                                                                                                                                                                     |
| `\| paragraphs` / `\| sentences` / `\| words`                       | `text \| words \| size`                                    | Splits text on blank-line paragraph breaks (`paragraphs`) or `@language`-aware sentence and word boundaries (`sentences`, `words`).                                                                                                                                                           |
| `\| where` / `\| reject` / `\| has`                                 | `notes \| where: (.priority == 1)`                         | Takes one condition: keeps matching items (`where`), keeps non-matching, missing, and invalid items (`reject`), or returns `true` if any item matches (`has`).                                                                                                                                |
| `\| map` / `\| flatten` / `\| unique`                               | `notes \| map: tags \| flatten \| unique`                  | Evaluates an expression per item (`map`), flattens nested arrays by `1` level or `N` levels (`flatten: 2`) while skipping `null`, and deduplicates items (`unique`).                                                                                                                          |
| `\| sort`                                                           | `notes \| sort: .priority asc, file.basename asc`          | Sorts items ascending (`asc`) or descending (`desc`), placing missing/empty values last (`exact: true` for strict character order).                                                                                                                                                           |
| `\| group`                                                          | `notes \| group: .status, sum: .hours, count: .done`       | Groups items into `{ name, items, size }` buckets (with nested `groups` for multiple keys) and attaches optional `sum:`, `count:`, `avg:`, `min:`, and `max:` rollups.                                                                                                                        |
| `\| pivot`                                                          | `notes \| pivot: .status, .priority, empty: 0`             | Cross-tabulates rows by columns into plain records ready for `\| table` (defaulting to item counts, with optional `sum:`, `count:`, `avg:`, `min:`, `max:`, or `value:` and array fan-out).                                                                                                   |
| `\| window`                                                         | `rows \| window \| where: (.val > @prev.properties.val)`   | Pins `@prev` and `@next` sequence neighbors for downstream item filters without adding extra fields to records.                                                                                                                                                                               |
| `\| sum` / `\| avg` / `\| min` / `\| max`                           | `notes \| avg: (.completed - .started)`                    | Reduces an array of numbers or durations (including `~...~` uncertain ranges) to a total (`sum`), mean (`avg`), minimum (`min`), or maximum (`max`); `min` and `max` also work on dates.                                                                                                      |
| `\| estimate`                                                       | `query.done \| estimate: .days \| default: ~2d, 5d~`       | Fits a calibrated single-item uncertain forecast from `3+` historical numbers or durations (`null` when `< 3` items; see [Uncertain values and forecasting](uncertain-values-and-forecasting.md#historical-forecasting-estimate-and-default-cold-start)).                                     |
| `\| choose`                                                         | `cond \| choose: ~6d, 10d~, ~2d, 4d~`                      | Selects `<whenTrue>` or `<whenFalse>` per scenario across an uncertain condition (or picks the winning branch directly on crisp conditions).                                                                                                                                                  |
| `\| plot`                                                           | `finish \| plot: target: 2027-03-20, title: "Launch"`      | Renders an interactive density & cumulative probability chart with optional `target:` and `title:` (see [Uncertain visualizations and sensitivity drivers](uncertain-visualizations-and-drivers.md#distribution-charts-plot)).                                                                |
| `\| drivers`                                                        | `(finish <= 2027-03-20) \| drivers: top: 5`                | Ranks upstream uncertain inputs by correlation share and conditional swing, rendering a Tornado or Decision-Flip card or returning driver records.                                                                                                                                            |
| `\| dist` / `\| cmp`                                                | `"..." \| dist: "duration", unit: "d"` / `82% \| cmp`      | Reconstructs frozen one-time uncertain distributions (`dist`) and 4-bucket comparisons (`cmp`) without vault lookups.                                                                                                                                                                         |
| `\| cumulative`                                                     | `rows \| cumulative: sum: .words as runningWords`          | Returns a copy of each record with running step metrics (`sum:`, `count:`, `avg:`, `min:`, `max:`) attached across the list.                                                                                                                                                                  |
| `\| pick`                                                           | `notes \| pick: file.basename as Name, .status`            | Projects selected fields into clean records (omitting `as` uses the final field name, such as `status`).                                                                                                                                                                                      |
| `\| slice`                                                          | `notes \| slice: 0, 5`                                     | Takes a sub-range (`start, length`) of an array or string.                                                                                                                                                                                                                                    |
| `\| table`                                                          | `groups \| table`                                          | Renders records as an escaped Markdown pipe table (omitting `items` and `groups` automatically when given `\| group` buckets).                                                                                                                                                                |
| `\| list`                                                           | `this.tasks \| list`                                       | Renders an array, `\| group` tree, or `tasks` list as a Markdown list (formatting tasks as `- [<symbol>] <text>` and accepting `"-"`, `"1."`, `"- [ ]"`, `"- [x]"`, and `"..."` in `markers:`).                                                                                               |
| `\| heading`                                                        | `groups \| heading: file.basename, level: 2`               | Renders `\| group` buckets or scalar values as contextual Markdown headings (`level: 1..6 \| "demote" \| "promote"`, falling back to lists past `H6`).                                                                                                                                        |
| `\| json`                                                           | `this.properties \| json`                                  | Outputs JSON for inspecting exact data shapes while authoring.                                                                                                                                                                                                                                |

### Grouping and running-total example (`| group`, `| cumulative`, `| table`)

**Note: `Chapters/Ch 1.md`** (`tags: [chapter]`, `act: "Act 1"`, `words: 2400`) and **Note: `Chapters/Ch 2.md`** (`tags: [chapter]`, `act: "Act 1"`, `words: 3100`):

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
| Chapter                  | Words | Cumulative |
| ------------------------ | ----- | ---------- |
| [[Chapters/Ch 1\|Ch 1]]  | 2400  | 2400       |
| [[Chapters/Ch 2\|Ch 2]]  | 3100  | 5500       |
```

---

## Icons and theme colors (`| icon`)

**Syntax:**

```liquid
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

**Syntax:**

```liquid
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

??? note "Retired filters and replacements"

    Earlier pre-release and standard Liquid filters `agg`, `merge`, `prune`, `body`, `locations`, `find`, `compact`, `percent`, `int`, `subpath`, `extension`, `segments`, `push`, `pop`, `shift`, `unshift`, `sample`, `url_decode`, `uri: mode: "decode"`, `wikilink` `embed: true`, `content` `heading:` / `language:`, `slug` options, `heading` `as` aliases, and two-argument `where: k, v` / `reject: k, v` / `has: k, v` are retired:

    - Use `| content` instead of `| body`.
    - Use `| sum`, `| avg`, `| min`, `| max`, `| group`, `| pivot`, or `| cumulative` instead of `| agg`.
    - Use `| number: style: "percent"`, `| round`, `| floor`, or `| ceil` instead of `| percent` and `| int`.
    - Use `| embed` instead of `wikilink` with `embed: true`, and `| strike` instead of `| strikethrough`.
    - Use `| where: (...) | first` instead of `| find:`, and `| where: (@item is not null)` instead of `| compact`.
