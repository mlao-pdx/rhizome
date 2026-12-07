# Rhizome Template Syntax Specification

Rhizome's template engine builds on **LiquidJS (`10.31.x`)** while replacing Liquid's fragmented argument mini-grammars, quoted string-programs, and `snake_case` naming with a **single unified expression and argument grammar**. Every Rhizome tag and filter shares the same lexical tokens, expression rules, operator precedence, `@` runtime namespace, and `as <TargetPath>` projection syntax.

---

## 1. Core Language Invariants

1. **One `<ArgList>` Grammar Across Tags and Filters:** Positional arguments (`<Expr> [asc|desc] [as <TargetPath>]`) always precede named `key: <Expr> [as <TargetPath>]` options, separated by commas (`,`).
2. **One `as` Keyword Meaning:** `as <TargetPath>` always names an output binding, column, or record path. Named options never use `as:` as an option key.
3. **Universal `as` Omission Rule (`x` $\equiv$ `x as leaf(x)`):** Whenever `as` is omitted on a path expression (`file.basename`, `.status`, `."due date"`, `properties["due date"]`, `@this.tags`, `title`), the target key defaults to the path's leaf segment (`basename`, `status`, `due date`, `tags`, `title`). Literals (`"Book"`, `42`, `[...]`, `@today`), classifier selectors (`.(<Classifier>)`, `note.(<Classifier>)`, `@this.(<Classifier>)`), and computed `(...)` expressions require an explicit `as <TargetPath>` in named-slot contexts (`pick`, `agg`, `frontmatter`, `prompt`, `suggest`).
4. **Quote Purity (`"..."` / `'...'` Means String Literal Only):** Single- and double-quoted strings are strictly string literals—never property paths or embedded mini-programs. Passing a static string literal in a property-key filter position (such as `| sort: "file.basename"` or `| map: "title"`) fails in Pass 1 with a diagnostic instructing the author to remove the quotes.
5. **Universal Read-Only `@` Prefix:** Every Rhizome-provided runtime object, scoped loop/filter binding (`@item`, `@loop`), and relative temporal anchor (`@today`, `@now`, `@thisweek`) starts with `@` and is read-only. User bindings (`assign`, `capture`, `for`, `render`, `query`, `as`) cannot start with `@`.
6. **Single-Word Naming (`camelCase` Only When Irreducible):** Every tag name, filter name, option key, and runtime property uses a single lowercase word (or `camelCase` such as `allowFalse`, `indexCount`, `totalSum`, `isDesktop` when two words are irreducible)—never `snake_case`.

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

Expr           ::= Literal                  /* "text", 42, -5, true, false, null, empty, blank (nil is retired) */
                 | DurationLiteral          /* [+-]?\d+(ms|min|mo|y|q|w|d|h|m|s): 7d, 2w, 3mo, 1y, 1q, 12h, 30min (or 30m), 45s, 500ms */
                 | TemporalOrRange          /* @today, @now-30min, @thisquarter+1q, 2026-Q4, 2026-W49, 2026-12-06-14d, 2026-12-06T14:30:00Z, 2026-01..2026-03, 1..10 */
                 | RegexLiteral             /* /pattern/imsu (after `matches` or comparison operators) */
                 | ArrayLiteral             /* [], ["a", "b", (x | upper)] */
                 | PathAccess               /* file.basename, .status, ."due date", .(Frodo > Act 1), @this.(up > primary), arr[0] */
                 | "(" FilteredExpr ")"     /* (file.size / 1024 | round: 1), (not .done and .score > 0) */

TemporalOrRange ::= IsoDateLiteral
                  | RelativeAnchor CompactOffset?
                  | RangeEndpoint ".." RangeEndpoint

RangeEndpoint   ::= IsoDateLiteral
                  | RelativeAnchor CompactOffset?
                  | Literal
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

