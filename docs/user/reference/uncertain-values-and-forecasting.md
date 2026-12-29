# Uncertain values and forecasting

When a deadline, duration, word count, or probability is an estimate rather than an exact measurement, write an **uncertain range** wrapped in `~...~`. Rhizome propagates ranges across arithmetic, rollups, historical estimates, and comparisons across `2,520` paired scenarios without requiring spreadsheets or scripts.

!!! note "Back-of-the-napkin scope"

    Uncertain ranges in Rhizome are designed for rough, back-of-the-napkin planning and personal decision sketching—not audited risk analysis, engineering tolerances, or financial, legal, tax, or medical advice. Treat every forecast as a structured thought experiment rather than a substitute for qualified professional judgment.

---

## Writing `~...~` uncertain ranges

Use `~...~` inside YAML frontmatter, inline properties (`%%.effort:: ~3d, 5d, 10d~%%` or `- effort:: ~3d, 5d, 10d~`), queries, inline `◊` expressions, and templates:

| Form                                    | Meaning                                                                                                                                                                | Example                                            |
| :-------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------- |
| `~low, high~`                           | Symmetric `90%` range (`P5 = low`, `P95 = high`) centered smoothly around `(low + high) / 2`, with `5%` tail room outside each end unless clamped.                     | `~8, 20~`, `~3d, 10d~`, `~2027-03-01, 2027-03-20~` |
| `~low, likely, high~`                   | Three-point `90%` estimate (`P5 = low`, peak `= likely`, `P95 = high`) capturing right-skewed or left-skewed schedules (`~low, midpoint, high~` equals `~low, high~`). | `~4d, 6d, 15d~`, `~1500, 2200, 4000~`              |
| `~min\|low, high~` / `~low, high\|max~` | Hard lower wall (`min\|`), upper wall (`\|max`), or both (`~0\|2d, 5d, 12d\|20d~`) so tails never cross physical limits such as `0`.                                   | `~0\|1d, 5d~`, `~10%, 25%\|100%~`                  |
| `~p%~`                                  | Uncertain yes/no event occurring in `p%` of scenarios (`0%` to `100%`).                                                                                                | `~75%~`, `~15%~`                                   |
| `~a, b~..~c, d~`                        | Uncertain span whose start and end are themselves uncertain (start `<=` end in every scenario).                                                                        | `~10, 20~..~15, 35~`                               |

!!! tip "Choosing two-point vs. three-point ranges"

    Start with `~low, high~` when your `90%` range (`P5` to `P95`) is roughly balanced around its midpoint. Add a middle `likely` value (`~4d, 6d, 15d~`) when routine work clusters off-center near `6d` while unexpected blockers stretch the upper tail. Add `0|` (`~0|1d, 5d~`) when a wide range near zero cannot drop below zero. Run **Insert uncertain range** from the Command Palette to build or edit any `~...~` value with live visual feedback, or run **Calibrate 90% range estimation** to practice setting `90%` bounds.

### Self-contained property and inline example

**Note: `Projects/Migration.md`**

```markdown
---
tags: [project]
kickoff: 2027-02-01
buffer: ~2d, 4d, 9d~
---

Backend cutover %%.effort:: ~5d, 8d, 16d~%% with `◊ this.properties.effort + this.properties.buffer` total work.
```

**Rendered output (live inline expression):**

```text
Backend cutover with 8d .. 23d [sparkline] total work.
```

---

## Inspecting quantiles and comparison buckets

Every continuous uncertain value exposes summary properties, and every uncertain comparison exposes four scenario-share buckets (`0` to `1`, formattable with `| number: 0, style: "percent"`):

