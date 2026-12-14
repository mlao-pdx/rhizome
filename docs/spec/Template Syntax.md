# Rhizome Template Syntax Specification

Rhizome's template engine builds on **LiquidJS (`10.31.x`)** while replacing Liquid's fragmented argument mini-grammars, quoted string-programs, and `snake_case` naming with a **single unified expression and argument grammar**. Every Rhizome tag and filter shares the same lexical tokens, expression rules, operator precedence, reserved `this` / `query` keywords, `@` runtime/temporal namespace, and `as <TargetPath>` projection syntax.

---

## 1. Core Language Invariants

1. **One `<ArgList>` Grammar Across Tags and Filters:** Positional arguments (`<Expr> [asc|desc] [as <TargetPath>]`) always precede named `key: <Expr> [as <TargetPath>]` options, separated by commas (`,`). _(In specification and user-reference prose, `<VarPath>` and `<ExportPath>` clarify when `as` binds a local variable or vault-wide export path rather than a projected column/frontmatter field, while `TargetPath` in `src/core/templates/rhizome-arg-parser.ts` remains unchanged.)_
2. **One `as` Keyword Meaning:** `as <TargetPath>` always names an output binding, column, variable (`<VarPath>`), or export path (`<ExportPath>`). Named options never use `as:` as an option key.
3. **Universal `as` Omission Rule (`x` $\equiv$ `x as leaf(x)`):** Whenever `as` is omitted on a path expression (`file.basename`, `.status`, `."due date"`, `properties["due date"]`, `this.tags`, `title`, `project.finish`), the target key defaults to the path's leaf segment (`basename`, `status`, `due date`, `tags`, `title`, `finish`). Literals (`"Book"`, `42`, `~2d, 5d~`, `[...]`, `@today`), classifier selectors (`.(<Classifier>)`, `note.(<Classifier>)`, `this.(<Classifier>)`), and computed `(...)` expressions require an explicit `as <TargetPath>` in named-slot contexts (`pick`, `group`, `cumulative`, `pivot`, `content`, `frontmatter`, `prompt`, `suggest`, `export`).
4. **Quote Purity (`"..."` / `'...'` Means String Literal Only):** Single- and double-quoted strings are strictly string literals—never property paths or embedded mini-programs. Passing a static string literal in a property-key filter position (such as `| sort: "file.basename"` or `| map: "title"`) fails in Pass 1 with a diagnostic instructing the author to remove the quotes.
5. **Reserved `this` / `query` Keywords & Read-Only `@` Prefix:** `this` and `query` are bare reserved read-only keywords resolved unshadowably from the root template scope (`{% assign this = ... %}`, `{% query query %}`, `{% for this in ... %}`, and unquoted root `as this` / `as query` fail Pass 1; user frontmatter properties named `this` or `query` remain accessible via `.this` / `.query` or `properties.this` / `properties.query`). Every other Rhizome-provided runtime object, implicit loop/filter binding (`@item`, `@loop`, `@prev`, `@next`), and relative temporal anchor (`@today`, `@now`, `@thisweek`) starts with `@` and is read-only. User bindings (`assign`, `capture`, `for`, `render`, `query`, `as`) cannot start with `@`.
6. **Single-Word Naming (`camelCase` Only When Irreducible):** Every tag name, filter name, option key, and runtime property uses a single lowercase word (or `camelCase` such as `allowFalse`, `isDesktop` when two words are irreducible)—never `snake_case`.

### 1.4 Opening Codeblock Fence Grammar

````markdown
```rhizome [from "<vault-relative-path>"] [active|closed]
```

```rhizome-sample [from "<vault-relative-path>"] [active|closed]
```
````

1. **Host Pinning (`from "<vault-relative-path>"`):** Optional single- or double-quoted static vault-relative note path; `.md` is appended automatically if omitted. Empty paths, `.`, `..` traversal, and `app.vault.configDir` (`.obsidian`) fail Pass 1 (`TEMPLATE_SYNTAX_ERROR` / `fenceInfoError`).
2. **Default & Immutability:** When `from` is omitted, `this` defaults to the hosting note (`sourcePath`) in reactive mode (`InsertBlock` and `NewNoteFromTemplate` target defaults remain unchanged; see `docs/spec/One-time Templates.md`). The pinned host is immutable across the codeblock: `ActiveQueryRoster` subscribes `HOST_QUERY_KEY` (`◊host`) to the resolved `from` path, and `CodeBlockRenderCache` and `RenderSentinelStore` include `fromPath` in their cache and sentinel keys so multiple blocks with distinct `from` paths in the same note never cross-pollute.
3. **Missing Note Tolerance:** If `from "<path>"` points to a vault note that does not exist on disk yet (or was deleted), `this` resolves gracefully to the empty `NULL_MATCH_PROTO` snapshot (`file: null`, empty collections and properties) without crashing, while `rhizome-sample` displays a `From: <path>` pill in `.rhizome-sample-target-bar` and flags missing `from` targets under `Template Walkthrough` → `Things to Check`.
4. **Pass-1 Mutual Exclusion with `{% target %}`:** Combining fence `from "..."` with `{% target ... %}` in the same codeblock is rejected in Pass 1 (`TEMPLATE_SYNTAX_ERROR`) so one-time `TargetNote` staging and host-note `from` pinning never conflict.
5. **Post-Creation `TabMode` (`active` | `closed`):** Declares post-creation tab behavior in `"newNote"` mode (defaulting to `'background'` when omitted). Unrecognized extra tokens on the opening fence line emit a Pass-1 `TEMPLATE_SYNTAX_ERROR`.

---

## 2. Formal Grammar (EBNF)

```ebnf
ArgList        ::= PositionalArg ( "," PositionalArg )* ( "," NamedArg )*
                 | NamedArg ( "," NamedArg )*

PositionalArg  ::= Expr Direction? AsClause?
NamedArg       ::= Identifier ":" Expr AsClause?

Direction      ::= "asc" | "desc"
AsClause       ::= "as" TargetPath
TargetPath     ::= TargetSegment ( "." TargetSegment | "[" QuotedString "]" )*
TargetSegment  ::= Identifier | QuotedString

Expr           ::= Literal                  /* "text", 42, -5, 90%, true, false, null, empty, blank (nil is retired) */
                 | DurationLiteral          /* [+-]?\d+(ms|min|mo|y|q|w|d|h|m|s): 7d, 2w, 3mo, 1y, 1q, 12h, 30min (or 30m), 45s, 500ms */
                 | UncertainLiteral         /* ~75%~, ~2d, 5d~, ~0|100, 300, 2000~, ~2027-03-01, 2027-03-10, 2027-03-25~ */
                 | TemporalOrRange          /* @today, @now-30min, @thisquarter+1q, 2026-Q4, 2026-W49, 2026-12-06-14d, 2026-12-06T14:30:00Z, 2026-01..2026-03, 1..10 */
                 | RegexLiteral             /* /pattern/imsu (in expression-start position: after matches / comparison ops, inside [...], or as option values) */
                 | ArrayLiteral             /* [], ["a", "b", (x | upper), /\[TODO[^\]]*\]/i] */
                 | PathAccess               /* file.basename, .status, ."due date", .(Frodo > Act 1), this.(up > primary), query.tasks, @import.project.finish, arr[0] */
                 | "(" FilteredExpr ")"     /* (file.size / 1024 | round: 1), (not .done and .score > 0) */

UncertainLiteral ::= "~" PercentLiteral "~"
                   | "~" ( InfixExpr "|" )? InfixExpr "," InfixExpr ( "|" InfixExpr )? "~"
                   | "~" ( InfixExpr "|" )? InfixExpr "," InfixExpr "," InfixExpr ( "|" InfixExpr )? "~"

TemporalOrRange ::= IsoDateLiteral
                  | RelativeAnchor CompactOffset?
                  | RangeEndpoint ".." RangeEndpoint

RangeEndpoint   ::= IsoDateLiteral
                  | RelativeAnchor CompactOffset?
                  | Literal
                  | UncertainLiteral
                  | PathAccess
                  | "(" FilteredExpr ")"

IsoDateLiteral ::= IsoMonth | IsoQuarter | IsoWeek
                 | IsoDate CompactOffset?
                 | IsoDateTime

CompactOffset  ::= ( "+" | "-" ) Digits ( "ms" | "min" | "mo" | "y" | "q" | "w" | "d" | "h" | "m" | "s" )?

ArrayLiteral   ::= "[" ( Expr ( "," Expr )* ","? )? "]"
FilteredExpr   ::= InfixExpr ( "|" FilterName ( ":" ArgList )? )*
InfixExpr      ::= UnaryOp* Expr ( BinaryOp UnaryOp* Expr )*
```

- **Unquoted Temporal, Numeric Range, Postfix `%`, & Uncertain Literal Parity with `{% query %}` (`docs/spec/Filter Syntax.md` §2.2, [`Uncertainty.md`](./Uncertainty.md) §2):**
  - `IsoDateLiteral` (`readIsoDateLiteralToken`) accepts unquoted ISO months (`YYYY-MM`), quarters (`YYYY-Q[1-4]`), ISO-8601 weeks (`YYYY-W01..W53`, validating 52- vs. 53-week ISO years), calendar dates (`YYYY-MM-DD`), and full `T`-separated ISO datetimes (`YYYY-MM-DDTHH:mm[:ss[.sss]][Z|±HH[:]mm]`)—eliminating the need to quote `datetime` literals in templates while keeping Query and Template literals identical. (Bare 4-digit integers like `2026` remain `number` literals in `Expr` unless paired with `..` in a temporal range or coerced against a temporal operand in a comparison.)
  - Compact unspaced `±<N><unit>` offsets across all 9 duration units (`y`, `q`, `mo`, `w`, `d`, `h`, `min`/`m`, `s`, `ms`) are supported identically on `@` temporal anchors (`@today-3w`, `@now-30min`, `@thisquarter+1q`, plus unitless `@<dayAnchor>±N` day default) and `YYYY-MM-DD` date literals (`2026-12-06-14d`).
  - **Numeric `lhs..rhs` (`NumericIntervalDrop`):** Crisp numeric ranges (`1..10`, `-5..5`) construct a `NumericIntervalDrop` over closed `[start, end]` (`start <= end`), implementing `[Symbol.iterator]()` when both endpoints are safe integers so `{% for i in (1..10) %}` stays 100% backward-compatible while supporting directional `LHS ⊆ RHS` interval comparisons (`5 == 1..10` $\to$ `true`). Uncertain endpoints produce `UncertainNumericInterval` / `UncertainTemporalInterval` via total-function triangle conditioning (returning `null` / `INVALID` only when `100%` impossible), and are rejected as `{% for %}` loop targets in Pass 1 and Pass 2.
  - **Unspaced postfix `<NumberLiteral>%`:** Lexes as proportion `n / 100` (`90%` $\to$ `0.9`, `12.5%` $\to$ `0.125`); spaced `a % b` remains binary modulo.
  - **Hubbard `~...~` uncertain literals:** Single-line `~<p>%~` (`UncertainBoolean`), `~[min|]low, high[|max]~` (90% uniform), and `~[min|]low, likely, high[|max]~` (90% `pert90`), with zero inner `~` and immediate Pass-1 error spans on `~~` or unclosed `~` (`\|` unescaped in GFM table `` `◊` `` spans).