- **Unquoted Temporal & Compact Offset Parity with `{% query %}` (`docs/spec/Filter Syntax.md` §2.2):**
  - `IsoDateLiteral` (`readIsoDateLiteralToken`) accepts unquoted ISO months (`YYYY-MM`), quarters (`YYYY-Q[1-4]`), ISO-8601 weeks (`YYYY-W01..W53`, validating 52- vs. 53-week ISO years), calendar dates (`YYYY-MM-DD`), and full `T`-separated ISO datetimes (`YYYY-MM-DDTHH:mm[:ss[.sss]][Z|±HH[:]mm]`)—eliminating the need to quote `datetime` literals in templates while keeping Query and Template literals identical. (Bare 4-digit integers like `2026` remain `number` literals in `Expr` unless paired with `..` in a temporal range or coerced against a temporal operand in a comparison.)
  - Compact unspaced `±<N><unit>` offsets across all 9 duration units (`y`, `q`, `mo`, `w`, `d`, `h`, `min`/`m`, `s`, `ms`) are supported identically on `@` temporal anchors (`@today-3w`, `@now-30min`, `@thisquarter+1q`, plus unitless `@<dayAnchor>±N` day default) and `YYYY-MM-DD` date literals (`2026-12-06-14d`).

### Parenthesization Rule

- Inside comma-separated `<ArgList>` positions, filter pipelines (`|`) and binary/unary operators (`+`, `-`, `*`, `/`, `%`, `==`, `and`, `not`, …) wrap in `(...)` so `,`, `:`, and `|` are unambiguous at every nesting depth:
  ```liquid
  {{ @query.tasks
     | where: (properties.priority >= 3 and properties.due <= @today+7d)
     | pick: file.basename as Task, (file.size / 1024 | round: 1) as "Size (KB)"
     | table: right: "Size (KB)" }}
  ```
- Single-expression slots without comma lists (`{{ ... }}`, `{% echo ... %}`, `{% if ... %}`, `{% elsif ... %}`, `{% unless ... %}`, `{% case ... %}`, `{% assign x = ... %}`) accept unparenthesized `<FilteredExpr>` pipelines directly.
- Ranges (`lhs..rhs` and `(lhs..rhs)`) require compact `..` with no surrounding spaces (`1..5`, `@yesterday..@tomorrow`, `2026-01..2026-03`, `2026-Q1..2026-Q3`).

---

## 3. Operators & Precedence

Binary operators are **left-associative** (`10 - 3 - 2 == 5`, `12 / 3 * 2 == 8`); unary `not` is **right-associative** (`not not true == true`).

|   Precedence   | Operators                                                               | Associativity | Semantics                                                                                                                                                                                                                                                                   |
| :------------: | ----------------------------------------------------------------------- | :-----------: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `5` (tightest) | `*`, `/`, `%`                                                           |     Left      | Floating-point multiplication, division, modulo. Returns `null` (`VACUOUS` in 4VL predicates) on `/ 0`, `% 0`, or missing/`null` operands; propagates `INVALID` on non-coercible `OpenWorldPropertyCarrier` entries in 4VL predicates.                                      |
|      `4`       | `+`, whitespace-delimited `-`                                           |     Left      | Numeric addition/subtraction, **plus** 9-unit temporal shifting (`Temporal + Duration`, `Duration + Temporal`, `Temporal - Duration`, e.g. `@today + 7d`, `.due - 2w`, `@now - 30min`). `Date - Date` returns `null` (with a rewrite hint in `rhizome-sample` walkthrough). |
|      `3`       | `==`, `!=`, `>`, `<`, `>=`, `<=`, `contains`, `matches`, `is [not] ...` |     Left      | 4VL existential scalar and directional temporal (`LHS ⊆ RHS`) comparisons (`a != b` is `not (a == b)`), regex `matches /pattern/imsu`, and crisp 2VL epistemic postfix tests (`is [not] null \| present \| missing \| valid \| invalid`; `== null` lowers to `is null`).    |
|      `2`       | `not`                                                                   | Right (unary) | 4VL negation (swaps `TRUE` ↔ `FALSE`, preserving `VACUOUS` and `INVALID`). Collapses `{FALSE, VACUOUS, INVALID}` to `false` in `{% if %}`.                                                                                                                                  |
|      `1`       | `and`                                                                   |     Left      | 4VL conjunction (`FALSE` dominates; `INVALID` takes priority over `VACUOUS`).                                                                                                                                                                                               |
| `0` (loosest)  | `or`                                                                    |     Left      | 4VL disjunction (`TRUE` dominates; `INVALID` takes priority over `VACUOUS`).                                                                                                                                                                                                |

### 3.1 Hyphen (`-`) Lexical Disambiguation

Binary subtraction (`-`) is recognized **only in binary-operator position when surrounded by whitespace** (`a - b`). Unspaced hyphens remain part of:

