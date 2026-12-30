# Filters: reshape, join, and content

These seven filters change **what each item looks like**—projecting named columns, extracting a single field per element, unpacking nested lists, attaching running totals, joining records across collections, resolving outgoing link paths, or reading cleaned Markdown prose from disk. Browse every filter alphabetically in the [A–Z lookup index](lookup-index.md).

---

## `| pick`

Projects one or more `<expr> [as <targetPath>]` fields per item into fresh plain records (or projects a single plain record in place), ready for [`| table`](filters-render-and-charts.md#table), [`| list`](filters-render-and-charts.md#list), or [`| json`](filters-render-and-charts.md#json).

```text
{{ <itemsOrRecord> | pick: <expr> [as <targetPath>], ... }}
```

- **Input, output, and parameters:**
  - Accepts an array, safe-integer range (`1..12`), or plain record (returning `{}` on other non-array inputs).
  - Requires at least `1` positional `<expr> [as <targetPath>]` argument (evaluates with `@item`, `@index`, `@prev`, and `@next`).
  - **Omitted-`as` shorthand:** When `<expr>` is a property or variable path (`file.basename`, `.status`), omitting `as` names the projected field after its final segment (`basename`, `status`). Parenthesized expressions (`(@item | wikilink) as Note`), literals, and classifier selectors require `as <targetPath>`.
  - Supports nested paths (`as meta.owner`) and runtime dynamic bracket segments after a static root (`as cols[slot]`).
- **Surfaces and limits:** Synchronous across codeblocks, inline `` `◊ ...` `` spans, and nested filter expressions. Note that projected outputs are plain records rather than full vault note objects—project any `file.*` or `.prop` fields you need downstream before or inside `| pick`.

````markdown
```rhizome
{{ 1..3
   | pick: @item as Step, (@item * 10) as Score
   | table }}
```
````

**Rendered output:**

```markdown
| Step | Score |
| ---- | ----- |
| 1    | 10    |
| 2    | 20    |
| 3    | 30    |
```

**See also:** [`| map`](#map), [`| table`](filters-render-and-charts.md#table), [Hints and tips — Parenthesizing filter arguments](hints-and-tips.md#why-did-passing-a-comparison-or-pipe-into-a-filter-or-tag-fail).

---

## `| map`

Evaluates a single expression once for each element of an array or integer range (`a..b`) and returns the resulting array of values.

```text
{{ <items> | map: <expr> }}
```

- **Input, output, and parameters:**
  - Accepts an array or safe-integer range (`1..5`); non-array / `null` inputs return `[]`.
  - `<expr>` _(required, exactly `1` unquoted expression, no `as` clause):_ Evaluated with `@item`, `@index`, `@prev`, and `@next` (`undefined` results normalize to `null`).
- **Surfaces and limits:** Synchronous across all surfaces. When `<expr>` returns an array per note (such as `tags` or `tasks`), chain [`| flatten`](#flatten) afterwards to unpack them into one flat list.

````markdown
```rhizome
{{ [2, 4, 6] | map: (@item * @item) | join: ", " }}
```
````

**Rendered output:**

```markdown
4, 16, 36
```

**See also:** [`| pick`](#pick), [`| flatten`](#flatten).

---

## `| flatten`

Unpacks nested arrays by `1` nesting level by default—or up to `<depth>` levels—while skipping `null` and `undefined` entries cleanly.

```text
{{ <nestedArray> | flatten }}
{{ <nestedArray> | flatten: <depth> }}
```

- **Input, output, and parameters:**
  - Accepts an array (`null` or non-arrays return `[]`).
  - `<depth>` _(optional positive integer `>= 1`, default `1`):_ Number of array nesting levels to unpack (`| flatten: 2` unpacks two levels while keeping deeper arrays intact).
- **Surfaces and limits:** Synchronous across codeblocks, inline `` `◊ ...` `` spans, and nested filter expressions. Replaces retired `| compact` when combined with `| where: (@item is not null)`.

````markdown
```rhizome
{{ [["alpha", "beta"], null, ["gamma"]] | flatten | join: ", " }}
```
````

**Rendered output:**

```markdown
alpha, beta, gamma
```

**See also:** [`| map`](#map), [`| unique`](filters-select-and-order.md#unique), [`| concat`](filters-select-and-order.md#concat).

---

## `| cumulative`

Evaluates one or more running step reducers (`sum:`, `count:`, `avg:`, `min:`, `max:`) in sequence order across an array or integer range (`a..b`), returning shallow copies of each record with the cumulative values attached.

```text
{{ <recordsOrRange> | cumulative: <reducer>: <expr> [as <targetPath>], ... }}
```

- **Input, output, and named reducers:**
  - Accepts an array or safe-integer range (`1..12`, wrapping non-object elements as `{ value: item }`); returns `[]` on `null`.
  - Takes **named reducer options only** (positional arguments report a syntax error; repeatable across `sum:`, `count:`, `avg:`, `min:`, `max:`):
    - `sum: <expr> [as <targetPath>]` — Running sum of numbers or durations (preserving `~...~` uncertain ranges and independent scenario sums, ready for fan-chart [`| plot`](filters-render-and-charts.md#plot)).
    - `count: <condOrFieldExpr> [as <targetPath>]` — Running count of matching (`true` / non-null) items (`count: true` counts steps `1..N`).
    - `avg:`, `min:`, `max:` — Running average, minimum, or maximum across numbers, durations, or dates (including `~...~` uncertain ranges).
  - Defaults `as <targetPath>` to the reducer name (`sum`, `count`, `avg`, `min`, `max`) when omitted; cannot overwrite built-in note keys (`file`, `prose`, `tags`, `tasks`, `properties`, etc.). Supports dynamic bracket segments after a static root.
- **Surfaces and limits:** Synchronous across codeblocks, inline `` `◊ ...` `` spans, and nested filter expressions.

**Note: `Chapters/Ch 1.md`** (`tags: [chapter]`, `words: 2400`) and **Note: `Chapters/Ch 2.md`** (`tags: [chapter]`, `words: 3100`):

````markdown
```rhizome
{%- query chapters -%}
  #chapter
{%- endquery -%}
{{ query.chapters
   | sort: file.basename asc
   | cumulative: sum: .words as runningWords
   | pick: (@item | wikilink) as Chapter, .words as Words, runningWords as Cumulative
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

**See also:** [`| group`](filters-group-and-summarize.md#group), [`| plot`](filters-render-and-charts.md#plot), [`| window`](filters-select-and-order.md#window).

---

## `| lookup`

Joins items in the left collection against `<targetCollection>` by matching `<foreignKeyExpr>` on each left item against `by:` on the target collection (defaulting `by:` to `file.path`).

```text
{{ <items> | lookup: <targetCollection>, <foreignKeyExpr> [, by: <targetKeyExpr>] }}
{{ <items> | lookup: <targetCollection>, <foreignKeyExpr> as <staticPath> [, by: <targetKeyExpr>] }}
```

- **Input, output, and options:**
  - `<targetCollection>` _(1st positional, required):_ Array of notes or records to index (no `as` clause on the 1st argument).
  - `<foreignKeyExpr> [as <staticPath>]` _(2nd positional, required, unquoted property/expression):_ Key evaluated on each input item (resolving `[[WikiLink]]` strings or arrays of keys cleanly).
    - Without `as`: Returns deduplicated matched target records in first-seen order (inner-join projection).
    - With `as <staticPath>`: Keeps every left item on a shallow clone and attaches the matched target record (or array of target records when `<foreignKeyExpr>` is an array, or `null` when unmatched) at `<staticPath>` (static path only; cannot overwrite built-in note keys).
  - `by:` _(optional unquoted expression, default `file.path`):_ Key evaluated on each item in `<targetCollection>`.
- **Surfaces and limits:** Synchronous across codeblocks and inline `` `◊ ...` `` spans.

**Note: `People/Ada.md`** (`tags: [person]`, `role: "Lead"`) and **Note: `Projects/Atlas.md`** (`tags: [project]`, `leadPath: "People/Ada.md"`):

````markdown
```rhizome
{%- query people -%}#person{%- endquery -%}
{%- query projects -%}#project{%- endquery -%}
{{ query.projects
   | lookup: query.people, .leadPath as owner
   | pick: file.basename as Project, owner.properties.role as Role
   | table }}
```
````

**Rendered output:**

```markdown
| Project | Role |
| ------- | ---- |
| Atlas   | Lead |
```

**See also:** [`| targets`](#targets), [`| pick`](#pick).

---

## `| targets`

Extracts deduplicated, resolved vault `.md` target paths (`string[]`) in first-seen order from outgoing `links` on a note, an array of notes, or an array of link records—optionally scoped to a single frontmatter or inline property name.

```text
{{ <noteOrLinks> | targets }}
{{ <noteOrLinks> | targets: "<propertyName>" }}
```

- **Input, output, and parameters:**
  - Accepts a single note, an array of notes, or an array of `links` records (`null` or unresolved links are skipped, returning `[]`).
  - `"<propertyName>"` _(optional, at most `1` string expression, matched case-insensitively):_ Keeps only links recorded inside that specific frontmatter or inline property (such as `note | targets: "up"`).
- **Surfaces and limits:** Synchronous across codeblocks, inline `` `◊ ...` `` spans, and nested filter expressions.

**Note: `Projects/Atlas.md`** (`up: "[[Areas/Engineering]]"`, body linking `[[Specs/API]]`):

````markdown
```rhizome from "Projects/Atlas"
Parent paths: {{ this | targets: "up" | join: ", " }}
```
````

**Rendered output** (when `Areas/Engineering.md` exists):

```markdown
Parent paths: Areas/Engineering.md
```

**See also:** [`| lookup`](#lookup), [`links` collection](note-and-collection-fields.md).

---

## `| content`

Reads and cleans Markdown note prose on demand from one note (or an array of notes), expanding transclusions, stripping selected markup, shifting headings to match [`{% heading %}`](template-tags.md#heading), and either returning joined Markdown or attaching cleaned sections onto each note record via `as <staticPath>`.

```text
{{ <noteOrNotes> | content }}
{{ <noteOrNotes> | content: "<selector>" [as <staticPath>], ..., exclude: [<rule>, ...], transclude: <bool> }}
```

- **Positional section selectors:**
  - Omit selectors (or pass `"*"`) for the entire note body (YAML frontmatter is always stripped).
  - Pass `"Heading"`, `"#Heading"`, `"#Parent#Child"` (`H1`–`H6`), or `"^block-id"` / `"#^block-id"` to extract specific sections or blocks.
  - Adding `as <staticPath>` to **every** positional selector keeps the input note record(s) and attaches each cleaned section string onto a shallow copy in a single disk read pass (cannot mix `as` and non-`as` selectors in one call; cannot overwrite built-in note keys).
- **Named options:**
  - `transclude:` _(optional boolean, default `true`, or `false` when `"embeds"` is in `exclude:`):_ Expands `![[Note]]`, `![[Note#Heading]]`, and `![[Note#^block-id]]` embeds up to **`5` levels deep** while skipping self/ancestor cycles.
  - `exclude:` _(optional array of string tokens and/or `/regex/imsu` literals):_
    - `"title"` (opening top heading), `"#Heading"` / `"#Parent#Sub"` (specific sections), `"^block-id"` / `"blockids"` (specific block or trailing `^id` anchors).
    - `"comments"` (`%%...%%` and `<!--...-->`, preserving visible `~` prose), `"properties"` (`.`, `!`, `- key:: val`, `[key:: val]`, `(key:: val)`, preserving `~` prose).
    - `"codeblocks"` or `"```lang"` (all code fences or one language), `"callouts"` or `"[!type]"` (all callouts or one type).
    - `"embeds"`, `"links"` (unwraps to display label), `"tags"`, `"tasks"`, `"footnotes"`, `"tables"`, `"highlights"` (unwraps `==...==` and `==🔴...==`..`==🟣...==` to plain text), and `/pattern/imsu` regexes.
- **Surfaces and limits:**
  - **Asynchronous and codeblock-only:** Disallowed inside [inline `◊` expressions](codeblocks-and-inline-expressions.md#inline-expression) and inside synchronous filter closures (`where:`, `map:`, `pick:`, `sort:`, etc.—enrich records with `| content: "*" as bodyText` _before_ piping into `| pick` or `| where`).
  - Live views strip nested `rhizome` / `rhizome-sample` fences inside transcluded content to prevent render loops, whereas one-time template runs preserve them and pin `from "<source-path>"` automatically. Never reads `<Rhizome folder>/logs/` or `.obsidian`.

**Note: `Scenes/Opening.md`** (`tags: [scene]`):

```markdown
# Opening

The harbor fog lifted at dawn. %%.draft:: 2%%
```

**Codeblock:**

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

**See also:** [`| typography`](formatting-and-typography.md#typography), [`{% heading %}`](template-tags.md#heading), [`| words`](filters-links-and-text.md#words).
