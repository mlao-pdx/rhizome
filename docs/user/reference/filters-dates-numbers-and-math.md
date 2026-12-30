# Filters: dates, numbers, and math

These ten scalar filters provide fallback defaults, scenario-wise conditional choices, localized date, duration, and number formatting, and rounding/clamping math—lifting cleanly across both crisp numbers and `~...~` uncertain ranges. Browse every filter alphabetically in the [A–Z lookup index](lookup-index.md).

---

## `| default`

Returns `<fallbackExpr>` whenever the input is missing, `null`, `""`, `[]`, or `false` (unless `allowFalse: true` preserves `false`).

```text
{{ <value> | default: <fallbackExpr> [, allowFalse: <bool>] }}
```

- **Input, output, and options:**
  - `<fallbackExpr>` _(required, 1 positional argument):_ Value returned when `<value>` is blank, missing, `null`, `[]`, or `false` (commonly paired as [`| estimate`](filters-group-and-summarize.md#estimate) `| default: ~2d, 5d, 10d~` for cold-start forecasts).
  - `allowFalse:` _(optional boolean, default `false`):_ When `true`, preserves boolean `false` as `false` instead of replacing it with `<fallbackExpr>`.
- **Surfaces and limits:** Synchronous across codeblocks, inline `` `◊ ...` `` spans, and nested filter expressions.

````markdown
```rhizome
Owner: {{ null | default: "Unassigned" }} · Flag: {{ false | default: true, allowFalse: true }}
```
````

**Rendered output:**

```markdown
Owner: Unassigned · Flag: false
```

**See also:** [`| choose`](#choose), [`| estimate`](filters-group-and-summarize.md#estimate).

---

## `| choose`

Evaluates a conditional ternary across either a crisp condition or an uncertain comparison / `~p%~` event—selecting `<whenTrueExpr>` or `<whenFalseExpr>` scenario-by-scenario across all `2,520` paired scenarios.

```text
{{ <condition> | choose: <whenTrueExpr>, <whenFalseExpr> }}
```

- **Input, output, and parameters:**
  - Requires **exactly `2` positional arguments** (`<whenTrueExpr>, <whenFalseExpr>`).
  - **Crisp condition:** Evaluates and returns only the winning branch (`false`, `null`, missing, and `invalid` all select `<whenFalseExpr>`).
  - **Uncertain condition (`0% < odds < 100%`):** Evaluates both branches once and merges them per scenario (`0%` and `100%` short-circuit cleanly to the winning branch), preserving split-cluster multimodal shapes in [`| plot`](filters-render-and-charts.md#plot) and factor provenance in [`| drivers`](filters-render-and-charts.md#drivers).
- **Surfaces and limits:** Synchronous across codeblocks, inline `` `◊ ...` `` spans, and [`{% export %}`](exports-and-imports.md#export) blocks (canonical way to compute conditional exports without nesting `export` inside `{% if %}`).

````markdown
```rhizome
{%- assign (~30%~ | choose: ~8d, 14d~, ~2d, 4d~) as taskDays -%}
50/50 estimate: {{ taskDays.p50 }}
```
````

**Rendered output:**

```text
50/50 estimate: 4d
```

**See also:** [`{% if %}`](template-tags.md#if), [`| plot`](filters-render-and-charts.md#plot), [Uncertain values and forecasting](uncertain-values-and-forecasting.md).

---

## `| date`

Formats dates, timestamps, `@` temporal anchors, or epoch milliseconds using Obsidian Moment tokens (`YYYY-MM-DD`, `HH:mm`, `ddd, MMM D`) or localized presets (`"iso"`, `"short"`, `"medium"`, `"long"`, `"full"`), with optional IANA timezone conversion.

```text
{{ <dateValue> | date }}
{{ <dateValue> | date: "<momentTokensOrPreset>" [, tz: "<ianaTimeZone>"] }}
```

- **Input, output, and options:**
  - `<momentTokensOrPreset>` _(optional string, default `"iso"`):_ Moment.js format tokens (`"YYYY-MM-DD"`, `"YYYY-[Q]Q"`, `"MMM D, YYYY"`) or localized `Intl` presets `"iso"`, `"short"`, `"medium"`, `"long"`, or `"full"` in `@language` (`strftime` `%Y-%m-%d` directives are retired and report an error).
  - `tz:` _(optional IANA timezone string, default `@tz`):_ Formats the timestamp in a target timezone such as `"UTC"` or `"Europe/London"`.
  - Unparseable or `null` values pass through unchanged (`""` on `null`).
- **Surfaces and limits:** Synchronous across codeblocks, inline `` `◊ ...` `` spans, and nested filter expressions.

````markdown
```rhizome
{{ 2026-12-25 | date: "YYYY-MM-DD" }} · {{ 2026-12-25T18:30Z | date: "HH:mm", tz: "UTC" }}
```
````

**Rendered output:**

```markdown
2026-12-25 · 18:30
```

**See also:** [`| duration`](#duration), [`@tz` and `@language`](variables-and-system-values.md#read-only-system-values).

---

## `| duration`

Decomposes and formats elapsed durations (such as `14d`, `90min`, `due - start`, or uncertain `~...~` durations) across nine calendar and clock units in your active `@language`.

```text
{{ <durationValue> | duration }}
{{ <durationValue> | duration: "<unitPattern>" [, style: "<compact | short | long | digital>"] }}
```

- **Input, output, and options:**
  - `<unitPattern>` _(optional `/` or `,`-separated unit list):_ Any subset of `y`, `q`, `mo`, `w`, `d`, `h`, `min` (or `m`), `s`, `ms`—automatically ordered largest to smallest (`"y/mo"`, `"d/h/min"`).
  - `style:` _(optional, default `"compact"`):_ `"compact"` (`2d 4h`), `"short"` (`2 days, 4 hr`), `"long"` (`2 days, 4 hours`), or `"digital"` (`04:30:00`, allowed with clock units `h`, `min`, `s`, `ms` only—combining calendar units `y`/`q`/`mo`/`w`/`d` with `"digital"` reports an error).
  - On `~...~` uncertain durations, formats the range endpoints and preserves the inline sparkline. `null` or non-durations return `""`.
- **Surfaces and limits:** Synchronous across all surfaces.

````markdown
```rhizome
{{ (2027-01-15 - 2027-01-01) | duration: "w/d", style: "long" }}
```
````

**Rendered output:**

```markdown
2 weeks
```

**See also:** [`| date`](#date), [Query syntax — Dates, periods, and relative anchors](query-syntax.md#dates-periods-and-relative-anchors).

---

## `| number`

Formats numbers—or attaches display formatting metadata onto `~...~` uncertain numbers, spans, and fan-chart series—using `@language` grouping, fixed decimal places, percentages, compact notation, ISO-4217 currencies, and explicit `+` signs.

```text
{{ <numOrUncertain> | number [: <decimals>] [, style: "<decimal | percent | compact>", currency: "<ISO-4217>", sign: "<auto | always>"] }}
```

- **Input, output, and options:**
  - `<decimals>` _(optional integer in **`0..20`**):_ Fixes both minimum and maximum fraction digits.
  - `style:` _(optional, default `"decimal"`):_ `"decimal"`, `"percent"` (scales `0.724` → `72.4%`), or `"compact"` (`12,400` → `12.4K`; can combine with `currency:`). Do **not** pass `style: "currency"`—pass `currency: "USD"` instead.
  - `currency:` _(optional 3-letter ISO-4217 code such as `"USD"`, `"EUR"`, `"GBP"`, `"JPY"`):_ Formats with localized currency symbols.
  - `sign:` _(optional, default `"auto"`):_ `"auto"` or `"always"` (prefixes positive numbers with `+`).
  - On `~...~` uncertain numbers, attaches the formatter so inline sparkline badges, [`| plot`](filters-render-and-charts.md#plot) axes, [`| drivers`](filters-render-and-charts.md#drivers) readouts, and frozen [`| fan`](filters-render-and-charts.md#fan) sketches display those exact currency/decimal rules.
- **Surfaces and limits:** Synchronous across all surfaces; `null` or non-numeric strings return `""`.

````markdown
```rhizome
{{ 0.724 | number: 1, style: "percent" }} · {{ 12500 | number: 0, currency: "USD" }}
```
````

**Rendered output:**

```markdown
72.4% · $12,500
```

**See also:** [`| round`](#round), [`| plot`](filters-render-and-charts.md#plot), [`| drivers`](filters-render-and-charts.md#drivers).

---

## `| round`

Rounds a number—or every scenario of a `~...~` uncertain number or span—to `<precision>` decimal places (default `0`).

```text
{{ <numOrUncertain> | round [: <precision>] }}
```

- **Input, output, and parameters:** `<precision>` is an optional integer (default `0` for nearest whole integer; `2` rounds to hundredths). Returns a numeric value (preserving arithmetic downstream, unlike string-formatting [`| number`](#number)); `null` or non-numeric inputs return `null`.
- **Surfaces and limits:** Synchronous across codeblocks, inline `` `◊ ...` `` spans, and nested filter expressions.

````markdown
```rhizome
{{ (10 / 3) | round: 2 }}
```
````

**Rendered output:**

```markdown
3.33
```

**See also:** [`| floor`](#floor), [`| ceil`](#ceil), [`| number`](#number).

---

## `| floor`

Rounds a number—or every scenario of a `~...~` uncertain number or span—down (`-∞`) to the greatest integer less than or equal to the input.

```text
{{ <numOrUncertain> | floor }}
```

- **Input, output, and limits:** Takes zero arguments; returns `null` on `null` or non-numeric inputs (`-2.1 | floor` → `-3`). Synchronous across all surfaces.

````markdown
```rhizome
{{ 4.9 | floor }} · {{ -2.1 | floor }}
```
````

**Rendered output:**

```markdown
4 · -3
```

**See also:** [`| ceil`](#ceil), [`| round`](#round).

---

## `| ceil`

Rounds a number—or every scenario of a `~...~` uncertain number or span—up (`+∞`) to the smallest integer greater than or equal to the input.

```text
{{ <numOrUncertain> | ceil }}
```

- **Input, output, and limits:** Takes zero arguments; returns `null` on `null` or non-numeric inputs (`4.1 | ceil` → `5`). Synchronous across all surfaces.

````markdown
```rhizome
{{ 4.1 | ceil }} · {{ -2.9 | ceil }}
```
````

**Rendered output:**

```markdown
5 · -2
```

**See also:** [`| floor`](#floor), [`| round`](#round).

---

## `| abs`

Returns the non-negative magnitude (`|x|`) of a number, duration, or `~...~` uncertain number/span.

```text
{{ <numOrUncertain> | abs }}
```

- **Input, output, and limits:** Takes zero arguments; normalizes `-0` to `0` and returns `null` on `null` or non-numeric inputs. Synchronous across all surfaces.

````markdown
```rhizome
{{ -42 | abs }}
```
````

**Rendered output:**

```markdown
42
```

**See also:** [`| clamp`](#clamp), [`| min`](filters-group-and-summarize.md#min), [`| max`](filters-group-and-summarize.md#max).

---

## `| clamp`

Constrains a number—or every scenario of a `~...~` uncertain number or span—between named `min:` and/or `max:` bounds.

```text
{{ <numOrUncertain> | clamp: [min: <numExpr>] [, max: <numExpr>] }}
```

- **Input, output, and options:**
  - Takes **named options only** (at least one of `min:` or `max:` is required; positional arguments report a syntax error).
  - If `min:` exceeds `max:` at runtime, `min:` wins (`Math.max(min, Math.min(max, x))`). `null` or non-numeric inputs return `null`.
- **Surfaces and limits:** Synchronous across codeblocks, inline `` `◊ ...` `` spans, and nested filter expressions.

````markdown
```rhizome
{{ 135 | clamp: min: 0, max: 100 }} · {{ -8 | clamp: min: 0 }}
```
````

**Rendered output:**

```markdown
100 · 0
```

**See also:** [`| min`](filters-group-and-summarize.md#min), [`| max`](filters-group-and-summarize.md#max), [`| abs`](#abs).