### Parenthesization Rule

- Inside comma-separated `<ArgList>` positions, filter pipelines (`|`) and binary/unary operators (`+`, `-`, `*`, `/`, `%`, `==`, `and`, `not`, …) wrap in `(...)` so `,`, `:`, and `|` are unambiguous at every nesting depth:
  ```liquid
  {{ query.tasks
     | where: (properties.priority >= 3 and properties.due <= @today+7d)
     | pick: file.basename as Task, (file.size / 1024 | round: 1) as "Size (KB)"
     | table: right: "Size (KB)" }}
  ```
- Single-expression slots without comma lists (`{{ ... }}`, `{% echo ... %}`, `{% if ... %}`, `{% elsif ... %}`, `{% case ... %}`, `{% assign x = ... %}`) accept unparenthesized `<FilteredExpr>` pipelines directly.
- Ranges (`lhs..rhs` and `(lhs..rhs)`) require compact `..` with no surrounding spaces (`1..5`, `@yesterday..@tomorrow`, `2026-01..2026-03`, `2026-Q1..2026-Q3`).

---

## 3. Operators & Precedence

Binary operators are **left-associative** (`10 - 3 - 2 == 5`, `12 / 3 * 2 == 8`); unary `not` is **right-associative** (`not not true == true`).

|   Precedence   | Operators                                                               | Associativity | Semantics                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| :------------: | ----------------------------------------------------------------------- | :-----------: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `5` (tightest) | `*`, `/`, `%`                                                           |     Left      | Floating-point multiplication, division, spaced modulo (unspaced `<NumberLiteral>%` is `n / 100`), **plus** duration scaling (`Duration * Number`, `Number * Duration`, `Duration / Number` $\to$ `Duration`), dimensional unit cancellation (`Duration / Duration` $\to$ `number`, e.g. `(this.properties.storyDate - .born) / 1y \| floor`), and scenario-wise `Uncertain` lifting (uncertain `A / B` resamples valid non-zero quotients when a subset of `B` is `0`, returning `null` / `VACUOUS` only when all `2,000` scenarios of `B` are `0`). Crisp `/ 0`, `% 0`, `/ 0d`, or missing/`null` operands return `null` (`VACUOUS` in 4VL predicates); propagates `INVALID` on non-coercible `OpenWorldPropertyCarrier` entries in 4VL predicates. |
|      `4`       | `+`, whitespace-delimited `-`                                           |     Left      | Numeric addition/subtraction, 9-unit temporal shifting (`Temporal + Duration`, `Duration + Temporal`, `Temporal - Duration`, e.g. `@today + 7d`, `.due - 2w`, `@now - 30min`), `Duration ± Duration` $\to$ `Duration`, grain-resolving `Temporal - Temporal` $\to$ `DurationDrop` (`(.completed - .started)`), and scenario-wise `Uncertain` lifting (`UncertainNumber`, `UncertainDuration`, `UncertainTemporalInterval`).                                                                                                                                                                                                                                                                                                                           |
|      `3`       | `==`, `!=`, `>`, `<`, `>=`, `<=`, `contains`, `matches`, `is [not] ...` |     Left      | 4VL existential scalar, anchored-duration (`(.due - .start) >= 1mo`), directional temporal & numeric interval (`LHS ⊆ RHS`) comparisons (`a != b` is `not (a == b)`), 4-bucket `UncertainBoolean` comparisons and explicit `%` confidence thresholds (`(.finish <= 2027-03-15) >= 90%`; bare predicates collapse symmetrically at `match >= 50%`), regex `matches /pattern/imsu`, and crisp 2VL epistemic postfix tests (`is [not] null \| present \| missing \| valid \| invalid`; `== null` lowers to `is null`).                                                                                                                                                                                                                                   |
|      `2`       | `not`                                                                   | Right (unary) | 4VL negation (swaps `TRUE` ↔ `FALSE`, preserving `VACUOUS` and `INVALID`; inverts `UncertainBoolean` scenario masks `1 - match`). Collapses `{FALSE, VACUOUS, INVALID}` to `false` in crisp contexts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
|      `1`       | `and`                                                                   |     Left      | 4VL conjunction (`FALSE` dominates; `INVALID` takes priority over `VACUOUS`; scenario-wise `&` on `UncertainBoolean`s).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `0` (loosest)  | `or`                                                                    |     Left      | 4VL disjunction (`TRUE` dominates; `INVALID` takes priority over `VACUOUS`; scenario-wise `\|` on `UncertainBoolean`s).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

### 3.1 Hyphen (`-`) Lexical Disambiguation

Binary subtraction (`-`) is recognized **only in binary-operator position when surrounded by whitespace** (`a - b`). Unspaced hyphens remain part of:

- Kebab-case identifiers (`reading-status`, `my-note`)
- Unquoted ISO temporal literals (`2026-11-28`, `2026-01`, `2026-Q4`, `2026-W49`, `2026-12-06T14:30:00-08:00`)
- Negative numbers and duration offsets in operand position (`-5`, `a - -2`, `-7d`)
- Compact relative anchor and `YYYY-MM-DD` offsets across all 9 units (`@today-3w`, `@now-30min`, `2026-12-06-14d`, symmetrical with `+`)

### 3.2 Directional Temporal `==`, `OpenWorldPropertyCarrier` 4VL Arithmetic, `Date - Date`, & Uncertain Drops

1. **Directional Temporal & Numeric Interval `==` Containment (`LHS ⊆ RHS`):**
   - Across `TemporalDrop.equals`, `NumericIntervalDrop`, `OpenWorldPropertyCarrier`, and `compareScalarValues4VL`, interval equality `A == B` evaluates **directional containment** (`A.start >= B.start && A.end <= B.end`; `A != B` is `not (A == B)`), retiring `symmetricTemporalEq: true`.
   - Preserves transitivity, the partial-order lattice law `(A == B) <=> (A >= B and A <= B)`, and invariance when binding expressions via `{% assign %}`. Because literals and `@` anchors are valid on either side of `==`, containment can be tested in either direction explicitly (`.due == @thismonth` tests `.due ⊆ @thismonth`; `@today == .window` tests `@today ⊆ .window`; `.score == 1..10` tests `1 <= .score <= 10`).
2. **`OpenWorldPropertyCarrier` Element-Wise 4VL Arithmetic & Shifts:**
   - Inside 4VL predicate contexts (`| where:`, `| reject:`, `| has:`), arithmetic (`*`, `/`, `%`, `+`, `-`), `Date - Date` spans, `Duration / Duration` ratios, and 9-unit duration shifts over an `OpenWorldPropertyCarrier` transform occurrences element-wise rather than collapsing multi-entry arrays to `null`: vacuous entries (`null`, `/ 0`, `% 0`, `/ 0d`) stay vacuous, non-coercible entries (e.g. `"TBD"` in `.actual > .budget * 1.1`) stay `INVALID`, and downstream comparisons reduce via `or4VL` in exact lockstep with `{% query %}`.
   - Outside 4VL predicate contexts, non-scalar array arithmetic (`{{ [1, 2] + 5 }}`, `{{ note.properties.scores + 5 }}`) continues to evaluate to `null` (use `| map: (@item + 5)` for element-wise projection).
3. **Grain-Resolving `Date - Date`, Anchor Provenance & Dimensional `Duration / Duration`:**
   - Subtracting two temporal values (`TemporalA - TemporalB`) resolves identically to `{% query %}` (`docs/spec/Filter Syntax.md` §2.3 item 4), yielding a signed `DurationDrop` (or `UncertainDuration` when uncertain; `null` / `VACUOUS` when either operand is missing/non-temporal):
     - **Both calendar grains (`year`, `quarter`, `month`, `week`, `day`):** Coarser intervals push down to their opening calendar date (`2026` $\to$ `2026-01-01`, `2026-Q2` $\to$ `2026-04-01`, `2026-03` $\to$ `2026-03-01`, `2026-W10` $\to$ `2026-03-02`), and both drop to **`day` grain** (`PlainDate` integer calendar days, avoiding `23h` / `25h` DST distortion).
     - **At least one clock grain (`minute`, `second`, `ms`):** Any coarser calendar operand pushes down to local `00:00:00` in `@tz`, resolving at the **finer clock grain** in exact elapsed UTC milliseconds.
   - Direct `A - B` `DurationDrop`s retain their `[B, A]` endpoints in `@tz` so comparing against variable calendar durations (`(.due - .start) >= 1mo`, `1q`, `1y`) shifts the anchor (`due >= start + 1mo`), and `Duration / Duration` (e.g. `(this.properties.storyDate - .born) / 1y`, `(.completed - .started) / 1d`) cancels the time dimension into a finite `number` or `UncertainNumber` (`/ 0d` returns `null`).
4. **Uncertain Drop Accessors ([`Uncertainty.md`](./Uncertainty.md) §4.1):**
   - `UncertainNumber`, `UncertainDuration`, and `UncertainTemporalInterval` expose `.mean`, `.p5`, `.p50`, `.p80`, `.p95`, `.min`, and `.max` (plus `.start`, `.end`, `.duration` on `UncertainTemporalInterval` and `UncertainNumericInterval`).
   - `UncertainBoolean` exposes `.true` (alias `.match`), `.false`, `.early`, `.late`, and `.both` as numbers in `[0, 1]`.