- Kebab-case identifiers (`reading-status`, `my-note`)
- Unquoted ISO temporal literals (`2026-11-28`, `2026-01`, `2026-Q4`, `2026-W49`, `2026-12-06T14:30:00-08:00`)
- Negative numbers and duration offsets in operand position (`-5`, `a - -2`, `-7d`)
- Compact relative anchor and `YYYY-MM-DD` offsets across all 9 units (`@today-3w`, `@now-30min`, `2026-12-06-14d`, symmetrical with `+`)

### 3.2 Directional Temporal `==`, `OpenWorldPropertyCarrier` 4VL Arithmetic & `Date - Date`

1. **Directional Temporal `==` Containment (`LHS ⊆ RHS`):**
   - Across `TemporalDrop.equals`, `OpenWorldPropertyCarrier`, `compareScalarValues4VL`, and 2-arg `where` / `reject` / `find` / `has`, temporal equality `A == B` evaluates **directional containment** (`A.start >= B.start && A.end <= B.end`; `A != B` is `not (A == B)`), retiring `symmetricTemporalEq: true`.
   - Preserves transitivity, the partial-order lattice law `(A == B) <=> (A >= B and A <= B)`, and invariance when binding expressions via `{% assign %}`. Because literals and `@` anchors are valid on either side of `==`, containment can be tested in either direction explicitly (`.due == @thismonth` tests `.due ⊆ @thismonth`; `@today == .window` tests `@today ⊆ .window`).
2. **`OpenWorldPropertyCarrier` Element-Wise 4VL Arithmetic & Shifts:**
   - Inside 4VL predicate contexts (`| where:`, `| reject:`, `| find:`, `| has:`), arithmetic (`*`, `/`, `%`, `+`, `-`) and 9-unit duration shifts over an `OpenWorldPropertyCarrier` transform occurrences element-wise rather than collapsing multi-entry arrays to `null`: vacuous entries (`null`, `/ 0`, `% 0`) stay vacuous, non-coercible entries (e.g. `"TBD"` in `.actual > .budget * 1.1`) stay `INVALID`, and downstream comparisons reduce via `or4VL` in exact lockstep with `{% query %}`.
   - Outside 4VL predicate contexts, non-scalar array arithmetic (`{{ [1, 2] + 5 }}`, `{{ note.properties.scores + 5 }}`) continues to evaluate to `null` (use `| map: (@item + 5)` for element-wise projection).
3. **Dynamic `Date - Date` Returns `null`:**
   - Subtracting two temporal values (`Temporal - Temporal`, such as `{{ note.due - note.start }}` or `.due - .start` inside `| where:`) evaluates to `null` (`VACUOUS` in 4VL predicates) rather than producing ambiguous DST or variable-month durations. In `rhizome-sample`, `Template Walkthrough` surfaces an actionable **Fix** hint to shift one side by a duration instead (e.g. `.due > .start + 3w` or `.due - 3w > .start`).

---

## 4. Runtime `@` Namespace & Item Scoping

All Rhizome-injected bindings start with `@` and cannot be overwritten or shadowed by user variables or data records:

