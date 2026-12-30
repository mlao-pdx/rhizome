# Filters: group, summarize, and forecast

These sixteen filters either reorganize flat lists into grouped buckets, two-dimensional matrices, and parent-child hierarchies (`group`, `pivot`, `tree`), or collapse a collection down to a single summary metric, boolean check, prose string, independent uncertain batch, or concrete random draw. Browse every filter alphabetically in the [A–Z lookup index](lookup-index.md).

---

## `| group`

Partitions an array or integer range (`a..b`) by one or more categorical or temporal key expressions into `{ name, items, size }` buckets (nesting `groups` when `2+` keys are passed), with optional attached `sum:`, `count:`, `avg:`, `min:`, and `max:` rollups.

```text
{{ <items> | group: <keyExpr>, ... [, <reducer>: <valExpr> [as <targetPath>], ...] }}
```

- **Input, output, and options:**
  - `<keyExpr>` _(1 or more unquoted positional keys; must evaluate to crisp scalars/dates, not `~...~` uncertain ranges):_ Missing, `null`, `""`, and `[]` keys collect into a single `name: null` bucket placed last; coarse and fine calendar keys (`2026` vs. `2026-03`) coalesce cleanly by interval containment.
  - Repeatable named reducers (`sum:`, `count:`, `avg:`, `min:`, `max:`) attach computed rollup fields onto every bucket (including uncertain `~...~` sums/averages), defaulting `as <targetPath>` to the reducer name and disallowing overwrites of reserved bucket keys (`name`, `items`, `size`, `groups`).