| Property / field                                              | Applies to                             | Returns                                                                                                                                                                                |
| :------------------------------------------------------------ | :------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.p5`, `.p10`, `.p25`, `.p50`, `.p75`, `.p80`, `.p90`, `.p95` | Numbers, percentages, durations, dates | Order quantiles (`p50` is the `50/50` middle mark; `p80` is the `4`-in-`5` safe commitment mark; `p5`..`p95` is `90%`).                                                                |
| `.mean`, `.low`, `.high`, `.spread`, `.min`, `.max`           | Numbers, percentages, durations, dates | Scenario average (`.mean`), `.p5` alias (`.low`), `.p95` alias (`.high`), `90%` width `p95 - p5` (`.spread`), and extremes.                                                            |
| `.start`, `.end`, `.duration`, `.width`, `.spread`            | Uncertain numeric or date spans        | Uncertain endpoints, per-case interval length (`.duration` / `.width`), and `90%` span width (`end.p95 - start.p5` on numeric spans; `p95 - p5` start-date uncertainty on date spans). |
| `.match` (alias `.true`), `.false`                            | Uncertain comparison or `~p%~` event   | Share of cases (`0`..`1`) where the condition holds vs. fails.                                                                                                                         |
| `.early`, `.late`, `.both`                                    | Uncertain comparison                   | Non-matching shares falling below/before (`.early`), above/after (`.late`), or spanning both sides (`.both`).                                                                          |

---

## Querying and comparing uncertain values

Uncertain properties work directly in query and filter conditions—either using the default `>= 50%` majority-odds rule or requiring an explicit confidence level.

### Default `>= 50%` rule and explicit confidence thresholds

- **Bare comparison (`>= 50%` odds):** Inside `{% query %}` or `| where:`, `.effort <= 10d` matches notes whose range satisfies `<= 10d` in at least half (`>= 50%`) of scenarios, and `not (.effort <= 10d)` matches the exact complement (`< 50%`).
- **Explicit threshold:** Wrap the comparison in parentheses and compare against a percentage—for example, `(.finish <= 2027-03-15) >= 85%` to keep only notes that hit the deadline with at least `85%` confidence, or `(.risk >= 50) >= 20%` to flag tail risks.
- **Borderline notice in `rhizome-sample`:** When a bare query comparison lands between `40%` and `60%` odds on sampled notes, `rhizome-sample` surfaces a `Things to Check` hint reminding you that adding an explicit threshold such as `>= 80%` makes your risk tolerance explicit.

````markdown
```rhizome-sample
{%- query high_confidence -%}
  #project and (.finish <= 2027-04-01) >= 80%
{%- endquery -%}
{{ query.high_confidence
   | pick: (@item | wikilink) as Project, .finish as Finish, (.finish <= 2027-04-01) as OnTime
   | table }}