| Binding                                                                                                                      | Scope                                  | Description                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@this`                                                                                                                      | Root & partials                        | Stage-1 11-field `VaultQueryMatch` snapshot of the hosting note (`file`, `aliases`, `tags`, `cssclasses`, `headings`, `links`, `embeds`, `blocks`, `tasks`, `properties`, `backlinks`) plus lazy Stage-2 `.locations` (`{ aliases, tags, properties }`), or staged virtual target note when `@trigger == "newNote"`. Prototype properties (`constructor`, `__proto__`, `toString`) are blocked via `NullMatchProto` and `ownPropertyOnly: true`. |
| `@query.<name>`                                                                                                              | Root & partials                        | Effective result array bound by `{% query <name> %}` (excluding internal `'◊'` keys). Always `{}` inside inline `` `◊ ...` `` expressions.                                                                                                                                                                                                                                                                                                       |
| `@trigger`                                                                                                                   | Root & partials                        | `'newNote'` \| `'atCursor'` \| `'dynamicCodeblock'`.                                                                                                                                                                                                                                                                                                                                                                                             |
| `@template`                                                                                                                  | Root & partials                        | Normalized metadata + `.folders` of the executing template file (`null` in `dynamicCodeblock` outside `templatesFolder`).                                                                                                                                                                                                                                                                                                                        |
| `@target`                                                                                                                    | Root & partials                        | Vault-relative target note path staged by `{% target %}` (initialized to `'untitled.md'`).                                                                                                                                                                                                                                                                                                                                                       |
| `@frontmatter`                                                                                                               | Root & partials                        | Frozen snapshot of frontmatter staged so far via `{% frontmatter %}`.                                                                                                                                                                                                                                                                                                                                                                            |
| `@vault`                                                                                                                     | Root & partials                        | Vault name string.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `@tz`                                                                                                                        | Root & partials                        | Active IANA timezone identifier (e.g. `'America/New_York'`, `'UTC'`).                                                                                                                                                                                                                                                                                                                                                                            |
| `@language`                                                                                                                  | Root & partials                        | Active Obsidian UI BCP-47 locale tag (e.g. `'en'`, `'de'`, `'fr'`).                                                                                                                                                                                                                                                                                                                                                                              |
| `@platform`                                                                                                                  | Root & partials                        | Frozen Obsidian platform flags (`isDesktop`, `isMobile`, `isMacOS`, `isWin`, `isLinux`, `isIosApp`, `isAndroidApp`, `isPhone`, `isTablet`, `isSafari`).                                                                                                                                                                                                                                                                                          |
| `@now`, `@today`, `@yesterday`, `@tomorrow`, `@(last\|this\|next)(day\|week\|month\|quarter\|year)`, `@<anchor>±<N>[<unit>]` | Root & partials                        | Pinned `TemporalDrop` half-open `[start, end)` intervals in `@tz` across all 9 compact offset units (`y`, `q`, `mo`, `w`, `d`, `h`, `min`/`m`, `s`, `ms`, plus unitless day default on day anchors).                                                                                                                                                                                                                                             |
| `@item`                                                                                                                      | Lazy collection filters                | Current element under evaluation (`(@item \| lower)`, `(@item > 10)`, `@item["spaced key"]`). Plain record properties on `@item` are also pushed directly onto the filter's item scope (`file.basename`, `properties.status`), falling back to outer user variables when absent on `@item`.                                                                                                                                                      |
| `@loop`                                                                                                                      | `{% for %}` & `{% render ..., for: %}` | Loop metadata Drop: `.index` (1-based), `.index0` (0-based), `.rindex`, `.rindex0`, `.first`, `.last`, `.length`, `.parentloop`.                                                                                                                                                                                                                                                                                                                 |
| `@input`, `@created`, `@active`, `@selection`, `@selections`, `@clipboard`                                                   | Reserved (Phase 3/4)                   | Interactive prompt bindings (`@input.<name>`), multi-block created-note ledger (`@created`), and active editor context.                                                                                                                                                                                                                                                                                                                          |

---

## 5. Codeblock Fences & Tag Reference

### Opening Fence `TabMode`

Post-creation tab behavior in `"newNote"` mode is declared on the opening codeblock fence (defaulting to `'background'` when omitted):

````markdown
```rhizome
```

```rhizome active
```

```rhizome closed
```

```rhizome-sample active
```
````

Unrecognized extra tokens on the opening fence line emit a Pass-1 `TEMPLATE_SYNTAX_ERROR`.

### Tags

| Tag                      | Syntax                                                                                        | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------ | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `query`                  | `{% query <name> [, cutoff: <Expr>] %} ... {% endquery %}`                                    | Extracts a vault query into `@query.<name>`. Default `cutoff` is `5000`; `cutoff: 0` disables truncation. Forbidden inside loops.                                                                                                                                                                                                                                                                                                          |
| `target`                 | `{% target <Expr> [, mode: <Expr>] %}`                                                        | Sets `@target` (and updates virtual `@this.file.*` in `"newNote"` mode). Phase 1 supports `mode: "create"` (default).                                                                                                                                                                                                                                                                                                                      |
| `frontmatter`            | `{% frontmatter <ArgList> %}`                                                                 | Stages YAML frontmatter in last-executed-wins order: passing a `VaultQueryMatch` (`sourceNote`, `@template`) copies **only** frontmatter-sourced user properties plus frontmatter `tags`, `aliases`, and `cssclasses` (excluding inline occurrences and `◊Rhizome`); plain maps (`(other.properties \| pick: a, b)`) copy all keys; `<Expr> [as <TargetPath>]` projects values (`"open" as status`, `["#a", "#b"] as tags`, `@this.tags`). |
| `heading`                | `{% heading <Expr> %} ... {% endheading %}`                                                   | Scopes the active heading level (`1..6`, `"promote"`, `"demote"`, or dynamic `(base + 1)`), restoring on exit.                                                                                                                                                                                                                                                                                                                             |
| `rhizome`                | `{% rhizome ... %}`                                                                           | Multi-line tag-script block without inner `{% %}` delimiters. Supports `#` line comments, multi-line `comment ... endcomment` blocks (including nested `comment` blocks), multi-line continuations, `echo`, and nested `query ... endquery`.                                                                                                                                                                                               |
| `echo`                   | `{% echo <FilteredExpr> %}`                                                                   | Evaluates and emits `<FilteredExpr>` (primary output statement inside `{% rhizome %}`).                                                                                                                                                                                                                                                                                                                                                    |
| `if` / `unless` / `case` | `{% if <InfixExpr> %}`, `{% unless <InfixExpr> %}`, `{% case <Expr> %} ... {% when <Expr> %}` | Standard conditional branching (`elsif`, `else`).                                                                                                                                                                                                                                                                                                                                                                                          |
| `for`                    | `{% for <ident> in <Expr> %} ... {% else %} ... {% endfor %}`                                 | Iterates arrays/ranges, binding `<ident>` and `@loop` (`break`, `continue`). Use `\| slice` and `\| reverse` instead of retired `limit:`/`offset:`/`reversed` modifiers.                                                                                                                                                                                                                                                                   |
| `assign` / `capture`     | `{% assign <ident> = <FilteredExpr> %}`, `{% capture <ident> %} ... {% endcapture %}`         | Binds user variables (`<ident>` must not start with `@`).                                                                                                                                                                                                                                                                                                                                                                                  |
| `render`                 | `{% render "<path>" [, for: <Expr> [as <ident>]] [, <key>: <Expr>, ...] %}`                   | Renders a static partial from `partialsFolder` in an isolated variable scope while sharing read-only `@*` globals.                                                                                                                                                                                                                                                                                                                         |
| `layout` / `block`       | `{% layout "<path>" [, <key>: <Expr>, ...] %}`, `{% block <name> %} ... {% endblock %}`       | Wraps template output in a static layout from `layoutsFolder` with shared variable scope.                                                                                                                                                                                                                                                                                                                                                  |
| `raw` / `comment` / `#`  | `{% raw %}...{% endraw %}`, `{% comment %}...{% endcomment %}`, `{% # ... %}`                 | Verbatim text and comments. `{% comment %}...{% endcomment %}` supports nested `{% comment %}` blocks identically across outer template regions and `{% query %}` bodies; `{% raw %}...{% endraw %}` supports tight whitespace-trimming delimiters (`{%- endraw %}`, `{% endraw-%}`, `{%-endraw-%}`).                                                                                                                                      |