---

## 4. Scope & Runtime Namespace

### 4.1 Bare Reserved Read-Only Keywords (`this` & `query`)

`this` and `query` are bare reserved keywords (`RESERVED_UNQUOTED_KEYWORDS` in `rhizome-context-scope.ts`) resolved unshadowably from the root/environment scope in `Context.prototype.findScope`:

| Keyword        | Scope           | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `this`         | Root & partials | Stage-1 11-field `VaultQueryMatch` snapshot of the hosting note (or the note pinned via fence `from "<path>"`, resolving gracefully to an empty `NULL_MATCH_PROTO` snapshot when missing on disk), or the staged virtual target note when `@trigger == "newNote"`. Includes `file` (`9`-field `ProjectedFileInfo`: `path`, `parent`, `name`, `basename`, `extension`, `created`, `modified`, `size`, plus derived `order`—`1..N` on query-eligible notes and `null` on excluded/virtual notes; see [`Tree Order.md`](./Tree%20Order.md)), `aliases`, `tags`, `cssclasses`, `headings`, `links`, `embeds`, `blocks`, `tasks`, `properties`, `backlinks`, plus lazy Stage-2 `.locations` (`{ aliases, tags, properties }`). Prototype properties are blocked. |
| `query.<name>` | Root & partials | Effective result array bound by `{% query <name> %}` (excluding internal `'◊'` keys). Always `{}` inside inline `` `◊ ...` `` expressions.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

- **Unshadowable reservation & property access:** `{% assign this = ... %}`, `{% query query %}`, `{% for this in ... %}`, and unquoted root `as this` / `as query` projections fail Pass 1 (`TEMPLATE_SYNTAX_ERROR`). User frontmatter properties named `this` or `query` remain accessible via `.this` / `.query` or `properties.this` / `properties.query` (and quoted `as "this"` / `as "query"` on plain maps).
- **Pass-1 legacy `@this` / `@query` fix-it hints:** Pre-release `@this` and `@query` fail Pass 1 (`TEMPLATE_SYNTAX_ERROR` in Template, `SYNTAX_ERROR` in Query) with actionable hints (`Use 'this' instead of '@this'`; `Use 'query.<name>' instead of '@query.<name>'`).

### 4.2 `@`-Prefixed Temporal Anchors & Runtime Bindings

All remaining Rhizome-provided temporal anchors, implicit loop/filter bindings, and runtime/trigger globals retain `@` so common words (`item`, `target`, `active`, `selection`, `language`, `template`, `import`) remain free for user variables and projections:

| Binding                                                                                                                      | Scope                   | Description                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@now`, `@today`, `@yesterday`, `@tomorrow`, `@(last\|this\|next)(day\|week\|month\|quarter\|year)`, `@<anchor>±<N>[<unit>]` | Root & partials         | Pinned `TemporalDrop` half-open `[start, end)` intervals in `@tz` across all 9 compact offset units (`y`, `q`, `mo`, `w`, `d`, `h`, `min`/`m`, `s`, `ms`, plus unitless day default on day anchors).                                                                                                                                                                                                               |
| `@import.<ExportPath>`                                                                                                       | Root, partials & `◊`    | Read-only cross-codeblock leaf value or frozen namespace record published via top-level `{% export %}` (`null` / `VACUOUS` when absent; `'INVALID'` / `null` on unresolved clashes or cycles; preserves `N = 2,000`-scenario correlation and `[[Note\|var]]` provenance; see [`Exports and Imports.md`](./Exports%20and%20Imports.md)).                                                                            |
| `@item`                                                                                                                      | Lazy collection filters | Current element under evaluation (`(@item \| lower)`, `(@item > 10)`, `@item["spaced key"]`). Plain record properties on `@item` are also pushed directly onto the filter's item scope (`file.basename`, `properties.status`), falling back to outer user variables when absent on `@item`. Array property access in `rhizome-context-scope.ts` (`patchedReadProperty`) also maps `.locations` across note arrays. |
| `@prev`, `@next`                                                                                                             | Lazy collection filters | Read-only previous and next sequence neighbors pinned by `\| window` (`null` at sequence boundaries or when `\| window` has not run). Stored in an internal `WeakMap` with zero own enumerable keys added to items so they never leak into `\| table`, `\| list`, `\| json`, or `{% frontmatter %}`.                                                                                                               |
| `@loop`                                                                                                                      | `{% for %}`             | Loop metadata Drop: `.index` (1-based), `.index0` (0-based), `.rindex`, `.rindex0`, `.first`, `.last`, `.length`, `.prev` (previous loop item or `null`), `.next` (next loop item or `null`), `.parentloop`.                                                                                                                                                                                                       |
| `@vault`                                                                                                                     | Root & partials         | Vault name string.                                                                                                                                                                                                                                                                                                                                                                                                 |
| `@tz`                                                                                                                        | Root & partials         | Active IANA timezone identifier (e.g. `'America/New_York'`, `'UTC'`).                                                                                                                                                                                                                                                                                                                                              |
| `@language`                                                                                                                  | Root & partials         | Active Obsidian UI BCP-47 locale tag (e.g. `'en'`, `'de'`, `'fr'`).                                                                                                                                                                                                                                                                                                                                                |
| `@platform`                                                                                                                  | Root & partials         | Frozen Obsidian platform flags (`isDesktop`, `isMobile`, `isMacOS`, `isWin`, `isLinux`, `isIosApp`, `isAndroidApp`, `isPhone`, `isTablet`, `isSafari`).                                                                                                                                                                                                                                                            |
| `@trigger`                                                                                                                   | Root & partials         | `'newNote'` \| `'atCursor'` \| `'dynamicCodeblock'`.                                                                                                                                                                                                                                                                                                                                                               |
| `@template`                                                                                                                  | Root & partials         | Normalized metadata + frozen `.folders` (`{ notebookNavigator, obsidianFiles, activeNote, fallback, default }` — vault-relative folder strings with `""` for vault root; see `docs/spec/One-time Templates.md`) of the executing template file (`null` in `dynamicCodeblock` outside `templatesFolder`).                                                                                                           |
| `@target`                                                                                                                    | Root & partials         | Vault-relative target note path staged by `{% target %}` (initialized to `'untitled.md'`).                                                                                                                                                                                                                                                                                                                         |
| `@frontmatter`                                                                                                               | Root & partials         | Frozen snapshot of frontmatter staged so far via `{% frontmatter %}`.                                                                                                                                                                                                                                                                                                                                              |
| `@input`, `@created`, `@active`, `@selection`, `@selections`, `@clipboard`                                                   | One-time & interactive  | Interactive prompt bindings (`@input.<name>`), multi-block created-note ledger (`@created`), and active editor context (`docs/spec/One-time Templates.md`).                                                                                                                                                                                                                                                        |

---

## 5. Tag Catalog

See §1.4 for opening codeblock fence grammar (`rhizome[-sample] [from "<vault-path>"] [active|closed]`).

| Tag                  | Syntax                                                                                         | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `query`              | `{% query <name> [, cutoff: <Expr>] %} ... {% endquery %}`                                     | Extracts a vault query into `query.<name>` (`<name>` cannot be `this` or `query`). Default `cutoff` is `5000`; `cutoff: 0` disables truncation. Forbidden inside loops.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `export`             | `{% export <Expr> [as <ExportPath>], ... %}`                                                   | Publishes frozen values under vault-wide `<ExportPath>`s via `ExportGraph` / `ExportValueCache` (`0` emitted characters). Permitted **only** at the top level of a pure codeblock (Pass-1 error if nested inside `if`/`for`/`case`/`capture`/`block`/`layout`/`render` or paired with `{% target %}`, `{% frontmatter %}`, `{% prompt %}`, `{% suggest %}`, or `{% cursor %}`; see [`Exports and Imports.md`](./Exports%20and%20Imports.md)).                                                                                                                                                                                                                                                                                                               |
| `import`             | `{% import <ExportPath> [as <VarPath>], ... %}`                                                | Binds exported leaf values or frozen namespace subtrees into local `<VarPath>`s (Universal `as` Omission Rule binds leaf segment when `as` is omitted; `null` when absent; `'INVALID'` / `null` on unresolved clashes or cycles; see [`Exports and Imports.md`](./Exports%20and%20Imports.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `target`             | `{% target <Expr> [, mode: <Expr>, marker: <StrOrArrExpr>] %}`                                 | Sets `@target` (and updates virtual `this.file.*` in `"newNote"` mode). Missing parent folders are created automatically at commit time via `ensureVaultParentFolders`, existing ancestor folder prefixes canonicalize case-insensitively in Pass 2, and file-obstructed ancestor segments fail Pass 2 (`INVALID_TARGET_PATH`). `marker:` scopes `"prepend"` / `"append"` edits to matching standalone `PositionMarker` labels (`docs/spec/One-time Templates.md`; non-empty single-line labels without `"%%"`, rejected in Pass 1 when `mode:` is omitted or statically `"create"` / `"if_missing"` and in Pass 2 if dynamic `mode:` resolves to `"create"` / `"if_missing"`). Mutually exclusive with fence `from "<path>"` and `{% export %}` in Pass 1. |
| `frontmatter`        | `{% frontmatter <ArgList> %}`                                                                  | Stages YAML frontmatter in last-executed-wins order: passing a `VaultQueryMatch` (`sourceNote`, `@template`) copies **only** frontmatter-sourced user properties plus frontmatter `tags`, `aliases`, and `cssclasses` (excluding inline occurrences and `◊Rhizome`); plain maps (`(other.properties \| pick: a, b)`) copy all keys; `<Expr> [as <TargetPath>]` projects values (`"open" as status`, `["#a", "#b"] as tags`, `this.tags`).                                                                                                                                                                                                                                                                                                                   |
| `heading`            | `{% heading <Expr> %} ... {% endheading %}`                                                    | Scopes the active heading level (`1..6`, `"promote"`, `"demote"`, or dynamic `(base + 1)`), restoring on exit.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `callout`            | `{% callout [<TypeExpr> [, <TitleExpr>]] [, fold: "open" \| "closed"] %} ... {% endcallout %}` | Emits an Obsidian callout block (`> [!type]± Title`), matching Obsidian's left-to-right header order (`<TypeExpr>` defaults to `"note"`; omitting `<TitleExpr>` uses Obsidian's default capitalized type title; `fold: "open"` emits `+`, `"closed"` emits `-`, omitted emits static `[!type]`). Prefixes non-empty body lines with `> ` and blank lines with bare `>`, supports arbitrary nesting, and shifts inner `{% cursor %}` UTF-16 offsets by the header line length (including its trailing newline) plus `+2` per non-empty body line (`+1` on empty lines).                                                                                                                                                                                      |
| `cursor`             | `{% cursor [<Expr>] %}`                                                                        | Records body-relative UTF-16 cursor or selection offsets in one-time modes, emitting `""` or rendered `<Expr>` (`docs/spec/One-time Templates.md`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `prompt`             | `{% prompt <type>: <DefaultExpr> [as <TargetPath>], ... %}`                                    | Collects typed interactive scalar inputs (`text`, `multiline`, `number`, `checkbox`, `date`, `datetime`) into `@input.<TargetPath>` (`docs/spec/One-time Templates.md`). Forbidden inside loops.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `suggest`            | `{% suggest <CandidatesExpr> [as <TargetPath>], ... [, multiple: <BoolExpr>] %}`               | Presents a single-select (`multiple` omitted/`false`) or multi-select (`multiple: true`, binding `T[]`) fuzzy picker over `<CandidatesExpr>`, storing the selection at `@input.<TargetPath>` (`docs/spec/One-time Templates.md`). Forbidden inside loops.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `rhizome`            | `{% rhizome ... %}`                                                                            | Multi-line tag-script block without inner `{% %}` delimiters. Supports `#` line comments, multi-line continuations, `echo`, top-level `export` / `import`, and nested `query ... endquery`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `echo`               | `{% echo <FilteredExpr> %}`                                                                    | Evaluates and emits `<FilteredExpr>` both outside and inside `{% rhizome %}` for 1:1 tag parity.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `if` / `case`        | `{% if <InfixExpr> %}`, `{% case <Expr> %} ... {% when <Expr> %}`                              | Conditional branching (`elsif`, `else`). Use 4VL-consistent `{% if not <InfixExpr> %}` for negated conditions (`{% unless %}` is retired). When `<InfixExpr>` evaluates to `UncertainBoolean`, `RhizomeIfTag` partitions the `2,000`-scenario mask across branches (skipping `0%` dead branches and unwrapping `100%` branches), muxes assigned variables at `{% endif %}` with union provenance, and emits foldable `> [!uncertain\|true]+` / `> [!uncertain\|false]-` callouts (`lucide-scale`, shifting inner `{% cursor %}` offsets) or compact inline split pills ([`Uncertainty.md`](./Uncertainty.md) §4.5).                                                                                                                                         |
| `for`                | `{% for <ident> in <Expr> %} ... {% else %} ... {% endfor %}`                                  | Iterates deterministic arrays and integer `NumericIntervalDrop` ranges (`1..10`), binding `<ident>` and `@loop` (`break`, `continue`). Uncertain loop targets or uncertain `..` endpoints fail Pass 1 (`TEMPLATE_SYNTAX_ERROR`) and Pass 2 (`TEMPLATE_RENDER_ERROR`). Use `\| slice` and `\| reverse` instead of retired `limit:`/`offset:`/`reversed` modifiers.                                                                                                                                                                                                                                                                                                                                                                                           |
| `assign` / `capture` | `{% assign <ident> = <FilteredExpr> %}`, `{% capture <ident> %} ... {% endcapture %}`          | Binds user variables (`<ident>` must not start with `@` or equal `this` / `query`). Assigning an `Uncertain` expression binds one shared `2,000`-scenario vector reused across all downstream references.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `render`             | `{% render "<path>" [, <key>: <Expr>, ...] %}`                                                 | Renders a static partial from `partialsFolder` in an isolated variable scope while sharing read-only `this`, `query`, `@import`, and `@*` globals (`for:` / `as` loop clause is retired in favor of explicit `{% for %}` + `{% render %}`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `layout` / `block`   | `{% layout "<path>" [, <key>: <Expr>, ...] %}`, `{% block <name> %} ... {% endblock %}`        | Wraps template output in a static layout from `layoutsFolder` with shared variable scope. Pass 1 / `Template Walkthrough` warns when a child template reads `@input.*` outside `{% block %}` while wrapping a layout that declares `{% prompt %}` / `{% suggest %}`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `raw` / `#`          | `{% raw %}...{% endraw %}`, `{% # ... %}`                                                      | Verbatim text and inline tag comments (`{% raw %}...{% endraw %}` supports tight whitespace-trimming delimiters `{%- endraw %}`, `{% endraw-%}`, `{%-endraw-%}`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

Retired tags (`unless`, `comment` / `endcomment`—both `{% comment %}` and inner `comment ... endcomment` inside `{% rhizome %}`—plus `liquid`, `include`, `tablerow`, `cycle`, `increment`, `decrement`, and `targetPath`) are unregistered and fail in Pass 1 with actionable migration hints (`{% if not ... %}`, `{% # ... %}` / `#`).

---

## 6. Filter Catalog

### Collection & Predicate Filters

| Filter    | Signature                                                                                                                | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `where`   | `where: <PredicateExpr>`                                                                                                 | Keeps items evaluating to 4VL `TRUE` (strictly 1-arg; legacy 2-arg `<ItemExpr>, <TargetExpr>` fails Pass 1 with a hint to use `==`; bare `UncertainBoolean` predicates collapse symmetrically at `match >= 50%`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `reject`  | `reject: <PredicateExpr>`                                                                                                | Exact partition complement of `where` (strictly 1-arg): retains items evaluating to 4VL `FALSE`, `VACUOUS`, or `INVALID`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `has`     | `has: <PredicateExpr>`                                                                                                   | Returns `true` if any item evaluates to 4VL `TRUE`, otherwise `false` (strictly 1-arg).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `choose`  | `choose: <WhenTrueExpr>, <WhenFalseExpr>`                                                                                | Synchronous scenario-wise ternary mux (`cond.mask[i] ? T[i] : F[i]` on `UncertainBoolean` with flat union provenance; short-circuits crisp booleans, treating `null`/`VACUOUS`/`INVALID` as `<WhenFalseExpr>`; see [`Uncertainty.md`](./Uncertainty.md) §4.4).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `map`     | `map: <Expr>`                                                                                                            | Evaluates `<Expr>` per item and returns the projected array.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `pick`    | `pick: <Expr> [as <TargetPath>], ...`                                                                                    | Projects fields into fresh plain records with vacuous-aware collision promotion.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `flatten` | `flatten [: <DepthExpr>]`                                                                                                | Flattens nested arrays by `1` level by default (preserving inner multi-value property arrays on items) or by an explicit positive integer `<DepthExpr>`, skipping `null` and `undefined` entries cleanly (e.g. `query.chapters \| map: locations.properties \| flatten`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `group`   | `group: <KeyExpr>, ... [, sum: <Expr> [as <TargetPath>], count: <Expr> [as <TargetPath>], avg: ..., min: ..., max: ...]` | Groups items into symbol-tagged `GroupByBucket` nodes (`{ name, items, size, groups?, ...rollups }`, `name: null` bucket last) with grain-partitioned temporal widening subsumption. Repeatable named rollups (`sum:`, `count:`, `avg:`, `min:`, `max:` across numbers, `DurationDrop`s, `UncertainNumber`s, `UncertainDuration`s, and `TemporalDrop` extrema via `32 KB` streaming buffers) compute bottom-up at every nesting level; `count: <Expr>` counts bucket items evaluating to 4VL `TRUE` (`0 <= count <= size`). Duplicate target paths or reserved keys (`name`, `items`, `size`, `groups`) fail Pass 1.                                                                                                                                          |
| `pivot`   | `pivot: <RowExpr> [as <TargetPath>], <ColExpr> [, <Reducer>: <ValExpr>, empty: <Expr>]`                                  | Cross-tabulates items into plain `Record<string, unknown>[]` matrix rows: `<RowExpr> [as <TargetPath>]` sets the leading row-header key (preserving first-seen row order; Universal `as` Omission Rule applies), `<ColExpr>` discovers dynamic column headers (fanning out multi-value arrays like `\| group` and sorting headers naturally via `Intl.Collator(@language, { sensitivity: 'base', numeric: true })` or chronologically for `TemporalDrop`s), `<Reducer>` $\in$ `{sum, count, avg, min, max, value}` populates cells (defaulting to matching item count; supporting `DurationDrop`s and `UncertainNumber` / `UncertainDuration` rollups), and `empty:` fills unmatched cells (default `null`). Composes directly with `\| table` and `\| json`. |
| `window`  | `window`                                                                                                                 | Zero-argument sequence neighbor pinner (Pass 1 rejects arguments): shallow-clones array elements (`shallowClonePlainRecord`) and stores `{ prev, next }` (`null` at sequence boundaries) in an internal `WeakMap` propagated across subsequent record clones. Adds **zero** own enumerable properties to items (never leaking into `\| table`, `\| list`, `\| json`, or `{% frontmatter %}`), while exposing read-only `@prev` and `@next` inside downstream collection-filter expressions even across intermediate `\| where:` steps (composes directly with `\| sort: file.order \| window` for binder-ordered scene/chapter neighbor links; see [`Tree Order.md`](./Tree%20Order.md)).                                                                     |
| `sort`    | `sort [: <Expr> [asc\|desc], ...] [, exact: <BoolExpr>]`                                                                 | Stable multi-key sort with `NULLS LAST` (including `\| sort: file.order` for binder/tree order with zero special-case filter flags). Uses natural `Intl.Collator(@language, { sensitivity: 'base', numeric: true })` ordering by default (`exact: true` selects UTF-16 code-point ordering); orders `Uncertain` values deterministically by `.p50`, breaking ties on `.mean`, `.p95`, `.p5` (`.true` for `UncertainBoolean`).                                                                                                                                                                                                                                                                                                                                 |
| `unique`  | `unique [: <Expr>]`                                                                                                      | Deduplicates items in first-seen order using domain/temporal structural equality.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `default` | `default: <Expr> [, allowFalse: <BoolExpr>]`                                                                             | Returns fallback when input is vacuous (or `false`, unless `allowFalse: true`; pairs naturally with `\| estimate \| default: ~low, likely, high~`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Sequence  | `size`, `first`, `last`, `reverse`, `slice`, `concat`                                                                    | Sequence utilities. `size` returns element/character length on arrays and strings, `.size` when present on structured buckets/nodes (`group`, `tree`), and key count (`Object.keys(obj).length`) on plain objects (matching `.size` property access).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

### Graph, Spatial & Provenance Filters

| Filter     | Signature                                                                        | Description                                                                                                                                                                                                                                                               |
| ---------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `targets`  | `targets [: <PropertyNameExpr>]`                                                 | Extracts deduplicated non-null `path` strings from `note`, `note.links`, or an array of notes, optionally filtered case-insensitively by `link.property` (e.g. `targets: "up"`).                                                                                          |
| `lookup`   | `lookup: <OtherExpr>, <LocalKeyExpr> [as <TargetPath>] [, by: <ForeignKeyExpr>]` | Joins `<LocalKeyExpr>` against `<OtherExpr>` indexed by `by:` (default `file.path`), preserving scalar vs. array shape and optionally enriching records at `as <TargetPath>`.                                                                                             |
| `tree`     | `tree: <ParentExpr> [, roots: <Expr>, id: <Expr>]`                               | Builds cycle-safe `{ item, children, depth, size }` hierarchies (default `id:` is `file.path`; caps: depth `64`, `10,000` nodes).                                                                                                                                         |
| `inside`   | `inside: <ContainersExpr> [as <TargetPath>, direct: true]`                       | Filters items enclosed by at least one positioned container in `<ContainersExpr>` on the same note (`direct: true` excludes items enclosed by a narrower peer inside the container), or binds the nearest enclosing container at `<TargetPath>` (`null` when unenclosed). |
| `encloses` | `encloses: <ItemsExpr> [as <TargetPath>, direct: true]`                          | Filters containers enclosing at least one item in `<ItemsExpr>` on the same note, or attaches matched items as an array at `<TargetPath>` (`direct: true` partitions items to their nearest enclosing candidate container).                                               |

> **Occurrence provenance without `| locations`:** Stage-2 occurrence arrays are accessed directly via `.locations.tags`, `.locations.aliases`, and `.locations.properties` on any `VaultQueryMatch` (or mapped across note arrays via `.locations` + `| flatten`, e.g. `query.chapters | map: locations.properties | flatten`).

### Path Decomposition, Wikilink & Embed Filters

| Filter     | Signature                                                            | Description                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `path`     | `path`                                                               | Extracts vault file path (`VaultQueryMatch -> file.path`, `NormalizedLink -> path`, `string -> strips #...`), vectorized over arrays.                                                                                                                                                                                                                                                          |
| `parent`   | `parent`                                                             | Strips `#...` if present and returns parent folder path (`""` at vault root), vectorized over arrays.                                                                                                                                                                                                                                                                                          |
| `basename` | `basename`                                                           | Strips `#...` if present and returns leaf filename without final extension, vectorized over arrays.                                                                                                                                                                                                                                                                                            |
| `wikilink` | `wikilink [: <LabelExpr>, subpath: <SubpathExpr>]`                   | Constructs Obsidian wikilinks (`[[target\|label]]`) from strings, `VaultQueryMatch`, `NormalizedLink` (defaulting to `link.label` or target `basename`), or `.origin` items, vectorized over arrays (`embed: true` is retired with a Pass-1 hint directing to `\| embed`).                                                                                                                     |
| `embed`    | `embed [: subpath: <Expr>, size: <Expr>, page: <Expr>, alt: <Expr>]` | Constructs Obsidian embeds without spurious basename aliases, vectorized over arrays: emits `![[path]]` / `![[path#subpath]]` on notes, `NormalizedLink`s, and `.origin` items; `![[img\|size]]` or `![[img\|alt\|size]]` on images/Canvas; `![[doc.pdf#page=N]]` (or `#page=N&height=H` with `size:`) on PDFs; and native Markdown `![alt\|size](https://...)` on external `http(s)://` URLs. |

### Math, Formatting & Aggregation Filters

| Filter                   | Signature                                                                                                           | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `round`                  | `round [: <PrecisionExpr>]`                                                                                         | Rounds to `<PrecisionExpr>` decimal places (supports negative powers of 10 such as `round: -1`; propagates `null`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `floor` / `ceil` / `abs` | `floor`, `ceil`, `abs`                                                                                              | Standard numeric functions with `null` propagation.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `clamp`                  | `clamp: [min: <Expr>] [, max: <Expr>]`                                                                              | Clamps a finite number to `min:` and/or `max:` bounds.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `number`                 | `number [: <DecimalsExpr>, style: "decimal" \| "percent" \| "compact", currency: <Expr>, sign: "auto" \| "always"]` | Formats finite numbers via `Intl.NumberFormat(@language, ...)` (`null` propagation): uses `@language` thousands grouping by default (`92450 \| number` $\to$ `"92,450"`), locks both `minimumFractionDigits` and `maximumFractionDigits` when `<DecimalsExpr>` (`0..20`) is supplied (`4.5 \| number: 2` $\to$ `"4.50"`), supports `style: "percent" \| "compact"`, `currency: "<ISO-4217>"`, and `sign: "always"` (`"+1,240"`).                                                                                                                                                                                                                                                                                                                              |
| `sum`                    | `sum [: <Expr>]`                                                                                                    | Sums finite numbers, `DurationDrop`s, `UncertainNumber`s, **or** `UncertainDuration`s across an array via `<= 32 KB` streaming buffers (`16 KB` `Float64Array(2000)` accumulator + up to `64` lightweight `~64`-byte leaf provenance descriptors rematerialized on demand in `\| drivers`; flattening nested arrays; `0` when empty; `day` grain when all duration inputs are `day` spans, promoting to `ms` when any input has clock grain; `null` when numbers and durations are mixed).                                                                                                                                                                                                                                                                    |
| `avg`                    | `avg [: <Expr>]`                                                                                                    | Arithmetic mean of finite numbers, `DurationDrop`s, `UncertainNumber`s, **or** `UncertainDuration`s across an array (`null` when empty or when numbers and durations are mixed).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `min` / `max`            | `min [: <Expr>]`, `max [: <Expr>]`                                                                                  | Minimum or maximum across finite numbers, `DurationDrop` timespans, `TemporalDrop` intervals, **or** scenario-wise `Uncertain` distributions (`null` when empty or when incompatible types are mixed).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `estimate`               | `estimate [: <Expr>]`                                                                                               | Empirical small-sample predictive distribution (`UncertainNumber` or `UncertainDuration`) for **one** item from historical `number[]` or `DurationDrop[]` observations (`n < 3` returns `null` for `\| default: ~low, likely, high~` priors; `n >= 3` applies Student-$t$ predictive tail widening preserving single-item unit/grain; see [`Uncertainty.md`](./Uncertainty.md) §4.3).                                                                                                                                                                                                                                                                                                                                                                         |
| `cumulative`             | `cumulative: <Reducer>: <Expr> [as <TargetPath>], ...`                                                              | Item-enriching running reducer (`<Reducer>` $\in$ `{sum, count, avg, min, max}` across numbers, `DurationDrop`s, `UncertainNumber`s, `UncertainDuration`s, and `TemporalDrop` extrema; `0` positional args, emitting a Pass-1 fix-it hint if a bare positional expression is passed). Clones `Record[]` or a single `Record` via `shallowClonePlainRecord` (preserving `NULL_MATCH_PROTO`, `.locations`, `MatchDocument` 4VL carriers, `WeakMap` neighbor metadata, and `SpanRef`s) and writes running step metrics at the item root; Pass 1 rejects duplicate target paths and closed-world `VaultQueryMatch` root keys (`file`, `properties`, `tags`, `aliases`, `cssclasses`, `headings`, `links`, `embeds`, `blocks`, `tasks`, `backlinks`, `locations`). |

### Text, Segmentation, URI & Temporal Filters

| Filter                                  | Signature                                                                                    | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lower` / `upper` / `capitalize`        | `lower`, `upper`, `capitalize`                                                               | Case conversion.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `trim`                                  | `trim [: side: "left" \| "right"]`                                                           | Trims leading/trailing whitespace (default both sides).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `squish`                                | `squish`                                                                                     | Collapses all whitespace runs (including newlines/tabs) into single `' '` and trims ends.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `replace` / `remove`                    | `replace: <Old>, <New> [, at: "first" \| "last"]`, `remove: <Sub> [, at: "first" \| "last"]` | Substring replacement/removal across all occurrences (default) or only the `"first"` / `"last"` match.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `append` / `prepend` / `split` / `join` | `append: <Str>`, `prepend: <Str>`, `split: <Sep>`, `join [: <Sep>]`                          | String concatenation and splitting/joining. `split: ""` splits into Unicode code points without tearing surrogate pairs; `split: " "` trims leading/trailing ASCII whitespace and splits on runs of ASCII whitespace (`[ \t\n\v\f\r]+`) per standard Liquid.                                                                                                                                                                                                                                                                                                                                |
| `truncate`                              | `truncate [: <Len>, by: "words", ellipsis: <Str>]`                                           | Truncates by character length (default `50`) or word count (`by: "words"`, default `15`) with custom `ellipsis:` (default `"..."`).                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `paragraphs` / `sentences` / `words`    | `paragraphs`, `sentences`, `words`                                                           | Synchronous locale-aware text segmentation (`string -> string[]`, `[]` on vacuous input; `Intl.Segmenter(@language)` for `sentences` and word-like `words`, stripping `.rhizome-icon`, `.rhizome-dist`, `.rhizome-cmp`, and `.rhizome-uncertain-inline` spans so rendered icons and uncertain badges add `0` words; see `docs/spec/Visualize.md`, `docs/spec/Icon.md`, and [`Uncertainty.md`](./Uncertainty.md)).                                                                                                                                                                           |
| `slug`                                  | `slug`                                                                                       | Generates a Unicode lowercase hyphen-slug (zero options; legacy `mode:` presets and `cased:` are retired).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `uri`                                   | `uri [: mode: "component" \| "full"]`                                                        | RFC 3986 `%20` + Markdown-safe `%28`/`%29` URI encoding (`"component"` default, `"full"` full-URI; `mode: "decode"` is retired).                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `date`                                  | `date [: <MomentOrPresetExpr>, tz: <TzExpr>]`                                                | Formats timestamps and `TemporalDrop` values using Obsidian Moment tokens or `"iso" \| "short" \| "medium" \| "long" \| "full"` presets, localized via `@language` and shifted to `tz:` (default `@tz`). `strftime` `%` directives are rejected in Pass 1.                                                                                                                                                                                                                                                                                                                                  |
| `duration`                              | `duration [: <PatternExpr>, style: "compact" \| "short" \| "long" \| "digital"]`             | Formats `DurationDrop` / `DurationOffsetDrop` timespans (`null` propagation): `<PatternExpr>` accepts `/` or `,`-separated units from `{y, q, mo, w, d, h, min, s, ms}` (`"y"`, `"y/mo"`, `"w/d"`, `"d/h/min"`), decomposing largest-to-smallest (using exact `Temporal.PlainDate` calendar math on anchored `Date - Date` spans); omitting `<PatternExpr>` selects natural non-zero units for the span's grain, localized via `@language` (`"compact"` default $\to$ `"25y 7mo"`, `"short"` $\to$ `"25 yr, 7 mo"`, `"long"` $\to$ `"25 years, 7 months"`, `"digital"` $\to$ `"02:30:00"`). |

### Markdown, Content, Uncertainty & Debug Output Filters

| Filter         | Signature                                                                                             | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `table`        | `table [: <Expr> [as <TargetPath>], ...] [, left: <Cols>, center: <Cols>, right: <Cols>]`             | Renders GFM Markdown tables with optional inline column projections and `left:`/`center:`/`right:` column alignments (`string` or `string[]`). When piped symbol-tagged `GroupByBucket` rows without positional column projections, default column discovery omits structural `items` and `groups` arrays so `name`, `size`, and any attached rollup fields render cleanly.                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `list`         | `list [: <Expr> [as <TargetPath>], ...] [, markers: <Markers>]`                                       | Renders pure **static, non-mutating** nested Markdown bullet, numbered, and GFM task lists across arrays, records, `NormalizedTask` items (emitting inert `- [<symbol>] <text>` or `- [<symbol>] <ProjectedText>` with zero source-note write-back; `NormalizedTask` exposes the 21-field schema in [`Filter Syntax.md`](./Filter%20Syntax.md) §1), `group` buckets, and `tree` hierarchies (`markers:` accepts `'-'`, `'1.'`, `'- [ ]'`, `'- [x]'`, and `'...'` as a string or array).                                                                                                                                                                                                                                                                                                                                                            |
| `tasks`        | `tasks [: showOrigin: <BoolExpr>]`                                                                    | Dedicated task-management renderer across `NormalizedTask[]`, `VaultQueryMatch[]`, and `GroupByBucket[]` (Post-Core Track `T`; disallowed in inline `◊` and sync item closures): emits interactive `origin`-bound 4-state task rows inside `[data-rhizome-block]` when `isReactive === true`, and emits canonical `^block-id`-stripped Rhizome Markdown task lines when `isReactive === false` (see [`Task Management.md`](./Task%20Management.md) §5.3).                                                                                                                                                                                                                                                                                                                                                                                          |
| `heading`      | `heading [: <Expr>, ...] [, level: <Expr>, markers: <Markers>]`                                       | Renders scalar values and recursive `GroupByBucket` hierarchies as relative ATX headings (`H1..H6`, falling back automatically to `list` with `markers:` past `H6`, with optional positional leaf-item projection; plain-record decomposition and `as` on `heading` are retired).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `sentence`     | `sentence [: <ConnectorExpr>]`                                                                        | Joins items into a locale-aware conjunction list (`Intl.ListFormat(@language)`), or uses an explicit `<ConnectorExpr>`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `icon`         | `icon [: size: <NumberExpr>, color: <ColorExpr>]`                                                     | Renders Obsidian Lucide icons vectorized over `string[]` (`""` on vacuous input, stripping optional `"lucide-"` prefix): emits single-line `<span class="rhizome-icon[ rhizome-icon-<token>]" aria-hidden="true">` inline SVG when `isReactive === true` vs. minimal canonical `` `◊ "<name>" \| icon...` `` code spans in one-time templates (`isReactive === false`), centered via `0.5cap` square `size:` (`(0, 10]`, default `1`) and closed `15`-token theme `color:` (`normal`, `muted`/`dimmed`, `faint`, `accent`, `error`, `warning`, `success`, `red`, `orange`, `yellow`, `green`, `cyan`, `blue`, `purple`, `pink`; see `docs/spec/Icon.md`).                                                                                                                                                                                          |
| `content`      | `content [: <SectionExpr> [as <TargetPath>], ...] [, exclude: <RuleOrArray>, transclude: <BoolExpr>]` | Async Pass-2 content extractor and record enricher (composes orthogonally with `{{ query.scenes \| sort: file.order \| content }}` for binder-ordered manuscript compilation; see [`Tree Order.md`](./Tree%20Order.md)): reads whole note bodies or level-agnostic `#Heading` / `^block` sections (with single-read `as <TargetPath>` enrichment over `VaultQueryMatch[]`), recursively inlines `.md` transclusions up to depth `5` inheriting `exclude:` only (`transclude: true` default), and applies scanner-backed `exclude:` rules (`"title"`, `"#<Heading>"`, `"^<block-id>"`, `"blockids"`, `"comments"`, `"properties"`, `"codeblocks"`, `"```<lang>"`, `"callouts"`, `"[!<type>]"`, `"embeds"`, `"links"`, `"tags"`, `"tasks"`, `"footnotes"`, `"tables"`, plus ordered-last `/regex/` literals; see `docs/spec/One-time Templates.md`). |
| `plot`         | `plot [: title: <StrExpr>, target: <Expr>]`                                                           | Renders a block-level theme-only SVG density curve (`P5` / `P50` / `P95` guides, `>= 1%` wall lollipop spikes, hover CDF crosshair, and `[P1, P99]` heavy-tail axis guard) or `UncertainBoolean` target-band overlay when `isReactive === true`, or a self-contained 3-line frozen ` ```rhizome ` snapshot codeblock when `isReactive === false` (disallowed in inline `◊`; see [`Uncertainty.md`](./Uncertainty.md) §5.3).                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `drivers`      | `drivers [: top: <IntExpr>, title: <StrExpr>]`                                                        | Computes single-pass Spearman rank correlation (`rho`, `share`) and conditional swing (`when low`/`when high`, `when false`/`when true`), grouping loop `hitCount` draws into `"<name> (N independent items)"` and linking every subject & driver as `[[Note Path\|displayName]]`. Returns composable `DriverRow[]`, rendering an input-polarity-colored Tornado / Decision-Flip card when `isReactive === true` or a clean GFM Markdown table when `isReactive === false` ([`Uncertainty.md`](./Uncertainty.md) §5.4).                                                                                                                                                                                                                                                                                                                            |
| `dist` / `cmp` | `dist: <DomainExpr> [, unit: <StrExpr>]`, `cmp [: early: <Expr>, late: <Expr>, both: <Expr>]`         | Synchronous hydration filters decoding compact `44`-char Base64 quantile sketches (`dist`) and 4-bucket boolean breakdowns (`cmp`) emitted by one-time templates back into inline sparklines, micro-bars, or frozen `\| plot` curves ([`Uncertainty.md`](./Uncertainty.md) §5.2).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `visualize`    | `visualize [: <FocusExpr>, ...]`                                                                      | Renders interactive hierarchy visualizations across `group` and `tree` outputs (unwrapping `UncertainNumber` / `UncertainDuration` weights via `.mean` and `[.p5, .p95]` bounds in `gantt`; see `docs/spec/Visualize.md`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `json`         | `json`                                                                                                | Serializes any value to JSON for inspection.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

Retired filters (`push`, `pop`, `shift`, `unshift`, `sample`, `percent`, `int`, `extension`, `segments`, `subpath`, `prune`, `merge`, `find`, `compact`, `locations`, `agg`, and `body`, plus `embed: true` on `wikilink`) are unregistered; Pass 1 emits concise migration hints for retired Rhizome-specific constructs (`agg` -> `sum`/`avg`/`min`/`max`, `group` rollups, `pivot`, or `cumulative`; `merge` / `prune` -> `pick`, `table`, `lookup`, `inside`, `encloses`, `content`, or `cumulative`; `locations` -> `.locations.*` + `flatten`; `find` -> `where` + `first`; `compact` -> `where: (... is not null)`; `percent` -> `number: style: "percent"` or `* 100`; `int` -> `round` / `floor` / `ceil`; `body` -> `content`; `wikilink` `embed: true` -> `embed`).

---

## 7. Decision Records

### `I001` — Unified Expression Grammar, Runtime Namespace & Author-Focused Surface

```mermaid
flowchart TD
  I001{{"(Rev 1.0)<br/>Issue: How should Rhizome tags and filters<br/>accept expressions, projections, and options?"}}

  I001 ip001@==> P001(["REJECTED<br/>(Rev 0.9)<br/>Per-filter quoted string-programs<br/>and Shopify snake_case filter set"])
  I001 ip002@==> P002(["REJECTED<br/>(Rev 1.0)<br/>Unified unquoted ArgList AST,<br/>@-prefixed runtime, single-word stdlib"])
  I001 ip003@==> P011(["ACCEPTED<br/>(Rev 1.1)<br/>Unified ArgList AST, bare this/query keywords,<br/>@-prefixed temporal/runtime, trimmed author stdlib"])

  P002 win001@-- "wins over" --> P001
  P011 win002@-- "wins over" --> P002

  P001 pro001@-- "+" --> P003["(Rev 0.9 - benefit)<br/>Zero patches to LiquidJS Filter<br/>argument tokenizer"]
  P001 con001@-. "-" .-> P004["(Rev 1.0 - cost)<br/>Quotes mean string literal in where<br/>but property program in sort/pick/frontmatter"]
  P001 con002@-. "-" .-> P005["(Rev 1.0 - cost)<br/>Ad-hoc string splitters break on nested<br/>commas, colons, and sigils like >Col"]
  P001 con003@-. "-" .-> P006["(Rev 1.0 - cost)<br/>Unprefixed globals collide with note<br/>fields and shadow silently"]

  P002 pro002@-- "+" --> P007["(Rev 1.0 - benefit)<br/>Quotes strictly mean string literals;<br/>bare identifiers always mean paths"]
  P002 pro003@-- "+" --> P008["(Rev 1.0 - benefit)<br/>One parser handles positional Expr,<br/>asc/desc, as TargetPath, and key: val"]
  P002 pro004@-- "+" --> P009["(Rev 1.0 - benefit)<br/>Read-only @* namespace prevents<br/>shadowing and unifies @today with Query"]
  P002 con004@-. "-" .-> P010["(Rev 1.0 - cost)<br/>Requires isolated LiquidJS Tokenizer,<br/>Filter, and Context kernel hooks"]

  P011 pro005@-- "+" --> P007
  P011 pro006@-- "+" --> P008
  P011 pro007@-- "+" --> P012["(Rev 1.1 - benefit)<br/>Bare reserved this and query read naturally<br/>while @item, @loop, @today, @input stay collision-free"]
  P011 pro008@-- "+" --> P013["(Rev 1.1 - benefit)<br/>Retiring 16 holdover filters and 3 tag forms<br/>leaves one canonical idiom per author task"]
  P011 con005@-. "-" .-> P014["(Rev 1.1 - cost)<br/>Reserves unquoted this and query keywords;<br/>frontmatter keys require .this or properties.this"]

  P007 thus001@---> C001("(Rev 1.0)<br/>Pass-1 static string-literal guard on property-key filters")
  P008 thus002@---> C002("(Rev 1.0)<br/>as is reserved exclusively for TargetPath projection")
  P012 thus004@---> C004("(Rev 1.1)<br/>this and query are unshadowable keywords; @this and @query fail Pass 1")
  P013 thus005@---> C005("(Rev 1.1)<br/>Retired unless, block comment, render for:, and 16 filters fail Pass 1 with hints")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I001 issue
  class P001,P002 rejected
  class P011 accepted
  class P003,P004,P005,P006,P007,P008,P009,P010,P012,P013,P014 argument
  class C001,C002,C004,C005 consequence
  class pro001,pro002,pro003,pro004,pro005,pro006,pro007,pro008 linkPro
  class con001,con002,con003,con004,con005 linkCon

  ip003@{ animate: true }
  pro005@{ animate: true }
  pro006@{ animate: true }
  pro007@{ animate: true }
  pro008@{ animate: true }
  con005@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
  thus004@{ animate: true }
  thus005@{ animate: true }
```

> _Note:_ `C003` / `thus003` (_"All root globals, `@item`, `@loop`, and `@today` use `@` prefix"_) from `Rev 1.0` is retired at `Rev 1.1` and never reused.

### `I002` — Aggregation, Hierarchical Rollups, Matrix Pivots & Running Totals

```mermaid
flowchart TD
  I002{{"(Rev 1.1)<br/>Issue: How should authors express scalar totals,<br/>grouped rollups, cross-tabs, and running step metrics?"}}

  I002 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Monolithic | agg 14-metric step array,<br/>Array total* expandos, and 5-way | merge"])
  I002 ip002@==> P002(["REJECTED<br/>(Rev 1.1)<br/>Numeric-only sum/avg, vertical-only | group<br/>rollups, and item-enriching | cumulative"])
  I002 ip003@==> P011(["ACCEPTED<br/>(Rev 1.2)<br/>Number + Duration sum/avg/min/max, | group rollups,<br/>2D | pivot matrices, and item-enriching | cumulative"])

  P002 win001@-- "wins over" --> P001
  P011 win002@-- "wins over" --> P002

  P001 pro001@-- "+" --> P003["(Rev 1.0 - benefit)<br/>Single pass computes both running<br/>and whole-array metrics at once"]
  P001 con001@-. "-" .-> P004["(Rev 1.1 - cost)<br/>Parallel step arrays detach items and require<br/>5-way | merge before | table or | list"]
  P001 con002@-. "-" .-> P005["(Rev 1.1 - cost)<br/>Array total* expandos vanish on any<br/>downstream | where, | sort, or | slice"]
  P001 con003@-. "-" .-> P006["(Rev 1.1 - cost)<br/>Cannot compute bottom-up rollups<br/>across multi-level | group hierarchies"]

  P002 pro002@-- "+" --> P007["(Rev 1.1 - benefit)<br/>Scalar sum/avg/min/max compose directly<br/>on flat and nested arrays"]
  P002 pro003@-- "+" --> P008["(Rev 1.1 - benefit)<br/>| group computes sum/count/avg/min/max<br/>bottom-up on every GroupByBucket level"]
  P002 pro004@-- "+" --> P009["(Rev 1.1 - benefit)<br/>| cumulative clones items with NULL_MATCH_PROTO<br/>and SpanRefs intact—no | merge needed"]
  P002 con004@-. "-" .-> P010["(Rev 1.1 - cost)<br/>Requires symbol-tagged GroupByBucket detection<br/>and closed-world VaultQueryMatch key guards"]
  P002 con005@-. "-" .-> P012["(Rev 1.2 - cost)<br/>Cannot cross-tabulate dynamic column keys<br/>or aggregate Date - Date DurationDrops"]

  P011 pro005@-- "+" --> P007
  P011 pro006@-- "+" --> P008
  P011 pro007@-- "+" --> P009
  P011 pro008@-- "+" --> P013["(Rev 1.2 - benefit)<br/>Reducers aggregate DurationDrops natively and<br/>| pivot emits plain Record[] rows for | table"]
  P011 con006@-. "-" .-> P010

  P008 thus001@---> C001("(Rev 1.1)<br/>GroupByBucket reserves name, items, size, groups and carries a bucket symbol")
  P009 thus002@---> C002("(Rev 1.1)<br/>| agg, | merge, and | prune are retired with Pass-1 migration hints")
  P010 thus003@---> C003("(Rev 1.1)<br/>| cumulative forbids 0-key positional args and closed-world VaultQueryMatch root keys")
  P013 thus004@---> C004("(Rev 1.2)<br/>| pivot outputs plain Record[] and shares reducer semantics across numbers and Durations")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I002 issue
  class P001,P002 rejected
  class P011 accepted
  class P003,P004,P005,P006,P007,P008,P009,P010,P012,P013 argument
  class C001,C002,C003,C004 consequence
  class pro001,pro002,pro003,pro004,pro005,pro006,pro007,pro008 linkPro
  class con001,con002,con003,con004,con005,con006 linkCon

  ip003@{ animate: true }
  pro005@{ animate: true }
  pro006@{ animate: true }
  pro007@{ animate: true }
  pro008@{ animate: true }
  con006@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
  thus003@{ animate: true }
  thus004@{ animate: true }
```

### `I003` — Preserving Local `this` Across `| content` & Nested Transclusions

```mermaid
flowchart TD
  I003{{"(Rev 1.1)<br/>Issue: How should host-relative this references behave<br/>when compiling note content into another note?"}}

  I003 ip001@==> P001(["REJECTED<br/>(Rev 1.1)<br/>Mutable {% assign this = 'path' %} or<br/>mid-block host switching"])
  I003 ip002@==> P002(["REJECTED<br/>(Rev 1.1)<br/>Fence from 'path' pinning and source-note ◊<br/>on single-note | body without transclusions"])
  I003 ip003@==> P011(["ACCEPTED<br/>(Rev 1.2)<br/>Fence from 'path' pinning and per-source ◊ evaluation<br/>across | content and depth-5 .md transclusions"])

  P011 win001@-- "wins over" --> P002

  P001 pro001@-- "+" --> P003["(Rev 1.1 - benefit)<br/>Reuses existing tag syntax without<br/>extending opening codeblock fence grammar"]
  P001 con001@-. "-" .-> P004["(Rev 1.1 - cost)<br/>Breaks Pass-1 query partitioning, Tier-1 this<br/>folding, and single-host ActiveQueryRoster"]
  P001 con002@-. "-" .-> P005["(Rev 1.1 - cost)<br/>Weakens unshadowable read-only this<br/>and creates mid-template state transitions"]
  P001 con003@-. "-" .-> P006["(Rev 1.1 - cost)<br/>Cannot protect standalone inline ◊ spans<br/>outside fenced rhizome blocks"]

  P002 pro002@-- "+" --> P007["(Rev 1.1 - benefit)<br/>Static fence header keeps one immutable host<br/>for Pass-1 folding, cache keys, and sentinels"]
  P002 pro003@-- "+" --> P008["(Rev 1.1 - benefit)<br/>One-time extraction injects from '<source>'<br/>onto from-less fences while reactive strips them"]
  P002 pro004@-- "+" --> P009["(Rev 1.1 - benefit)<br/>Synchronous inline ◊ spans evaluate against<br/>the source note before emission"]
  P002 con004@-. "-" .-> P010["(Rev 1.1 - cost)<br/>Extends fence grammar and requires graceful<br/>NULL_MATCH_PROTO fallback when target is missing"]
  P002 con005@-. "-" .-> P012["(Rev 1.2 - cost)<br/>Leaving nested .md transclusions unexpanded<br/>loses scene prose or rebinds nested ◊ spans"]

  P011 pro005@-- "+" --> P007
  P011 pro006@-- "+" --> P009
  P011 pro007@-- "+" --> P013["(Rev 1.2 - benefit)<br/>| content binds per-source this and rewrites from-less<br/>fences across both root notes and .md transclusions"]
  P011 con006@-. "-" .-> P010

  P007 thus001@---> C001("(Rev 1.1)<br/>Fence from '<path>' and {% target %} are mutually exclusive in Pass 1")
  P007 thus002@---> C002("(Rev 1.1)<br/>CodeBlockRenderCache and RenderSentinelStore key by resolved fromPath")
  P013 thus004@---> C004("(Rev 1.2)<br/>| content binds per-source this across depth-5 transclusions; reactive mode strips rhizome fences")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I003 issue
  class P001,P002 rejected
  class P011 accepted
  class P003,P004,P005,P006,P007,P008,P009,P010,P012,P013 argument
  class C001,C002,C004 consequence
  class pro001,pro002,pro003,pro004,pro005,pro006,pro007 linkPro
  class con001,con002,con003,con004,con005,con006 linkCon

  ip003@{ animate: true }
  pro005@{ animate: true }
  pro006@{ animate: true }
  pro007@{ animate: true }
  con006@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
  thus004@{ animate: true }
```

> _Note:_ `C003` / `thus003` (_"One-time `| body` rewrites from-less rhizome fences; reactive `| body` strips rhizome fences"_) from `Rev 1.1` is retired at `Rev 1.2` and never reused.

### `I004` — Unified `| content` Extraction, Exclusion Catalog & `as <TargetPath>` Enrichment

```mermaid
flowchart TD
  I004{{"(Rev 1.2)<br/>Issue: How should templates extract, clean, and enrich<br/>Markdown note content, sections, and transclusions?"}}

  I004 ip001@==> P001(["REJECTED<br/>(Rev 1.1)<br/>Exclusion-only scalar | body with separate<br/>heading: and language: options"])
  I004 ip002@==> P002(["ACCEPTED<br/>(Rev 1.2)<br/>Unified | content with positional SectionExpr [as TargetPath],<br/>inherited-exclude transclusions, and single exclude: list"])

  P002 win001@-- "wins over" --> P001

  P001 pro001@-- "+" --> P003["(Rev 1.1 - benefit)<br/>Small 6-keyword exclusion set for<br/>whole-note cloning"]
  P001 con001@-. "-" .-> P004["(Rev 1.2 - cost)<br/>Cannot positively extract #Synopsis or ^block<br/>without leaking unknown ad-hoc headings"]
  P001 con002@-. "-" .-> P005["(Rev 1.2 - cost)<br/>Scalar-only async filter cannot feed prose<br/>word counts into sync group/cumulative/table"]
  P001 con003@-. "-" .-> P006["(Rev 1.2 - cost)<br/>'headings' vs. heading: conflates stripping<br/># title lines with deleting section subtrees"]

  P002 pro002@-- "+" --> P007["(Rev 1.2 - benefit)<br/>Positional SectionExpr extracts whole notes, #Headings,<br/>or ^blocks while exclude: strips nested subsections"]
  P002 pro003@-- "+" --> P008["(Rev 1.2 - benefit)<br/>as TargetPath enriches VaultQueryMatch[] once in Pass 2<br/>without polluting NormalizedDocumentCache"]
  P002 pro004@-- "+" --> P009["(Rev 1.2 - benefit)<br/>'title', level-agnostic '#Heading', Obsidian sigils,<br/>and ordered-last /regex/ unify all exclusions"]
  P002 con004@-. "-" .-> P010["(Rev 1.2 - cost)<br/>Requires depth-5 cycle-guarded transclusion<br/>traversal inheriting exclude: only"]

  P007 thus001@---> C001("(Rev 1.2)<br/>| body, heading:, and language: are retired in favor of | content")
  P009 thus002@---> C002("(Rev 1.2)<br/>exclude: rejects ##+ multi-hash strings and runs /regex/ rules last in order")
  P010 thus003@---> C003("(Rev 1.2)<br/>Child .md transclusions derive inclusion from link subpath and inherit exclude:")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I004 issue
  class P001 rejected
  class P002 accepted
  class P003,P004,P005,P006,P007,P008,P009,P010 argument
  class C001,C002,C003 consequence
  class pro001,pro002,pro003,pro004 linkPro
  class con001,con002,con003,con004 linkCon

  ip002@{ animate: true }
  pro002@{ animate: true }
  pro003@{ animate: true }
  pro004@{ animate: true }
  con004@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
  thus003@{ animate: true }
```

### `I005` — Output-Invisible Sequence Neighbors (`| window` & `@prev` / `@next`)

```mermaid
flowchart TD
  I005{{"(Rev 1.2)<br/>Issue: How should pipeline expressions inspect adjacent<br/>sequence items without polluting rendered output?"}}

  I005 ip001@==> P001(["REJECTED<br/>(Rev 1.2)<br/>Attach enumerable prev and next keys<br/>onto cloned item records"])
  I005 ip002@==> P002(["ACCEPTED<br/>(Rev 1.2)<br/>Zero-arg | window pinning WeakMap neighbors<br/>exposed via read-only @prev and @next scope bindings"])

  P002 win001@-- "wins over" --> P001

  P001 pro001@-- "+" --> P003["(Rev 1.2 - benefit)<br/>Uses ordinary property access without<br/>scope-lookup hooks"]
  P001 con001@-. "-" .-> P004["(Rev 1.2 - cost)<br/>Leaks prev and next columns into unprojected<br/>| table, | list, | json, and {% frontmatter %}"]
  P001 con002@-. "-" .-> P005["(Rev 1.2 - cost)<br/>Collides with user frontmatter properties<br/>named prev or next"]

  P002 pro002@-- "+" --> P006["(Rev 1.2 - benefit)<br/>Object.keys(item) is unchanged—neighbors never<br/>appear in output unless explicitly projected"]
  P002 pro003@-- "+" --> P007["(Rev 1.2 - benefit)<br/>Read-only @prev and @next match @item / @loop<br/>and survive downstream | where: filtering"]
  P002 con003@-. "-" .-> P008["(Rev 1.2 - cost)<br/>Requires WeakMap propagation in<br/>shallowClonePlainRecord and evalExprWithItemSync"]

  P006 thus001@---> C001("(Rev 1.2)<br/>| window takes 0 args and adds zero enumerable properties to items")
  P007 thus002@---> C002("(Rev 1.2)<br/>evalExprWithItemSync binds @prev/@next; RhizomeLoopDrop exposes @loop.prev/@loop.next")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I005 issue
  class P001 rejected
  class P002 accepted
  class P003,P004,P005,P006,P007,P008 argument
  class C001,C002 consequence
  class pro001,pro002,pro003 linkPro
  class con001,con002,con003 linkCon

  ip002@{ animate: true }
  pro002@{ animate: true }
  pro003@{ animate: true }
  con003@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
```

### `I006` — Theme-Aware `| icon` Filter, Mode-Split Emission, & Closed Theme Color Vocabulary

```mermaid
flowchart TD
  I006{{"(Rev 1.2)<br/>Issue: How should authors render Lucide icons<br/>across reactive views, one-time templates, and inline spans?"}}

  I006 ip001@==> P001(["REJECTED<br/>(Rev 1.2)<br/>Positional {% icon name size color rot anim %} tag<br/>emitting raw SVG everywhere with arbitrary CSS colors"])
  I006 ip002@==> P002(["ACCEPTED<br/>(Rev 1.2)<br/>| icon filter with named size:/color:, 15 theme tokens,<br/>0.5cap geometry, mode-split emission, and EditorSuggest"])

  P002 win001@-- "wins over" --> P001

  P001 pro001@-- "+" --> P003["(Rev 1.2 - benefit)<br/>Reads keyword-first when typed standalone<br/>without editor autocomplete"]
  P001 con001@-. "-" .-> P004["(Rev 1.2 - cost)<br/>Cannot compose inside inline ◊ expressions,<br/>| pick, | map, | table, or | list pipelines"]
  P001 con002@-. "-" .-> P005["(Rev 1.2 - cost)<br/>One-time templates dump multi-hundred-byte raw SVG<br/>into vault Markdown and break | content idempotence"]
  P001 con003@-. "-" .-> P006["(Rev 1.2 - cost)<br/>Arbitrary #hex and rgb() colors clash across<br/>Light/Dark mode switches and community themes"]

  P002 pro002@-- "+" --> P007["(Rev 1.2 - benefit)<br/>Single | icon filter composes everywhere:<br/>{{ }}, echo, | pick, | map, | table, | list, and inline ◊"]
  P002 pro003@-- "+" --> P008["(Rev 1.2 - benefit)<br/>isReactive emits single-line span SVG reactively<br/>and clean ◊ inline spans in one-time templates"]
  P002 pro004@-- "+" --> P009["(Rev 1.2 - benefit)<br/>Closed 15-token --text-* / --color-* classes and<br/>0.5cap inline-flex square stay theme- and line-safe"]
  P002 pro005@-- "+" --> P010["(Rev 1.2 - benefit)<br/>EditorSuggest expands prose and expression-start<br/>icon triggers with zero bundled catalog bytes"]
  P002 con004@-. "-" .-> P011["(Rev 1.2 - cost)<br/>Requires hexagonal IconPort, 0-word stripping in | words,<br/>and four-context EditorSuggest trigger parsing"]

  P007 thus001@---> C001("(Rev 1.2)<br/>No {% icon %} tag, rotate:, or spin:; | icon vectorizes over string[]")
  P008 thus002@---> C002("(Rev 1.2)<br/>One-time triggers emit minimal canonical ◊ spans; | words strips .rhizome-icon")
  P009 thus003@---> C003("(Rev 1.2)<br/>color: accepts only 7 Theme text + 8 Theme color tokens (+ dimmed -> muted)")
  P010 thus004@---> C004("(Rev 1.2)<br/>RhizomeIconSuggest queries getIconIds() lazily with live swatches and SVGs")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I006 issue
  class P001 rejected
  class P002 accepted
  class P003,P004,P005,P006,P007,P008,P009,P010,P011 argument
  class C001,C002,C003,C004 consequence
  class pro001,pro002,pro003,pro004,pro005 linkPro
  class con001,con002,con003,con004 linkCon

  ip002@{ animate: true }
  pro002@{ animate: true }
  pro003@{ animate: true }
  pro004@{ animate: true }
  pro005@{ animate: true }
  con004@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
  thus003@{ animate: true }
  thus004@{ animate: true }
```