```
````

---

## Arithmetic, correlation, and rollups

Arithmetic operators and collection reducers propagate all `2,520` scenarios automatically while preserving correlation across shared variables and independence across separate notes:

- **Same source stays correlated; separate notes stay independent:** Within one render pass, reading the same property or local variable twice reuses the same `2,520` scenarios (`x - x == 0`, `x + x == 2 * x`), while distinct notes in a vault query combine as independent estimates (`sqrt(N)` diversification across `| sum` and `| avg`).
- **Monotone math, quantization, and display formatting:** `+`, `-`, `*`, `/` (total even when a denominator range crosses `0`), `| abs`, `| round`, `| floor`, `| ceil`, `| clamp`, `| min`, and `| max` (`[0, expr] | max`) transform all `2,520` scenarios in value space (`10%` equals `0.1`, so scaling `1000` by a percentage uses `1000 * (1 + ~10%, 50%~)`). Use `| round`, `| floor`, or `| ceil` when scenarios represent discrete quantities, and use `| number` (for example, `rate | number: 1` or `cost | number: 2, currency: "USD"`) to format the displayed numbers on the range badge or `| plot` chart while keeping its sparkline.
- **Collection reducers:** `| sum`, `| avg`, `| min`, `| max`, `| group` (`sum:`, `avg:`, `min:`, `max:`), `| cumulative`, and `| pivot` accept uncertain properties alongside crisp numbers or durations, sorting uncertain values by median (`.p50`), then `.p95`, then `.p5`.

---

## Historical forecasting (`| estimate`) and `| default:` cold-start

**Purpose:** Fit a calibrated single-item forecast distribution from completed vault notes, widening tails automatically when you have only a handful of past items (`3` or more) and returning `null` when fewer than `3` valid items exist so `| default:` supplies an explicit range on Day 1.

**Syntax:**

```text
{{ query.completed | estimate: .actualDays | default: ~2d, 4d, 8d~ }}
{{ [350, 420, 510, 480] | estimate }}
```

- **Input:** Array of notes (with a field expression such as `.actualDays` or `(.completed - .started)`) or a direct array of numbers or durations. Missing and mistyped items are skipped.
- **Cold-start (`< 3` valid items):** Returns `null` and notes the cold-start fallback in `rhizome-sample` `Things to Check`. Chain `| default: ~low, likely, high~` immediately after `| estimate` so templates work before history accumulates and transition to your real track record once `3` completed items exist.
- **Multi-item forecasts:** `| estimate` models **one** future item. To forecast `5` upcoming items from the same reference class inside a `{% for %}` loop, call `| estimate` per iteration so each item draws independently rather than multiplying one draw by `5`.

### Multi-note historical forecast example

**Note: `Done/Task 1.md`** (`tags: [done]`, `days: 3d`), **Note: `Done/Task 2.md`** (`tags: [done]`, `days: 5d`), **Note: `Done/Task 3.md`** (`tags: [done]`, `days: 9d`):

````markdown
```rhizome
{%- query history -%}
  #done
{%- endquery -%}
{%- assign (query.history | estimate: .days | default: ~2d, 5d, 10d~) as nextItem -%}
Next item 50/50: {{ nextItem.p50 }} (90% range: {{ nextItem.low }} to {{ nextItem.high }}, spread: {{ nextItem.spread }})
```
````

**Rendered output:**

```text
Next item 50/50: 5d (90% range: 2d to 13d, spread: 11d)
```

---

## Conditional scenario selection (`| choose:` and uncertain `{% if %}`)

When a value or prose block depends on an uncertain condition, Rhizome supports both inline value selection (`| choose:`) and multi-branch template blocks (`{% if %}`).

### Value-level ternary (`| choose:`)

Pipe a condition into `| choose: <whenTrue>, <whenFalse>` to pick `<whenTrue>` in matching scenarios and `<whenFalse>` in non-matching scenarios:

````markdown
```rhizome
{%- assign ~30%~ as needsRewrite -%}
{%- assign (needsRewrite | choose: ~6d, 10d~, ~2d, 4d~) as chapterDays -%}
Expected effort: {{ chapterDays }}
```
````

### Template branching (`{% if %}` / `{% elsif %}` / `{% else %}`)

When `{% if %}` evaluates an uncertain condition whose odds lie strictly between `0%` and `100%`:

- **`0%` and `100%` fast path:** Dead (`0%`) branches are skipped without running; `100%` branches render normally with no wrapper callout.
- **Block context:** Active branches render as native Obsidian `[!uncertain]` callouts showing their exact scenario share—expanded (`+`, green) when `>= 50%` and folded (`-`, amber) when `< 50%`.
- **Mid-line and table cells:** Active branches render inline with percentage badges (or serialize to `` `◊ <pct>% | cmp | choose: ...` `` in one-time templates).
- **Variable merging:** Variables assigned with `{% assign %}` inside active branches merge scenario-by-scenario at `{% endif %}`.
- **One-time safety:** Vault-mutating tags (`{% target %}`, `{% frontmatter %}`, `{% prompt %}`, `{% suggest %}`) cannot run inside a split (`0% < odds < 100%`) branch; collapse the condition with an explicit threshold such as `>= 80%` first.

**Related:** [Uncertain visualizations and sensitivity drivers](uncertain-visualizations-and-drivers.md), [Estimating with calibrated ranges](../explanation/estimating-with-ranges.md), [Glossary](glossary.md#uncertain-range).