Retired LiquidJS tags (`liquid`, `include`, `tablerow`, `cycle`, `increment`, `decrement`, `targetPath`) are unregistered and fail in Pass 1 with migration hints.

---

## 6. Filter Catalogue

### Collection & Predicate Filters

| Filter    | Signature                                                                                          | Description                                                                                                                                                                                                                                                          |
| --------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `where`   | `where: <BoolExpr>` \| `where: <ItemExpr>, <TargetExpr>`                                           | Keeps items evaluating to 4VL `TRUE` (1-arg predicate), or where `<ItemExpr> == <TargetExpr>` evaluates to 4VL `TRUE` (2-arg, using directional `LHS ⊆ RHS` on temporal intervals per §3.2).                                                                         |
| `reject`  | `reject: <BoolExpr>` \| `reject: <ItemExpr>, <TargetExpr>`                                         | Exact partition complement of `where`: retains items evaluating to 4VL `FALSE`, `VACUOUS`, or `INVALID`.                                                                                                                                                             |
| `find`    | `find: <BoolExpr> [, index: <BoolExpr>]` \| `find: <ItemExpr>, <TargetExpr> [, index: <BoolExpr>]` | Returns the first matching item (or its 0-based index when `index: true`), or `null` if none match.                                                                                                                                                                  |
| `has`     | `has: <BoolExpr>` \| `has: <ItemExpr>, <TargetExpr>`                                               | Returns `true` if any item matches, otherwise `false`.                                                                                                                                                                                                               |
| `map`     | `map: <Expr>`                                                                                      | Evaluates `<Expr>` per item and returns the projected array.                                                                                                                                                                                                         |
| `pick`    | `pick: <Expr> [as <TargetPath>], ...`                                                              | Projects fields into fresh plain records with vacuous-aware collision promotion.                                                                                                                                                                                     |
| `prune`   | `prune: <PropertyPath>, ...`                                                                       | Non-destructively removes static property paths from a record or array of records.                                                                                                                                                                                   |
| `merge`   | `merge [: <Expr>]`                                                                                 | Merges records across all 5 object/array shape combinations using vacuous-aware collision promotion.                                                                                                                                                                 |
| `group`   | `group: <Expr>, ...`                                                                               | Groups items into `{ name, items, size, groups? }` buckets (`name: null` bucket last) with grain-partitioned temporal widening subsumption.                                                                                                                          |
| `sort`    | `sort [: <Expr> [asc\|desc], ...] [, exact: <BoolExpr>]`                                           | Stable multi-key sort with `NULLS LAST`. Uses natural `Intl.Collator(@language, { sensitivity: 'base', numeric: true })` ordering by default; `exact: true` selects UTF-16 code-point ordering.                                                                      |
| `unique`  | `unique [: <Expr>]`                                                                                | Deduplicates items in first-seen order using domain/temporal structural equality.                                                                                                                                                                                    |
| `compact` | `compact [: <Expr>]`                                                                               | Removes `null`/`undefined` elements (or items whose `<Expr>` is `null`/`undefined`).                                                                                                                                                                                 |
| `default` | `default: <Expr> [, allowFalse: <BoolExpr>]`                                                       | Returns fallback when input is vacuous (or `false`, unless `allowFalse: true`).                                                                                                                                                                                      |
| Built-ins | `size`, `first`, `last`, `reverse`, `slice`, `concat`, `push`, `pop`, `shift`, `unshift`, `sample` | Standard array/sequence utilities. `size` returns element/character length on arrays and strings, `.size` when present on structured buckets/nodes (`group`, `tree`), and key count (`Object.keys(obj).length`) on plain objects (matching `.size` property access). |

