# Filters: render blocks, charts, and JSON

Terminal filters sit at the **end** of a pipeline, turning shaped records, [`| group`](filters-group-and-summarize.md#group) buckets, [`| tree`](filters-group-and-summarize.md#tree) hierarchies, or `~...~` uncertain forecasts into finished Markdown tables, lists, headings, interactive charts, sensitivity cards, or formatted JSON. Centered header banners ([`| banner`](formatting-and-typography.md#banner)) live alongside inline formatting in [Formatting and typography](formatting-and-typography.md). Browse every filter alphabetically in the [A–Z lookup index](lookup-index.md).

---

## `| table`

Renders an array of records (or [`| group`](filters-group-and-summarize.md#group) / [`| pivot`](filters-group-and-summarize.md#pivot) rows) into an escaped GitHub-Flavored Markdown pipe table—with optional inline `<expr> [as <col>]` projections and `left:` / `center:` / `right:` column alignments.

```text
{{ <records> | table }}
{{ <items> | table: <expr> [as <colPath>], ... [, left: <cols>, center: <cols>, right: <cols>] }}
```

- **Input, output, and options:**
  - Without positional arguments: Discovers column headers across all records in first-seen order (automatically hiding `items` and `groups` arrays when fed `| group` buckets). Empty or `null` inputs emit `""`.
  - With positional `<expr> [as <colPath>]` arguments: Projects those columns directly per item (supporting omitted-`as` leaf shorthand and runtime dynamic bracket column names) without needing a separate [`| pick`](filters-reshape-and-content.md#pick) stage.
  - `left:`, `center:`, `right:` _(optional string or string array of column names):_ Emits `:---`, `:---:`, or `---:` alignment dividers.
  - Escapes cell pipes and line breaks automatically; renders uncertain values as sparkline/bar badges in live views and portable `` `◊ ... \| dist` `` / `` `◊ ... \| cmp` `` spans in one-time templates.
- **Surfaces and limits:** Synchronous; enforces the active render output budget (`3.25 MiB` interactive; `8–16 MiB` long-form).

````markdown
```rhizome
{{ ["Atlas", "Borealis"]
   | table: @item as Project, (@index + 1) as Rank, right: "Rank" }}
```
````

**Rendered output:**

```markdown
| Project  | Rank |
| -------- | ---: |
| Atlas    |    1 |
| Borealis |    2 |
```

**See also:** [`| pick`](filters-reshape-and-content.md#pick), [`| pivot`](filters-group-and-summarize.md#pivot), [`| list`](#list).

---

## `| list`

Renders arrays, [`| group`](filters-group-and-summarize.md#group) buckets, [`| tree`](filters-group-and-summarize.md#tree) hierarchies, or `tasks` collections as nested Markdown bullet, numbered, or task lists—with optional item projections and per-depth `markers:`.

```text
{{ <itemsOrTreeOrGroups> | list }}
{{ <itemsOrTreeOrGroups> | list: <expr> [as <label>], ... [, markers: <markerOrArray>] }}
```

- **Input, output, and options:**
  - Positional `<expr> [as <label>]`: `1` expression formats each item's line directly (`| list: (@item | wikilink)`); `2+` expressions format labeled fields (`Label: Value`) per item. Note `tasks` records render their native `- [ ]` / `- [x]` / `- [-]` checkbox markers automatically unless overridden.
  - `markers:` _(optional string or array of depth markers, default `"-"`):_ Each slot accepts `"-"`, `"*"`, `"+"`, `"1."` (numbered `1.`, `2.`, …), `"- [ ]"`, `"- [x]"`, or `"..."` (truncation horizon summarizing deeper items inline).
- **Surfaces and limits:** Synchronous; indents nested levels by `2` spaces per depth and enforces the active render output budget.

````markdown
```rhizome
{{ ["Design", "Build", "Verify"] | list: @item, markers: "1." }}
```
````

**Rendered output:**

```markdown
1. Design
2. Build
3. Verify
```

**See also:** [`| tree`](filters-group-and-summarize.md#tree), [`| group`](filters-group-and-summarize.md#group), [`| heading`](#heading).

---

## `| heading`

Renders a scalar title—or a hierarchy of [`| group`](filters-group-and-summarize.md#group) buckets—as contextual Markdown `#`..`######` headings relative to the surrounding section or enclosing [`{% heading %}`](template-tags.md#heading) tag.

```text
{{ <titleOrGroups> | heading [: <itemExpr>, ... , level: <1..6 | "demote" | "promote">, markers: <markerOrArray>] }}
```

- **Input, output, and options:**
  - On a scalar string (`"Overview" | heading: level: 2`), emits `## Overview` (`""` when blank or `null`).
  - On `| group` buckets, emits each bucket `name` (`"Missing value"` when `null`) at the resolved heading level, recurses nested `groups` at `level + 1`, and renders leaf `items` (and any depth past `H6`) as Markdown lists using optional `<itemExpr>` projections and `markers:`.
  - `level:` _(optional `1..6`, `"demote"`, or `"promote"`):_ Overrides or shifts the inherited heading depth (`1` when above all host headings).
- **Surfaces and limits:** Synchronous; clamps ATX headings to `H1`–`H6` and obeys the active render output budget.

````markdown
```rhizome
{{ "Milestones" | heading: level: 3 }}
```
````

**Rendered output:**

```markdown
### Milestones
```

**See also:** [`{% heading %}`](template-tags.md#heading), [`| group`](filters-group-and-summarize.md#group), [`| banner`](formatting-and-typography.md#banner).

---

## `| plot`

Renders an interactive block-level density/odds chart for a single uncertain value—or a multi-step `90%` / `50%` fan chart when piped a step sequence such as [`| cumulative`](filters-reshape-and-content.md#cumulative)—with optional target threshold and plain-English coaching callout.

```text
{{ <uncertainExpr> | plot [: target: <threshold>, title: "<heading>", explain: <bool>] }}
{{ <stepSequence> | plot [: x: <labelExpr>, y: <uncertainFieldExpr>, target: <threshold>, title: "<heading>", explain: <bool>] }}
```

- **Input, output, and options:**
  - `target:` _(optional crisp number, duration, or date matching the domain):_ Draws a vertical deadline/budget line on single-value charts (shading `<= target` green vs. amber) or a horizontal threshold line on fan charts.
  - `title:` _(optional string):_ Header label at the top-left of the chart card.
  - `x:` and `y:` _(optional, sequence fan charts only, up to **`256` steps**):_ `x:` labels each horizontal step (`1..K` by default); `y:` selects the uncertain step field (auto-selected when each record has one uncertain field).
  - `explain:` _(optional boolean, default `false`):_ Appends a collapsed `> [!info]- How to read this chart` callout summarizing `90%` bounds, `50/50` midpoint, split clusters, and target odds.
- **Surfaces and limits:** **Codeblock-level only** (disallowed inside inline `` `◊ ...` `` spans and nested item-filter closures). One-time templates emit a self-contained 3-line ` ```rhizome ` block backed by [`| dist`](#dist), [`| cmp`](#cmp), or [`| fan`](#fan).

````markdown
```rhizome
{%- assign (2027-03-01 + ~5d, 9d, 18d~) as finish -%}
{{ finish | plot: target: 2027-03-15, title: "Launch window", explain: true }}
```
````

**Rendered output** (one-time template snapshot):

````markdown
```rhizome
{{ "<44-char-base64>" | dist: "date" | plot: target: 2027-03-15, title: "Launch window", explain: true }}
```
````

**See also:** [Uncertain visualizations and sensitivity drivers](uncertain-visualizations-and-drivers.md#distribution-charts-plot), [`| drivers`](#drivers), [`| fan`](#fan).

---

## `| drivers`

Ranks which upstream uncertain properties, variables, imports, or [`| estimate`](filters-group-and-summarize.md#estimate) forecasts sway an uncertain total or threshold check most—rendering a centered Tornado or Decision-Flip card when output directly, or returning structured driver records when piped onward.

```text
{{ <uncertainExpr> | drivers [: top: <1..64>, title: "<heading>", versus: <altExpr>, goal: "<max | min>", explain: <bool>] }}
{{ <uncertainExpr> | drivers | where: (share >= 10%) | table }}
```

- **Input, output, and options:**
  - `top:` _(optional integer in **`1..64`**, default `10`):_ Maximum ranked factors returned.
  - `title:` _(optional string):_ Custom card title.
  - `versus:` _(optional crisp or uncertain number, duration, or date):_ Runs a head-to-head decision comparison and populates `evppi` (expected value or time saved by knowing each factor ahead of time).
  - `goal:` _(optional `"max"` or `"min"`, default `"max"`, requires `versus:`):_ Sets whether higher values (`"max"`) or lower/earlier values (`"min"`) win.
  - `explain:` _(optional boolean, default `false`):_ Appends a collapsed `> [!info]- How to read these drivers` coaching callout on direct output while keeping piped record arrays pure (`{ driver, link, share, rho, lowOutcome, highOutcome, swing, evppi, polarity, items }`).
- **Surfaces and limits:** Synchronous; one-time templates emit a Markdown pipe table preserving clickable `[[Note Path|factor]]` links.

````markdown
```rhizome
{%- assign ~2d, 4d, 7d~ as design, ~5d, 10d, 22d~ as backend -%}
{{ (design + backend) | drivers: top: 2 | pick: driver as Factor, (share | number: 0, style: "percent") as Share | table }}
```
````

**Rendered output:**

```markdown
| Factor  | Share |
| ------- | ----- |
| backend | 84%   |
| design  | 16%   |
```

**See also:** [Uncertain visualizations and sensitivity drivers](uncertain-visualizations-and-drivers.md#sensitivity-analysis-drivers), [`| plot`](#plot).

---

## `| dist`

Reconstructs a frozen single-value uncertain distribution from its `44`-character (`32`-byte) Base64 sketch emitted by a one-time template—requiring zero vault lookups when rendered later.

```text
{{ "<44-char-base64>" | dist: "<number | percent | duration | date | datetime | interval>" [, unit: "<durationUnit>"] }}
```

- **Input, output, and options:**
  - `<domain>` _(required 1st positional string):_ `"number"`, `"percent"`, `"duration"`, `"date"`, `"datetime"`, or `"interval"`.
  - `unit:` _(optional string, for `"duration"`):_ One of `"y"`, `"q"`, `"mo"`, `"w"`, `"d"`, `"h"`, `"min"`, `"s"`, `"ms"`.
  - Malformed Base64 strings fail closed to `null` (`""`) and add a non-blocking warning in `rhizome-sample`.
- **Surfaces and limits:** Synchronous across codeblocks and inline `` `◊ ...` `` spans.

```markdown
Frozen estimate: `◊ "AAAAAAAAMkAAAAAAAAA+QGoBwAPAA0AHzAZcB6QHAAA=" | dist: "duration", unit: "d"`
```

**Rendered output:**

```text
Frozen estimate: 3d .. 15d [sparkline]
```

**See also:** [`| cmp`](#cmp), [`| fan`](#fan), [`| plot`](#plot).

---

## `| cmp`

Reconstructs a frozen 4-bucket uncertain comparison badge from its match percentage (`0%..100%`) and optional `early:`, `late:`, and `both:` non-matching shares.

```text
{{ <pct>% | cmp [: early: <e>%, late: <l>%, both: <b>%] }}
```

- **Input, output, and options:** Accepts a percentage (`82%`) and optional `early:`, `late:`, and `both:` percentages whose sum with `<pct>%` is `<= 100%`. Invalid shares fail closed to `null` (`""`) with a warning in `rhizome-sample`.
- **Surfaces and limits:** Synchronous across codeblocks and inline `` `◊ ...` `` spans.

```markdown
Deadline check: `◊ 82% | cmp: late: 18%`
```

**Rendered output:**

```text
Deadline check: 82% ✓ [4-bucket bar]
```

**See also:** [`| dist`](#dist), [`| fan`](#fan).

---

## `| fan`

Reconstructs a frozen multi-step `90%` / `50%` trajectory sketch from Base64 so one-time template snapshots render interactive fan charts via [`| plot`](#plot) without re-querying the vault.

```text
{{ "<base64>" | fan: "<number | percent | duration | date | datetime>" [, unit: "<durationUnit>"] }}
```

- **Input, output, and options:**
  - `<domain>` _(required 1st positional):_ `"number"`, `"percent"`, `"duration"`, `"date"`, or `"datetime"`.
  - `unit:` _(optional duration unit in `{"y", "q", "mo", "w", "d", "h", "min", "s", "ms"}`)._ Preserves attached [`| number`](filters-dates-numbers-and-math.md#number) currency/decimal formatting; malformed inputs fail closed to `null` (`""`) with a non-blocking warning.
- **Surfaces and limits:** Synchronous across codeblocks and inline `` `◊ ...` `` spans (typically piped straight into `| plot`).

````markdown
```rhizome
{{ "invalid-demo" | fan: "number" | default: "Fallback when malformed" }}
```
````

**Rendered output:**

```markdown
Fallback when malformed
```

**See also:** [`| plot`](#plot), [`| dist`](#dist), [`| cmp`](#cmp).

---

## `| json`

Serializes any note, record, array, group bucket, or scalar into pretty-printed JSON (`2`-space indent) so you can inspect exact field names and pipeline shapes while authoring.

```text
{{ <anyValue> | json }}
```

- **Input, output, and limits:** Takes zero arguments (`{{ obj }}` prints `[object Object]`, whereas `{{ obj | json }}` prints its full JSON structure). Synchronous across codeblocks and inline `` `◊ ...` `` spans; obeys the active render output budget.

````markdown
```rhizome
{%- assign "Atlas" as info.name, 3 as info.rank -%}
{{ info | json }}
```
````

**Rendered output:**

```markdown
{
  "name": "Atlas",
  "rank": 3
}
```

**See also:** [Hints and tips — Why do I see `[object Object]`?](hints-and-tips.md#how-do-i-create-an-object-literal-and-why-do-i-see-object-object), [`| pick`](filters-reshape-and-content.md#pick).
