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
{%- assign (2027-03-01 + ~8d, 14d, 26d~) as launch -%}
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
{%- assign ~4d, 7d, 14d~ as backend, ~2d, 3d, 8d~ as qa -%}
{%- assign (2027-03-01 + backend + qa) as shipDate -%}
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
{{ <uncertainExpr> | drivers: versus: 0 }}
{{ <uncertainExpr> | drivers: versus: 2027-03-20, goal: "min" }}
{{ <uncertainExpr> | drivers | where: (share >= 10%) | table }}
```

### Options and behavior

- **`top:`** _(optional, default `10`, range `1..64`):_ Maximum number of ranked drivers returned.
- **`title:`** _(optional):_ Custom heading replacing the default `Drivers for <subject>` label.
- **`versus:`** _(optional):_ Alternative number, duration (`14d`), or date (`2027-03-20`)—either fixed or uncertain—for a head-to-head decision comparison on a numeric, duration, or date outcome. Ranks drivers by **information value** (`evppi`—the expected gain from resolving that input before choosing between the outcome and `versus:`, bounded by the card's overall `Info ceiling`) and includes uncertain inputs from both options when `versus:` is uncertain.
- **`goal:`** _(optional, `"max"` or `"min"`, default `"max"`, requires `versus:`):_ Sets whether higher values (`"max"`, such as net revenue) or lower/earlier values (`"min"`, such as cost, duration, or finish date) are preferred when comparing against `versus:`.
- **Number formatting and provenance labels:**
  - Attaching `| number` or `| round` to a numeric forecast (for example, `(revenue - cost) | number: 0, currency: "USD"`) formats the card's baseline, low/high swing readouts, and `evppi` badges with those exact locale and currency rules.
  - When a variable or export combines more than one inline `~...~` literal, each inline range is labeled `<name> (<~...~>)` (such as `annualRevenue (~800, 1500, 4000~)`) while deeper named variables keep their own names.
- **Direct output vs. pipeline records:**
  - Outputting `{{ expr | drivers }}` directly in a live block renders a **Tornado swing card** (with a solid vertical baseline marker, softer theme-accent `↓` low / brighter `↑` high bars—or `✕︎` / `✓︎` for yes/no event inputs—readouts ordered left-to-right to match each bar's geometry, full `When low` / `When high` details on hover, and a dashed vertical `versus:` threshold line when inside the visible range) or a **Decision-Flip card** with a dashed vertical `50%` threshold line (for comparisons such as `(finish <= 2027-03-20) | drivers`).
  - One-time templates emit a Markdown pipe table preserving clickable `[[Note Path|property]]` links in the `Driver` column (adding an `Info Value` column when `versus:` is supplied).
  - Piping `| drivers` into `| where:`, `| pick:`, `| table`, or `{% for %}` exposes plain driver records:

| Field         | Value                                                                                                                                       |
| :------------ | :------------------------------------------------------------------------------------------------------------------------------------------ |
| `driver`      | Display name (`property`, `varName`, `varName (~...~)`, or `name (M independent items)` when `M` loop iterations share one site).           |
| `link`        | Obsidian WikiLink (`[[Note Path\|driver]]`) when backed by a note, or `driver` otherwise.                                                   |
| `share`       | Normalized rank-correlation contribution (`0`..`1`, summing to `100%` across ranked inputs; compare with `10%`).                            |
| `rho`         | Spearman rank correlation (`-1`..`+1`).                                                                                                     |
| `lowOutcome`  | Expected outcome when this input is in its lowest `10%` (`↓`) or `false` (`✕︎`).                                                             |
| `highOutcome` | Expected outcome when this input is in its highest `10%` (`↑`) or `true` (`✓︎`).                                                             |
| `swing`       | Absolute outcome shift between `lowOutcome` and `highOutcome` (number or duration).                                                         |
| `evppi`       | Expected decision value against `versus:` (number, or duration of expected time saved on duration/date outcomes); `null` without `versus:`. |
| `polarity`    | `"positive"` (`rho >= 0`) or `"negative"` (`rho < 0`, such as higher velocity shortening duration).                                         |
| `items`       | `1` for single inputs, or `M` when `M` independent loop items were grouped together.                                                        |

### Multi-note and `versus:` `| drivers` examples

**Note: `Roadmap/Auth.md`** (`tags: [work]`, `days: ~2d, 3d, 5d~`) and **Note: `Roadmap/Billing.md`** (`tags: [work]`, `days: ~5d, 10d, 24d~`):

````markdown
```rhizome
{%- query items -%}
  #work
{%- endquery -%}
{%- assign (query.items | sum: .days) as totalDays -%}
{{ (totalDays <= 18d) | drivers: top: 5 }}
```
````

Comparing a net payoff forecast against a break-even `0` threshold (`versus: 0`):

````markdown
```rhizome
{%- assign (~800, 1500, 4000~ * ~15%, 30%~ * 120) as annualRevenue -%}
{%- assign ~40000, 65000, 110000~ as buildCost -%}
{%- assign ((annualRevenue - buildCost) | number: 0, currency: "USD") as netPayoff -%}
{{ netPayoff | drivers: versus: 0 }}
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
{%- assign (2027-03-01 + ~6d, 10d, 22d~) as finish -%}
{% if finish <= 2027-03-18 %}
Ready for the March review window.
{% else %}
Schedule a fallback review slot in late March.
{% endif %}
```
````

**Related:** [Uncertain values and forecasting](uncertain-values-and-forecasting.md), [Reading forecast charts and sensitivity drivers](../explanation/reading-forecast-charts-and-drivers.md), [Template filters](template-filters.md).