### Graph, Spatial & Provenance Filters

| Filter      | Signature                                                                        | Description                                                                                                                                                                                                                                                               |
| ----------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `targets`   | `targets [: <PropertyNameExpr>]`                                                 | Extracts deduplicated non-null `path` strings from `note`, `note.links`, or an array of notes, optionally filtered case-insensitively by `link.property` (e.g. `targets: "up"`).                                                                                          |
| `lookup`    | `lookup: <OtherExpr>, <LocalKeyExpr> [as <TargetPath>] [, by: <ForeignKeyExpr>]` | Joins `<LocalKeyExpr>` against `<OtherExpr>` indexed by `by:` (default `file.path`), preserving scalar vs. array shape and optionally enriching records at `as <TargetPath>`.                                                                                             |
| `tree`      | `tree: <ParentExpr> [, roots: <Expr>, id: <Expr>]`                               | Builds cycle-safe `{ item, children, depth, size }` hierarchies (default `id:` is `file.path`; caps: depth `64`, `10,000` nodes).                                                                                                                                         |
| `locations` | `locations [: "tags" \| "aliases" \| "properties"]`                              | Lazily inflates Stage-2 occurrence provenance (`{ aliases, tags, properties }` when kind is omitted, or flat occurrence arrays when `"tags"`, `"aliases"`, or `"properties"` is specified) across a single note or an array of notes.                                     |
| `inside`    | `inside: <ContainersExpr> [as <TargetPath>, direct: true]`                       | Filters items enclosed by at least one positioned container in `<ContainersExpr>` on the same note (`direct: true` excludes items enclosed by a narrower peer inside the container), or binds the nearest enclosing container at `<TargetPath>` (`null` when unenclosed). |
| `encloses`  | `encloses: <ItemsExpr> [as <TargetPath>, direct: true]`                          | Filters containers enclosing at least one item in `<ItemsExpr>` on the same note, or attaches matched items as an array at `<TargetPath>` (`direct: true` partitions items to their nearest enclosing candidate container).                                               |

### Path Decomposition & Wikilink Filters

