# Estimating with calibrated ranges

Single-number estimates force an impossible choice. Write `effort: 5d` as an optimistic target and plans miss their deadlines; pad every task to `effort: 12d` for safety and buffers pile up until nobody trusts the schedule. Writing a calibrated `~low, high~` range separates **what you expect** from **how much room the estimate needs**.

---

## Why `90%` (`P5`–`P95`) ranges beat min-max guesses

When people ask for a "minimum and maximum," human intuition gravitates toward best-case miracles (`0%`) or worst-case catastrophes (`100%`)—and still sets ranges that are too narrow in practice.

Rhizome follows calibrated range estimation:

- **`~low, high~` means a symmetric `90%` curve (`P5` to `P95`):** Cases cluster smoothly around the midpoint `(low + high) / 2`, while about `1` time in `20` the real outcome finishes faster than `low` and about `1` time in `20` it runs longer than `high`. Because `low` and `high` are `90%` bounds rather than rigid walls, realistic tail outcomes remain represented.
- **Add `~low, likely, high~` when skew matters:** Software, writing, and research tasks rarely overrun and underrun symmetrically. Writing `~3d, 5d, 14d~` shifts the peak to `5d` on the same continuous curve family (`~4d, 7d, 10d~` matches `~4d, 10d~`), saying fast wins rarely beat `3d` while hidden complexity can stretch the upper tail to `14d`.
- **Add `min|` or `|max` walls only for real limits:** A task cannot take negative time and a test score cannot exceed `100%`. Writing `~0|1d, 5d~`, `~0|1d, 3d, 9d~`, or `~60%, 85%|100%~` clamps impossible tail values at the wall while keeping the `P5` and `P95` meaning of `low` and `high`.
- **Train your `90%` intuition directly in Obsidian:** Untrained gut ranges tend to capture only `30%`–`50%` of outcomes. Run [**Calibrate 90% range estimation**](../reference/commands-and-settings.md#calibrate-90-range-estimation) from the Command Palette to practice `10`-question rounds against `200` built-in point-value factoids or your own Markdown question tables in `<Rhizome folder>/calibration/` (ranked from widest misses to hits without penalizing honest wide bounds on unfamiliar topics), and use [**Insert uncertain range**](../reference/commands-and-settings.md#insert-uncertain-range) to enter **Low** and **High** (`1`-in-`20` surprise bounds) before deciding whether an optional peak or hard limit is needed.

---

## How independent notes diversify (`sqrt(N)`) while shared factors stay coupled

Adding ten `~3d, 5d, 12d~` tasks together does **not** mean all ten tasks hit their `12d` worst case simultaneously. When tasks are independent, fast finishes on some notes partially offset slow finishes on others, so total uncertainty grows proportional to `sqrt(N)` rather than `N`:

**Note: `Tasks/A.md`** (`tags: [sprint]`, `days: ~3d, 5d, 12d~`), **Note: `Tasks/B.md`** (`tags: [sprint]`, `days: ~3d, 5d, 12d~`), and **Note: `Tasks/C.md`** (`tags: [sprint]`, `days: ~3d, 5d, 12d~`):

````markdown
```rhizome
{%- query sprint -%}
  #sprint
{%- endquery -%}
{%- assign (query.sprint | sum: .days) as total -%}
Sum of medians vs. combined range: {{ total }}
```
````

Notice the distinction between **independent notes** and **shared assumptions**:

- Each note property (`Tasks/A.md` vs. `Tasks/B.md`) draws its own independent scenario sequence.
- Reading the **same** variable or property multiple times in one template—such as multiplying three tasks by a shared `teamAvailability = ~0.7, 0.9, 1.0~` factor—reuses the **same** scenarios everywhere it appears. If availability drops in scenario `#412`, all three tasks slow down together in scenario `#412`, widening the combined range realistically instead of canceling out.
- **Avoid the clone trap when repeating one assumption across `N` independent steps ([`| spawn`](../reference/filters-group-and-summarize.md#spawn) vs. [`| draw`](../reference/filters-group-and-summarize.md#draw)):** If `weeklyPace = ~8, 12, 20~` models a typical week, writing `12 * weeklyPace` assumes all `12` weeks are slow or fast together. Piping `weeklyPace | spawn: 12 | sum` (or `1..12` piped into [`| cumulative`](../reference/filters-reshape-and-content.md#cumulative) `: sum: (weeklyPace | spawn) as delivered`) creates `12` independent draws whose ups and downs partially offset—and groups them into a single `weeklyPace (12 independent items)` row in [`| drivers`](../reference/filters-render-and-charts.md#drivers). When you instead want flat discrete uniform outcomes (such as rolling dice `1..6 | spawn`) rather than a smooth `90%` curve, pipe an integer range into `| spawn`; when you want a concrete random pick (`["A", "B", "C"] | draw` or `1..20 | draw`), use `| draw`.

---

## Bootstrapping from vault history with `| estimate` and `| default:`

Once you have completed `3` or more similar notes (chapters written, bugs resolved, client deliverables shipped), [`| estimate`](../reference/filters-group-and-summarize.md#estimate) paired with [`| default`](../reference/filters-dates-numbers-and-math.md#default) builds an empirical baseline from your own vault history:

````markdown
```rhizome
{%- query shipped -%}
  #deliverable and .actualDays is not null
{%- endquery -%}
{%- assign (query.shipped | estimate: .actualDays | default: ~3d, 6d, 14d~) as nextDeliverable -%}
Forecast for next deliverable: {{ nextDeliverable }}
```
````

- **Before `3` notes exist (`cold start`):** `| estimate` returns `null` rather than guessing from `1` or `2` data points, so `| default: ~3d, 6d, 14d~` supplies your explicit range on Day 1.
- **With `3` to `10` notes:** `| estimate` widens the tails automatically to account for small-sample uncertainty so `3` lucky tasks never produce an overconfident forecast.
- **As history grows:** Tails narrow toward your observed empirical distribution without requiring you to edit the template.

---

## Turning forecasts into clear decisions

Rather than hiding uncertainty behind a single rounded average, decide how much confidence a specific commitment requires:

- For an internal milestone check-in, a bare comparison (`finish <= 2027-03-15`, matching at `>= 50%` odds) shows whether the date is more likely than not.
- For an external client or publication deadline, require an explicit confidence level (`(finish <= 2027-03-15) >= 85%`) or inspect `{{ finish | plot: target: 2027-03-15 }}` and `{{ (finish <= 2027-03-15) | drivers }}` to see what needs to change to reach `85%`.

**See also:** [Uncertain values and forecasting](../reference/uncertain-values-and-forecasting.md), [Reading forecast charts and sensitivity drivers](reading-forecast-charts-and-drivers.md).
