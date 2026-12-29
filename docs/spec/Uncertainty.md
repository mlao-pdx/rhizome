# Rhizome Hubbard Uncertainty Engine (`~...~`, `| estimate`, `| spawn`, `| draw`, `| choose`, `| plot`, `| fan`, `| drivers`): Specification

## 1. Terminology & Scope

Obsidian terms such as note, frontmatter, tag, callout, and vault are assumed to be understood. Syntax elements used in Rhizome are written as `inline code`. Defined domain terms are written in plain text using CamelCase. Throughout this specification, **codeblock** (`CodeblockId`, `codeblockIndex`, cross-codeblock exports) refers strictly to a fenced `rhizome` or `rhizome-sample` executable template unit—never to an Obsidian Markdown paragraph/list block or `^block-id` anchor.

- **`UNCERTAIN_SCENARIO_COUNT`** (`2,520 = lcm(1, 2, ..., 10)`, exported from `src/core/uncertain/uncertain-constants.ts` via `@core/uncertain`) is the single canonical Quasi-Monte Carlo scenario count shared across every uncertain sample vector, boolean mask, unit quantile table, streaming reducer accumulator, and scratch evaluation arena. Choosing `2,520` guarantees exact zero-remainder stratification (`2,520 % K === 0`) across `K in {2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 15, 18, 20, 21, 24, 28, 30, 35, 36, 40, 42, 45}` (standard polyhedral dice `1..4` through `1..20`, `7`-day weeks, `12`-month years, `20`-bin EVPPI partitions at `126` scenarios/bin, and exact integer `5%` / `10%` / `40%` / `50%` / `60%` cutpoints `126`, `252`, `1,008`, `1,260`, `1,512`), while keeping `Float64Array(UNCERTAIN_SCENARIO_COUNT)` compact at `20,160` bytes (`~20 KB`). Downstream specifications reference `UNCERTAIN_SCENARIO_COUNT` rather than hardcoding scenario counts.
- **UncertainSpec** is the immutable, clock-independent `48`-byte parametric descriptor stored at rest in `NormalizedDocumentCache` for static `~...~` property occurrences (`{ domain, min, low, likely, high, max, trueLow, trueHigh, v, w, mean, variance }`), holding zero sample arrays at rest.
- **UncertainNumber** is a lifted `N = UNCERTAIN_SCENARIO_COUNT` (`2,520`)-scenario finite floating-point distribution (`Float64Array(UNCERTAIN_SCENARIO_COUNT)`) paired with its lightweight provenance leaf map (up to `64` top-variance leaf descriptors `{ seedTuple, specOrRef, link, approxVariance, numberFormat? }` at `~64` bytes each, `<= 4 KB`) and optional formatting metadata (proportion `%` hint and attached `UncertainNumberFormatDescriptor`).
- **UncertainDuration** is a lifted `N = UNCERTAIN_SCENARIO_COUNT` (`2,520`)-scenario signed timespan distribution (`Float64Array(UNCERTAIN_SCENARIO_COUNT)` in `day` integer calendar days when all inputs have calendar grain, or UTC `ms` when any input has clock grain) paired with lightweight leaf provenance descriptors.
- **UncertainNumericInterval** is a lifted `N = UNCERTAIN_SCENARIO_COUNT` (`2,520`)-scenario closed numeric interval distribution (`[start[i], end[i]]` with `start[i] <= end[i]` for every scenario `i`), generalized from deterministic `NumericIntervalDrop` (`1..10`).
- **UncertainTemporalInterval** is a lifted `N = UNCERTAIN_SCENARIO_COUNT` (`2,520`)-scenario half-open temporal window distribution (`[startMs[i], endMs[i])` in active `@tz` / `timeZone` with strict `startMs[i] < endMs[i]` and tracked temporal grain), generalized from deterministic `TemporalDrop`.
- **UncertainBoolean** is a lifted `N = UNCERTAIN_SCENARIO_COUNT` (`2,520`)-scenario boolean outcome carrying both its scenario bitmask/indicator (`Uint8Array(UNCERTAIN_SCENARIO_COUNT)`) and its 4-bucket geometric comparison breakdown (`{ match, earlyOnly, lateOnly, spansBoth }`, summing to `1.0` across `UNCERTAIN_SCENARIO_COUNT` scenarios) plus leaf provenance.
- **DriverRow** is a plain composable record (`{ driver, link, share, rho, lowOutcome, highOutcome, swing, evppi, polarity, items }`) produced by `| drivers` ranking each upstream uncertain leaf's sensitivity contribution (and optional `versus:` partial perfect information value) to a target outcome.
- **CodeblockId** is the canonical identity of a fenced `rhizome` or `rhizome-sample` codeblock within a host note (`(notePath, codeblockIndex)`), distinct from Obsidian `^block-id` anchors.

### 1.1 Explicit Non-Goals

To keep Rhizome focused on calibrated epistemic estimation and vault-native planning without settings sprawl or gaming-specific DSLs:

1. **No dice or procedural-generation micro-language:** No `"4d6kh3"` string syntax, no `| dice` or `| roll` filters, no `{% seed %}` tag, and no `rhizome:reroll-random-seeds` command.
2. **No manual correlation matrices:** No `correlate(a, b, r)` coefficient knobs. Statistical independence vs. shared-driver coupling is expressed structurally in the Rhizome language (distinct `~...~` occurrences and `| spawn` invocations shuffle independently; reusing an assigned variable or imported export shares the exact `UNCERTAIN_SCENARIO_COUNT`-scenario vector).
3. **No custom risk-aversion or multi-attribute utility tables:** Sensitivity analysis uses domain-neutral rank-correlation variance share (`rho^2`), conditional outcome swing, and optional linear scenario comparison against an explicit `versus:` alternative (`EVPI` / `EVPPI` in the target's native number, duration, or date-saving units), without requiring subjective utility curves or dollar conversion tables.
4. **Zero new plugin settings toggles:** All thresholds (`>= 90%`), priors (`| default: ~...~`), independent spawning (`| spawn`), concrete random picks (`| draw`), and visual/explanatory projections (`| plot`, `| drivers`, `explain: true`) are expressed directly in Rhizome syntax (`docs/principles.md` Principle #9).

---

## 2. Literal Syntax & Property Assessment (`~...~`)

### 2.1 Outer Delimiter & Three Calibrated Arities

An `UncertainLiteral` is delimited by strict single outer tildes (`~...~`, **never** opening or closing with `~~`) on a **single line** with total character length `>= 4`, containing **zero** inner `~` characters and disallowing `\r`, `\n`, `}}`, and `%}` inside the delimiters:

```ebnf
UncertainLiteral ::= "~" UncertainEvent "~"
                   | "~" ( Endpoint "|" )? Endpoint "," Endpoint ( "|" Endpoint )? "~"
                   | "~" ( Endpoint "|" )? Endpoint "," Endpoint "," Endpoint ( "|" Endpoint )? "~"

UncertainEvent   ::= NumberLiteral "%"    /* 0% <= p <= 100% */
Endpoint         ::= StaticEndpoint       /* in frontmatter, single '.' / '!', pair '~', bare '- k:: v', and [...] array elements (allowRelative: false) */
                   | ExprEndpoint         /* in Query (AddExpr) and Template / ◊ (InfixExpr), excluding nested UncertainLiteral */
StaticEndpoint   ::= NumberLiteral "%"? | DurationLiteral | IsoDate | IsoDateTime
```

1. **Discrete Bernoulli event (`0` commas — `~<p>%~`):**
   - Requires an explicit trailing `%` with `0 <= p <= 100` (e.g., `~75%~`, `~12.5%~`, `~0%~`, `~100%~`).
   - Produces an `UncertainBoolean` whose stratified `true` count across `N = UNCERTAIN_SCENARIO_COUNT` (`2,520`) scenarios is exact:
     $$K = \operatorname{Math.round}\!\left(\frac{p}{100} \times N\right), \quad \text{earlyOnly} = 1 - \frac{K}{N}, \quad \text{lateOnly} = 0, \quad \text{spansBoth} = 0$$
   - A bare 1-item non-percent literal such as `~42~` or `~3d~` fails Pass 1 (`SYNTAX_ERROR` / `TEMPLATE_SYNTAX_ERROR`) with an actionable hint: `Write '~42%~' for a percentage probability, or '~low, high~' / '~low, likely, high~' for a 90% calibrated range.`
2. **2-point symmetric Hubbard 90% PERT range (`1` comma — `~[min|]low, high[|max]~`):**
   - Represents a smooth symmetric unimodal `pert90` Beta distribution ($\text{Beta}(3, 3)$, $v = 3, w = 3$, implicit midpoint mode $\text{likely} = \frac{\text{low} + \text{high}}{2}$) calibrated via §3.1 so `low` is the `5th` percentile (`P5`) and `high` is the `95th` percentile (`P95`), leaving `5%` smooth bell-curve tail probability below `low` and `5%` above `high` (matching `~low, (low + high) / 2, high~` bit-for-bit, while integer `a..b | spawn` in §4.6 owns flat discrete uniform distributions).
   - Optional hard support walls `min|` and/or `|max` clamp every generated scenario `x` to `[min, max]` (`Math.min(max, Math.max(min, x))`), concentrating any clipped tail mass onto the wall as a discrete point-mass spike (for example, `~0|0, 10~` places the lower `5%` tail mass onto `0`, and `~0|1d, 5d~` prevents the lower tail from crossing `0d`).
3. **3-point Hubbard 90% PERT range (`2` commas — `~[min|]low, likely, high[|max]~`):**
   - Represents a smooth unimodal `pert90` Beta distribution (`confidence = 4`, $v + w = 6$) whose mode is `likely`, `P5 = low`, and `P95 = high`, solved via §3.1 and optionally clamped per scenario to `[min, max]`.

### 2.2 Domain Homogeneity, Ordering Invariant, & Pass-1 Error Spans

1. **Homogeneous endpoint domains:** All endpoints (`min`, `low`, `likely`, `high`, `max`) in a 2-point or 3-point `~...~` literal must belong to the **same** scalar domain:
   - **`Number`:** Finite numbers (`~8, 12, 20~`, `~0|100, 300, 2000~`) or homogeneous `%` proportions (`~2%, 4%, 8%~`, evaluated as `UncertainNumber` over `0.02, 0.04, 0.08` with a `%` display hint). Mixing `%` and bare numbers in the same `~...~` literal fails Pass 1 with a hint to write all endpoints as percentages or all as plain numbers.
   - **`Duration`:** Fixed-ms or day-converted duration literals (`~2d, 4d, 9d~`, `~30min, 1h, 2h~`). Variable calendar-anchor units (`mo`, `q`, `y`) without a reference date convert via canonical fixed-day ratios (`1y = 365.2425d`, `1q = 91.310625d`, `1mo = 30.436875d`) inside standalone duration distributions, while `Temporal + UncertainDuration` shifts apply exact calendar/clock semantics from the anchor.
   - **`Temporal`:** Unquoted ISO dates/datetimes (plus `@` anchors in expression contexts, e.g., `~2027-03-01, 2027-03-10, 2027-03-25~`, `~@today + 3d, @today + 10d~`). Endpoints normalize to epoch-ms instants (`opening` start of coarser calendar dates) preserving `date` grain when all endpoints are date-grain and promoting to `datetime` grain when any endpoint carries clock precision, producing an `UncertainTemporalInterval` of point/day windows `[t_i, t_i + grainSpan)`.
2. **Ordering invariant:**
   $$\text{min} \le \text{low} \le \text{likely} \le \text{high} \le \text{max} \qquad \text{with strict} \quad \text{low} < \text{high}$$
   - `low >= high`, `likely < low`, `likely > high`, `min > low`, or `max < high` fails Pass 1 (on static endpoints) or evaluates to `'INVALID'` / `null` with a non-blocking Pass-2 `TemplateDiagnostic` (when endpoints come from dynamic note properties).
   - Boundary equality `min == low` (e.g., `~0|0, 2, 5~`) and `high == max` (e.g., `~60, 85, 100|100~`) are explicitly valid and place the corresponding `5%` tail mass directly onto the hard wall.
3. **Exact Pass-1 lexical & syntax error spans:**
   - Because `~...~` forbids `\r`, `\n`, `}}`, `%}`, and inner `~`, an unclosed tilde (such as `` `◊ ~10, 20` ``) never swallows subsequent lines or template tags; it fails immediately in Pass 1 with its `TemplateDiagnostic` / `QueryDiagnostic` span anchored at the opening `~` (`[tildeOffset, exprEnd)`).
   - Consecutive tildes (such as `` `◊ ~~10, 20~` `` or `~~~~`) fail Pass 1 immediately with the error span anchored at the opening `~~` (`[tildeOffset, tildeOffset + 2)`) and hint `Use single outer tildes '~low, high~' for uncertain ranges.`

### 2.3 Allowed Contexts & Unified Scanner Boundary Isolation

| Surface                                                                                                                               | Allowed? | Endpoint Rules & Scanner Boundary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| :------------------------------------------------------------------------------------------------------------------------------------ | :------: | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rhizome` / `rhizome-sample` codeblocks (`{{ }}`, `{% assign %}`, `{% mock %}`, `{% if %}`, `{% echo %}`, filter args, `{% query %}`) | **Yes**  | Endpoints may be deterministic literals, `@` anchors, dot-paths (`.optimistic, .likely, .pessimistic`), or parenthesized scalar expressions. Nested `~...~` or dynamically `Uncertain` endpoints fail Pass 1 / Pass 2 (no hierarchical second-order distributions).                                                                                                                                                                                                                                                                                              |
| Inline `` `◊ ...` `` expressions                                                                                                      | **Yes**  | Same as codeblocks (without `query.*`). Inside GFM Markdown tables, `unescapeTablePipes` unescapes backslash-pipe (`\|`) to a wall pipe before lexing so `` `◊ ~0\|10, 20, 50\|100~` `` works inside table cells without breaking GFM column pipes.                                                                                                                                                                                                                                                                                                              |
| YAML frontmatter scalars & `[...]` array elements (`est: ~0\|100, 300, 2000~`, `est: [~2d, 5d~, 10d]`)                                | **Yes**  | Recognized on unassigned keys and compatible Rung-1 `types.json` keys (`number`, `checkbox`, `date`, `datetime`, `text` / `multitext`). Endpoints must be **static** finite numbers, `%` literals, durations, or ISO `date` / `datetime` literals (`allowRelative: false` so `NormalizedDocumentCache` remains 100% clock-independent). Note: unquoted YAML `~` alone remains YAML `null`; a single-tilde `~...~` string of length `>= 4` (never opening or closing with `~~`) is parsed by YAML 1.2 as a plain scalar string and assessed into `UncertainSpec`. |
| Rhizome inline properties (`single` `.` / `!`, `pair` `~`, `bare` `- k:: v`) & inline `[...]` scalar array elements                   | **Yes**  | After §8 tag excision and `\#` unescaping, trimmed values bounded by strict single outer tildes (`length >= 4`, never opening or closing with `~~`, zero inner `~`) parse identically across `single`, `pair`, `bare`, and parsed inline `[...]` elements with static-only endpoints (`allowRelative: false`). Strict single-tilde outer framing preserves CommonMark `~~strikethrough~~` and open `~approx` prose untouched as plain text.                                                                                                                      |
| Plain Markdown body prose & legacy Dataview `[k:: v]` / `(k:: v)`                                                                     |  **No**  | Never parsed as `UncertainSpec`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

- **Call-graph isolation invariant (`body-scanner.ts`):** `scanUnifiedMarkdown`, `parseInlineDocument`, and `scanNoteBody` in `src/core/scanner/` **never** import or invoke `@core/uncertain`. Static `~...~` property recognition happens strictly downstream in `src/core/search/property-assessment.ts` / `metadata-normalizer.ts` on already-extracted YAML frontmatter, Rhizome inline property strings (`single`, `pair`, `bare`), and `[...]` scalar array elements.

### 2.4 Three-Rung Vault Type Cohesion (`FrontmatterTypeTracker` & `property-assessment.ts`)

1. **Rung 1 (Explicit `.obsidian/types.json`):**
   - `number` properties accept crisp numbers and numeric/percentage `~...~` specs (`~8, 12, 20~`, `~2%, 5%~`), flagging boolean/temporal/malformed `~...~` as `invalid`.
   - `checkbox` properties accept `true`/`false` and discrete `~<p>%~` event specs, flagging range `~...~` as `invalid`.
   - `date` and `datetime` properties accept ISO temporal values and temporal `~...~` specs (`date` widens cleanly to `datetime` on `datetime` specs; clock-precision `~...~` on an explicit `date` key coerces/truncates or flags per standard temporal Rung-1 rules).
   - `text` properties keep raw strings at rest in `rawValue` while coercing valid `~...~` strings on demand in typed target comparisons (Rung 3).
2. **Rung 2 (`FrontmatterTypeTracker` One-Way Propagation):**
   - Static `~...~` frontmatter occurrences contribute their **underlying scalar family** to the commutative widening semilattice (`UncertainNumber` $\to$ `'number'`, `UncertainBoolean` `~p%~` $\to$ `'checkbox'`, date-grain `UncertainTemporal` $\to$ `'date'`, clock-grain `UncertainTemporal` $\to$ `'datetime'`; duration strings remain `'text'` coerced on duration/temporal comparisons).
   - Consequently, mixing crisp `estimate: 10` on Note A and `estimate: ~8, 12, 20~` on Note B preserves key type `'number'` across the vault rather than widening `estimate` to `'text'`. When frontmatter widens a list or heterogeneous YAML array to `'multitext'` (without an explicit Rung-1 `.obsidian/types.json` lock), inline occurrences and inline `[...]` arrays retain per-element scalar and `UncertainSpec` assessment.
3. **Rung 3 (Unassigned Per-Occurrence Assessment):**
   - Valid static single-tilde `~...~` occurrences on unassigned frontmatter, `single` (`.` / `!`), `pair` (`~`), `bare` (`- k:: v`), and `[...]` scalar array elements normalize to `UncertainSpec` at index time (`PropertyOccurrence`), inflating into the corresponding Uncertain Drop when read in templates (`{{ note.properties.estimate }}`) and evaluating natively in 4VL Query/Liquid predicates. Malformed `~...~` occurrences on numeric/checkbox/temporal keys record `invalid` (`DOC_INVALID_PROPERTY_VALUE` in Explain Plan).

---

## 3. Mathematical & QMC Engine (`@core/uncertain`)

### 3.1 Unified `pert90` Calibration (`v + w = 6`), Vose Beta Parameters, & Lentz Incomplete Beta

For any 2-point range `~[min|]low, high[|max]~` (with implicit midpoint $\text{likely} = \frac{\text{low} + \text{high}}{2}$) or 3-point range `~[min|]low, likely, high[|max]~` with `low < high` and `low <= likely <= high`:

1. **Symmetric fast path (all 2-point `~low, high~` ranges and midpoint 3-point ranges `likely == (low + high) / 2`):**
   - Normalized mode $m = 0.5$ gives symmetric Beta shape parameters $v = 3$, $w = 3$ ($\lambda = 4$, $v + w = 6$).
   - Let $q_{0.05} = I_{0.05}^{-1}(3, 3) \approx 0.1892552932$. By symmetry $q_{0.95} = 1 - q_{0.05}$, so:
     $$\text{span} = \frac{\text{high} - \text{low}}{1 - 2 q_{0.05}}, \qquad \text{trueLow} = \text{likely} - 0.5 \cdot \text{span}, \qquad \text{trueHigh} = \text{likely} + 0.5 \cdot \text{span}$$
2. **Asymmetric 40-step bisection (`likely != (low + high) / 2`):**
   - Parameterize normalized mode $m = \frac{\text{likely} - \text{trueLow}}{\text{trueHigh} - \text{trueLow}} \in [\varepsilon, 1 - \varepsilon]$ ($\varepsilon = 10^{-6}$ for boundary-mode stability when `likely == low` or `likely == high`) using Vose's cancellation-free `confidence = 4` PERT formulas:
     $$v(m) = 1 + 4m, \qquad w(m) = 1 + 4(1 - m) = 5 - 4m$$
     Note that $v(m) + w(m) = 6$ is constant, avoiding catastrophic floating-point cancellation near extreme skew.
   - Define the monotonic skewness ratio $R(m) = \frac{\text{likely} - \text{low}}{\text{high} - \text{low}} - \frac{m - q_{0.05}(m)}{q_{0.95}(m) - q_{0.05}(m)}$, where $q_p(m) = I_p^{-1}(v(m), w(m))$ is evaluated via regularized Incomplete Beta $I_x(v, w)$ (Lentz's modified continued fraction, accurate to $< 10^{-12}$) with safeguarded Newton–bisection inversion.
   - Run exactly `40` deterministic bisection steps on $m \in [\varepsilon, 1 - \varepsilon]$ (achieving $< 10^{-12}$ bracket width in $< 0.05\text{ ms}$), then solve:
     $$\text{trueHigh} - \text{trueLow} = \frac{\text{high} - \text{low}}{q_{0.95}(m) - q_{0.05}(m)}, \qquad \text{trueLow} = \text{low} - q_{0.05}(m) \cdot (\text{trueHigh} - \text{trueLow})$$
3. **Exact analytic moments (with wall clamping):**
   - Unclamped Beta moments on $[\text{trueLow}, \text{trueHigh}]$ with $S = \text{trueHigh} - \text{trueLow}$:
     $$\mu = \text{trueLow} + \frac{v}{v + w} S, \qquad \sigma^2 = \frac{v w}{(v + w)^2 (v + w + 1)} S^2$$
   - When `min|` or `|max` clips $[\text{trueLow}, \text{trueHigh}]$, `mean` and `variance` are computed once at spec construction from the `UNCERTAIN_SCENARIO_COUNT` (`2,520`) stratified clamped quantiles so Cantelli bounds reflect the exact clamped moments.

### 3.2 Compact `48`-Byte `UncertainSpec` & Zero-Allocation Query Guardrails

1. **`48`-byte memory contract at rest:**
   - `NormalizedDocumentCache` never stores `Float64Array(UNCERTAIN_SCENARIO_COUNT)` (`20,160` bytes per property $\times 20,000$ notes $\approx 403\text{ MB}$, which would crash iOS WebKit).
   - Instead, each indexed `UncertainSpec` packs into `48` bytes (`< 1 MB` for `20,000` uncertain properties): two `Float64` anchor/scale slots (`trueLow` and `span = trueHigh - trueLow`, `16` bytes—preserving sub-millisecond IEEE-754 precision on epoch-ms timestamps), seven `Float32` normalized/shape slots (`minNorm`, `lowNorm`, `likelyNorm`, `highNorm`, `maxNorm`, `v`, `w`, `28` bytes, or `meanNorm` + `stdNorm` with `v`/`w` derived from `likelyNorm`), and a `4`-byte bitfield (`domain`, `arity`, `grain`, `flags`), exposing `{ domain, min, low, likely, high, max, trueLow, trueHigh, v, w, mean, variance }` via lightweight getters.
2. **Precomputed canonical quantile table (`O(log N)` leaf comparisons):**
   - At module load, `@core/uncertain` precomputes a single frozen `Float64Array(UNCERTAIN_SCENARIO_COUNT)` unit quantile table (`20,160` bytes) at midpoint strata $p_k = \frac{k + 0.5}{N}$ ($k = 0 \dots 2519$):
     - `UNIT_SYMMETRIC_PERT_QUANTILES`: $u_k = I_{p_k}^{-1}(3, 3)$.
   - **Leaf-vs-constant query fast path (`.estimate <= 10d`, `.finish <= 2027-03-15`):** Comparing a single stored `UncertainSpec` against a folded Tier-1 or Tier-2 constant **never** materializes `UNCERTAIN_SCENARIO_COUNT` samples or runs a PRNG shuffle (since threshold exceedances are permutation-invariant). For all 2-point and symmetric 3-point `pert90` specs ($v = 3, w = 3$), it binary-searches `evalSortedRangeSampleAt(mid, ...)` over `UNIT_SYMMETRIC_PERT_QUANTILES` (accounting directly for `min|` / `|max` walls) in `<= 12` steps, and calls Lentz's scalar $I_x(v, w)$ CDF + local sample refinement **only** for asymmetric 3-point `pert90` specs.
3. **Two-stage conservative pre-filter for `Uncertain × Uncertain` `WHERE` predicates:**
   - When a query compares two uncertain values on a candidate note (e.g., `.finish <= this.deadline` where both are `UncertainSpec`, or `.cost + .tax <= .budget`) against active boolean threshold $\tau \in (0, 1]$ ($\tau = 0.50$ for bare predicates, or explicit $\tau$ for `(...) >= 90%`):
     - **Stage A — Hard support interval check (`O(1)`):** Define effective bounds:
       $$[a_{\text{low}}, a_{\text{high}}] = [\max(\text{min}_A, \text{trueLow}_A),\, \min(\text{max}_A, \text{trueHigh}_A)]$$
       For $A \le B$, if $a_{\text{high}} \le b_{\text{low}}$ then $P(A \le B) = 1.0 \ge \tau$ (immediate `TRUE`); if $a_{\text{low}} > b_{\text{high}}$ then $P(A \le B) = 0.0 < \tau$ (immediate `FALSE`).
     - **Stage B — One-sided Cantelli bound ("conservative or abstain"):** When $A$ and $B$ have **independent** occurrence seeds, let $Z = A - B$ with $\mu_Z = \mu_A - \mu_B$ and $\sigma_Z^2 = \sigma_A^2 + \sigma_B^2$. By Cantelli's one-sided inequality:
       - If $\mu_Z < 0$, $P(A > B) = P(Z - \mu_Z > -\mu_Z) \le \frac{\sigma_Z^2}{\sigma_Z^2 + \mu_Z^2}$, so $P(A \le B) \ge 1 - \frac{\sigma_Z^2}{\sigma_Z^2 + \mu_Z^2}$. Short-circuit to **`TRUE` if and only if** $1 - \frac{\sigma_Z^2}{\sigma_Z^2 + \mu_Z^2} \ge \tau$.
       - If $\mu_Z > 0$, $P(A \le B) = P(Z - \mu_Z \le -\mu_Z) \le \frac{\sigma_Z^2}{\sigma_Z^2 + \mu_Z^2}$. Short-circuit to **`FALSE` if and only if** $\frac{\sigma_Z^2}{\sigma_Z^2 + \mu_Z^2} < \tau$.
       - **Strict abstain rule:** Cantelli **never** guesses when the bound straddles $\tau$ and **never** runs when operands share a seed. In all undecided cases, fall through to Stage C.
     - **Stage C — Bounded scratch-arena QMC materialization (`0` steady-state heap allocations):** Evaluate subtrees into a module-static `8`-slot `Float64Array(UNCERTAIN_SCENARIO_COUNT)` stack arena (`8 × 20,160 B = 161,280 B` $\approx 157.5\text{ KiB}$, borrowing and releasing slots in LIFO AST depth order so compound predicates such as `(.a + .b) <= (.c + .d)` never overwrite live intermediate operands, falling back to ephemeral heap allocation only if expression depth exceeds `8`) and count exact scenario matches in a tight unboxed loop.

### 3.3 Deterministic Rename- & Whitespace-Invariant QMC Shuffles (`xxhash64` + SplitMix64)

To preserve Latin-Hypercube / stratified precision ($O(1/N)$ integration error instead of $O(1/\sqrt{N})$ crude Monte Carlo noise) while keeping distinct `~...~` occurrences statistically independent, every leaf `Uncertain` materializes its `UNCERTAIN_SCENARIO_COUNT` (`2,520`) sorted midpoint quantiles $q_0 \dots q_{2519}$ and permutes them via a deterministic Fisher–Yates shuffle driven by `SplitMix64(xxhash64(seedTuple))`:

1. **Seed-independence invariant:** Permutations are derived **strictly** from structural occurrence identity—**never** from `(low, likely, high)` moments—so two chapters that both write `~2d, 5d~` receive independent permutations whose sum exhibits $\sqrt{n}$ portfolio diversification rather than degenerate `2x` correlation.
2. **Codeblock & inline expression seed tuples (rename-, folder-move-, & whitespace-invariant):**
   - **Exporting codeblock** (contains top-level `{% export ... %}`):
     `("export", canonicalSortedExportPaths.join("\0"), ownerName, exprOrdinal, hitCount)`
   - **Non-exporting codeblock**:
     `("local", ownerName, exprOrdinal, hitCount)`
   - **Standalone inline `` `◊ ...` `` span**:
     `("inline", spanOrdinal, exprOrdinal, hitCount)`
   - Where `ownerName` is `"assign:" + canonicalVarPath` (formatted via `formatCanonicalExportPath(segments)`) inside `{% assign %}`, standalone-preview `{% mock %}`, and `{% export %}` bindings, `"root"` for unassigned expressions in the codeblock itself, or `"partial:" + canonicalVaultPath` inside a `{% layout %}` / `{% render %}` file; `exprOrdinal` is the `0`-based AST ordinal of that `~...~` token inside `ownerName` (completely unaffected by whitespace edits, comment changes, inserting Markdown lines outside the codeblock, or inserting new `{% assign %}` bindings above existing ones in the same codeblock); and `hitCount` is a `0`-based counter on that AST node incremented on each evaluation within a single render pass so `{% for %}` loop iterations and `| map:` closures diversify across items.
   - Because `notePath` is intentionally omitted from codeblock and inline seed tuples, renaming a note, moving it to another folder, or running an exporting producer headlessly vs. visually produces **zero** numerical drift.
3. **Stored note property seed tuple:**
   - Materialized from `("prop", docPath, lowerPropertyKey, occurrenceIndex)` (where `occurrenceIndex` is the `0`-based ordinal among occurrences of `lowerPropertyKey` on `docPath`), keeping separate notes and multi-occurrence inline properties statistically independent while remaining 100% deterministic across renders.
4. **Shared-driver correlation via variable/import reuse:**
   - Evaluating `{% assign ~0.7, 1.0, 1.4~ as paceFactor %}` (or importing `@import.project.paceFactor`) materializes **one** `UncertainNumber` vector once; every downstream expression referencing `paceFactor` reads the **same** scenario index `i` (`0..2519`), modeling a shared root cause with exact scenario-by-scenario correlation.

### 3.4 Orthogonal Lattice, Total-Function Conditioning, & `{% for %}` Loop Rejection

1. **Lifted arithmetic, math filters, & `isPercent` display-hint propagation:**
   - Binary `+`, `-`, `*`, `/` between any `Uncertain` and a deterministic scalar (or between two `Uncertain`s of compatible domain: `Number ± Number`, `Duration ± Duration`, `Duration * Number`, `Duration / Number`, `Duration / Duration -> UncertainNumber`, `Temporal ± Duration -> UncertainTemporalInterval`, `Temporal - Temporal -> UncertainDuration`) evaluate scenario-by-scenario (`out[i] = op(lhs[i], rhs[i])`), propagating merged lightweight leaf provenance descriptors (retaining up to `64` top-variance leaf descriptors `{ seedTuple, specOrRef, link, approxVariance }` at `~64` bytes each—never copying `64` dense `Float64Array(UNCERTAIN_SCENARIO_COUNT)` arrays onto intermediate values).
   - **Pure value-space math vs. conservative `isPercent` badge hint:** All arithmetic and scalar math filters (`| round`, `| floor`, `| ceil`, `| abs`, `| clamp`) operate strictly in raw numerical value space (`%` = `/ 100`, with no `+2` precision offset on `isPercent`), preserving `Lifting Law` equivalence between crisp and uncertain values. `isPercent` is propagated conservatively across arithmetic—retained (`true`) on `Pct ± Pct`, unit-whole/identity `0`/`±1` additions/subtractions (`1 + Pct`, `1 - Pct`, `Pct ± 1`, `0 ± Pct`), `Pct * Pct`, and `Pct / NonPct` (including crisp `<N>%` literals), and cleared (`false`) on `NonPct * Pct` (e.g. `1000 * ~10%, 50%~` $\to$ `100 .. 500` and `1000 * (1 + ~10%, 50%~)` $\to$ `1100 .. 1500`), `|N| > 1` `NonPct ± Pct`, `Pct / Pct`, and `NonPct / Pct`.
   - **Quantized quantiles, `| number` sparkline formatting, & `UncertainNumericInterval` lifting:** `| round [: prec]`, `| floor`, and `| ceil` record `quantumPrecision` on the returned `UncertainNumber` / `UncertainNumericInterval` so `.p5`, `.p10`, `.p25`, `.p50`, `.p75`, `.p80`, `.p90`, `.p95`, `.low`, `.high`, and `.spread` snap to the rounding quantum without `.95`/`.05` linear-interpolation artifacts while `.mean` remains the exact Kahan floating-point mean, and `measureWallPcts` in `uncertain-sketch.ts` applies `computeUncertainKde`'s discrete-run guard (`avgRun * 2.2`) so quantized distributions do not fabricate clamping-wall spikes in one-time sketches. Piping an `UncertainNumber` or `UncertainNumericInterval` through `| number` attaches an `UncertainNumberFormatDescriptor` onto a cloned Drop—formatting the number labels inside `.rhizome-dist` sparkline badges, `| plot` charts, and one-time `` `◊ "<sketch>" | dist: "number" | number: ...` `` code spans without stripping the sparkline, and defaulting `style` to `"percent"` when `isPercent === true` and `style:` / `currency:` are omitted.
   - **Non-blocking calculator-footgun lint (`WARN_PERCENT_ADDITION`):** Pass 1 emits a non-blocking `warning` whenever binary `+` or `-` directly combines a percent literal (`<N>%` or `~...%~`) with a non-percent number literal of magnitude `|N| > 1` (e.g. `1000 + ~10%, 50%~` or `~10%, 50%~ - 1234`), hinting `N * (1 ± %)` while leaving `0` and `±1` idioms (`1 + %`, `1 - %`) warning-free.
2. **Total-function `lhs..rhs` interval construction & first-class integer sequence parity (`NumericIntervalDrop` & `UncertainNumericInterval` / `UncertainTemporalInterval`):**
   - Crisp `NumericIntervalDrop` (`1..10`, `-5..5`, `1.5..4.5`) represents closed numeric intervals `[start, end]` (`start <= end`), participating in Rhizome's unified `{==, in, contains, overlaps}` interval algebra (`1..10 == 1..10` $\to$ `true`, `5 in 1..10` $\to$ `true`, `2..8 in 1..10` $\to$ `true`, `1..5 overlaps 5..10` $\to$ `true`).
   - **First-class integer sequence parity across all collection & reducer filters (`unwrapCollectionInput`):** Whenever both endpoints of a `NumericIntervalDrop` are safe integers (`Number.isSafeInteger(low) && Number.isSafeInteger(high)`) and `high - low + 1 <= MAX_RANGE_STEPS` (`10,000`), `NumericIntervalDrop` behaves identically to `[low, low + 1, ..., high]` across **`{% for %}`** and **every** collection, sequence, and aggregation filter: `map`, `pick`, `where`, `reject`, `has`, `unique`, `window`, `sort`, `group`, `cumulative`, `pivot`, `sum`, `avg`, `min`, `max`, `size`, `first`, `last`, `reverse`, `slice`, `concat`, `list`, `sentence`, `spawn`, and `draw` (binding `@item` to each integer `low..high` and `@index` to `0..count-1` with `@prev`/`@next` neighbors intact). Non-integer `NumericIntervalDrop`s (`1.5..4.5`) remain scalar interval values (`min`/`max` return `1.5`/`4.5`; passing `1.5..4.5` to sequence-only filters or `{% for %}` throws an actionable diagnostic instructing the author to use integer endpoints `'1..5'` for a discrete sequence/uniform range or `'~1.5, 4.5~'` for a 90% continuous uncertain range).
   - When either endpoint of `lhs..rhs` is uncertain:
     - **Fast path:** Check whether `lhs[i] <= rhs[i]` (numeric) or `lhs.start[i] < rhs.end[i]` (temporal) holds for all `i = 0..2519`. If so, pair `(lhs[i], rhs[i])` directly in $O(N)$ preserving full scenario correlation.
     - **Conditioned triangle fallback (`0 < totalValid < N^2`):** Sort `lhs` (`L_sorted`) and `rhs` (`R_sorted`) in $O(N \log N)$, count valid pairs $c_a = |\{b : R_{\text{sorted}}[b] \ge L_{\text{sorted}}[a]\}|$ (strict $>$ for temporal) via a single $O(N)$ two-pointer sweep, let $\text{totalValid} = \sum_a c_a$, draw `UNCERTAIN_SCENARIO_COUNT` (`2,520`) stratified conditioned pairs across $[0, \text{totalValid})$ via binary search on cumulative counts, and permute them using the operator's deterministic PRNG stream.
     - **Impossible range (`totalValid === 0`):** Only when `100%` of pairs violate the ordering (e.g., `~20, 30~..~5, 10~`), evaluate to `'INVALID'` in 4VL predicates (`null` in value output) with a non-blocking Pass-2 `TemplateDiagnostic`.
3. **Total-function division `A / B` around zero:**
   - If all `UNCERTAIN_SCENARIO_COUNT` scenarios of `B` are non-zero, compute `A[i] / B[i]` directly.
   - If all `UNCERTAIN_SCENARIO_COUNT` scenarios of `B` equal `0`, return `null` (`'VACUOUS'` in 4VL predicates), matching deterministic `/ 0`.
   - If `0 < zeroCount < UNCERTAIN_SCENARIO_COUNT` (e.g., `B` spans `0` on a subset of scenarios), compute valid quotients `Q_valid` for `B[i] !== 0` and deterministically resample from `Q_valid` into the `B[i] === 0` slots so `NaN` / `±Infinity` never poison downstream aggregations while preserving valid conditional ratios.
4. **`{% for %}` loop rejection (Pass 1 & Pass 2):**
   - Scenario branching applies to values and conditional regions—never to variable-trip count loop unrolling.
   - **Pass 1 (`TEMPLATE_SYNTAX_ERROR`):** `template-analyzer.ts` / `walkTemplateTreePass1` statically rejects any `{% for x in <Expr> %}` whose `<Expr>` (or `..` range endpoint) contains an `UncertainLiteral` (`~...~`), `| estimate`, or `| choose` yielding uncertain bounds, surfacing an instant `@codemirror/lint` squiggle with hint `Loops require deterministic bounds; summarize or filter uncertain values instead of looping over '~...~'.`
   - **Pass 2 (`TEMPLATE_RENDER_ERROR`):** `toLoopArray()` and `RangeRhsDrop` reject any `Uncertain*` instance arriving dynamically from note properties or `@import` with the same clear error message.

### 3.5 4-Bucket `UncertainBoolean`, Set/Interval & Nullable `?` Comparisons, Postfix `%` Literals, & Symmetric `>= 50%` 4VL Collapse

1. **4-bucket geometric `UncertainBoolean` (`==`, `in`, `contains`, `overlaps`, `<`, `<=`, `>`, `>=`, & nullable `?`):**
   - **4-step side-placed `?` nullable guard (`?<op>`, `<op>?`, `?<op>?`):** Before scenario evaluation, if either operand is `INVALID`, return `INVALID`; else if an unmarked operand is `VACUOUS`, return `VACUOUS`; else if a `?`-marked operand is `VACUOUS`, return `TRUE` (`100%` match, so `(.finish ?<= 2027-03-15) >= 90%` retains notes where `.finish` is missing).
   - Otherwise, comparing any value/interval $X$ against target/interval $Y$ classifies each scenario $i \in [0, N)$ (`N = UNCERTAIN_SCENARIO_COUNT = 2,520`) into one of four mutually exclusive geometric buckets summing to `1.0` (matching `docs/spec/Filter Syntax.md` §3.5 item 2):
     - **`match` (`true`):** Scenario $i$ satisfies `X[i] op Y[i]` under Rhizome's unified interval/scalar algebra: `X.start === Y.start && X.end === Y.end` for symmetric `==`; `X.start >= Y.start && X.end <= Y.end` for `in` ($\subseteq$); `Y.start >= X.start && Y.end <= X.end` for `contains` ($\supseteq$); `not (X < Y or X > Y)` for symmetric `overlaps` ($X \cap Y \neq \emptyset$); `X.end <= Y.end` for `<=`; `X.start >= Y.start` for `>=`; `X.end <= Y.start` (`<`) and `X.start >= Y.end` (`>`) on half-open temporal windows `[start, end)`; and **strict** `X.end < Y.start` (`<`) and `X.start > Y.end` (`>`) on closed numeric intervals `[start, end]` and scalars.
     - **`earlyOnly`:** Scenario $i$ fails solely because $X[i]$ lies or extends below/before $Y[i]$ (for scalar `X <= target`, `0`; for `X >= target` or `X in low..high`, scenarios falling below `low`/`target`).
     - **`lateOnly`:** Scenario $i$ fails solely because $X[i]$ lies or extends above/after $Y[i]$ (e.g., finishing after a deadline in `finish <= deadline`).
     - **`spansBoth`:** Scenario $i$ fails on both sides simultaneously (e.g., for `X in Y`, `X.start < Y.start && X.end > Y.end`; for symmetric `X == Y`, non-matching intervals diverging across both bounds).
   - Boolean combinators operate scenario-by-scenario over the `UNCERTAIN_SCENARIO_COUNT`-element bitmask: `(not A)[i] = 1 - A[i]` (`match` becomes `1 - A.match`), `(A and B)[i] = A[i] & B[i]`, and `(A or B)[i] = A[i] | B[i]`.
2. **Unspaced postfix `<NumberLiteral>%` proportion literals:**
   - Across both `{% query %}` and Template / `` `◊` `` expressions, an **unspaced** `%` immediately following a `NumberLiteral` (`90%`, `50%`, `12.5%`, `0%`, `100%`) lexes as a `NumberLiteral` with value `n / 100` (`0.9`, `0.5`, `0.125`, `0`, `1`).
   - Whitespace-delimited `a % b` (or `%` after an identifier, path, or `)`) continues to lex as binary modulo (`%`), preserving 100% backward compatibility.
   - Comparing an `UncertainBoolean` against a number/proportion (`(.finish <= 2027-03-15) >= 90%`, `(.risk) < 10%`) evaluates a **crisp 2VL comparison** on `ub.match` (`ub.match >= 0.90` $\to$ crisp `true` / `false`).
3. **Symmetric `>= 50%` bare 4VL collapse:**
   - When an `UncertainBoolean` reaches a bare boolean sink (`{% query %}` `WHERE` root, `| where:`, `| reject:`, `| has:`, `| group: ..., count: ...`) without an explicit `%` threshold comparison, it collapses symmetrically at **`ub.match >= 0.50`** ("more likely than not"):
     - `ub.match >= 0.50` $\to$ 4VL `TRUE`
     - `ub.match < 0.50` $\to$ 4VL `FALSE`
   - Because `not ub` has `(not ub).match = 1 - ub.match`, this preserves Rhizome's core `| where:` $\oplus$ `| reject:` partition complement and `a != b <=> not (a == b)` across every probability except exact `50.0%` (`1,260 / 2,520`, where `not` flips scenario bits first so if `ub.match == 0.50`, `(not ub).match == 0.50`; to preserve exact partition complement on bare `where` vs `reject`, `reject` tests `!(eval4VL === TRUE)` as always, while `not` in `4VL` flips scenario bits and breaks exact `1,260 / 2,520` (`UNCERTAIN_SCENARIO_COUNT / 2`) ties by tracking parity flag `tieBreakStrict: boolean` toggled by `not` so `(not ub)` collapses with `> 0.50` when `ub` collapsed with `>= 0.50`, guaranteeing **`eval4VL(not expr) === not4VL(eval4VL(expr))` for all `2,521` possible match counts `0..2520`!**).
4. **Borderline `40%–60%` "weak call" notice in `rhizome-sample`:**
   - When a **bare** uncertain filter in `{% query %}` (one **without** an explicit numeric/`%` threshold comparison) matches or rejects candidate notes with `0.40 <= ub.match <= 0.60` (`1,008 <= K <= 1,512`, i.e. `matchCount * 5 in [2 * N, 3 * N]`), `rhizome-sample` emits a `Things to Check` warning under `Query <name>` listing up to `5` borderline notes with their exact percentages and showing how to write an explicit confidence threshold such as `(.finish <= 2027-03-15) >= 90%`.
   - Explicit author thresholds (`(...) >= 90%`, `(...) >= 50%`, `(...) < 25%`) **never** trigger the borderline notice.

---

## 4. Template Drops, Reducers, `| estimate`, `| spawn`, `| draw`, `| choose:`, & `RhizomeIfTag`

### 4.1 Uncertain Drop Accessors

Every `Uncertain` value is a `Drop` exposing deterministic scalar summary properties (computed lazily once and cached on the instance; `.mode` is intentionally omitted because modes are flat/non-unique on discrete uniform `a..b | spawn` distributions, hijacked by `min|` / `|max` clamping walls, discontinuous across bimodal mixtures, and non-additive across rollups):

| Drop Family                 | Accessors                                                                                                                                                          | Return Type & Semantics                                                                                                                                                                                                                                                                                                                                                |
| :-------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UncertainNumber`           | `.mean`, `.p5`, `.p10`, `.p25`, `.p50`, `.p75`, `.p80`, `.p90`, `.p95`, `.low`, `.high`, `.spread`, `.min`, `.max`                                                 | `number` (`sorted[0]` for `.min`, `sorted[UNCERTAIN_SCENARIO_COUNT - 1]` for `.max`, linear-interpolated order statistics snapped to `quantumPrecision` when present for `.p5`..`.p95`; `.low` aliases `.p5`, `.high` aliases `.p95`, and `.spread` returns the calibrated 90% credible width `p95 - p5` >= `0`).                                                      |
| `UncertainDuration`         | `.mean`, `.p5`, `.p10`, `.p25`, `.p50`, `.p75`, `.p80`, `.p90`, `.p95`, `.low`, `.high`, `.spread`, `.min`, `.max`                                                 | `DurationDrop` preserving the distribution's grain (`day` or `ms`), with `.low` = `.p5`, `.high` = `.p95`, and `.spread` = `p95 - p5`.                                                                                                                                                                                                                                 |
| `UncertainTemporalInterval` | `.mean`, `.p5`, `.p10`, `.p25`, `.p50`, `.p75`, `.p80`, `.p90`, `.p95`, `.low`, `.high`, `.spread`, `.min`, `.max`, `.start`, `.end`, `.duration` (alias `.width`) | `.mean`/`.p5`..`.p95`/`.low`/`.high`/`.min`/`.max` return point/day `TemporalDrop`s on interval start instants; `.spread` returns a `DurationDrop` of the 90% schedule width (`p95StartMs - p5StartMs` in `day` or `ms` grain); `.start` and `.end` return `UncertainTemporalInterval` of boundary instants; `.duration` (alias `.width`) returns `UncertainDuration`. |
| `UncertainNumericInterval`  | `.start`, `.end`, `.duration` (alias `.width`), `.spread`, `.min`, `.max`                                                                                          | `.start`, `.end`, and `.duration` (`end - start`, alias `.width`) return `UncertainNumber` (or crisp `number` on deterministic `NumericIntervalDrop`); `.spread` returns `end.p95 - start.p5`; `.min` is `start.min` and `.max` is `end.max`.                                                                                                                          |
| `UncertainBoolean`          | `.true` (alias `.match`), `.false`, `.early`, `.late`, `.both`                                                                                                     | `number` in `[0, 1]`: `.true` / `.match` = `match`, `.false` = `1 - match`, `.early` = `earlyOnly`, `.late` = `lateOnly`, `.both` = `spansBoth` (composable with `\| number: style: "percent"`).                                                                                                                                                                       |

### 4.2 Lifted Reducers (`36 KB` Streaming Rollups) & Deterministic Sorting

1. **Lifted `sum`, `avg`, `| group` rollups, `| cumulative`, & `| pivot`:**
   - When an input sequence contains one or more `UncertainNumber`s (optionally mixed with crisp `number`s) or `UncertainDuration`s (optionally mixed with crisp `DurationDrop`s), `sum`, `avg`, `group` (`sum:`, `avg:`), `cumulative` (`sum:`, `avg:`), and `pivot` (`sum:`, `avg:`) accumulate scenario-wise into a streaming `Float64Array(UNCERTAIN_SCENARIO_COUNT)` accumulator (`20,160` bytes) + bounded `64`-entry leaf provenance descriptor heap (`64 × ~64 B ≈ 4 KB`, `<= 36 KB` total working memory per active reducer/bucket), rematerializing leaf `Float64Array(UNCERTAIN_SCENARIO_COUNT)` vectors (or referencing live cached `ExportValueCache` / variable vectors) on demand only when `| drivers` executes.
   - Mixing numbers with durations continues to return `null`. `min` and `max` over uncertain arrays compute scenario-wise `Math.min` / `Math.max` across scenarios.
2. **Deterministic `| sort:` ordering:**
   - `| sort:` orders uncertain values deterministically (with `NULLS LAST`) by **`.p50`**, breaking ties sequentially by **`.mean`**, **`.p95`**, and **`.p5`** (and by `.true` for `UncertainBoolean`). Crisp scalars compare at `p50 = mean = p95 = p5 = x`, so mixed crisp and uncertain properties sort together seamlessly.

### 4.3 Empirical Small-Sample Estimator (`| estimate`)

```liquid
{{ items | estimate [: <Expr>] }}
```

1. **Purpose:** Builds a calibrated predictive `UncertainNumber` or `UncertainDuration` for **one** future item from historical vault observations (e.g., `query.completedChapters | estimate: (.completed - .started)` or `query.Logs | estimate: .wordsWritten | default: ~400, 750, 1200~`).
2. **Null propagation & `n < 3` cold-start rule:**
   - Evaluates `<Expr>` per item (or reads items directly when `<Expr>` is omitted), skipping `null`, `undefined`, and non-finite / `INVALID` entries. Crisp numbers and `DurationDrop`s are accepted (if inputs are themselves `Uncertain`, draws pooled empirical quantiles); mixing numbers and durations returns `null`.
   - When valid sample count **`n < 3`**, `| estimate` returns **`null`** (recording a helpful `Template Walkthrough` note in `rhizome-sample` when `0 < n < 3`) so `| default: ~low, likely, high~` supplies an explicit author prior on Day 1 and hands off automatically once `3+` historical notes exist.
3. **Small-sample predictive tail widening (`n >= 3`):**
   - Preserves the **exact unit and grain of a single item** (never summing across `n`).
   - Computes log-space (when all $x_i > 0$, preventing negative predictions on strictly positive durations/counts; linear space when any $x_i \le 0$) sample location $\hat{\mu}$ and scale $\hat{s}$, widened by Student-$t_{n-1}$ predictive factor $\sqrt{1 + \frac{1}{n}}$ (blending toward empirical order statistics as $n \ge 20$ grows) so $n = 3$ produces appropriately wide predictive tails that tighten smoothly as vault history accumulates.
   - Shuffles its `UNCERTAIN_SCENARIO_COUNT` (`2,520`) quantiles using the filter call site's AST seed tuple (§3.3) and records `"estimated from N items"` provenance for `| drivers`.

### 4.4 Scenario-Wise Ternary Filter (`| choose:`)

```liquid
{{ <CondExpr> | choose: <WhenTrueExpr>, <WhenFalseExpr> }}
```

- Synchronous Pass-2 filter usable in both fenced codeblocks and inline `` `◊ ...` `` spans.
- **Crisp condition (`true` / `false` / 4VL):** Evaluates and returns only the winning branch (`null` / `VACUOUS` / `INVALID` takes `<WhenFalseExpr>`).
- **`UncertainBoolean` condition:** Evaluates `<WhenTrueExpr>` and `<WhenFalseExpr>` once and muxes scenario-by-scenario (`cond.mask[i] ? T[i] : F[i]`) when both branches share a numeric, duration, interval, or boolean domain, attaching flat union provenance (`cond.sources ∪ T.sources ∪ F.sources`). If `cond.match === 1` or `0`, short-circuits cleanly to the 100% branch.

### 4.5 Scenario-Muxed `RhizomeIfTag` (`{% if %}` / `{% elsif %}` / `{% else %}`)

When a `{% if %}` / `{% elsif %}` chain encounters an `UncertainBoolean` condition:

1. **Scenario mask partitioning & `0%`/`100%` short-circuiting:**
   - Tracks `remainingMask` (`UNCERTAIN_SCENARIO_COUNT` bits, initialized to all `1`s, or inherited from an enclosing uncertain `if` branch).
   - For each branch $k$ with condition mask $M_k$, its active slice is $B_k = \text{remainingMask} \mathbin{\&} M_k$, and $\text{remainingMask} \leftarrow \text{remainingMask} \mathbin{\&} \neg M_k$ (with `{% else %}` receiving the final `remainingMask`).
   - **Dead-branch & certainty fast path:** Any branch with $|B_k| = 0$ (`0%` probability) is **never executed** (preventing side effects or division-by-zero in dead branches). If a single branch captures all `UNCERTAIN_SCENARIO_COUNT` (`2,520`) scenarios (`100%`), `RhizomeIfTag` executes that branch directly in the parent scope and emits plain unwrapped Markdown with zero `[!uncertain]` chrome.
2. **Copy-on-write variable overlays & flat union provenance muxing:**
   - Active branches (`0 < |B_k| < UNCERTAIN_SCENARIO_COUNT`) execute against isolated copy-on-write variable overlays (and are forbidden from running mutating one-time tags `{% target %}`, `{% frontmatter %}`, `{% prompt %}`, or `{% suggest %}`, which fail Pass 2 with an actionable diagnostic if reached under an uncertain split).
   - At `{% endif %}`, any variable assigned in one or more active branches (defaulting unassigned scenarios to the pre-`if` variable value or `null`) is **muxed scenario-by-scenario** across $B_k$ into a single `Uncertain` value carrying **flat union provenance** across all branch conditions and assigned branch expressions (`conds.sources ∪ activeExprs.sources`).
3. **Block-level `[!uncertain]` callout vs. inline/table split pill:**
   - If active branches emit only whitespace/`0` characters (e.g., pure `{% assign %}` blocks), `RhizomeIfTag` emits `""`.
   - **Block-level context** (start of line outside GFM tables): Emits consecutive foldable Obsidian callouts for each non-empty active branch—ordered in authoring order, using `[!uncertain|true]+` (expanded by default, green `--color-green-rgb`) when branch share `>= 50%` and `[!uncertain|false]-` (collapsed by default, orange `--color-orange-rgb`) when `< 50%`:
     ```markdown
     > [!uncertain|true]+ 82% — .finish <= 2027-03-15
     > On track for spring launch.
     >
     > [!uncertain|false]- 18% — otherwise
     > Needs scope trim or 2-week buffer.
     ```
     `styles.css` styles `.callout[data-callout="uncertain"][data-callout-metadata="true"]` with `--callout-icon: lucide-check` and `--callout-color: var(--color-green-rgb)`, and `.callout[data-callout="uncertain"][data-callout-metadata="false"]` with `--callout-icon: lucide-x` and `--callout-color: var(--color-orange-rgb)` (matching `.rhizome-cmp` pass/fail check and cross geometry while reserving error red strictly for syntax/runtime diagnostics). Any inner `{% cursor %}` UTF-16 offsets inside an active branch in one-time mode shift by the exact callout header length plus `+2` per non-empty body line (`+1` per blank `>` line), matching `{% callout %}`.
   - **Mid-line or GFM table-cell context:** Emits a single-line, `\n`-free, `|`-safe `<span class="rhizome-uncertain-inline">...</span>` split pill in reactive mode (`isReactive === true`, pairing each `<pct>%` badge with a `12×12` Lucide `check` SVG when `share >= 0.50` or `x` SVG when `< 0.50`), or a canonical `` `◊ ... | choose: "...", "..."` `` code span in one-time mode (`isReactive === false`, with `docs/spec/Template Syntax.md` §3.3's scanner-backed output finalizer automatically escaping unescaped `|` $\to$ `\|` when placed on a GFM table row outside fenced code blocks).

### 4.6 Independent Epistemic Spawning (`| spawn`) & Concrete Random Picking (`| draw`)

```liquid
{{ <SourceExpr> | spawn [: <CountExpr>] }}
{{ <SourceExpr> | draw [: <CountExpr>, replace: <BoolExpr>] }}
```

1. **Vocabulary & semantic orthogonality (`| spawn` = independent `Uncertain` instance(s); `| draw` = concrete array pick(s)):**
   - **`| spawn`** stays strictly inside Rhizome's deterministic `N = UNCERTAIN_SCENARIO_COUNT` (`2,520`)-scenario QMC domain (`SplitMix64(xxhash64(seedTuple))`, zero wall-clock or nondeterministic calls):
     - Without `<CountExpr>` (`{{ x | spawn }}`), spawns **1** fresh statistically independent `Uncertain` Drop from `<SourceExpr>` shuffled via `nextUncertainLocalOrInlineSeed(ctx, filterAstIdentity)` (`hitCount++` on each evaluation inside `{% for %}` or `(1..M) | map:`), allowing named variables (`{% assign ~5%, 8%, 12%~ as annualReturn %}`) and `@import`ed distributions to spawn independent realizations without triggering the `N * x` Clone Trap.
     - With `<CountExpr>` (`{{ x | spawn: N }}`), evaluates finite integer $N \in [0, 10000]$ (`MAX_RANGE_STEPS`; rejecting `Uncertain` or non-integer counts in Pass 1 / Pass 2 with an actionable hint), returning `[]` when $N = 0$ (or when `<SourceExpr>` is vacuous) and an `Array(N)` of $N$ mutually independent `Uncertain` spawns (`hitCount = 0 .. N-1` sharing the `| spawn` AST site key so `| drivers` groups the portfolio as **`[[Note|<name> (N independent items)]]`** with `items = N`).
   - **`| draw`** picks concrete element(s) uniformly at random from `<SourceExpr>`—treating any `Uncertain*` Drop directly as its underlying `UNCERTAIN_SCENARIO_COUNT`-element (`2,520`-element) scenario array (`sampleAt(idx)`), any safe-integer `NumericIntervalDrop` `a..b` as `[a, a + 1, ..., b]`, any `Array` as a shallow positional list, and any non-null scalar `x` as a `1`-element list `[x]`:
     - **With vs. without replacement (`replace: <BoolExpr>`, default `true`):**
       - When `<CountExpr>` is omitted (`{{ x | draw }}`), picks `1` element uniformly at random (`replace:` has no effect on a single pick, though non-boolean `replace:` values still validate cleanly).
       - When `<CountExpr>` ($N \in [0, 10000]$) is supplied with `replace: true` (default), returns `Array(N)` of $N$ independent uniform picks **with replacement** (`[]` when $N = 0$ or when the source pool is empty).
       - When `<CountExpr>` ($N \ge 1$) is supplied with `replace: false`, picks $M = \min(N, L)$ distinct indices **without replacement** from the $L$-element pool via partial cryptographic Fisher–Yates shuffle (`items | draw: (items | size), replace: false` performs an unbiased full shuffle; when $N > L$ and $L > 0$, clamps gracefully to all $L$ available items in random order and emits a non-blocking `Things to Check` notice in `rhizome-sample` noting that `Count` exceeded available items).
     - **Shallow pick, `null`-slot preservation, & explicit rounding:**
       - **Shallow pick:** On an `Array` (`[10, ~20, 30~, "note"]`), `| draw` returns the chosen slot's value directly as stored without recursively collapsing nested `Uncertain` Drops or arrays.
       - **`null` slots preserved; top-level vacuous short-circuit:** Top-level `null` / `undefined` / `[]` (`null | draw` or `[] | draw`) has pool length `0` and returns `null` (`[]` when `<CountExpr>` is given), whereas `null` elements _inside_ a non-empty array (`[10, null, 20] | draw`) are valid slots with full `1/L` probability.
       - **Unrounded raw scenarios:** Drawing from an `Uncertain*` Drop returns exact `sampleAt(idx)` (`Float64Array` element snapped only if `quantumPrecision !== null` on `UncertainNumber`, `DurationDrop` in `day` or `ms` on `UncertainDuration`, `TemporalDrop` on `UncertainTemporalInterval`, `NumericIntervalDrop` on `UncertainNumericInterval`, or `boolean` on `UncertainBoolean`); rounding/formatting remains strictly under the author's control (`{{ ~10, 20~ | draw | round: 2 }}`).
2. **Input behavior matrix across `| spawn` and `| draw`:**

   | `<SourceExpr>` Input                                                            | `\| spawn` (`0` pos args)                                                                                                                                                                                                    | `\| spawn: N` ($N \ge 1$)                                                                      | `\| draw` (`0` pos args)                                                                       | `\| draw: N [, replace: true\|false]` ($N \ge 1$)                                                                       |
   | :------------------------------------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------- |
   | **`Uncertain*` Drop** (`~8, 12, 20~`, `chapterWords`, `~75%~`)                  | `1` fresh independent QMC shuffle of `<SourceExpr>` (`hitCount++`, preserving formatting & leaf provenance)                                                                                                                  | `Array(N)` of $N$ independent QMC shuffles (`items: N` in `\| drivers`)                        | `1` concrete CSPRNG pick `sampleAt(i)` from its `UNCERTAIN_SCENARIO_COUNT` (`2,520`) scenarios | `Array(N)` with replacement, or `Array(min(N, UNCERTAIN_SCENARIO_COUNT))` distinct scenario picks when `replace: false` |
   | **Safe-Integer `NumericIntervalDrop` `a..b`** (`1..6`, `1..20`, `1..100`)       | Flat discrete uniform `UncertainNumber` over `{a, ..., b}` (`quantumPrecision: 0`, stratified QMC shuffle; exact `0`-remainder counts when `b - a + 1` divides `2,520`, owning TTRPG dice & discrete uniform ranges cleanly) | `Array(N)` of $N$ independent discrete uniform `UncertainNumber`s (`items: N` in `\| drivers`) | `1` unbiased CSPRNG integer in `[a, b]`                                                        | `Array(N)` integers in `[a, b]`, or `Array(min(N, b - a + 1))` distinct integers when `replace: false`                  |
   | **Non-Integer `NumericIntervalDrop` `1.5..4.5`**                                | Pass-2 error with hint: `Use integer endpoints '1..5' for a discrete uniform range, or '~1.5, 4.5~' for a 90% continuous uncertain range.`                                                                                   | Same actionable error + hint                                                                   | Same actionable error + hint                                                                   | Same actionable error + hint                                                                                            |
   | **Non-Empty `Array` `[x_0, ..., x_{L-1}]`**                                     | **Empirical Bootstrap** across non-vacuous quantitative/boolean elements (`string[]` / `VaultQueryMatch[]` / nested `[[...]]` fail closed to `null` with actionable `\| map:` / 2D hint)                                     | `Array(N)` of $N$ independent bootstrap `Uncertain` Drops (`items: N` in `\| drivers`)         | Shallow uniform CSPRNG pick `arr[m]` across all $L$ slots (including `null`s)                  | `Array(N)` shallow picks with replacement, or `Array(min(N, L))` distinct-index shallow picks when `replace: false`     |
   | **Crisp Non-Null Scalar** (`42`, `"hi"`, `5d`, `2027-03-15`, `true`, `{}`)      | `<SourceExpr>` unchanged (**Lifting Law**)                                                                                                                                                                                   | `Array(N)` `[x, ..., x]` (`150 \| spawn: 12 \| sum == 1800`)                                   | `<SourceExpr>` unchanged (`1`-element pool `[x]`)                                              | `Array(N)` `[x, ..., x]` when `replace: true`; `[x]` (`min(N, 1)`) when `replace: false`                                |
   | **Top-Level Vacuous / Empty** (`null`, `undefined`, `[]`; plus `""` on `spawn`) | `null`                                                                                                                                                                                                                       | `[]`                                                                                           | `null` (`"" \| draw` treats `""` as scalar `""`; `null` / `undefined` / `[]` $\to$ `null`)     | `[]` (`"" \| draw: N` treats `""` as `1`-element scalar pool)                                                           |

3. **CodeQL-clean Web Crypto CSPRNG, cache lifecycle stability, & export purity:**
   - **Zero `Math.random()`, zero `node:crypto` (`@core/uncertain/csprng.ts`):** `Math.random()` is banned across `src/**` (enforced mechanically by `eslint.config.mts` `no-restricted-properties` and `scripts/check-code-health.mjs`) so CodeQL `js/insecure-randomness` never fires, and `node:crypto` is never imported (`isDesktopOnly: false`). `csprng.ts` draws unbiased bounded integers in `[0, bound)` from a `Uint32Array(16)` (`64`-byte) buffer filled via `globalThis.crypto.getRandomValues(...)` (native across Desktop Electron, iOS WebKit, Android WebView, and Node 20+ Vitest) using modulo-bias-free Lemire multiplication rejection, with an optional `randomValues?: (buf: Uint32Array) => void` hook on `TemplateRuntimeContext` strictly for deterministic unit, property, and soak-oracle replay.
   - **Cache-aligned reactive stability (fenced blocks & Live Preview `` `◊` `` spans):**
     - Fenced `rhizome` and `rhizome-sample` codeblocks follow normal `CodeBlockRenderCache` + `ActiveQueryRoster` lifecycle: `| draw` values stay stable across scrolling, tab switches, and Reading $\leftrightarrow$ Live Preview toggles, re-drawing only when the block source or an upstream query / `this` / `@import` dependency digest changes.
     - Inline `` `◊ ...` `` Live Preview decorations (`InlineHostResolver` / `rhizome-inline-live-preview.ts`) memoize evaluated inline output in a `BoundedLruMap` keyed on `(sourcePath, spanExpr, hostAndImportDigest)` so unrelated prose edits elsewhere in the note or cursor-enter/leave transitions do not cause `` `◊ ... | draw` `` widgets to flicker on every keystroke.
   - **`{% export %}` purity guard:** Because `ExportValueCache` requires deterministic headless-vs-mounted parity (`Exports and Imports.md` §4.2), calling `| draw` inside an exporting codeblock (`hasExport === true` / `exportSeedKey !== null`) fails Pass 1 / Pass 2 with an actionable hint: `Use '| spawn' inside '{% export %}' blocks to export deterministic distributions, and '| draw' where you consume or insert them.`

---

## 5. Visualizations & Mode-Aware Emission (`TemplateTargetState.isReactive`)

### 5.1 Strict Monotone Theme Push-Down, Plain-Language Copy, Lucide Iconography, & Multi-Cluster Density Rules

1. **Zero hardcoded colors, zero emojis, unified Lucide vector icons, & plain-English copy:**
   - Generated SVG and HTML markup never contains `#hex` or literal `rgb()` values and never uses Unicode emoji characters.
   - Positive / `>= 50%` comparison and branch accents bind to `var(--text-success)` and `rgb(var(--color-green-rgb))` (`rgba(var(--color-green-rgb), <alpha>)`); negative / `< 50%` comparison and contingency branch accents bind to `var(--text-warning)` and `rgb(var(--color-orange-rgb))` (`rgba(var(--color-orange-rgb), <alpha>)`), reserving `--text-error` / `--color-red-rgb` strictly for genuine syntax and runtime errors; neutral curves, `| drivers` two-opacity bars, and axes bind to `var(--interactive-accent)`, `var(--text-accent)`, `var(--text-muted)`, `var(--text-faint)`, and `var(--background-modifier-border)`.
   - **Unified `24×24` Lucide stroke geometry across all rendered HTML/SVG surfaces:** Rather than mixing font-dependent Unicode glyphs (`✓︎`, `✕︎`, `↑`, `↓`, `◂`, `▸`) in DOM markup, reactive badges, charts, split pills, and driver cards share canonical `24×24` (`stroke="currentColor" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"`) Lucide vector strokes (`check`, `x`, `arrow-up`, `arrow-down`, `chevron-left`, `chevron-right`, `split`), paired with `--callout-icon: lucide-check` / `lucide-x` on `[!uncertain]` callouts. Plain text and Unicode remain strictly in HTML attributes (`aria-label`, `title`) and one-time Markdown tables, while `·` and `—` separators remain plain typography.
   - **Plain-language copy (zero statistical jargon, zero `"likely"`, zero `~` approximation prefixes):** Rendered UI strings, tooltips, and `rhizome-sample` walkthroughs avoid academic notation (`P50`, `P(<= x)`, `P1..P99 viewport`, `Info ceiling`, `Variance share`, `Spearman`), never use the word `"likely"` (which collides with PERT's authoring mode on skewed curves and discrete uniform ranges), and never prefix numbers with `~` (which collides with Rhizome `~...~` syntax and CommonMark `~~` strikethrough). Copy anchors consistently on **`90% range`**, **`50/50`** (for the median / coin-flip split), and **`clusters`** (for multi-modal regimes).
2. **Within-cluster KDE bandwidth, `>= 1%` lollipop spikes, & multi-cluster regime detection:**
   - Density sparklines and `| plot` curves evaluate strictly over the observed sample support `[sorted[0], sorted[UNCERTAIN_SCENARIO_COUNT - 1]]` using boundary-reflected binned KDE (`32` bins for inline sparklines, `64` bins for `| plot`) so density curves **never** bleed below `min|` or above `|max`.
   - Any boundary or interior point mass concentrating **`>= 1%`** of scenarios (`>= 26` of `2,520` samples at an exact value, i.e. `Math.ceil(0.01 * UNCERTAIN_SCENARIO_COUNT)`, such as `min|` or `|max` clamping walls) is separated out before smooth binning and rendered as a crisp vertical stem + circle **lollipop spike** proportional to its mass share.
   - **Gap-immune within-cluster KDE bandwidth:** Because global standard deviation and global `P75 - P25` bridge across empty valleys on bimodal `50/50` mixtures (oversmoothing separated regimes), `computeUncertainKde` bounds Silverman's scale by a sliding `25%`-window quantile-spacing estimator ($\min_k (s_{k + \lfloor 0.25 m \rfloor} - s_k) / 0.6745$, safeguarded against degenerate sub-clusters) so separated clusters resolve cleanly on both `32`-bin sparklines and `64`-bin `| plot` charts without turning unimodal curves spiky.
   - **Prominence-based multi-cluster detection (`clusters` & `hollowMiddle`):** On the `64`-bin smoothed density (plus separated interior point-mass spikes), `computeUncertainKde` identifies salient clusters when `2+` local maxima clear height `>= 0.20 * maxDensity`, intervening valley drop `(minPeak - valley) / minPeak >= 0.35`, and basin scenario share `>= 10%` (`>= 252` scenarios, `0.1 * UNCERTAIN_SCENARIO_COUNT`), reporting each cluster's basin `center` (local `50/50` median within that basin) and `share`, plus `hollowMiddle === true` when `clusters.length >= 2` and continuous density at `P50` falls below `0.20 * maxDensity`.
   - **Heavy-tail / quotient axis guard:** When `sorted[UNCERTAIN_SCENARIO_COUNT - 1] - sorted[0] > 10 * (p95 - p5)` (or `> 4 * (p99 - p1)`), the horizontal axis clamps its viewport to `[p1, p99]` with Lucide `chevron-left` / `chevron-right` edge indicators and a `Zoomed to middle 98%` header badge while keeping full-sample `Low` (`P5`), `50/50` (`P50`), and `High` (`P95`) labels exact.
3. **HTML/attribute escaping & `| dist` / `| cmp` sketch validation + bimodal CDF preservation:**
   - Every dynamic or vault-derived text string interpolated into reactive HTML or SVG markup (`title:`, note paths, `data-href`, `aria-label`, and `[[Note Path|displayName]]` anchor text across `.rhizome-dist`, `.rhizome-cmp`, `.rhizome-plot`, `.rhizome-uncertain-inline`, and `| drivers` cards) **must** escape `&`, `<`, `>`, `"`, and `'`; SVG geometry attributes (`d`, `x`, `y`, `width`, `height`, `viewBox`) serialize finite formatted numbers only.
   - `32`-byte Base64 sketches (`uncertain-sketch.ts`) pack `9` interior `11`-bit (`0..2047`, `< 0.05%` span error) quantile knots (`[p1, p5, p10, p25, p50, p75, p90, p95, p99]`), `11`-bit `auxNorm` (encoding interval width when `hasIntervalWidth === true`, bimodal split probability `pJump` when `hasBimodalJump === true` via sentinel `minWallPct === 127` when `minWallPct === 0`, or normalized sample mean otherwise), `7`-bit `minWallPct` + `7`-bit `maxWallPct`, `isPercent`, `subGrain`, and `hasIntervalWidth`, preserving exact `44`-char Base64 compatibility with existing vault sketches while reconstructing sharp bimodal CDF jumps across `[p10, p90]`.
   - Hydration filters `| dist` and `| cmp` treat Base64 strings and keyword arguments as untrusted input: `| dist` requires an exact `44`-character Base64 string decoding to `32` bytes, `Number.isFinite` on all quantiles and spike masses, monotonic ordering across all `11` interior knots, wall spike shares in `[0, 1]` with sum `<= 1`, and `domain` / `unit` drawn from closed allowlists; `| cmp` requires finite `[0, 1]` proportions on input and `early:`/`late:`/`both:` with total `<= 1 + 1e-6`. Any malformed or out-of-range input fails closed to `null` (`""` output) with a non-blocking Pass-2 `TemplateDiagnostic`.

### 5.2 Default Inline Rendering (`{{ x }}`), Base64 Hydration (`| dist`, `| cmp`), & `| words`

| Value Type                                                                                         | Reactive Mode (`isReactive === true`, codeblocks & `` `◊` ``)                                                                                                                                                                                                                                                                                                                                            | One-Time Mode (`isReactive === false`)                                                                                                                                                                                                                                                                             |
| :------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UncertainNumber` / `UncertainDuration` / `UncertainTemporalInterval` / `UncertainNumericInterval` | Single-line `<span class="rhizome-dist" role="img" title="<plainSummary>" aria-label="<plainSummary>"><span class="rhizome-dist-range"><p5> .. <p95></span><svg class="rhizome-sparkline" width="70" height="14" viewBox="0 0 70 14">...</svg></span>` (`90% range: <p5> to <p95> · 50/50: <p50>`, appending `· <K> clusters near ...` when `clusters.length >= 2`; zero `\n`, zero `\|`).               | Self-contained `` `◊ "<44-char-base64>" \| dist: "<domain>"[, unit: "<unit>"]` `` inline code span (`32`-byte packed binary quantile sketch; `\| table` and `Template Syntax.md` §3.3's scanner-backed output finalizer automatically escape unescaped `\|` on GFM table rows).                                    |
| `UncertainBoolean`                                                                                 | Single-line `<span class="rhizome-cmp rhizome-cmp-pass\|fail" role="img" title="<P>% odds" aria-label="<P>% odds"><span class="rhizome-cmp-pct"><P>%</span><svg class="rhizome-cmp-icon" ...>...</svg><svg class="rhizome-microbar" width="50" height="12" viewBox="0 0 50 12">...</svg></span>` (`check` / `x` Lucide stroke + `4`-segment stacked bar: `match`, `earlyOnly`, `lateOnly`, `spansBoth`). | Self-contained `` `◊ <match> \| cmp: early: <e>, late: <l>, both: <b>` `` inline code span (omitting zero-valued optional kwargs, e.g. `` `◊ 82% \| cmp` `` when `late == 18%`; `\| table` and `Template Syntax.md` §3.3's scanner-backed output finalizer automatically escape unescaped `\|` on GFM table rows). |

- **`0` words in `| words` & `| content` idempotence:** `| words` (`segmenter-filters.ts`) strips `.rhizome-dist`, `.rhizome-cmp`, and `.rhizome-uncertain-inline` `<span ...>...</span>` fragments (replacing with `' '`) alongside `.rhizome-icon` so prose word counts add `0` words per uncertain badge. Under one-time `| content` (`isReactive === false`), host-relative `` `◊ .estimate` `` resolves against the source note into `` `◊ "<base64>" | dist: ...` ``, and already-hydrated `| dist` / `| cmp` spans re-emit idempotently without dumping raw `<svg>` paths into vault Markdown.

### 5.3 Block-Level Distribution & Fan/Funnel Trajectory Charts (`| plot` & `| fan`)

```liquid
{{ <UncertainExpr> | plot [: title: <StrExpr>, target: <Expr>, explain: <BoolExpr>] }}
{{ <SequenceExpr> | plot [: x: <Expr>, y: <Expr>, title: <StrExpr>, target: <Expr>, explain: <BoolExpr>] }}
```

1. **Input-dispatched single-distribution vs. multi-step fan/funnel chart (`plot-filter.ts`, `plot-svg-render.ts`, `plot-fan-render.ts`):**
   - **Single `Uncertain` input (`{{ finishDate | plot }}`):** Renders the `64`-bin KDE density + shaded `50%` (`P25..P75`) / `90%` (`P5..P95`) bands + `>= 1%` wall lollipop spikes + multi-cluster badge chart (or 4-bucket horizontal bars on `UncertainBoolean`; `x:` and `y:` are rejected on scalar `Uncertain` inputs with an actionable hint).
   - **Sequence / trajectory input (`Array` or integer `NumericIntervalDrop` with `2 <= K <= 256` non-vacuous steps, e.g. `query.chapters | sort: .chapter | cumulative: sum: .days as elapsed | plot: x: .chapter, y: .elapsed`):**
     - **`y:` resolution:** Evaluates `y: <Expr>` per item when supplied; when `y:` is omitted on an array of `Uncertain` / crisp scalar values (`chapterWords | spawn: 12`), reads `@item` directly; when `y:` is omitted on plain records, auto-selects the sole `Uncertain` own property if unambiguous and otherwise fails Pass 2 with an actionable hint naming the candidate keys (`Pass 'y: .<key>' to choose which field '| plot' charts.`). Crisp scalar steps lift cleanly (`p5 = p25 = p50 = p75 = p95 = val`); all steps must share a homogeneous continuous domain (`number`, `percent`, `duration`, or `temporal`), capping >`256` steps via even endpoint-preserving stride (`K <= 256`) and degrading `K == 1` cleanly to single-distribution `| plot`.
     - **`x:` resolution:** Evaluates `x: <Expr>` per item when supplied (formatting `TemporalDrop`, `DurationDrop`, `number`, or `string` step labels, and spacing horizontal X coordinates proportionally on monotonic numeric/temporal axes or evenly on categorical labels); defaults to `1`-based step numbers `1..K` when omitted.
   - **Reactive density mode (`isReactive === true`, single `Uncertain`):**
     - Renders a responsive block-level `<div class="rhizome-plot">` card mounted with a lightweight child `MarkdownRenderChild` (`activeRenderChild.addChild(...)`) for interactive hover/touch inspection:
       - **Plain-language header & multi-cluster badge:** Displays `90% range: <low> .. <high> · 50/50: <mid>` (plus `· <P>% on or before <target>` for temporal targets or `· <P>% at or under <target>` for numeric/duration targets), and—whenever `clusters.length >= 2`—renders a `.rhizome-plot-cluster-badge` pill prefixed with Lucide `split` (`<K> clusters, near <c1> (<s1>%) or <c2> (<s2>%)`).
       - **Guides, bands, & hollow-middle muting:** `64`-bin boundary-safe density curve + shaded `90%` (`P5..P95`) and `50%` (`P25..P75`) bands + vertical guides labeled `Low: <p5>`, `50/50: <p50>` (styled with `.is-hollow` muted opacity when `hollowMiddle === true` so a `50/50` line in an empty valley never masquerades as a cluster peak), and `High: <p95>` + `>= 1%` wall lollipop spikes.
       - **Boolean `| plot` & `target:` overlays:** On `UncertainBoolean`, renders plain-English horizontal bars (`Meets condition`, `Too low / early`, `Too high / late`, `Spans both sides` with header `Yes: <P>% · No: <100-P>%`). When `target:` is passed on a continuous plot, overlays the acceptance zone in `--color-green-rgb` and tail zone in `--color-orange-rgb`.
       - **Plain-English interactive scrub readout:** Idle prompt reads `Drag or hover across chart to check odds at any point`; scrubbing displays `At <x>: <le>% chance of <x> or less · <ge>% chance of more` (or `At <date>: <le>% chance on or before · <ge>% after` on temporal plots) without mutating DOM layout outside the SVG overlay.
   - **Reactive fan/funnel mode (`isReactive === true`, sequence input):**
     - Renders `<div class="rhizome-plot rhizome-plot-fan" data-rhizome-plot-fan="<escapedPayload>">` in the identical monotone `--interactive-accent` palette:
       - **Funnel geometry:** Outer lighter `90%` polygon (`P5[0..K-1]` forward, `P95[K-1..0]` reverse; `.rhizome-plot-band-90`), inner darker `50%` polygon (`P25[0..K-1]` forward, `P75[K-1..0]` reverse; `.rhizome-plot-band-50`), and solid `2px` `50/50` median trajectory polyline (`P50[0..K-1]`; `.rhizome-plot-curve`), with subtle Y-axis ticks (`Low`..`High` span) and non-overlapping X-axis step labels (start, interior ticks, end).
       - **Header & optional horizontal `target:` threshold line:** Header summarizes the final horizon (`End (<xLast>): <p5Last> .. <p95Last> · 50/50: <p50Last>`, plus crossing summary when `target:` is supplied, e.g. `· 50/50 crosses <target> by <xCross>`). When `target:` is passed, draws a crisp horizontal target line across the funnel and shades the `50/50` crossing marker.
       - **Step-snapping interactive crosshair:** Hovering or dragging snaps to the nearest step $t \in [0, K)$ (highlighting `P5[t]`, `P50[t]`, `P95[t]` vertically) and updates `[data-plot-readout="true"]` to `At <x_t>: 90% range <p5_t> .. <p95_t> · 50/50: <p50_t>` (appending `· <pct_t>% at or above/under <target>` when `target:` is set).
     - Supported in fenced `rhizome` / `rhizome-sample` blocks (and standalone block-line `` `◊ ... | plot` `` spans via `isBlockOutputStaging`).
2. **One-time mode (`isReactive === false`) & `| fan` hydration:**
   - **Single distribution:** Emits a self-contained **3-line frozen ` ```rhizome ` codeblock** wrapping `| dist` / `| cmp` (forwarding `target:`, `title:`, and `explain: true` when present):
     ````markdown
     ```rhizome
     {{ "<44-char-base64>" | dist: "duration", unit: "d" | plot: explain: true }}
     ```
     ````
   - **Fan/funnel series (`| fan` hydration filter):** Packs the $K$-step (`2 <= K <= 256`) trajectory (`xLabels`, global `yMin`/`yMax`, and `11`-bit quantized `(p5, p25, p50, p75, p95)` knots per step) into a compact versioned Base64 series payload validated by `"<base64>" | fan: "<domain>"[, unit: "<unit>"]` (sharing `| dist`'s closed allowlists, monotonicity checks, and fail-closed `FAN_HYDRATION_WARNING` contract, plus optional `| number: ...` formatting suffix), emitting a self-contained 3-line frozen ` ```rhizome ` block:
     ````markdown
     ```rhizome
     {{ "<fan-base64>" | fan: "number" | number: 0, currency: "USD" | plot: title: "Net worth funnel" }}
     ```
     ````

### 5.4 Sensitivity, Centered Tornado / Decision-Flip, & Decision Information Value (`| drivers`)

```liquid
{{ <UncertainExpr> | drivers [: top: <IntExpr>, title: <StrExpr>, versus: <AltExpr>, goal: "max" | "min", explain: <BoolExpr>] }}
```

1. **Single-pass Spearman rank correlation, input/outcome conditional deciles, & `versus:` EVPI / EVPPI:**
   - Given a target `UncertainNumber`, `UncertainNumericInterval`, `UncertainDuration`, `UncertainTemporalInterval`, or `UncertainBoolean` $Y$ and its retained lightweight leaf provenance descriptors (`m <= 64`, carrying optional `numberFormat?: UncertainNumberFormatDescriptor | null` stamped by `| number` or `{% assign %}`, and rematerializing each leaf's `Float64Array(UNCERTAIN_SCENARIO_COUNT)` vector $X_j$ on demand from its deterministic `seedTuple` + `UncertainSpec` or live cached variable/export reference):
     - **Loop / `| spawn` / closure AST-site grouping:** Multiple `hitCount` draws originating from the **same** AST site `(ownerName, exprOrdinal)` (for example, `chapterWords | spawn: 12 | sum`, `12` independent chapter estimates drawn inside a `{% for %}` loop or `| map:` closure, or `N` note-property occurrences aggregated across `query.<name>` under the same property key) are summed into a single composite driver vector $X_{\text{group}} = \sum_{h} X_{j,h}$ labeled **`"<name> (N independent items)"`** (`items = N`) so an `N`-item portfolio does not fragment into `N` noisy micro-bars. Individual named exports or variables remain distinct rows (`items = 1`).
     - **Qualified anonymous variable & export provenance:** When an `{% assign %}`, `{% mock %}`, or `{% export %}` expression draws from a single AST site created directly inside that binding (including dynamic bracket targets such as `assign (1..index | spawn) as dice[index]`, which resolve per-iteration canonical paths `dice.6`, `dice.12`, ...), its leaf takes `<varPath>` / `<exportPath>` (`buildCost`, `dice.6`). When a binding combines multiple distinct AST sites, any anonymous `~...~` or `| spawn` leaf created directly inside that binding is qualified as **`<varPath> (<expr>)`** (e.g., `annualRevenue (~800, 1500, 4000~)` and `annualRevenue (~15%, 30%~)`), while deeper already-named variables, note properties, and upstream imports preserve their existing names untouched.
     - Computes Spearman rank correlation $\rho_j = \operatorname{corr}(\operatorname{rank}(X_j), \operatorname{rank}(Y))$ across `N = UNCERTAIN_SCENARIO_COUNT` (`2,520`) scenarios, normalizing variance-contribution share as $s_j = \frac{\rho_j^2}{\sum_k \rho_k^2}$ (`0` when $\sum \rho_k^2 = 0$).
     - Computes **conditional outcome swing** around baseline outcome $Y_{\text{base}}$ (`Y.p50` for continuous outcomes; `Y.match` `%` odds for `UncertainBoolean`) **alongside each continuous driver's own bottom-decile (`driverLowScalar`) and top-decile (`driverHighScalar`) input averages** across $X_j$, formatting numeric baseline, `lowOutcome`, `highOutcome`, `swing`, and `evppi` labels through any attached target `| number` / `| round` descriptor (`target.formatScalarValue(...)`) and formatting `driverLow` / `driverHigh` through the leaf's own domain/formatter:
       - For continuous drivers $X_j$: `lowOutcome` and `driverLowScalar` are conditioned on $X_j$ in its bottom decile (`<= P10`, rendered in reactive cards with a `12×12` Lucide `arrow-down` SVG + `<low>` and native tooltip segment **`When low: <low>`**), and `highOutcome` and `driverHighScalar` are conditioned on $X_j$ in its top decile (`>= P90`, Lucide `arrow-up` SVG + `<high>`, tooltip segment **`When high: <high>`**).
       - For boolean drivers $X_j$: `lowOutcome` is conditioned on $X_j == \text{false}$ (Lucide `x` SVG + `<low>`, tooltip segment **`When false: <low>`**), and `highOutcome` is conditioned on $X_j == \text{true}$ (Lucide `check` SVG + `<high>`, tooltip segment **`When true: <high>`**).
       - **Bar-geometry left-to-right swing ordering:** In reactive cards, each row's swing readout and native `title` / `aria-label` tooltip order the two conditional endpoints **left-to-right to match the bar's horizontal outcome geometry**: low-then-high when `lowScalar < highScalar` (or `lowScalar == highScalar` with `polarity == "positive"`), and high-then-low when `highScalar < lowScalar` (or `lowScalar == highScalar` with `polarity == "negative"`). One-time GFM tables and `DriverRow` records retain fixed `If Low` / `If High` (`lowOutcome` / `highOutcome`) columns and fields.
     - **Optional Decision Information Value (`versus:` & `goal:`):**
       - Accepts `versus: <AltExpr>` on continuous targets (`UncertainNumber`, `UncertainNumericInterval`, `UncertainDuration`, `UncertainTemporalInterval`) with optional `goal: "max" | "min"` (defaulting to `"max"`; passing `goal:` without `versus:` or `versus:` on an `UncertainBoolean` fails closed with an actionable hint). When `<AltExpr>` is itself uncertain, its provenance leaves merge into the analyzed leaf set so Option B uncertainties are ranked alongside Option A.
       - Computes scenario net advantage $u[i] = Y[i] - A[i]$ (`goal: "max"`) or $u[i] = A[i] - Y[i]$ (`goal: "min"`), recording `defaultPickPrimary = (\bar{u} >= 0)` and `flipScenarioShare` (fraction of scenarios where the other option beats the default choice), exact `N = UNCERTAIN_SCENARIO_COUNT` (`2,520`) Expected Value of Perfect Information $\text{EVPI} = \max(0, \frac{1}{N}\sum_i \max(u[i], 0) - \max(\bar{u}, 0))$ (exact `0` whenever one option wins or ties in all `UNCERTAIN_SCENARIO_COUNT` scenarios), and per-driver Expected Value of Partial Perfect Information (`EVPPI_j`, clamped to `[0, EVPI]`) via exact 2-way conditioning for boolean drivers and tie-safe `20`-quantile-bin Strong–Oakley partitioning (`126` scenarios/bin = `UNCERTAIN_SCENARIO_COUNT / 20`) for continuous drivers.
       - When `versus:` is supplied, drivers sort descending by `evppi` first (tie-breaking on `share`, `|swing|`, and `driver` name), `row.evppi` holds a `number` (for numeric targets) or `DurationDrop` (for duration and temporal targets—expected time saved), and reactive cards display plain-English subtitles (`50/50: <base> vs. <alt> · Max value of knowing ahead: <EVPI>`, or `Max time saved by knowing ahead: <EVPI>` on duration/temporal targets) plus `.rhizome-drivers-evppi` pills (`Worth up to <evppi> to nail down first (<share>% of uncertainty)`, or muted `.rhizome-drivers-evppi-zero` with `0 — won't change which option wins on its own (<share>% of uncertainty)`). When `versus:` is omitted, drivers sort by `share` (`<share>% of total uncertainty comes from this factor`) and `row.evppi` is `null`.
2. **WikiLink provenance, shared 3-column grid, & centered Tornado spine:**
   - **Plain-English header subject stamp:** Card title defaults to **`What sways <subject> most`** (e.g., `What sways [[Project Plan|finishDate]] <= 2027-03-15 most` or `What sways [[Project Plan|totalDays]] most`), formatting the subject variable with a clickable `[[Note Path|varName]]` WikiLink whenever known from AST context. Subtitles read `50/50: <base>` on continuous Tornado cards (appending `· <K> clusters` when `clusters.length >= 2`) and `Overall odds: <base> · Dashed line = 50/50 tipping point` on boolean Decision-Flip cards.
   - **Consistent `[[Note Path|displayName]]` driver labels:** **Every** driver row—whether defined locally in the current note, read from a queried vault note's property, or pulled across notes via `{% import %}` / `@import`—renders its label as a clickable Obsidian internal link (`[[Note Path|displayName]]`, e.g., `[[Engineering Roadmap|apiRefactor]]` or `[[Chapter 04|estimate]]`) with a full-name `title` tooltip when truncated.
   - **Shared 3-column grid & centered Tornado spine (preserving `1:1` linear scale):**
     - `.rhizome-drivers-rows` lays out all rows on a **single shared 3-column CSS Grid** (folding cleanly at `<= 560px`) so every row's SVG track starts at the exact same pixel offset and has the exact same pixel width regardless of right-hand label width, keeping vertical reference lines plumb from top to bottom.
     - On continuous Tornado charts, the horizontal axis is centered symmetrically around $Y_{\text{base}}$: `[baseline - R, baseline + R]` where $R = 1.08 \cdot \max_e(|e_{\text{low}} - \text{baseline}|, |e_{\text{high}} - \text{baseline}|)$ (widened to include `versus:` when `|versus - baseline| <= 2 * maxSwing`), pinning the solid `50/50` spine dead-center at `x = 50%` while preserving exact `1:1` pixel-per-unit honesty on asymmetric left/right arms. On `UncertainBoolean` Decision-Flip charts, the axis spans `0%..100%` so the dashed `50/50` tipping line sits dead-center at `x = 50%`.
     - Bar segments from $Y_{\text{base}}$ to `highOutcome` (`.rhizome-drivers-seg-high`, `fill-opacity: 0.8`) and `lowOutcome` (`.rhizome-drivers-seg-low`, `fill-opacity: 0.35`) use `var(--interactive-accent)`, visibly flipping shades and Lucide `arrow-up`/`arrow-down` or `check`/`x` icons on inverse drivers.
3. **Composable `DriverRow[]` return value & `isReactive` output:**
   - Inside a pipeline (`{{ x | drivers | where: (share >= 10%) | table }}`), `| drivers` returns a symbol-tagged `DriverRow[]` array (`driver`, `link`, `share`, `rho`, `lowOutcome`, `highOutcome`, `swing`, `evppi`, `polarity`, `items`) untouched even if `explain: true` was passed.
   - When `DriverRow[]` reaches final template output directly (`{{ x | drivers }}`):
     - **Reactive mode (`isReactive === true`):** Emits the theme-styled HTML+SVG Tornado / Decision-Flip card (rendering clickable `internal-link` anchors on every `[[Note|name]]` subject and driver row), followed by the collapsed `> [!info]- How to read these drivers` callout when `explain: true`.
     - **One-time mode (`isReactive === false`):** Emits a clean GFM Markdown table (`| Factor | Share | Direction | If Low | If High | Swing |`, inserting `Value of Knowing` right after `Factor` when `versus:` is supplied) with clickable `[[Note Path|displayName]]` WikiLinks, followed by the collapsed `> [!info]- How to read these drivers` callout when `explain: true`.

### 5.5 Opt-In Reader Coaching Callouts (`explain: true` on `| plot` & `| drivers`)

Unlike `rhizome-sample`'s authoring-time `Template Walkthrough` and `Query <name>` debug plans, **`explain: true`** (default `false`) renders directly inside **both ` ```rhizome ` and ` ```rhizome-sample `** (and one-time templates) so any reader of the note can expand a plain-English walkthrough grounded in **that exact run's deterministic numbers**:

1. **Collapsed `[!info]-` callout & Live Preview click guard (`uncertain-explain-callout.ts`, `uncertain-plot-hydration.ts`):**
   - Appends `\n> [!info]- How to read this chart` (`| plot`) or `\n> [!info]- How to read these drivers` (`| drivers`) immediately below the chart or table.
   - `hydrateUncertainInteractiveElements` attaches a bubble-phase `mousedown`/`pointerdown`/`click` stop-propagation guard (preserving internal `a.internal-link` navigation) onto rendered `[!info]` callouts inside reactive codeblocks and block `` `◊` `` widgets so toggling the fold chevron in CodeMirror 6 Live Preview never collapses the parent block into raw source.
2. **Unitless number nudge (`<n> unit` / `<n> units`):**
   - Whenever an `UncertainNumber` leaf input (`driverLow` / `driverHigh`) or target outcome lacks an intrinsic or formatted unit—i.e., `isPercent === false` and its `UncertainNumberFormatDescriptor` carries neither `currency`, `style: "percent"`, nor an Intl `unit`—`explain: true` appends **`unit`** (when `|v| === 1`) or **`units`** (e.g., `8 units`, `1,200 units`), prompting the author to attach `| number: currency: "..."` (which propagates through `UncertainLeafSource.numberFormat` and immediately replaces `units` with `$8`!) or clarify the variable name. `DurationDrop`, `TemporalDrop`, `%`, and currency-formatted numbers never append `units`.
3. **Sequential `A -> Y; increased to B -> Z` phrasing & honest `versus:` / EVPPI gain copy (`| drivers: explain: true`):**
   - **Never** emits parallel zip-up sentences (`"When X goes from A to B, Y goes from C to D"`). Every driver bullet binds each input state directly to its conditional outcome in low-to-high reading order:
     - **Single continuous driver (`items === 1`):**
       `[[Note|driver]] near **<driverLow>** results in <subject> around **<lowOutcome>**; increased to **<driverHigh>**, it rises/drops/moves earlier/moves later to **<highOutcome>** (<share>% of total uncertainty).`
       When `polarity === 'negative'`, appends `_(because higher <driver> lowers/accelerates <subject>, the brighter bar segment sits on the left of the 50/50 center line)_`.
     - **Grouped portfolio driver (`items > 1`):**
       `Across all **<N> independent items** of [[Note|baseName]], a combined low run (**<driverLow>**) results in <subject> around **<lowOutcome>**; increased to **<driverHigh>**, it moves to **<highOutcome>** (<share>% of total uncertainty — separate items partially cancel each other out as fast and slow items offset).`
     - **Boolean event driver (`isBooleanDriver === true`):**
       `When [[Note|driver]] is **false**, <subject> lands around **<lowOutcome>**; when **true**, it moves to **<highOutcome>** (<share>% of total uncertainty).`
   - **Decision information value (`versus:` supplied — gain before choosing, never a spend budget or reality-changing claim):**
     - **Header Choice Summary:** States which option (`<subject>` vs. `<versus>`) wins on average today under current uncertainty, notes the percentage of scenarios (`flipScenarioShare`) where the other option wins instead, and states that eliminating **all** uncertainty before choosing stands to gain (or save, on duration/date targets) up to **`<EVPI>`** on average (`0` when one option already wins in every scenario).
     - **Positive driver EVPPI (`evppi > 0`):**
       `Eliminating the uncertainty in [[Note|driver]] **before choosing** between <subject> and <versus> stands to gain/save up to **<evppi>** on average (by letting you choose <altChoice> in the cases where <driver> makes <defaultChoice> worse).`
     - **Zero driver EVPPI (`evppi === 0`):**
       `For this choice against <versus>, there is **no gain** from reducing the uncertainty of [[Note|driver]] — even across this range, the better option stays the same.`
4. **Chart literacy walkthrough (`| plot: explain: true`):**
   - **Density chart:** Explains the `90% range` (`<p5>` to `<p95>`, `1`-in-`20` chance below `<p5>` and `1`-in-`20` above `<p95>`), the `50/50` split (`<p50>`), any `clusters` / hollow-middle gap (`hollowMiddle === true`, warning why `<p50>` sits in an empty gap between `<c1>` and `<c2>`), any `>= 1%` wall-clamp spikes, and—when `target:` is present—the exact `<le>%` green vs. `<gt>%` amber split at `<target>`.
   - **Boolean bar chart:** Explains the overall `Yes` vs. `No` odds and each non-zero failure bucket (`Too low / early`, `Too high / late`, `Spans both sides`).
   - **Fan/funnel trajectory chart:** Quotes the opening step (`<xFirst>: <p5First> .. <p95First>`, `50/50` at `<p50First>`) vs. the closing horizon (`<xLast>: <p5Last> .. <p95Last>`, `50/50` at `<p50Last>`), explains how the inner `50%` and outer `90%` funnels widen across steps as uncertainty accumulates, and—when `target:` is set—identifies the step/date window where the optimistic `90%` edge, `50/50` line, and conservative `90%` edge cross `<target>`.

### 5.6 `rhizome-sample` Restraint, Split-Cluster Alert, & Query-Sampling Skew Warning

1. **Zero unsolicited tornado charts:** `rhizome-sample` **never** injects unsolicited driver rankings or extra charts when the author did not write `| drivers` or `| plot`.
2. **Split-cluster `Things to Check` alert (`hollowMiddle === true`):** When a `rhizome-sample` render evaluates an uncertain value or chart (`{{ x }}`, `{{ x | plot }}`, `{{ x | drivers }}`, or `.p50`/`.mean` summary) whose continuous distribution splits into `2+` separated clusters with a hollow gap around `50/50` (`hollowMiddle === true`), `Template Walkthrough → Things to Check` emits a calm plain-English notice naming the cluster centers and shares and pointing to `| drivers` or an explicit target comparison.
3. **Collapsed sampling-skew warning callout:** Whenever a `rhizome-sample` preview evaluates `| estimate`, `| drivers`, or any `Uncertain` reducer/expression fed by a `query.<name>` that was **downsampled** (`sampledCount < fullCount`), `.rhizome-sample-preview-body` prepends a collapsed warning callout:
   ````markdown
   > [!warning]- Uncertain values in Sample preview are skewed by query sampling
   > Query `chapters` sampled `100` of `420` notes, so sums, `| estimate` ranges, and `| drivers` shares in this preview reflect the sample rather than all `420` notes (affecting [[Manuscript Tracker|totalDays]], [[Manuscript Tracker|finishDate]]). Switch to ```rhizome to evaluate full counts.
   ````

---

## 6. End-User Teaching & Documentation Requirements

When authoring Stage `5.5` and Stage `6.2` modular kebab-case reference and explanation pages (`uncertain-ranges-and-filters.md`, `calibrating-uncertain-ranges.md`, `independent-vs-shared-drivers.md`, and `reading-forecast-plots-and-drivers.md`) under `docs/user/` and `README.md` (governed by `.kilo/skill/user-documentation/SKILL.md`—kebab-case filenames, sentence-case headings, pillar-specific line and byte budgets, zero internal TypeScript/spec identifiers such as `UncertainSpec`, `QMC`, `Cantelli`, `Vose`, `4VL`, or `RhizomeIfTag`), user documentation **must** cover five pedagogical pillars:

1. **The 4-step positive `| estimate` & `| spawn` routine _before_ the 3 troubleshooting gotchas:**
   - Teach the repeatable positive habit first: (1) pick a **calendar-complete bucket** (such as `#weekly-writing` totals that naturally include `0`-word rest days) or completed deliverables (`#chapter and .status == "done"`), (2) filter to comparable items of the **same kind** first (`| where: not #interlude`), (3) pipe into `| estimate` with an immediate `| default: ~low, likely, high~` safety net so Day-1 projects work before `3` items exist, and (4) match units on the way out—dividing remaining words by weekly pace (`@today + (remainingWords / weeklyPace) * 1w`) or spawning independent unwritten items via **`chapterWords | spawn: remainingChapters | sum`** (never multiplying `N * oneItem`, and piping into `| cumulative | plot` when visualizing a widening funnel trajectory).
   - Only **after** instilling the positive routine, list the 3 unit-of-measure gotchas for troubleshooting strange forecasts:
     1. **The Missing-Zero Trap** (_forecast is ~2× too optimistic_): feeding session-only writing notes (skipping `0`-word rest days) into a `1d` calendar-day formula instead of calendar-complete `#weekly-writing` totals (`1w`).
     2. **The Clone Trap** (_forecast range is absurdly wide, such as `20d .. 90d`_): writing `10 * oneChapter` (locking all `10` remaining chapters into hitting worst-case together) instead of `oneChapter | spawn: 10 | sum`.
     3. **The Apples-and-Oranges Trap** (_outliers skew the curve_): mixing `600`-word prologues/interludes or partial vacation weeks with standard chapters/weeks without filtering via `| where:` first (plus brief reminders to keep `| default:` attached when `< 3` items exist and to switch from `rhizome-sample` to ` ```rhizome ` when `> 100` matching notes are sampled).
2. **Hubbard's 90% range calibration habit:**
   - Explain `~low, high~` and `~low, likely, high~` using Hubbard's equivalence-bet self-check (you should feel indifferent between winning a prize if the true value lands inside `low..high` vs. spinning a wheel with a `90%` win slice—avoiding overconfident `50%` gut intervals) and show when to add physical `min|` / `|max` walls (`~0|...~` when effort cannot be negative; `|100%~` when completion cannot exceed `100%`).
3. **The Domino Check (independent shuffles vs. shared-driver variables):**
   - Contrast summing `10` separate `~2d, 5d~` note properties or `chapterDays | spawn: 10 | sum` (where one slow chapter and one fast chapter partially cancel out, producing a sub-linear curved funnel on `| plot`) against extracting a shared root cause (`{% assign ~75000, 85000, 115000~ as words %}` or `@import.book2.words`) that pushes drafting, editing, and audio costs high together in the same scenario ("If one real-world cause could push two estimates high at the same time, make that cause its own variable and compute both from it").
4. **Reading the 5 `| drivers` visual patterns & `explain: true` coaching:**
   - Pattern 1 — **Steep drop-off (`1–2` top bars = `70%+`, tail of `< 3%` slivers):** Healthy model—focus measurement/planning strictly on the top `1–2` bars and stop spending energy refining `< 3%` slivers (Hubbard Rule 5).
   - Pattern 2 — **Flat comb of small equal bars + suspiciously tight overall `P5..P95` range:** **False Independence smell**—independent errors canceled out because a shared root domino was missed (apply the Domino Check; contrast with a single grouped `(N independent items)` row where portfolio volume genuinely governs).
   - Pattern 3 — **Single `~99%` giant bar on repeated work:** **Clone (`10 * x`) smell**—check whether repeated items were multiplied by one variable instead of summed independently via `| spawn: N | sum`.
   - Pattern 4 — **Shade-flipped inverse bar (brighter `when high` on the left, lighter `when low` on the right):** Increasing that input lowers/accelerates the outcome (expected when higher `weeklyPace` moves `finishDate` earlier—and an immediate **formula/unit-inversion bug detector** when an unexpected shade-flip reveals `*` typed instead of `/`).
   - Pattern 5 — **Decision-Flip bar straddling `50%` (or `versus:` EVPPI value of knowing vs. `0`):** Identifies the single input capable of tipping a likely outcome into unlikely—or, under `versus:`, distinguishes big bars that never change which option wins (`0` gain) from smaller bars that flip the winning choice—and show how `explain: true` translates any `| plot` or `| drivers` output into sequential plain-English `A -> Y; increased to B -> Z` notes right inside the rendered note.
5. **End-to-end writing-pace-to-deadline walkthrough:**
   - Anchor self-contained single-note and multi-note Reference and Explanation examples in a concrete Obsidian vault scenario forecasting a manuscript or project deadline from daily/chapter logs (`| spawn: N`, `| cumulative | plot`, `{{ finishDate | plot: explain: true }}`, and `{{ (finishDate <= deadline) | drivers: explain: true }}`).

---

## 7. Decision Records

### `I001` — Uncertain Value Representation, Vault Memory Footprint, & Query Execution

```mermaid
flowchart TD
  I001{{"(Rev 1.1)<br/>Issue: How should Rhizome represent and evaluate uncertain<br/>properties and expressions across a 20,000-note vault on<br/>desktop and mobile?"}}

  I001 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Analytic 4-tuple moments only;<br/>no scenario vectors"])
  I001 ip002@==> P002(["REJECTED<br/>(Rev 1.0)<br/>Persist Float64Array(2000) sample<br/>vectors per property in cache/IDB"])
  I001 ip003@==> P003(["REJECTED<br/>(Rev 1.0)<br/>48-byte UncertainSpec at rest + on-demand N=2000<br/>QMC vectors, quantile tables, and conservative pre-filter"])
  I001 ip004@==> P013(["ACCEPTED<br/>(Rev 1.1)<br/>48-byte UncertainSpec at rest + centralized<br/>UNCERTAIN_SCENARIO_COUNT = 2,520 (lcm 1..10) QMC vectors"])

  P002 win001@-- "wins over" --> P001
  P003 win002@-- "wins over" --> P002
  P013 win003@-- "wins over" --> P003

  P001 pro001@-- "+" --> P004["(Rev 1.0 - benefit)<br/>Tiny memory footprint and<br/>O(1) arithmetic on means"]
  P001 con001@-. "-" .-> P005["(Rev 1.0 - cost)<br/>Loses shared-variable correlation:<br/>x - x widens instead of cancelling to 0"]
  P001 con002@-. "-" .-> P006["(Rev 1.0 - cost)<br/>Cannot compute min/max, clamped walls,<br/>multi-modal choose, or Spearman | drivers"]

  P002 pro002@-- "+" --> P007["(Rev 1.0 - benefit)<br/>Exact scenario correlation, clamping,<br/>and rank sensitivity across arbitrary math"]
  P002 con003@-. "-" .-> P008["(Rev 1.0 - cost)<br/>20,000 properties * 16 KB = 320 MB RAM,<br/>crashing Obsidian Mobile on iOS"]

  P003 pro003@-- "+" --> P007
  P003 pro004@-- "+" --> P009["(Rev 1.0 - benefit)<br/>20,000 cached UncertainSpecs use < 1 MB<br/>with zero sample arrays at rest"]
  P003 pro005@-- "+" --> P010["(Rev 1.0 - benefit)<br/>Canonical quantile binary search and conservative<br/>Cantelli pre-filter settle WHERE scans in O(1)"]
  P003 pro006@-- "+" --> P011["(Rev 1.0 - benefit)<br/>Rename-invariant AST seeds and per-occurrence<br/>property seeds preserve both stability and independence"]
  P003 con004@-. "-" .-> P012["(Rev 1.0 - cost)<br/>Requires 40-step pert90 bisection, Lentz Beta,<br/>and 8-slot stack scratch arena"]
  P003 con005@-. "-" .-> P014["(Rev 1.1 - cost)<br/>N = 2,000 leaves non-zero remainder on<br/>d3, d6, d7, d9, d12 discrete | spawn"]

  P013 pro007@-- "+" --> P007
  P013 pro008@-- "+" --> P009
  P013 pro009@-- "+" --> P010
  P013 pro010@-- "+" --> P011
  P013 pro011@-- "+" --> P015["(Rev 1.1 - benefit)<br/>2,520 = lcm(1..10) stratifies d2..d10, d12,<br/>d20, 7d, 12mo, and 20 EVPPI bins with 0 remainder"]
  P013 con006@-. "-" .-> P012
  P013 con007@-. "-" .-> P016["(Rev 1.1 - cost)<br/>+26% per active QMC vector<br/>(20,160 B vs 16,000 B; 8-slot arena ~160 KB)"]

  P009 thus001@---> C001("(Rev 1.0)<br/>NormalizedDocumentCache stores only 48-byte UncertainSpecs (allowRelative: false)")
  P010 thus002@---> C002("(Rev 1.0)<br/>Cantelli short-circuits only when one-sided bound alone clears threshold; else sample")
  P011 thus003@---> C003("(Rev 1.0)<br/>Seeds hash AST/export or property occurrence identity, never distribution moments")
  P015 thus004@---> C004("(Rev 1.1)<br/>Single UNCERTAIN_SCENARIO_COUNT = 2,520 constant in uncertain-constants.ts governs all QMC vectors, masks, and scratch arenas")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I001 issue
  class P001,P002,P003 rejected
  class P013 accepted
  class P004,P005,P006,P007,P008,P009,P010,P011,P012,P014,P015,P016 argument
  class C001,C002,C003,C004 consequence
  class pro001,pro002,pro003,pro004,pro005,pro006,pro007,pro008,pro009,pro010,pro011 linkPro
  class con001,con002,con003,con004,con005,con006,con007 linkCon

  ip004@{ animate: true }
  pro007@{ animate: true }
  pro008@{ animate: true }
  pro009@{ animate: true }
  pro010@{ animate: true }
  pro011@{ animate: true }
  con006@{ animate: true }
  con007@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
  thus003@{ animate: true }
  thus004@{ animate: true }
```

### `I002` — 4VL Predicate Collapse Boundary & Confidence Threshold Syntax

```mermaid
flowchart TD
  I002{{"(Rev 1.0)<br/>Issue: How should an UncertainBoolean collapse in bare<br/>{% query %} and | where: / | reject: predicates?"}}

  I002 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Hidden >= 90% bare cutoff;<br/>11%..89% treated as FALSE"])
  I002 ip002@==> P002(["REJECTED<br/>(Rev 1.0)<br/>Map 10%..90% to a 5th 'UNCERTAIN'<br/>truth state dropped by both where and not"])
  I002 ip003@==> P003(["ACCEPTED<br/>(Rev 1.0)<br/>Symmetric >= 50% bare collapse + unspaced %<br/>literals + 40%-60% rhizome-sample notice"])

  P002 win001@-- "wins over" --> P001
  P003 win002@-- "wins over" --> P002

  P001 pro001@-- "+" --> P004["(Rev 1.0 - benefit)<br/>Matches 90% input calibration without<br/>writing an explicit threshold"]
  P001 con001@-. "-" .-> P005["(Rev 1.0 - cost)<br/>Breaks not symmetry: an 85%-likely note fails<br/>both .onTime and not .onTime, or flips to not"]

  P002 pro002@-- "+" --> P006["(Rev 1.0 - benefit)<br/>Never silently classifies coin-flip<br/>notes as crisp TRUE or FALSE"]
  P002 con002@-. "-" .-> P007["(Rev 1.0 - cost)<br/>Breaks | where: + | reject: partition law<br/>and expands 4VL truth tables everywhere"]

  P003 pro003@-- "+" --> P008["(Rev 1.0 - benefit)<br/>Preserves where/reject complement and<br/>a != b <=> not (a == b) across all probabilities"]
  P003 pro004@-- "+" --> P009["(Rev 1.0 - benefit)<br/>Unspaced 90% proportion literals make high-confidence<br/>checks self-documenting: (.due <= target) >= 90%"]
  P003 pro005@-- "+" --> P010["(Rev 1.0 - benefit)<br/>40%-60% Things to Check notice in rhizome-sample<br/>surfaces coin-flip matches without new settings"]
  P003 con003@-. "-" .-> P011["(Rev 1.0 - cost)<br/>Authors who want 90% schedule certainty<br/>must write >= 90% explicitly"]

  P008 thus001@---> C001("(Rev 1.0)<br/>Bare UncertainBoolean predicates collapse at >= 50% with exact not complement")
  P009 thus002@---> C002("(Rev 1.0)<br/>Unspaced <NumberLiteral>% lexes as n / 100 in both Query and Template")
  P010 thus003@---> C003("(Rev 1.0)<br/>Borderline 40%-60% notice fires only on bare filters, never on explicit % thresholds")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I002 issue
  class P001,P002 rejected
  class P003 accepted
  class P004,P005,P006,P007,P008,P009,P010,P011 argument
  class C001,C002,C003 consequence
  class pro001,pro002,pro003,pro004,pro005 linkPro
  class con001,con002,con003 linkCon

  ip003@{ animate: true }
  pro003@{ animate: true }
  pro004@{ animate: true }
  pro005@{ animate: true }
  con003@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
  thus003@{ animate: true }
```

### `I003` — Uncertainty Visualizations, Fan Trajectories, `explain: true` Coaching, & One-Time Hydration

```mermaid
flowchart TD
  I003{{"(Rev 1.3)<br/>Issue: How should uncertain distributions, trajectories,<br/>comparisons, sensitivity drivers, and reader explanations<br/>render across reactive views and one-time templates?"}}

  I003 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Emit raw multi-KB <svg> markup<br/>in both reactive and one-time modes"])
  I003 ip002@==> P002(["REJECTED<br/>(Rev 1.0)<br/>Auto-upgrade standalone {{ x }} lines to<br/>block charts and invent custom dist: prose syntax"])
  I003 ip003@==> P003(["REJECTED<br/>(Rev 1.0)<br/>Inline {{ x }} sparklines + explicit | plot and | drivers<br/>with green/orange polarity bars & fixed low-then-high labels"])
  I003 ip004@==> P012(["REJECTED<br/>(Rev 1.1)<br/>2-opacity --interactive-accent bars with uncentered axes,<br/>stats jargon, Unicode glyphs, and gap-blind Silverman KDE"])
  I003 ip005@==> P015(["REJECTED<br/>(Rev 1.2)<br/>Scalar-only | plot without sequence fan charts<br/>or in-note reader explanations"])
  I003 ip006@==> P019(["ACCEPTED<br/>(Rev 1.3)<br/>Within-cluster KDE + array-dispatched fan | plot + | fan,<br/>centered Tornado, and deterministic explain: true callouts"])

  P002 win001@-- "wins over" --> P001
  P003 win002@-- "wins over" --> P002
  P012 win003@-- "wins over" --> P003
  P015 win004@-- "wins over" --> P012
  P019 win005@-- "wins over" --> P015

  P001 pro001@-- "+" --> P004["(Rev 1.0 - benefit)<br/>Single code path with no hydration<br/>filters or sketch encoding"]
  P001 con001@-. "-" .-> P005["(Rev 1.0 - cost)<br/>Dumps multi-KB raw <svg> paths into vault<br/>Markdown and breaks | words and | content"]

  P002 pro002@-- "+" --> P006["(Rev 1.0 - benefit)<br/>Renders full density charts without typing<br/>| plot on standalone lines"]
  P002 con002@-. "-" .-> P007["(Rev 1.0 - cost)<br/>Surrounding prose edits unexpectedly flip<br/>inline badges into block charts; custom prefix pollutes syntax"]

  P003 pro003@-- "+" --> P008["(Rev 1.0 - benefit)<br/>{{ x }} is always compact inline; | plot and<br/>| drivers opt into block visuals explicitly"]
  P003 pro004@-- "+" --> P009["(Rev 1.0 - benefit)<br/>One-time ◊ | dist / | cmp spans, 3-line frozen plot<br/>codeblocks, and GFM driver tables stay clean in Source mode"]
  P003 pro005@-- "+" --> P010["(Rev 1.0 - benefit)<br/>Input-polarity --text-success / --text-warning bars<br/>visibly flip when inverse drivers accelerate outcomes"]
  P003 con003@-. "-" .-> P011["(Rev 1.0 - cost)<br/>Requires 32-byte Base64 quantile sketch codec<br/>and 0-word stripping in | words"]
  P003 con004@-. "-" .-> P013["(Rev 1.1 - cost)<br/>Green/orange input colors paint high-cost losses and<br/>missed deadlines green; unflipped labels contradict bar ends"]

  P012 pro006@-- "+" --> P008
  P012 pro007@-- "+" --> P009
  P012 pro008@-- "+" --> P014["(Rev 1.1 - benefit)<br/>Two-opacity --interactive-accent bars and left-to-right<br/>swing labels align with bar geometry without evaluative<br/>profit/loss color collisions"]
  P012 con005@-. "-" .-> P011
  P012 con006@-. "-" .-> P016["(Rev 1.2 - cost)<br/>Global IQR/std blurs bimodal gaps; per-row CSS grids<br/>zig-zag spines; P(<= x)/EVPI jargon & Unicode glyphs leak"]

  P015 pro009@-- "+" --> P008
  P015 pro010@-- "+" --> P009
  P015 pro011@-- "+" --> P014
  P015 pro012@-- "+" --> P017["(Rev 1.2 - benefit)<br/>Local 25%-window KDE & 11-knot sketch resolve multi-cluster<br/>splits and surface Lucide split alerts when 50/50 is hollow"]
  P015 pro013@-- "+" --> P018["(Rev 1.2 - benefit)<br/>Shared 3-col grid + [base-R, base+R] linear Tornado spine,<br/>plain 90%/50-50 copy, and 7-icon Lucide strokes unify UX"]
  P015 con007@-. "-" .-> P011
  P015 con008@-. "-" .-> P020["(Rev 1.3 - cost)<br/>Rejects | cumulative arrays on | plot and leaves uninitiated<br/>note readers without plain-English driver/EVPPI coaching"]

  P019 pro014@-- "+" --> P008
  P019 pro015@-- "+" --> P009
  P019 pro016@-- "+" --> P014
  P019 pro017@-- "+" --> P017
  P019 pro018@-- "+" --> P018
  P019 pro019@-- "+" --> P021["(Rev 1.3 - benefit)<br/>Sequence | plot renders widening 50%/90% fan funnels<br/>from | cumulative or | spawn: N with zero new chart filters"]
  P019 pro020@-- "+" --> P022["(Rev 1.3 - benefit)<br/>explain: true emits sequential A -> Y; B -> Z prose,<br/>unitless 'units' nudges, and honest pre-choice EVPPI gain"]
  P019 con009@-. "-" .-> P023["(Rev 1.3 - cost)<br/>Adds K-step | fan Base64 hydration codec and<br/>Live Preview callout fold-click propagation guards"]

  P008 thus001@---> C001("(Rev 1.0)<br/>| plot and | drivers are explicit block filters; rhizome-sample adds zero unsolicited charts")
  P009 thus002@---> C002("(Rev 1.3)<br/>isReactive === false emits 32-byte ◊ | dist / | cmp, frozen | dist / | fan plot blocks, and GFM driver tables")
  P014 thus004@---> C004("(Rev 1.1)<br/>Zero emojis or #hex colors; | drivers shades low/high via --interactive-accent opacity and orders swing labels left-to-right")
  P017 thus005@---> C005("(Rev 1.2)<br/>Prominent multi-cluster outcomes surface split badges on | plot and hollow-middle notices in rhizome-sample")
  P018 thus006@---> C006("(Rev 1.2)<br/>Centered Tornado spine, Lucide check/x/arrow/chevron/split strokes, and 'likely'-free 50/50 copy across all surfaces")
  P021 thus007@---> C007("(Rev 1.3)<br/>| plot dispatches scalar Uncertain to KDE density and sequence input to 50%/90% fan funnels")
  P022 thus008@---> C008("(Rev 1.3)<br/>explain: true appends collapsed [!info]- coaching in both rhizome and rhizome-sample while keeping DriverRow[] pure")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I003 issue
  class P001,P002,P003,P012,P015 rejected
  class P019 accepted
  class P004,P005,P006,P007,P008,P009,P010,P011,P013,P014,P016,P017,P018,P020,P021,P022,P023 argument
  class C001,C002,C004,C005,C006,C007,C008 consequence
  class pro001,pro002,pro003,pro004,pro005,pro006,pro007,pro008,pro009,pro010,pro011,pro012,pro013,pro014,pro015,pro016,pro017,pro018,pro019,pro020 linkPro
  class con001,con002,con003,con004,con005,con006,con007,con008,con009 linkCon

  ip006@{ animate: true }
  pro014@{ animate: true }
  pro015@{ animate: true }
  pro016@{ animate: true }
  pro017@{ animate: true }
  pro018@{ animate: true }
  pro019@{ animate: true }
  pro020@{ animate: true }
  con009@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
  thus004@{ animate: true }
  thus005@{ animate: true }
  thus006@{ animate: true }
  thus007@{ animate: true }
  thus008@{ animate: true }
```

### `I004` — Independent Epistemic Spawning (`| spawn`), Concrete Random Picking (`| draw`), & Integer `a..b` Parity

```mermaid
flowchart TD
  I004{{"(Rev 1.1)<br/>Issue: How should Rhizome separate independent epistemic<br/>instances from concrete random picks across distributions,<br/>arrays, and 1..N ranges without loops or Math.random()?"}}

  I004 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Imperative {% for %} accumulators only;<br/>reject 1..N in collection pipelines"])
  I004 ip002@==> P002(["REJECTED<br/>(Rev 1.0)<br/>Overload | draw for epistemic QMC or add<br/>gaming-specific keep/drop dice syntax"])
  I004 ip003@==> P003(["REJECTED<br/>(Rev 1.0)<br/>| spawn [: N] only; forbid concrete<br/>random picks from arrays or distributions"])
  I004 ip004@==> P013(["ACCEPTED<br/>(Rev 1.1)<br/>1..N sequence parity + QMC | spawn [: N]<br/>+ Web Crypto CSPRNG | draw [: N, replace:]"])

  P002 win001@-- "wins over" --> P001
  P003 win002@-- "wins over" --> P002
  P013 win003@-- "wins over" --> P003

  P001 pro001@-- "+" --> P004["(Rev 1.0 - benefit)<br/>Zero new filters; keeps core surface<br/>strictly minimal"]
  P001 con001@-. "-" .-> P005["(Rev 1.0 - cost)<br/>Named variables trap authors in 10 * x Clone Trap;<br/>(1..N) | map silently returns []"]
  P001 con002@-. "-" .-> P006["(Rev 1.0 - cost)<br/>Forces 5-line mutable {% for %} boilerplate<br/>for multi-item portfolios and funnels"]

  P002 pro002@-- "+" --> P007["(Rev 1.0 - benefit)<br/>Single verb for sampling"]
  P002 con003@-. "-" .-> P008["(Rev 1.0 - cost)<br/>'draw' implies pulling a concrete card rather than<br/>keeping an Uncertain distribution; dice DSL bloats scope"]

  P003 pro003@-- "+" --> P009["(Rev 1.0 - benefit)<br/>x | spawn: N | sum conveys same-distribution yet<br/>independent Uncertain instances"]
  P003 pro004@-- "+" --> P010["(Rev 1.0 - benefit)<br/>(1..N) works uniformly across for, map, pick, sum,<br/>and cumulative (Principle #10 & #11)"]
  P003 pro005@-- "+" --> P011["(Rev 1.0 - benefit)<br/>Math.random() ban keeps CodeQL permanently green"]
  P003 con004@-. "-" .-> P012["(Rev 1.4 - cost)<br/>Non-integer a..b ranges must emit an explicit hint<br/>to integer endpoints or 90% ~low, high~"]
  P003 con005@-. "-" .-> P014["(Rev 1.1 - cost)<br/>Cannot randomly pick concrete prompts/notes from<br/>an array or 1 value from the 2,000-scenario pool"]

  P013 pro006@-- "+" --> P009
  P013 pro007@-- "+" --> P010
  P013 pro008@-- "+" --> P011
  P013 pro009@-- "+" --> P015["(Rev 1.1 - benefit)<br/>| draw treats Uncertain as its UNCERTAIN_SCENARIO_COUNT<br/>slot array and picks shallowly from any array (replace: false)"]
  P013 pro010@-- "+" --> P016["(Rev 1.1 - benefit)<br/>Web Crypto getRandomValues + cache-keyed inline ◊<br/>prevent keystroke flicker and satisfy CodeQL & mobile"]
  P013 con006@-. "-" .-> P012
  P013 con007@-. "-" .-> P017["(Rev 1.1 - cost)<br/>Requires {% export %} purity guard on | draw and<br/>optional randomValues test-oracle injection"]

  P009 thus001@---> C001("(Rev 1.0)<br/>| spawn [: N] stays 100% deterministic QMC across Uncertain*, scalars, integer a..b, and bootstrap arrays")
  P010 thus002@---> C002("(Rev 1.1)<br/>Safe-integer NumericIntervalDrop unwraps identically to [a..b] across all collection filters, | spawn, and | draw")
  P011 thus003@---> C003("(Rev 1.1)<br/>Math.random() and node:crypto are banned in src/**; csprng.ts uses Web Crypto getRandomValues + Lemire rejection")
  P015 thus004@---> C004("(Rev 1.1)<br/>| draw [: N, replace: true|false] picks shallowly with null-slot preservation and clamps Count <= L when replace: false")
  P016 thus005@---> C005("(Rev 1.1)<br/>Inline ◊ Live Preview caches on (sourcePath, spanExpr, digest) and {% export %} rejects | draw")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I004 issue
  class P001,P002,P003 rejected
  class P013 accepted
  class P004,P005,P006,P007,P008,P009,P010,P011,P012,P014,P015,P016,P017 argument
  class C001,C002,C003,C004,C005 consequence
  class pro001,pro002,pro003,pro004,pro005,pro006,pro007,pro008,pro009,pro010 linkPro
  class con001,con002,con003,con004,con005,con006,con007 linkCon

  ip004@{ animate: true }
  pro006@{ animate: true }
  pro007@{ animate: true }
  pro008@{ animate: true }
  pro009@{ animate: true }
  pro010@{ animate: true }
  con006@{ animate: true }
  con007@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
  thus003@{ animate: true }
  thus004@{ animate: true }
  thus005@{ animate: true }
```

### `I005` — 2-Point `~low, high~` Distribution Family vs. Discrete Uniform `a..b | spawn`

```mermaid
flowchart TD
  I005{{"(Rev 1.4)<br/>Issue: What distribution family should 2-point ~low, high~<br/>use alongside 3-point ~low, likely, high~ and<br/>discrete integer a..b | spawn?"}}

  I005 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>2-point ~low, high~ calibrated as flat 90% uniform<br/>Beta(1, 1) on [low - W/18, high + W/18]"])
  I005 ip002@==> P002(["REJECTED<br/>(Rev 1.4)<br/>2-point ~low, high~ calibrated as unbounded<br/>Gaussian Normal(mu, sigma) (P5 = low, P95 = high)"])
  I005 ip003@==> P003(["ACCEPTED<br/>(Rev 1.4)<br/>Symmetric pert90 Beta(3, 3) (P5 = low, P95 = high, v + w = 6)<br/>for ~low, high~; discrete uniform owned by a..b | spawn"])

  P002 win001@-- "wins over" --> P001
  P003 win002@-- "wins over" --> P002

  P001 pro001@-- "+" --> P004["(Rev 1.0 - benefit)<br/>Simple linear quantile math and<br/>narrow 5.56% tail overhang"]
  P001 con001@-. "-" .-> P005["(Rev 1.4 - cost)<br/>Flat rectangular box contradicts Hubbard 90%<br/>elicitation where central outcomes are likelier"]
  P001 con002@-. "-" .-> P006["(Rev 1.4 - cost)<br/>Abrupt shape jump between ~10, 20~ (Beta(1, 1)) and<br/>~10, 15, 20~ (Beta(3, 3)); duplicates 20 KB table"]

  P002 pro002@-- "+" --> P007["(Rev 1.4 - benefit)<br/>Smooth bell curve centered on midpoint<br/>with P5 = low and P95 = high"]
  P002 con003@-. "-" .-> P008["(Rev 1.4 - cost)<br/>Unbounded (-inf, +inf) tails defeat Stage A<br/>interval pruning and dip negative without walls"]
  P002 con004@-. "-" .-> P009["(Rev 1.4 - cost)<br/>Breaks bounded Beta family continuity with<br/>3-point ~low, likely, high~"]

  P003 pro003@-- "+" --> P007
  P003 pro004@-- "+" --> P010["(Rev 1.4 - benefit)<br/>Exact continuity: ~low, high~ equals ~low, mid, high~<br/>under one v + w = 6 family and one 20 KB table"]
  P003 pro005@-- "+" --> P011["(Rev 1.4 - benefit)<br/>Preserves finite [trueLow, trueHigh] Stage A bounds while<br/>a..b | spawn owns flat discrete uniform dice/ranges"]
  P003 con005@-. "-" .-> P012["(Rev 1.4 - cost)<br/>Unclamped 5% tails extend 30.45% of (high - low),<br/>so wide near-zero ranges use 0| floor walls"]

  P010 thus001@---> C001("(Rev 1.4)<br/>calibrateUniform90 and UNIT_UNIFORM_QUANTILES are retired; all continuous ~...~ specs use calibratePert90 (v + w = 6)")
  P011 thus002@---> C002("(Rev 1.4)<br/>Safe-integer a..b | spawn owns flat discrete uniform distributions; ~low, high~ is strictly continuous Beta(3, 3)")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I005 issue
  class P001,P002 rejected
  class P003 accepted
  class P004,P005,P006,P007,P008,P009,P010,P011,P012 argument
  class C001,C002 consequence
  class pro001,pro002,pro003,pro004,pro005 linkPro
  class con001,con002,con003,con004,con005 linkCon

  ip003@{ animate: true }
  pro003@{ animate: true }
  pro004@{ animate: true }
  pro005@{ animate: true }
  con005@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
```
