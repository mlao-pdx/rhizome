# Reading forecast charts and sensitivity drivers

Once a note or dashboard combines several uncertain properties, three visual tools help you move from "the schedule is wide" to "here is why, and here is whether it changes our decision": inline sparklines, [`| plot`](../reference/filters-render-and-charts.md#plot) charts, and [`| drivers`](../reference/filters-render-and-charts.md#drivers) sensitivity cards.

---

## Reading inline sparklines and `| plot` curves

Both inline sparklines (`{{ finish }}`) and block charts (`{{ finish | plot }}`) summarize the same `2,520` cases at two levels of detail:

- **Curve height shows where cases cluster:** Taller regions mark where cases group most tightly; flatter tails mark rarer fast or slow runs.
- **Shaded bands mark the middle `50%` and `90%`:** On `| plot`, the inner band spans the middle half of cases (`p25` to `p75`) and the outer band spans `9` out of `10` cases (`Low` to `High`), with a vertical guide at the `50/50` middle mark (`p50`). When quoting a buffered schedule or budget commitment, read `.p80` (`4`-in-`5` odds of finishing at or under that mark), or sort uncertain items by `.spread` (`p95 - p5` width).
- **Twin peaks (split clusters):** When an upstream yes/no event (`~50%~` or `| choose:`) applies a big jump—such as a `40%` discount half the time—outcomes split into two separated clusters with an empty gap in the middle. Relying on a single `50/50` middle number there can point straight into that empty gap where almost no cases land. `| plot` highlights split clusters in its header (`2 clusters, near ...`) and mutes the hollow `50/50` line, while `rhizome-sample` surfaces a `Things to Check` reminder to inspect `| drivers` or check a direct target (`>= target`).
- **Lollipop stems mark hard walls:** When you clamp a range (`~0|2d, 8d~` or `[0d, slack] | max`) and at least `1%` of cases pile up on that boundary, Rhizome draws a vertical stem with a dot instead of smearing those piled-up cases across the smooth curve.
- **Target overlays (`target:`), multi-step fan funnels (`x:`, `y:`), and `explain: true`:** Adding `| plot: target: 2027-03-20` splits a single-value chart into green (`on or before`) and amber (`after`) zones. Piping a multi-step sequence—such as `1..12 | cumulative: sum: (pace | spawn) as total | plot: y: total, target: 150`—renders a **fan chart** showing how the `50%` and `90%` bands widen step by step and when the `50/50` path crosses your target. Adding `explain: true` to either `| plot` or `| drivers` appends a collapsed `> [!info]-` plain-English walkthrough directly beneath the chart or card.

---

## Four diagnostic patterns in `| drivers`

Piping an uncertain total (`{{ totalDays | drivers }}`) or an uncertain deadline check (`{{ (finish <= 2027-03-20) | drivers }}`) into `| drivers` ranks upstream inputs by how strongly each factor sways the outcome (`share`). On continuous Tornado cards, the solid `50/50` spine sits at the horizontal center of a shared linear scale across all rows, shading the shift when an input runs low (softer accent) vs. high (brighter accent). Readouts beside each bar order their two endpoints left-to-right to match the bar's physical ends; hover any readout to see the full `When low` / `When high` or `When false` / `When true` summary.

Look for four recurring shapes:

### 1. One dominant bar (`> 50%` share)

One note or assumption accounts for more than half of the total uncertainty while every other row is narrow. Spending twenty minutes breaking down or prototyping that single bottleneck note will tighten your forecast far more than refining ten tiny tasks. Select the `[[Note|property]]` link on that row to jump straight to the source note.

### 2. A flat comb of many equal small bars

Ten or twenty tasks each hold `5%`–`10%` share with modest individual swings. Independent task uncertainties are already averaging out across the list. Narrowing any one task barely moves the total; the main remaining risk is a **shared** assumption (such as team focus or scope creep) that was not modeled yet.

### 3. An opposite-direction bar (`polarity == "negative"`)

Most task durations push completion dates _later_ when high (`polarity == "positive"`, showing softer `↓` on the left and brighter `↑` on the right). An input such as `dailyWords` (`totalWords / dailyWords`) or a subtracted cost (`revenue - buildCost`) pulls the outcome _earlier_ or _lower_ when high (`polarity == "negative"`), flipping both shading and readout so its brighter `↑` end sits on the left and its softer `↓` end sits on the right.

### 4. A Decision-Flip bar crossing the `50%` line

When you pipe a boolean comparison into `| drivers`—such as `{{ (finish <= 2027-03-20) | drivers }}`—the horizontal axis runs from `0%` to `100%` odds with a vertical dashed line at `50%`:

````markdown
```rhizome
{%- assign ~4d, 8d, 18d~ as migration, ~1d, 2d, 4d~ as polish -%}
{%- assign (2027-03-01 + migration + polish) as finish -%}
{{ (finish <= 2027-03-14) | drivers }}
```
````

- If a driver's bar stays entirely on the right of `50%` (say `↑ 61% · ↓ 82%`), even a slow run on `polish` will not flip the overall `>= 50%` expectation on its own.
- If `migration` spans across the `50%` line (say `↑ 18% · ↓ 94%`), `migration` is **decision-pivotal**: resolving whether `migration` is closer to `4d` or `18d` flips whether the project is expected to make the March 14 date.

---

## Variance share vs. decision value (`versus:` and `goal:`)

Spread and decision value are not always the same thing. A market-size upside might drive `70%` of your revenue variance (`+$100,000` to `+$400,000`), yet if every scenario in that upside stays profitable, narrowing it does not change a go/no-go decision at all. Meanwhile, a `10%` technical risk that could push net payoff below `$0` carries real decision value even though its overall correlation share is smaller.

Pass `versus:` (and `goal: "min"` when lower or earlier outcomes win) to compare the forecast against your next-best alternative—such as `0` for walk-away break-even on a net payoff, a fixed hurdle or opportunity cost (`10000`), another uncertain option (`otherPlanPayoff`), or a deadline/budget (`2027-03-20` with `goal: "min"`):

````markdown
```rhizome
{%- assign ~10%~ as blockerRisk -%}
{%- assign ~10000, 80000, 300000~ as upside -%}
{%- assign ((blockerRisk | choose: -50000, (100000 + upside)) | number: 0, currency: "USD") as payoff -%}
{{ payoff | drivers: versus: 0 }}
```
````

- **Dashed threshold line:** Marks where `versus:` sits along the outcome axis whenever that tipping point falls within the chart's visible range (alongside the centered `50/50` spine).
- **`Max value of knowing ahead` (or `Max time saved by knowing ahead`):** The upper limit on how much knowing _every_ uncertain input ahead of time could improve your choice on average. Individual row badges do not need to sum to that ceiling when flipping the choice requires knowing more than one input at once.
- **Row badge (`evppi`):** How much knowing that single factor ahead of time is worth while other inputs stay uncertain (in currency/numbers for numeric forecasts, or expected time saved for duration and date forecasts with `goal: "min"`). Factors that never change which option wins on their own show `$0` (`0d`) and drop to the bottom so you do not spend research time on uncertainties that cannot change your choice.

---

## Live views vs. frozen one-time notes

In live `rhizome` blocks and `rhizome-sample` previews, sparklines, `| plot` charts, and `| drivers` cards recompute automatically as vault notes change. When you run [**Create new note from template**](../reference/commands-and-settings.md#create-new-note-from-template) or [**Insert from template**](../reference/commands-and-settings.md#insert-from-template), Rhizome freezes distributions into compact Base64 sketches ([`| dist`](../reference/filters-render-and-charts.md#dist), [`| cmp`](../reference/filters-render-and-charts.md#cmp), and [`| fan`](../reference/filters-render-and-charts.md#fan)) and renders `| drivers` as a static Markdown table with clickable `[[Note|property]]` links—keeping the generated note fast, offline, and self-contained even if source notes are later archived.

**See also:** [Uncertain visualizations and sensitivity drivers](../reference/uncertain-visualizations-and-drivers.md), [Estimating with calibrated ranges](estimating-with-ranges.md), [Reading sample walkthroughs](reading-sample-walkthroughs.md).
