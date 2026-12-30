# How filter pipelines shape data

Once a `{% query %}` block selects matching notes (or you read a built-in list such as `this.tasks` or `this.backlinks`), filter pipelines transform that raw data into clean prose, tables, lists, or forecasts—one `|` stage at a time from left to right.

Understanding **what shape of data goes into a filter and what comes out** makes pipelines predictable and removes the need for nested [`{% for %}`](../reference/template-tags.md#for) loops. Look up any filter by name in the [A–Z lookup index](../reference/lookup-index.md), or browse the six per-filter reference sheets ([select and order](../reference/filters-select-and-order.md), [reshape and content](../reference/filters-reshape-and-content.md), [group and summarize](../reference/filters-group-and-summarize.md), [dates, numbers, and math](../reference/filters-dates-numbers-and-math.md), [links and text](../reference/filters-links-and-text.md), and [render blocks and charts](../reference/filters-render-and-charts.md)).

---

## Left-to-right flow and `@item` expressions

Every `|` passes its left-hand value into the filter on the right. When a filter operates on a list of records (such as `where`, `sort`, `pick`, `group`, `sum`, or `list`), Rhizome evaluates its argument expression once against each item:

- **Direct fields on the current item:** Inside item-aware filters, property selectors (`.due`, `.(rating > clarity)`) and record keys (`file.basename`, `done`, `priority`) read directly from the item currently flowing through the pipe.
- **`@item` for the whole item:** When an array holds plain values (strings, numbers, or note objects you want to pass directly into a formatting filter), `@item` refers to the item itself—such as `| list: (@item | wikilink)` or `| where: (@item is not null)`.
- **Outer scope stays reachable:** `this`, `query`, `@today`, `@import`, and local variables assigned earlier in the block remain available inside filter arguments unless shadowed by a field of the same name on the item.

---

## Six behavioral flavors of filters

Every filter in Rhizome belongs to one of six behavioral groups based on how it changes (or preserves) the shape of your data:

```mermaid
flowchart LR
  A["1. Narrow, order & peek<br/>(same item shape)"] --> B["2. Reshape, enrich & link<br/>(new fields or unpacked list)"]
  B --> C["3. Group, pivot & tree<br/>(buckets, matrix, hierarchy)"]
  A --> D["4. Summarize & forecast<br/>(one value or ~range~)"]
  B --> E["6. Render blocks & charts<br/>(Markdown or visual)"]
  C --> E
  D --> F["5. Format single values<br/>(dates, numbers, links, marks)"]
```

### 1. Narrow, order, and peek (`List` -> `List` of same items)

Filters such as `where`, `reject`, `inside`, `encloses`, `sort`, `reverse`, `slice`, `unique`, `concat`, and `window` filter or reorder a list **without altering the items inside it**.

Because a list of notes coming out of `| where:` or `| sort:` is still a list of full note records, every note field (`file.basename`, `.due`, `tags`) remains intact for the next stage. `| window` goes one step further: it passes the exact same items through unchanged while attaching `@prev` and `@next` neighbor context so the next `where`, `pick`, or `map` step can compare adjacent rows (such as spotting day-over-day jumps).

### 2. Reshape, enrich, and link (`List` -> `New records or unpacked items`)

Filters such as `pick`, `map`, `flatten`, `cumulative`, `lookup`, `targets`, and `content ... as <field>` intentionally change what each item looks like:

- **Adding fields onto existing records (`cumulative`, `lookup ... as`, `content ... as`):** Clones each record and attaches a new computed field (such as a running word-count total or cleaned scene text) while keeping the original fields.
- **Projecting or extracting (`pick`, `map`, `flatten`, `targets`):** Replaces each note with a brand-new record containing only the columns you named (`pick`), extracts a single value per item (`map`), or unpacks nested lists (`flatten`).

### 3. Group, cross-tabulate, and build trees (`List` -> `Buckets, matrix, or tree`)

`group`, `pivot`, and `tree` reorganize flat items into higher-level structures:

- `| group: .status, sum: .hours as totalHours` returns bucket records (`{ name, items, size, totalHours }`) that feed straight into `| table`, `| list`, or `| heading`.
- `| pivot: .status, .priority, empty: 0` builds cross-tabulated rows where each distinct priority becomes a column header.
- `| tree: .parentNote` assembles `{ item, children, depth, size }` parent-child trees that `| list` renders as nested outlines automatically.

### 4. Summarize and forecast (`List` -> `Single value or ~range~`)

Reducers (`size`, `first`, `last`, `has`, `sum`, `avg`, `min`, `max`, `estimate`, `join`, `sentence`) collapse an entire list down to **one** result—whether a count (`size`), a yes/no check (`has`), an uncertain total (`sum`), a historical forecast (`estimate`), or a prose list (`"Ada, Grace, and Alan"` via `sentence`).

### 5. Format single values, math, and prose (`Value` -> `Formatted value`)

Scalar filters (`date`, `duration`, `number`, `round`, `clamp`, `default`, `choose`, `wikilink`, `embed`, `icon`, `lower`, `trim`, `truncate`, `highlight`, `italic`, `bold`, `smallcaps`, `nowrap`, `typography`) format one value at a time. You use them either at the end of a single-value expression (`` `◊ this.file.modified | date: "YYYY-MM-DD"` ``) or **inside** a parenthesized column/item expression (`pick: (@item | wikilink) as Project, (.due | date: "MMM D") as Due`).

### 6. Render blocks and charts (`Shaped data` -> `Markdown or visual`)

Terminal filters (`table`, `list`, `heading`, `banner`, `plot`, `drivers`, `json`) turn shaped data into finished Obsidian Markdown or interactive charts. Once `| table` or `| list` emits Markdown text, record fields no longer exist—so block renderers belong at the end of the pipeline.

---

## Ordering stages without surprises

Most pipeline mistakes happen when a reshape step runs **before** a sort or filter step that still needs the original note fields. For example, if `pick:` renames `.due` to `Deadline` and drops `.priority`, a later `| sort: .priority` will find `.priority` missing on every projected row!

Follow the natural funnel order instead:

````markdown
```rhizome
{%- query chapters -%}
  #chapter
{%- endquery -%}
{{ query.chapters
   | where: (.draft ?!= "cut")
   | sort: file.nnOrder asc, file.basename asc
   | cumulative: sum: prose.words as runningWords
   | pick:
       (@item | wikilink) as Chapter,
       (prose.words | number: 0) as Words,
       (runningWords | number: 0) as Total,
       (.pov | italic) as POV
   | table }}
```
````

1. **Narrow and sort first** (`where`, `sort`) while full note metadata (`file.nnOrder`, `.draft`) is still present.
2. **Enrich or group next** (`cumulative`, `group`, `pivot`) while numeric/duration fields are still raw numbers rather than formatted strings.
3. **Project and format display columns** (`pick` with inner `wikilink`, `number`, `date`, `highlight`, or `italic`).
4. **Render last** (`table`, `list`, `heading`, `plot`).

Whenever you are unsure what shape an intermediate step produced, temporarily replace the final stage with `| slice: 0, 2 | json` inside a `rhizome-sample` block to inspect the exact fields on each record.
