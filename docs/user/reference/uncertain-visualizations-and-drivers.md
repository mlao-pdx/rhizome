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

**Purpose:** Render a responsive block-level forecast chart with shaded `50%` and `90%` bands, `Low` / `50/50` / `High` guides, wall-clamp spikes, automatic split-cluster detection, optional target deadline/budget overlay, and an interactive pointer/touch odds crosshair.

**Syntax:**

```text
{{ <uncertainExpr> | plot }}
{{ <uncertainExpr> | plot: target: <threshold>, title: "<heading>", explain: true }}
{{ <stepSequence> | plot: x: <labelExpr>, y: <valueExpr>, target: <threshold>, title: "<heading>", explain: true }}
```

### Options and behavior

- **`target:`** _(optional):_ Crisp number, duration (`14d`), or date (`2027-03-20`) matching the distribution's domain. On single-value charts, draws a vertical target line and shades outcomes meeting `<= target` in green vs. amber; on multi-step fan charts, draws a horizontal threshold line and reports when the `50/50` path crosses it.
- **`title:`** _(optional):_ Label displayed at the top-left of the chart card.
- **`x:` and `y:`** _(optional, sequence fan charts only):_ When piping a multi-step sequence (such as `| cumulative:` or `1..12 | pick: ...`) into `| plot`, `x:` labels each horizontal step (`1..K` by default, up to `256` steps) and `y:` selects the step metric (auto-selected when each record has a single uncertain field). Renders a **fan chart** with an outer `90%` band, an inner `50%` band, a solid `50/50` center line, and a step-snapping hover readout (`At <step>: 90% range <low> .. <high> · 50/50: <mid>`).
- **`explain: true`** _(optional):_ Appends a collapsed `> [!info]- How to read this chart` callout summarizing the `90%` range, `50/50` midpoint, any split clusters, and target crossing odds in plain English.
- **Split-cluster badge:** When an upstream yes/no event (`~50%~` or `| choose:`) splits an outcome into `2` or more separated clusters, the chart header displays a fork badge (`2 clusters, near $600 (50%) or $1,000 (50%)`) and mutes the `50/50` guide line whenever it lands in an empty gap between clusters.
- **Interactive odds readout:** Drag or hover across the chart to read `At <x>: <pct>% chance of <x> or less · <pct>% chance of more` (or step-by-step `90%` bounds on a fan chart).
- **Heavy-tail zoom guard:** Quotient or wide-tailed distributions zoom the plotted viewport to the middle `98%` (`Zoomed to middle 98%`) while keeping full-sample `Low`, `50/50`, and `High` summaries exact.
- **One-time templates:** Emits a 3-line fenced ` ```rhizome ` block backed by `| dist`, `| cmp`, or `| fan` so the created note renders the interactive chart without re-querying the vault.

<!-- ◊doc-screenshot: uncertain-plot-fan-funnel -->

### Self-contained single-value and fan-chart `| plot` examples

````markdown
```rhizome
{%- assign ~4d, 7d, 14d~ as backend, ~2d, 3d, 8d~ as qa -%}
{%- assign (2027-03-01 + backend + qa) as shipDate -%}
{{ shipDate | plot: target: 2027-03-18, title: "Spring release forecast", explain: true }}
```
````

````markdown
```rhizome
{%- assign (~800, 1200, 2000~ | number: 0, currency: "USD") as monthlySave -%}
{{ 1..12
   | pick: (["M", @item] | join: "") as month, (monthlySave | spawn) as saved
   | cumulative: sum: saved as balance
   | plot: x: month, y: balance, target: 12000, title: "12-month savings funnel", explain: true }}
