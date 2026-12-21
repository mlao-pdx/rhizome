# Uncertain visualizations and sensitivity drivers

Rhizome renders uncertain distributions, threshold comparisons, probability charts, sensitivity drivers, and branched blocks using theme-aware SVG and native Obsidian callouts—automatically freezing self-contained expressions when a one-time template writes Markdown to disk.

---

## Automatic inline sparklines and comparison bars

<!-- ◊doc-screenshot: uncertain-inline-sparklines-microbars -->

Outputting an uncertain value or comparison directly (`{{ expr }}`, `` `◊ expr` ``, or a `| table` cell) renders a compact visual badge that inherits your active Obsidian theme colors and contributes `0` words to `| words`:

| Value kind                                         | Live `rhizome` / `◊` output                                                                                    | One-time template Markdown output                                  |
| :------------------------------------------------- | :------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------- |
| Uncertain number, percent, duration, date, or span | `<p5> .. <p95>` range label + `70×14` sparkline with shaded `90%` band, median tick, and wall-clamp lollipops. | `` `◊ "<44-char-base64>" \| dist: "<domain>"[, unit: "<unit>"]` `` |
| Uncertain comparison or `~p%~` event               | `<pct>%` + monotone pass/fail mark (`>= 50%` green check, `< 50%` amber cross) + `50×12` 4-bucket stacked bar. | `` `◊ <pct>% \| cmp[: early: <e>%, late: <l>%, both: <b>%]` ``     |

````markdown
```rhizome
{%- assign launch = 2027-03-01 + ~8d, 14d, 26d~ -%}
- **Forecast window:** {{ launch }}
- **Hits March 20 target:** {{ launch <= 2027-03-20 }}
```
````

---

## Distribution charts (`| plot`)

<!-- ◊doc-screenshot: uncertain-plot-density-cdf -->

**Purpose:** Render a responsive block-level probability density chart with shaded `50%` (`P25`–`P75`) and `90%` (`P5`–`P95`) bands, `P5` / `P50` / `P95` guides, wall-clamp spikes, optional target deadline/budget overlay, and an interactive pointer/touch cumulative probability crosshair.

**Syntax:**

```liquid
{{ <uncertainExpr> | plot }}
{{ <uncertainExpr> | plot: target: <threshold>, title: "<heading>" }}
```

### Options and behavior