- **Surfaces and limits:** Synchronous across all surfaces. Piping `| group` directly into [`| table`](filters-render-and-charts.md#table) hides raw `items` and `groups` arrays automatically; piping into [`| list`](filters-render-and-charts.md#list) or [`| heading`](filters-render-and-charts.md#heading) renders nested lists or headings.

````markdown
```rhizome
{%- assign [10, 20, 30] as nums -%}
{{ nums
   | group: (@item >= 20), sum: @item as total
   | table }}
```
````

**Rendered output:**

```markdown
| name  | size | total |
| ----- | ---- | ----- |
| false | 1    | 10    |
| true  | 2    | 50    |
```

**See also:** [`| pivot`](#pivot), [`| heading`](filters-render-and-charts.md#heading), [`| table`](filters-render-and-charts.md#table).

---

## `| pivot`

Cross-tabulates items by a `<rowExpr>` and a `<colExpr>` into plain row records whose properties are the discovered sorted column headers—ready to pipe straight into [`| table`](filters-render-and-charts.md#table).

```text
{{ <items> | pivot: <rowExpr> [as <targetPath>], <colExpr> [, <reducer>: <valExpr>, empty: <expr>] }}
```

- **Input, output, and options:**
  - `<rowExpr> [as <targetPath>]` _(1st positional, required, crisp categorical key):_ Row label expression; `as` names the first column header (supports dynamic leaf bracket names).
  - `<colExpr>` _(2nd positional, required, crisp categorical key, no `as`):_ Column header expression; columns sort naturally in `@language` with missing values last.
  - Cell mode _(at most `1` of `sum:`, `count:`, `avg:`, `min:`, `max:`, or `value:`; defaults to item count when omitted):_ `value: <expr>` collects raw cell values (joining collisions).
  - `empty:` _(optional, default `0` for counts and `""` for other reducers):_ Placeholder written into cells with zero matching items.
- **Surfaces and limits:** Synchronous across codeblocks, inline `` `◊ ...` `` spans, and nested filter expressions.

**Note: `Projects/Atlas.md`** (`tags: [project]`, `status: active`, `priority: high`) and **Note: `Projects/Borealis.md`** (`tags: [project]`, `status: active`, `priority: low`):

````markdown
```rhizome
{%- query notes -%}#project{%- endquery -%}
{{ query.notes
   | pivot: .status as Status, .priority, empty: 0
   | table }}
```
````

**Rendered output:**

```markdown
| Status | high | low |
| ------ | ---- | --- |
| active | 1    | 1   |
```

**See also:** [`| group`](#group), [`| table`](filters-render-and-charts.md#table).

---

## `| tree`

Organizes flat notes or records into `{ item, children, depth, size }` parent-child trees by matching each item's `<parentExpr>` against `id:` (defaulting `id:` to `file.path`), rendered natively as indented lists by [`| list`](filters-render-and-charts.md#list).

```text
{{ <items> | tree: <parentExpr> [, roots: (<condExpr>), id: <idExpr>] }}
```

- **Input, output, and options:**
  - `<parentExpr>` _(required 1st positional, unquoted):_ Evaluates to the parent's ID or `[[WikiLink]]` (or array of parent IDs).
  - `id:` _(optional unquoted expression, default `file.path`):_ Unique key identifying each candidate node.
  - `roots:` _(optional predicate expression):_ Selects explicit root nodes; when omitted, items whose `<parentExpr>` is `null`, missing, or absent from `<items>` become roots (`depth: 0`, `size` = total descendants + `1`).
- **Surfaces and limits:** Synchronous across all surfaces. Enforces cycle protection, a maximum depth of **`64` levels**, and a hard ceiling of **`10,000` materialized tree nodes**.

**Note: `Areas/Eng.md`** (`tags: [node]`, `up: null`) and **Note: `Areas/API.md`** (`tags: [node]`, `up: "Areas/Eng.md"`):

````markdown
```rhizome
{%- query nodes -%}#node{%- endquery -%}
{{ query.nodes | tree: .up | list: (item | wikilink) }}
```
````

**Rendered output:**

```markdown
- [[Areas/Eng|Eng]]
  - [[Areas/API|API]]
```

**See also:** [`| list`](filters-render-and-charts.md#list), [`| targets`](filters-reshape-and-content.md#targets).

---

## `| size`

Returns the number of elements in an array or safe-integer range (`a..b`), the number of characters in a string, or `0` when the input is `null` or missing.

```text
{{ <itemsOrString> | size }}
```

- **Input, output, and limits:** Takes zero arguments (`1..10 | size` → `10`; `null | size` → `0`). Synchronous across codeblocks, inline `` `◊ ...` `` spans, and nested filter expressions.

````markdown
```rhizome
Items: {{ ["a", "b", "c"] | size }} · Range: {{ 1..10 | size }}
```
````

**Rendered output:**

```markdown
Items: 3 · Range: 10
```

**See also:** [`| words`](filters-links-and-text.md#words), [`| has`](#has).

---

## `| first`

Returns the first element of an array, the starting integer of a safe-integer range (`a..b`), the first Unicode character of a non-empty string, or `null` when empty.

```text
{{ <itemsOrString> | first }}
```

- **Input, output, and limits:** Takes zero arguments; returns `null` on empty arrays, `""`, or `null` (and throws an error on non-integer continuous ranges such as `1.5..4.5`). Works across all surfaces.

````markdown
```rhizome
{{ ["Alpha", "Beta", "GA"] | first }}
```
````

**Rendered output:**

```markdown
Alpha
```

**See also:** [`| last`](#last), [`| slice`](filters-select-and-order.md#slice).

---

## `| last`

Returns the final element of an array, the ending integer of a safe-integer range (`a..b`), the last Unicode character of a non-empty string, or `null` when empty.

```text
{{ <itemsOrString> | last }}
```

- **Input, output, and limits:** Takes zero arguments; surrogate-pair safe on emoji strings, returns `null` when empty, and rejects non-integer continuous ranges. Works across all surfaces.

````markdown
```rhizome
{{ ["Alpha", "Beta", "GA"] | last }}
```
````

**Rendered output:**

```markdown
GA
```

**See also:** [`| first`](#first), [`| slice`](filters-select-and-order.md#slice).

---

## `| has`

Returns `true` as soon as at least one item in an array or integer range (`a..b`) satisfies `<conditionExpr>` (`false` when empty, `null`, or when every item is `false`, missing, or invalid).

```text
{{ <items> | has: (<conditionExpr>) }}
```

- **Input, output, and parameters:** Takes `1` positional `<conditionExpr>` evaluated per item (`@item`, `@index`, `@prev`, `@next`) under Rhizome's four-state truth rules, short-circuiting on the first `true` match.
- **Surfaces and limits:** Synchronous across codeblocks, inline `` `◊ ...` `` spans, and `{% if %}` conditions.

````markdown
```rhizome
{{ [2, 5, 8] | has: (@item > 6) }}
```
````

**Rendered output:**

```markdown
true
```

**See also:** [`| where`](filters-select-and-order.md#where), [`{% if %}`](template-tags.md#if).

---

## `| sum`

Totals numbers or durations across an array or integer range (`a..b`)—preserving `~...~` uncertain ranges and independent note diversification (`sqrt(N)` narrowing across distinct notes).

```text
{{ <numbersOrDurations> | sum }}
{{ <items> | sum: <valExpr> }}
```

- **Input, output, and parameters:**
  - Optional `<valExpr>` (`1` unquoted expression, such as `.hours` or `(.end - .start)`).
  - Skips missing, `null`, and mistyped items; returns `0` when no valid items exist, and returns `null` if numbers and durations are mixed in the same sum.
- **Surfaces and limits:** Synchronous across all surfaces.

````markdown
```rhizome
{{ [2d, 3d, 5d] | sum }} · {{ 1..4 | sum }}
```
````

**Rendered output:**

```markdown
10d · 10
```

**See also:** [`| avg`](#avg), [`| cumulative`](filters-reshape-and-content.md#cumulative), [`| spawn`](#spawn).

---

## `| avg`

Computes the arithmetic mean of numbers or durations across an array or integer range (`a..b`), preserving `~...~` uncertain ranges across all `2,520` scenarios.

```text
{{ <numbersOrDurations> | avg }}
{{ <items> | avg: <valExpr> }}
```

- **Input, output, and limits:** Optional `<valExpr>` (`1` unquoted expression). Skips missing and invalid entries; returns `null` when `0` valid items exist or when numbers and durations are mixed. Synchronous across all surfaces.

````markdown
```rhizome
{{ [10, 20, 30] | avg }}
```
````

**Rendered output:**

```markdown
20
```

**See also:** [`| sum`](#sum), [`| estimate`](#estimate).

---

## `| min`

Returns the smallest number, shortest duration, or earliest date/timestamp across an array or integer range (`a..b`), lifting element-by-element across `~...~` uncertain scenarios (`[0, slack] | min`).

```text
{{ <values> | min }}
{{ <items> | min: <valExpr> }}
```

- **Input, output, and limits:** Optional `<valExpr>` (`1` unquoted expression). Skips missing and invalid entries; returns `null` when empty or domain-mismatched. Synchronous across all surfaces.

````markdown
```rhizome
{{ [14d, 3d, 9d] | min }}
```
````

**Rendered output:**

```markdown
3d
```

**See also:** [`| max`](#max), [`| clamp`](filters-dates-numbers-and-math.md#clamp).

---

## `| max`

Returns the largest number, longest duration, or latest date/timestamp across an array or integer range (`a..b`), lifting element-by-element across `~...~` uncertain scenarios (`[0, netGain] | max`).

```text
{{ <values> | max }}
{{ <items> | max: <valExpr> }}
```

- **Input, output, and limits:** Optional `<valExpr>` (`1` unquoted expression). Skips missing and invalid entries; returns `null` when empty or domain-mismatched. Synchronous across all surfaces.

````markdown
```rhizome
{{ [0, -12, 25] | max }}
```
````

**Rendered output:**

```markdown
25
```

**See also:** [`| min`](#min), [`| clamp`](filters-dates-numbers-and-math.md#clamp).

---

## `| estimate`

Fits a calibrated single-item uncertain forecast distribution from **`3` or more** historical numbers or durations, widening small-sample tails automatically (`sqrt(1 + 1 / n)`) and returning `null` when fewer than `3` valid observations exist so [`| default`](filters-dates-numbers-and-math.md#default) supplies a cold-start range.

```text
{{ <historicalItems> | estimate [: <valExpr>] | default: ~<low>, <likely>, <high>~ }}
```

- **Input, output, and parameters:**
  - Accepts an array of notes (with optional unquoted `<valExpr>` such as `.days` or `(.ended - .started)`) or a direct array of numbers/durations (including historical `~...~` values).
  - Skips missing and invalid entries; returns `null` on `< 3` valid items (emitting a cold-start notice in `rhizome-sample` when `1` or `2` items exist) or on mixed number + duration domains.
- **Surfaces and limits:** Models **one** future item; to forecast `N` independent future items from that distribution, chain [`| spawn: N`](#spawn) (`(history | estimate: .days | default: ~2d, 5d~) | spawn: 5 | sum`) rather than multiplying by `5`. Synchronous across all surfaces.

````markdown
```rhizome
{%- assign ([3d, 5d, 9d] | estimate | default: ~2d, 5d, 10d~) as nextTask -%}
50/50: {{ nextTask.p50 }} (90% range: {{ nextTask.low }} to {{ nextTask.high }})
```
````

**Rendered output:**

```text
50/50: 5d (90% range: 2d to 13d)
```

**See also:** [`| default`](filters-dates-numbers-and-math.md#default), [`| spawn`](#spawn), [Uncertain values and forecasting](uncertain-values-and-forecasting.md).

---

## `| spawn`

Creates `1` fresh independent uncertain scenario draw—or an array of `<count>` mutually independent uncertain draws (`0..10,000`)—from an uncertain `~...~` value, a discrete uniform integer range (`a..b`), or a quantitative/boolean array.

```text
{{ <source> | spawn }}
{{ <source> | spawn: <countExpr> }}
```

- **Input, output, and parameters:**
  - `<source>`: Uncertain value (re-permuted independently across all `2,520` scenarios so `x - (x | spawn)` does not cancel to `0`), safe-integer range `a..b` (`1..6 | spawn` models an exact flat discrete uniform die across `2,520` scenarios while `~1, 6~` stays continuous bell-shaped), quantitative/boolean array (empirical bootstrap), or crisp non-range scalar (returned unchanged).
  - `<countExpr>` _(optional crisp integer in **`0..10,000`**):_ Returns an `<count>`-element array of independent draws (`0` returns `[]`), grouped cleanly as `<name> (<count> independent items)` in [`| drivers`](filters-render-and-charts.md#drivers).
- **Surfaces and limits:** Deterministic per call site and render pass; synchronous across codeblocks, inline `` `◊ ...` `` spans, and [`{% export %}`](exports-and-imports.md#export) blocks. Charges allocations against the active memory budget.

````markdown
```rhizome
{%- assign (~2d, 4d, 8d~ | spawn: 4 | sum) as sprintDays -%}
4-task total 50/50: {{ sprintDays.p50 }}
```
````

**Rendered output:**

```text
4-task total 50/50: 17d
```

**See also:** [`| draw`](#draw), [`| estimate`](#estimate), [`| cumulative`](filters-reshape-and-content.md#cumulative).

---

## `| draw`

Picks `1` concrete random value—or an array of `<count>` random picks (`0..10,000`)—from an uncertain `~...~` value, integer range (`a..b`), array, or scalar using browser cryptographic randomness (`Web Crypto`).

```text
{{ <source> | draw }}
{{ <source> | draw: <countExpr> [, replace: <boolExpr>] }}
```

- **Input, output, and options:**
  - Picks uniformly across the `2,520` unrounded scenarios of an uncertain value, the integers of `a..b` (`1..20 | draw`), or the slots of an array (preserving `null` elements on shallow picks; empty arrays / `null` return `null` without `<countExpr>` or `[]` with `<countExpr>`).
  - `<countExpr>` _(optional crisp integer in **`0..10,000`**):_ Returns an array of picks.
  - `replace:` _(optional boolean, default `true`):_ When `false`, samples without replacement and clamps to `min(count, length)` (emitting a `Things to Check` notice in `rhizome-sample` when `count > length`).
- **Surfaces and limits:** **Disallowed inside [`{% export %}`](exports-and-imports.md#export) codeblocks** so shared vault exports stay deterministic. In Live Preview, inline `` `◊ ... | draw` `` results are memoized so unrelated keystrokes do not re-roll them.

````markdown
```rhizome
Picked count: {{ ["North", "South", "East", "West"] | draw: 2, replace: false | size }}
```
````

**Rendered output:**

```markdown
Picked count: 2
```

**See also:** [`| spawn`](#spawn), [Inline expression](codeblocks-and-inline-expressions.md#inline-expression).

---

## `| join`

Joins array or integer-range (`a..b`) elements into a single string separated by `<separator>` (defaulting to `" "` when omitted).

```text
{{ <items> | join [: "<separator>"] }}
```

- **Input, output, and limits:** Accepts an array or safe-integer range (`1..3 | join: "-"` → `"1-2-3"`). Synchronous across all surfaces; obeys the active render output character cap.

````markdown
```rhizome
{{ ["obsidian", "query", "templates"] | join: ", " }}
```
````

**Rendered output:**

```markdown
obsidian, query, templates
```

**See also:** [`| sentence`](#sentence), [`| split`](filters-links-and-text.md#split).

---

## `| sentence`

Formats an array or integer range (`a..b`) into natural `@language` conjunction prose (`"Ada, Grace, and Alan"`)—or joins the final pair with a custom `<connectorExpr>` such as `"or"`.

```text
{{ <items> | sentence }}
{{ <items> | sentence: "<connector>" }}
```

- **Input, output, and parameters:**
  - Skips `null`, missing, and `""` elements automatically; returns `""` when no non-empty items remain.
  - `<connector>` _(optional, at most `1` string expression):_ Replaces the final conjunction word (`["Red", "Blue", "Green"] | sentence: "or"` → `"Red, Blue, or Green"`). Without `<connector>`, uses `Intl.ListFormat(@language, { style: "long", type: "conjunction" })`.
- **Surfaces and limits:** Synchronous across all surfaces; enforces the active render output budget.

````markdown
```rhizome
{{ ["Ada", "Grace", "Alan"] | sentence }}
```
````

**Rendered output:**

```markdown
Ada, Grace, and Alan
```

**See also:** [`| join`](#join), [`@language`](variables-and-system-values.md#read-only-system-values).