```
````

---

## Sensitivity analysis (`| drivers`)

<!-- ◊doc-screenshot: uncertain-drivers-tornado-flip -->

**Purpose:** Rank which upstream uncertain properties, local variables, or `| estimate` forecasts actually drive the spread of a calculated total or the odds of a deadline/budget check, with clickable Obsidian links back to each source note.

**Syntax:**

```text
{{ <uncertainExpr> | drivers }}
{{ <uncertainExpr> | drivers: top: 5, title: "<heading>" }}
{{ <uncertainExpr> | drivers: versus: 0 }}
{{ <uncertainExpr> | drivers: versus: 2027-03-20, goal: "min" }}
{{ <uncertainExpr> | drivers | where: (share >= 10%) | table }}
```

### Options and behavior

- **`top:`** _(optional, default `10`, range `1..64`):_ Maximum number of ranked factors returned.
- **`title:`** _(optional):_ Custom heading replacing the default `What sways <subject> most` label.
- **`versus:`** _(optional):_ Alternative number, duration (`14d`), or date (`2027-03-20`)—either fixed or uncertain—for a head-to-head decision comparison on a numeric, duration, or date outcome. Ranks factors by how much knowing each one ahead of time is worth (`evppi`, bounded by the card's overall `Max value of knowing ahead` or `Max time saved by knowing ahead`) and includes uncertain inputs from both options when `versus:` is uncertain.
- **`goal:`** _(optional, `"max"` or `"min"`, default `"max"`, requires `versus:`):_ Sets whether higher values (`"max"`, such as net revenue) or lower/earlier values (`"min"`, such as cost, duration, or finish date) are preferred when comparing against `versus:`.
- **`explain: true`** _(optional):_ Appends a collapsed `> [!info]- How to read these drivers` callout below the card or one-time table walking through the top factors, opposite-direction bars, grouped `N independent items` items, and any `versus:` choice comparison in plain English (while keeping `| drivers` pure records when piped into downstream filters).
- **Number formatting and provenance labels:**
  - Attaching `| number` or `| round` to a numeric forecast (for example, `(revenue - cost) | number: 0, currency: "USD"`) formats the card's `50/50` baseline, low/high swing readouts, and `evppi` badges with those exact locale and currency rules.
  - When a variable or export combines more than one inline `~...~` literal, each inline range is labeled `<name> (<~...~>)` (such as `annualRevenue (~800, 1500, 4000~)`) while deeper named variables keep their own names.
- **Direct output vs. pipeline records:**
  - Outputting `{{ expr | drivers }}` directly in a live block renders a **centered Tornado card** on a shared 3-column grid (pinning the solid `50/50` spine at the horizontal center while preserving a true linear scale across softer low-input vs. brighter high-input segments, paired with Lucide up/down arrows or check/cross icons ordered left-to-right to match each bar's ends) or a **Decision-Flip card** with a centered dashed `50/50` tipping line (for comparisons such as `(finish <= 2027-03-20) | drivers`).
  - One-time templates emit a Markdown pipe table preserving clickable `[[Note Path|property]]` links in the `Factor` column (adding a `Value of Knowing` column when `versus:` is supplied).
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

## Sketch hydration filters (`| dist`, `| cmp`, and `| fan`)

One-time templates freeze uncertain distributions, comparisons, and multi-step fan trajectories into compact, self-contained expressions that require zero vault lookups when rendered later:

- **`"<44-char-base64>" | dist: "<domain>"[, unit: "<unit>"]`:** Reconstructs an uncertain distribution from its `32`-byte (`44`-character Base64) quantile and wall-spike sketch (`domain`: `"number"`, `"percent"`, `"duration"`, `"date"`, `"datetime"`, or `"interval"`; optional `unit:` in `{"y", "q", "mo", "w", "d", "h", "min", "s", "ms"}` for `"duration"`). Malformed sketches emit a non-blocking warning in `rhizome-sample` and evaluate to `null` (`""`).
- **`<pct>% | cmp[: early: <e>%, late: <l>%, both: <b>%]`:** Reconstructs a 4-bucket uncertain boolean result from frozen percentages summing to `<= 100%`.
- **`"<base64>" | fan: "<domain>"[, unit: "<unit>"]`:** Reconstructs a frozen multi-step `90%` / `50%` trajectory sketch (`domain`: `"number"`, `"percent"`, `"duration"`, `"date"`, or `"datetime"`; optional `unit:` in `{"y", "q", "mo", "w", "d", "h", "min", "s", "ms"}` for `"duration"`) for `| plot`, preserving optional `| number:` formatting. Malformed sketches fail closed to `null` (`""`) with a non-blocking warning.

```markdown
Frozen duration: `◊ "AAAAAAAAMkAAAAAAAAA+QGoBwAPAA0AHzAZcB6QHAAA=" | dist: "duration", unit: "d"`
Frozen deadline check: `◊ 82% | cmp`
```

---

## Uncertain `[!uncertain]` callout blocks

<!-- ◊doc-screenshot: uncertain-callout-branches -->

Block-level `{% if %}` tags with uncertain conditions (`0% < odds < 100%`) emit native Obsidian `[!uncertain]` callouts using matching Lucide check and cross icons:

- Branches matching in **`>= 50%`** of cases render expanded (`> [!uncertain|true]+ 82% — ...`) in green with a check icon.
- Branches matching in **`< 50%`** of cases render collapsed (`> [!uncertain|false]- 18% — ...`) in amber with a cross icon so minority contingencies stay accessible without crowding the note.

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

**Related:** [Uncertain values and forecasting](uncertain-values-and-forecasting.md), [`| plot`](filters-render-and-charts.md#plot), [`| drivers`](filters-render-and-charts.md#drivers), [Reading forecast charts and sensitivity drivers](../explanation/reading-forecast-charts-and-drivers.md), [A–Z lookup index](lookup-index.md).