- **`target:`** _(optional):_ Crisp number, duration (`14d`), or date (`2027-03-20`) matching the distribution's domain. Draws a vertical target line, shades scenarios meeting `<= target` in green and scenarios exceeding `target` in amber, and prints the exact `P(<= target)` percentage in the header and chart label.
- **`title:`** _(optional):_ Label displayed at the top-left of the chart card.
- **Interactive cumulative readout:** Move a mouse or drag a finger across the chart to inspect `Value`, `P(<= x)`, and `P(>= x)` at any point along the horizontal axis.
- **Heavy-tail viewport guard:** Quotient or wide-tailed distributions clamp the plotted horizontal viewport to `P1`..`P99` (marked with `◂` / `▸` indicators) while keeping full-sample `P5`, `P50`, and `P95` summaries exact.
- **One-time templates:** Emits a 3-line fenced ` ```rhizome ` block backed by `| dist` (or `| cmp`) so the created note renders the interactive chart without re-querying the vault.

### Self-contained `| plot` example

````markdown
```rhizome
{%- assign backend = ~4d, 7d, 14d~ -%}
{%- assign qa = ~2d, 3d, 8d~ -%}
{%- assign shipDate = 2027-03-01 + backend + qa -%}
{{ shipDate | plot: target: 2027-03-18, title: "Spring release forecast" }}
```
````

---

## Sensitivity analysis (`| drivers`)

<!-- ◊doc-screenshot: uncertain-drivers-tornado-flip -->

**Purpose:** Rank which upstream uncertain properties, local variables, or `| estimate` forecasts actually drive the spread of a calculated total or the odds of a deadline/budget check, with clickable Obsidian links back to each source note.

**Syntax:**

```liquid
{{ <uncertainExpr> | drivers }}
{{ <uncertainExpr> | drivers: top: 5, title: "<heading>" }}
{{ <uncertainExpr> | drivers | where: (share >= 10%) | table }}
```

### Options and behavior

- **`top:`** _(optional, default `10`, range `1..64`):_ Maximum number of ranked drivers returned.
- **`title:`** _(optional):_ Custom heading replacing the default `Drivers for <subject>` label.
- **Direct output vs. pipeline records:**
  - Outputting `{{ expr | drivers }}` directly in a live block renders a **Tornado swing card** (for numbers, durations, and dates) or a **Decision-Flip card** with a vertical `50%` threshold line (for comparisons such as `(finish <= 2027-03-20) | drivers`).
  - One-time templates emit a Markdown pipe table preserving clickable `[[Note Path|property]]` links in the `Driver` column.
  - Piping `| drivers` into `| where:`, `| pick:`, `| table`, or `{% for %}` exposes plain driver records:

| Field         | Value                                                                                                            |
| :------------ | :--------------------------------------------------------------------------------------------------------------- |
| `driver`      | Display name (`property`, `varName`, or `name (M independent items)` when `M` loop iterations share one site).   |
| `link`        | Obsidian WikiLink (`[[Note Path\|driver]]`) when backed by a note, or `driver` otherwise.                        |
| `share`       | Normalized rank-correlation contribution (`0`..`1`, summing to `100%` across ranked inputs; compare with `10%`). |
| `rho`         | Spearman rank correlation (`-1`..`+1`).                                                                          |
| `lowOutcome`  | Expected outcome when this input is in its lowest `10%` (`when low`) or `false` (`when false`).                  |
| `highOutcome` | Expected outcome when this input is in its highest `10%` (`when high`) or `true` (`when true`).                  |
| `swing`       | Absolute outcome shift between `lowOutcome` and `highOutcome` (number or duration).                              |
| `polarity`    | `"positive"` (`rho >= 0`) or `"negative"` (`rho < 0`, such as higher velocity shortening duration).              |
| `items`       | `1` for single inputs, or `M` when `M` independent loop items were grouped together.                             |

### Multi-note `| drivers` example

**Note: `Roadmap/Auth.md`** (`tags: [work]`, `days: ~2d, 3d, 5d~`) and **Note: `Roadmap/Billing.md`** (`tags: [work]`, `days: ~5d, 10d, 24d~`):

````markdown
```rhizome
{%- query items -%}
  #work
{%- endquery -%}
{%- assign totalDays = query.items | sum: .days -%}
{{ (totalDays <= 18d) | drivers: top: 5 }}
```
````

---

## Sketch hydration filters (`| dist` and `| cmp`)

One-time templates freeze uncertain distributions and comparisons into compact, self-contained expressions that require zero vault lookups when rendered later:

- **`"<44-char-base64>" | dist: "<domain>"[, unit: "<unit>"]`:** Reconstructs an uncertain distribution from its `32`-byte (`44`-character Base64) quantile and wall-spike sketch (`domain`: `"number"`, `"percent"`, `"duration"`, `"date"`, `"datetime"`, or `"interval"`; optional `unit:` in `{"y", "q", "mo", "w", "d", "h", "min", "s", "ms"}` for `"duration"`). Malformed sketches emit a non-blocking warning in `rhizome-sample` and evaluate to `null` (`""`).
- **`<pct>% | cmp[: early: <e>%, late: <l>%, both: <b>%]`:** Reconstructs a 4-bucket uncertain boolean result from frozen percentages summing to `<= 100%`.

```markdown
Frozen duration: `◊ "AAAAAAAAMkAAAAAAAAA+QGoBwAPAA0AHzAZcB6QHAAA=" | dist: "duration", unit: "d"`
Frozen deadline check: `◊ 82% | cmp`
```

---

## Uncertain `[!uncertain]` callout blocks

<!-- ◊doc-screenshot: uncertain-callout-branches -->

Block-level `{% if %}` tags with uncertain conditions (`0% < odds < 100%`) emit native Obsidian `[!uncertain]` callouts styled with `lucide-scale`:

- Branches matching in **`>= 50%`** of scenarios render expanded (`> [!uncertain|true]+ 82% — ...`) in green.
- Branches matching in **`< 50%`** of scenarios render collapsed (`> [!uncertain|false]- 18% — ...`) in amber so tail contingencies stay accessible without crowding the note.

````markdown
```rhizome
{%- assign finish = 2027-03-01 + ~6d, 10d, 22d~ -%}
{% if finish <= 2027-03-18 %}
Ready for the March review window.
{% else %}
Schedule a fallback review slot in late March.
{% endif %}
```
````

**Related:** [Uncertain values and forecasting](uncertain-values-and-forecasting.md), [Reading forecast charts and sensitivity drivers](../explanation/reading-forecast-charts-and-drivers.md), [Template filters](template-filters.md).