| Filter      | Signature                                                       | Description                                                                                                                                                                                                            |
| ----------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `path`      | `path`                                                          | Extracts vault file path (`VaultQueryMatch -> file.path`, `NormalizedLink -> path`, `string -> strips #...`), vectorized over arrays.                                                                                  |
| `subpath`   | `subpath`                                                       | Extracts `#...` / `^...` subpath (`NormalizedLink -> subpath`, `string -> "#Heading" \| "#^id" \| ""`), vectorized over arrays.                                                                                        |
| `parent`    | `parent`                                                        | Strips `#...` if present and returns parent folder path (`""` at vault root), vectorized over arrays.                                                                                                                  |
| `basename`  | `basename`                                                      | Strips `#...` if present and returns leaf filename without final extension, vectorized over arrays.                                                                                                                    |
| `extension` | `extension`                                                     | Strips `#...` if present and returns file extension without leading dot (`""` when none), vectorized over arrays.                                                                                                      |
| `segments`  | `segments`                                                      | Strips `#...` if present and splits non-empty `/` path segments (`"" -> []`), vectorized over arrays.                                                                                                                  |
| `wikilink`  | `wikilink [: <LabelExpr>, subpath: <SubpathExpr>, embed: true]` | Constructs Obsidian wikilinks (`[[target\|label]]`) or embeds (`![[...]]` when `embed: true`) from strings, `VaultQueryMatch`, `NormalizedLink` (defaulting to `link.label` or target `basename`), or `.origin` items. |

### Stats & Math Filters

