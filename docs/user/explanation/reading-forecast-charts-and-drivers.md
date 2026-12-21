# Reading forecast charts and sensitivity drivers

Once a note or dashboard combines several uncertain properties, three visual tools help you move from "the schedule is wide" to "here is why, and here is whether it changes our decision": inline sparklines, `| plot` charts, and `| drivers` sensitivity cards.

---

## Reading inline sparklines and `| plot` density curves

Both inline sparklines (`{{ finish }}`) and block charts (`{{ finish | plot }}`) summarize the same `2,000` scenarios at two levels of detail:

- **Peak height shows relative likelihood:** Taller regions of the curve mark where scenarios cluster most densely (near your most likely outcomes); flatter tails mark rarer fast or slow runs.
- **Shaded bands mark the middle `50%` and `90%`:** On `| plot`, the inner band spans `P25` to `P75` (half of all scenarios) and the outer band spans `P5` to `P95` (`9` out of `10` scenarios), with a solid vertical line at the `P50` median.
- **Lollipop stems mark hard walls:** When you clamp a range (`~0|2d, 8d~` or `[0d, slack] | max`) and at least `1%` of scenarios pile up on that boundary, Rhizome draws a vertical stem with a dot instead of smearing those piled-up scenarios across the smooth curve.
- **Target overlays (`target:`) and cumulative hover:** Adding `| plot: target: 2027-03-20` splits the area under the curve into green (`<= target`) and amber (`> target`) zones. Scrubbing across any `| plot` chart displays exact cumulative odds `P(<= x)` and `P(>= x)` at the cursor.

---

## Four diagnostic patterns in `| drivers`

Piping an uncertain total (`{{ totalDays | drivers }}`) or an uncertain deadline check (`{{ (finish <= 2027-03-20) | drivers }}`) into `| drivers` ranks upstream inputs by how strongly each input's rank order drives the outcome (`share`), alongside the outcome's shift between `when low` (bottom `10%` of that input, or `when false`) and `when high` (top `10%`, or `when true`).

Look for four recurring shapes:

### 1. One dominant bar (`> 50%` share)

One note or assumption accounts for more than half of the total uncertainty while every other row is narrow. Spending twenty minutes breaking down or prototyping that single bottleneck note will tighten your forecast far more than refining ten tiny tasks. Select the `[[Note|property]]` link on that row to jump straight to the source note.

### 2. A flat comb of many equal small bars

Ten or twenty tasks each hold `5%`–`10%` share with modest individual swings. Independent task uncertainties are already averaging out across the list. Narrowing any one task barely moves the total; the main remaining risk is a **shared** assumption (such as team focus or scope creep) that was not modeled yet.

### 3. An opposite-direction bar (`polarity == "negative"`)

Most task durations push completion dates _later_ when high (`polarity == "positive"`). An input such as `dailyWords` (`totalWords / dailyWords`) pushes completion _earlier_ when high (`polarity == "negative"`), so its `when low` bar extends toward later dates and its `when high` bar extends toward earlier dates.

### 4. A Decision-Flip bar crossing the `50%` line

When you pipe a boolean comparison into `| drivers`—such as `{{ (finish <= 2027-03-20) | drivers }}`—the horizontal axis runs from `0%` to `100%` odds with a vertical dashed line at `50%`:

````markdown
```rhizome
{%- assign migration = ~4d, 8d, 18d~ -%}
{%- assign polish = ~1d, 2d, 4d~ -%}
{%- assign finish = 2027-03-01 + migration + polish -%}
{{ (finish <= 2027-03-14) | drivers }}
```
````

- If a driver's bar stays entirely on the right of `50%` (say `when low: 82% · when high: 61%`), even a slow run on `polish` will not flip the overall `>= 50%` expectation on its own.
- If `migration` spans across the `50%` line (say `when low: 94% · when high: 18%`), `migration` is **decision-pivotal**: resolving whether `migration` is closer to `4d` or `18d` flips whether the project is expected to make the March 14 date.

---

## Live views vs. frozen one-time notes

In live `rhizome` blocks and `rhizome-sample` previews, sparklines, `| plot` charts, and `| drivers` cards recompute automatically as vault notes change. When you run **Create new note from template** or **Insert from template**, Rhizome freezes distributions into compact `32`-byte Base64 sketches (`| dist` and `| cmp`) and renders `| drivers` as a static Markdown table with clickable `[[Note|property]]` links—keeping the generated note fast, offline, and self-contained even if source notes are later archived.

**See also:** [Uncertain visualizations and sensitivity drivers](../reference/uncertain-visualizations-and-drivers.md), [Estimating with calibrated ranges](estimating-with-ranges.md), [Reading sample walkthroughs](reading-sample-walkthroughs.md).