| Filter                           | Signature                              | Description                                                                                                                                                                                                                                                |
| -------------------------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agg`                            | `agg: <Expr> [as <TargetPath>], ...`   | Single-pass cumulative and whole-array (`total*`) `camelCase` metrics (`indexCount`, `valueCount`, `sum`, `average`, `min`, `max`, `interval`, `totalIndexCount`, `totalValueCount`, `totalSum`, `totalAverage`, `totalMin`, `totalMax`, `totalInterval`). |
| `sum`                            | `sum [: <Expr>]`                       | Sums finite numeric values across an array (flattening nested arrays).                                                                                                                                                                                     |
| `percent`                        | `percent: <TotalExpr>`                 | Computes `(value / total) * 100`, returning `null` when `total == 0` or non-numeric.                                                                                                                                                                       |
| `round`                          | `round [: <PrecisionExpr>]`            | Rounds to `<PrecisionExpr>` decimal places (supports negative powers of 10 such as `round: -1`; propagates `null`).                                                                                                                                        |
| `floor` / `ceil` / `abs` / `int` | `floor`, `ceil`, `abs`, `int`          | Standard numeric functions with `null` propagation (`int` truncates toward zero).                                                                                                                                                                          |
| `clamp`                          | `clamp: [min: <Expr>] [, max: <Expr>]` | Clamps a finite number to `min:` and/or `max:` bounds.                                                                                                                                                                                                     |

### Text, URI & Temporal Filters

| Filter                                  | Signature                                                                                    | Description                                                                                                                                                                                                                                                  |
| --------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `lower` / `upper` / `capitalize`        | `lower`, `upper`, `capitalize`                                                               | Case conversion.                                                                                                                                                                                                                                             |
| `trim`                                  | `trim [: side: "left" \| "right"]`                                                           | Trims leading/trailing whitespace (default both sides).                                                                                                                                                                                                      |
| `squish`                                | `squish`                                                                                     | Collapses all whitespace runs (including newlines/tabs) into single `' '` and trims ends.                                                                                                                                                                    |
| `replace` / `remove`                    | `replace: <Old>, <New> [, at: "first" \| "last"]`, `remove: <Sub> [, at: "first" \| "last"]` | Substring replacement/removal across all occurrences (default) or only the `"first"` / `"last"` match.                                                                                                                                                       |
| `append` / `prepend` / `split` / `join` | `append: <Str>`, `prepend: <Str>`, `split: <Sep>`, `join [: <Sep>]`                          | String concatenation and splitting/joining. `split: ""` splits into Unicode code points without tearing surrogate pairs; `split: " "` trims leading/trailing ASCII whitespace and splits on runs of ASCII whitespace (`[ \t\n\v\f\r]+`) per standard Liquid. |
| `truncate`                              | `truncate [: <Len>, by: "words", ellipsis: <Str>]`                                           | Truncates by character length (default `50`) or word count (`by: "words"`, default `15`) with custom `ellipsis:` (default `"..."`).                                                                                                                          |
| `slug`                                  | `slug [: mode: <Expr>, cased: <BoolExpr>]`                                                   | Generates slugs (`mode:` `"default"` \| `"pretty"` \| `"raw"` \| `"ascii"` \| `"latin"` \| `"none"`; `cased: true` preserves case).                                                                                                                          |
| `uri`                                   | `uri [: mode: "component" \| "full" \| "decode"]`                                            | RFC 3986 `%20` + Markdown-safe `%28`/`%29` URI encoding (`"component"` default, `"full"` full-URI, `"decode"` percent-decoding).                                                                                                                             |
| `date`                                  | `date [: <MomentOrPresetExpr>, tz: <TzExpr>]`                                                | Formats timestamps and `TemporalDrop` values using Obsidian Moment tokens or `"iso" \| "short" \| "medium" \| "long" \| "full"` presets, localized via `@language` and shifted to `tz:` (default `@tz`). `strftime` `%` directives are rejected in Pass 1.   |

### Markdown & Debug Output Filters

| Filter     | Signature                                                                                 | Description                                                                                                                                                                |
| ---------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `table`    | `table [: <Expr> [as <TargetPath>], ...] [, left: <Cols>, center: <Cols>, right: <Cols>]` | Renders GFM Markdown tables with optional inline column projections and `left:`/`center:`/`right:` column alignments (`string` or `string[]`).                             |
| `list`     | `list [: <Expr> [as <TargetPath>], ...] [, markers: <Markers>]`                           | Renders nested Markdown bullet/numbered lists across arrays, records, `group` buckets, and `tree` hierarchies (`markers:` accepts `'-'`, `'1.'`, `'...'` string or array). |
| `heading`  | `heading [: <Expr> [as <TargetPath>], ...] [, level: <Expr>, markers: <Markers>]`         | Renders relative ATX headings (`H1..H6`, falling back to `list` past `H6`).                                                                                                |
| `sentence` | `sentence [: <ConnectorExpr>]`                                                            | Joins items into a locale-aware conjunction list (`Intl.ListFormat(@language)`), or uses an explicit `<ConnectorExpr>`.                                                    |
| `json`     | `json`                                                                                    | Serializes any value to JSON for inspection.                                                                                                                               |

---

## 7. Decision Record

```mermaid
flowchart TD
  I001{{"(Rev 1.0)<br/>Issue: How should Rhizome tags and filters<br/>accept expressions, projections, and options?"}}

  I001 ip001@==> P001(["REJECTED<br/>(Rev 0.9)<br/>Per-filter quoted string-programs<br/>and Shopify snake_case filter set"])
  I001 ip002@==> P002(["ACCEPTED<br/>(Rev 1.0)<br/>Unified unquoted ArgList AST,<br/>@-prefixed runtime, single-word stdlib"])

  P002 win001@-- "wins over" --> P001

  P001 pro001@-- "+" --> P003["(Rev 0.9 - benefit)<br/>Zero patches to LiquidJS Filter<br/>argument tokenizer"]
  P001 con001@-. "-" .-> P004["(Rev 1.0 - cost)<br/>Quotes mean string literal in where<br/>but property program in sort/pick/frontmatter"]
  P001 con002@-. "-" .-> P005["(Rev 1.0 - cost)<br/>Ad-hoc string splitters break on nested<br/>commas, colons, andsigils like >Col"]
  P001 con003@-. "-" .-> P006["(Rev 1.0 - cost)<br/>Unprefixed globals collide with note<br/>fields and shadow silently"]

  P002 pro002@-- "+" --> P007["(Rev 1.0 - benefit)<br/>Quotes strictly mean string literals;<br/>bare identifiers always mean paths"]
  P002 pro003@-- "+" --> P008["(Rev 1.0 - benefit)<br/>One parser handles positional Expr,<br/>asc/desc, as TargetPath, and key: val"]
  P002 pro004@-- "+" --> P009["(Rev 1.0 - benefit)<br/>Read-only @* namespace prevents<br/>shadowing and unifies @today with Query"]
  P002 con004@-. "-" .-> P010["(Rev 1.0 - cost)<br/>Requires isolated LiquidJS Tokenizer,<br/>Filter, and Context kernel hooks"]

  P007 thus001@---> C001("Pass-1 static string-literal guard on property-key filters")
  P008 thus002@---> C002("as is reserved exclusively for TargetPath projection")
  P009 thus003@---> C003("All root globals, @item, @loop, and @today use @ prefix")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I001 issue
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
