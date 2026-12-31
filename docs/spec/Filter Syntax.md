---
~created: 2026-10-20T17:11:34-07:00
~modified: 2026-12-07T11:31:35-08:00
---

# Rhizome Query & Prose Search Specification

Rhizome's `{% query <name> %} ... {% endquery %}` language is **Liquid-harmonized**: every property accessor, document metadata path, 6-level scalar/temporal arithmetic and boolean precedence rule, comparison operator, epistemic state check, and 4-valued truth table matches Rhizome's Liquid template expressions (`{{ ... }}`, `{% if %}`, `| where:`, `| reject:`, `| has:`, `` `◊ ...` ``).

---

## 1. Document Data Model (`VaultQueryMatch` & `NormalizedFileInfo`)

Queries operate directly on the exact 13-field `VaultQueryMatch` model with **zero scope aliases**:

- **`file`** (`NormalizedFileInfo` stores `8` intrinsic per-file fields folded into `coreDigest`; `VaultQueryMatch.file` projects `9`-field `ProjectedFileInfo` adding sidecar-derived `file.nnOrder`—see [`Tree Order.md`](./Tree%20Order.md)):
  - `file.path`: Vault-relative path (`"Notes/Design.md"`).
  - `file.parent`: Parent folder path (`""` at vault root).
  - `file.name`: Filename with extension (`"Design.md"`).
  - `file.basename`: Filename without extension (`"Design"`).
  - `file.extension`: Lowercase dot-stripped extension (`"md"`, `""` when dotless).
  - `file.created`: Minute-grain ISO-8601 datetime (`"YYYY-MM-DDTHH:mm"`) in active `timeZone`.
  - `file.modified`: Minute-grain ISO-8601 datetime (`"YYYY-MM-DDTHH:mm"`) in active `timeZone`.
  - `file.size`: File size in bytes (`number >= 0`).
  - `file.nnOrder`: Whole-vault Notebook Navigator / binder tree order (`number` `1..N` across query-eligible notes via `VaultTreeOrderIndex`, honoring Notebook Navigator custom folder/note order, Folder Notes, and frontmatter display names when active with natural folder/basename fallback; `null` / `VACUOUS` on excluded or uncommitted virtual host notes; never stored inside `NormalizedDocumentCache`).
- **`prose`** (`ProseHierarchyStats`, projected lazily from Plane-2 `ProseScanPlane` without touching `NormalizedDocumentCache` or `coreDigest`—see [`Prose Hierarchy and Mentions.md`](./Prose%20Hierarchy%20and%20Mentions.md)):
  - `prose.words`: Total masked body prose words (`number >= 0`, `Intl.Segmenter(@language, { granularity: 'word' })`).
  - `prose.sentences`: Total non-empty prose sentences (`number >= 0`).
  - `prose.paragraphs`: Total non-empty prose paragraphs/blocks (`number >= 0`).
  - `prose.sentenceWords`: Document-order word count per sentence (`readonly number[]`, e.g. `prose.sentenceWords > 40` matches notes with at least one `> 40`-word sentence).
  - `prose.paragraphSentences`: Hierarchical per-paragraph breakdown (`readonly { words, sentences, sentenceWords }[]` in Template pipelines for paragraph pacing analysis).
- **Closed-World string collections:** `tags` (lowercased, `#`-stripped; `#tag/sub` shorthand performs prefix-hierarchical matching), `aliases`, `cssclasses`.
- **Closed-World object-array collections:**
  - `headings` (`text`, `level`, `origin`)
  - `tasks` (`text`, `status`, `symbol`, `done`, `cancelled`, `priority`, `planned`, `started`, `due`, `ended`, `duration`, `effort`, `recurrence`, `created`, `modified`, `id`, `dependsOn`, `blocked`, `tags`, `origin`; see [`Task Management.md`](./Task%20Management.md) §2.3):
    - `status` $\in$ `{"todo", "in_progress", "done", "cancelled", "non_task"}`; `done` is strictly `status == "done"` (`false` on `"cancelled"` and `"non_task"`); `cancelled` is strictly `status == "cancelled"`; `priority` ranks `highest > high > medium > normal > low > lowest` (legacy `[!]` and `critical` normalize to `"highest"`).
    - `planned` / `started` and `due` / `ended` represent half-open `PlainDate` intervals (`duration` computes half-open `effectiveEnd.end - effectiveStart.start` as a positive integer-day `Duration` where `effectiveStart = started ?? planned` and `effectiveEnd = ended ?? due`, else `null` / `VACUOUS`).
    - `effort` parses `(Effort:...)` as a crisp `Duration` / `number` or `48`-byte `UncertainSpec` and is strictly `null` (`VACUOUS`) when omitted—never defaulting to `duration`; `blocked` is an $O(1)$ date-free 1-hop open-predecessor check via `TaskBlockIndex` (`false` when `done`, `cancelled`, `non_task`, conflicted, or unresolved).
    - Legacy `obsidian-tasks` emojis and Dataview task signifiers map forgivingly on read (`🛫` and `⏳`/`⌛` $\to$ `planned`; `🔁` and `[repeat::]` $\to$ `recurrence`; `✅`/`❌` $\to$ `ended`; `🆔` unified with trailing `^block-id` as `id`; `⛔` $\to$ `dependsOn`). Retired legacy subfield names (`tasks.scheduled`, `tasks.start`, `tasks.repeat`, `tasks.completed`) emit actionable Pass-1 migration hints.
  - `links` (`target`, `path`, `subpath`, `label`, `source`, `property`, `origin`)
  - `embeds` (`target`, `path`, `subpath`, `label`, `source`, `property`, `origin`)
  - `blocks` (`id`, `origin`)
  - `backlinks` (`path`, `count`, `origin`)
  - `mentions` (`path` — location-free candidate notes whose masked prose matches the note's `file.basename` or `aliases` as whole words in a single block, excluding self and resolved `backlinks`; supports `mentions <-` / `mentions ->` graph traversal—see [`Prose Hierarchy and Mentions.md`](./Prose%20Hierarchy%20and%20Mentions.md))
- **Open-World user properties (`properties` / `propertyOccurrences`):**
  - `.prop`, `."Space Key"`, `.'Space Key'`, `properties.prop`, `properties."Space Key"`
  - Classifier selectors: `.(<Classifier>)` and `properties.(<Classifier>)`

---

## 2. Formal Grammar (EBNF) & Operator Precedence

See [`docs/railroad/README.md`](../railroad/README.md) for Chevrotain-generated SVG railroad diagrams (regenerated via `npm run docs:railroad`, including `ArrayLiteral`, spaced `+`/`-`, `in`/`contains`/`overlaps`, nullable `?` operators, `UncertainLiteral`, postfix `%` proportions, numeric `..` intervals, and `@import.*` paths).

```ebnf
Query          ::= OrExpression? EOF
OrExpression   ::= AndExpression ( "or" AndExpression )*
AndExpression  ::= NotExpression ( "and"? NotExpression )*
NotExpression  ::= "not" NotExpression | Primary

Primary        ::= "(" OrExpression ")" ( CompOp AddExpr )?     /* boolean group, plus explicit confidence threshold e.g. (.due <= target) >= 90% */
                 | TagLiteral
                 | SearchClause
                 | Subject ( GraphArrow GraphTarget
                           | "{" OrExpression? "}" )?
                 | AddExpr ( CompOp ( RegexLiteral | AddExpr )
                           | "is" "not"? ( "null" | "present" | "missing" | "valid" | "invalid" ) )

AddExpr        ::= MulExpr ( ( WhitespacePlus | WhitespaceMinus ) MulExpr )*
MulExpr        ::= UnaryExpr ( ( "*" | "/" | "%" ) UnaryExpr )*
UnaryExpr      ::= ( "+" | "-" ) UnaryExpr | RangeAtom
RangeAtom      ::= RangeEndpoint ( ".." RangeEndpoint )?        /* compact temporal [start, end) or closed numeric [start, end] interval; tighter than * / % and + - */
RangeEndpoint  ::= ( "+" | "-" )? ( PercentLiteral | NumberLiteral )
                 | ScalarAtom
ScalarAtom     ::= Subject
                 | "null" | "true" | "false"
                 | PercentLiteral | NumberLiteral | DurationLiteral | TemporalAtom
                 | UncertainLiteral | ArrayLiteral
                 | QuotedString | WikiLinkValue
                 | "this." SegmentChain | "query." Identifier "." SegmentChain | "@import." SegmentChain
                 | "(" AddExpr ")"

ArrayLiteral   ::= "[" ( AddExpr ( "," AddExpr )* )? "]"
CompOp         ::= "?"? ( "==" | "!=" | "<" | "<=" | ">" | ">=" | "in" | "contains" | "overlaps" ) "?"?
                 | "?"? "matches"                               /* left-only ?; RHS is always a non-null RegexLiteral */

PercentLiteral   ::= NumberLiteral "%"                          /* unspaced postfix proportion n / 100 (e.g. 90% -> 0.9); spaced `a % b` stays modulo */
DurationLiteral  ::= ( "+" | "-" )? Digits ( "ms" | "min" | "mo" | "y" | "q" | "w" | "d" | "h" | "m" | "s" )
TemporalLiteral  ::= TemporalAtom ( ".." TemporalAtom )?
TemporalAtom     ::= IsoYear | IsoMonth | IsoQuarter | IsoWeek
                   | IsoDate
                   | IsoDateTime
                   | RelativeAnchor
UncertainLiteral ::= "~" PercentLiteral "~"
                   | "~" ( AddExpr "|" )? AddExpr "," AddExpr ( "|" AddExpr )? "~"
                   | "~" ( AddExpr "|" )? AddExpr "," AddExpr "," AddExpr ( "|" AddExpr )? "~"

SearchClause   ::= "search" "(" SearchItem ( "," SearchItem )* ( "," SearchKwarg )* ")"
SearchItem     ::= QuotedString | TagLiteral
SearchKwarg    ::= "near" ":" PositiveInt
                 | "fuzzy" ":" ( "true" | "false" )

Subject        ::= "." ( Identifier | QuotedString | "(" Classifier ")" )
                 | "properties." ( Identifier | QuotedString | "(" Classifier ")" )
                 | "file." ( "path" | "parent" | "name" | "basename" | "extension" | "created" | "modified" | "size" | "nnOrder" )
                 | "prose." ( "words" | "sentences" | "paragraphs" | "sentenceWords" )
                 | CollectionName ( "." SubField )?
                 | SubField                      /* inside correlated `collection { ... }` blocks */

GraphArrow     ::= ( "->" | "<-" ) ( "*" | Int? ".." ( Int | "*" ) )?
GraphTarget    ::= "{" OrExpression? "}" | "query." Identifier | "this"
```

> **Intentional Omissions:** `touches` (abutting interval adjacency) and `any(...)` / `all(...)` quantifier wrappers are omitted—`in` ($\subseteq$), `contains` ($\supseteq$), and `overlaps` ($A \cap B \neq \emptyset$) express set and interval quantification directly.

### 2.1 Shared 6-Level Operator Precedence

Query shares the exact 6-level operator precedence hierarchy of Rhizome Liquid templates (`docs/spec/Template Syntax.md` §3), with compact `..` (`RangeAtom`) binding tighter than `* / %` and `+ -`:

|   Precedence   | Operators                                                                                                                                          | Associativity | Semantics                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| :------------: | -------------------------------------------------------------------------------------------------------------------------------------------------- | :-----------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `5` (tightest) | `*`, `/`, `%`                                                                                                                                      |     Left      | Floating-point multiplication, division, spaced modulo (`(.done / .total) * 100 >= 80`; unspaced `<NumberLiteral>%` lexes at the token level as `n / 100`), **plus** duration scaling (`Duration * Number`, `Number * Duration`, `Duration / Number` $\to$ `Duration`), dimensional unit cancellation (`Duration / Duration` $\to$ `number`, e.g. `(.completed - .started) / 1d >= 14`), and scenario-wise `Uncertain` lifting (`docs/spec/Uncertainty.md` §3.4: uncertain `A / B` resamples valid non-zero quotients when a subset of `B` is `0`, returning `VACUOUS` only when `100%` of `B` is `0`). Crisp `/ 0`, `% 0`, and `/ 0d` propagate vacuousness (`VACUOUS`). |
|      `4`       | whitespace-delimited `+`, whitespace-delimited `-`                                                                                                 |     Left      | Numeric addition/subtraction, 9-unit temporal shifting (`Temporal + Duration`, `Duration + Temporal`, `Temporal - Duration`, e.g. `@today - 7d`, `.due <= .start + 3w`, `@now - 30min`), `Duration ± Duration` $\to$ `Duration`, grain-resolving `Temporal - Temporal` $\to$ anchored `Duration` (`(.completed - .started) > 14d`), and scenario-wise `Uncertain` lifting.                                                                                                                                                                                                                                                                                                |
|      `3`       | `[?]==[?]`, `[?]!=[?]`, `[?]<[?]`, `[?]<=[?]`, `[?]>[?]`, `[?]>=[?]`, `[?]in[?]`, `[?]contains[?]`, `[?]overlaps[?]`, `[?]matches`, `is [not] ...` | Non-chaining  | Same-note/same-item field comparisons (`tasks { ended > due }`), duration comparisons (`(.due - .start) >= 1mo`), symmetric `==` plus `in` ($\subseteq$), `contains` ($\supseteq$), and `overlaps` ($A \cap B \neq \emptyset$) across temporal `[start, end)` intervals, closed numeric `[start, end]` intervals, concatenated property/array `[...]` sets, and strings, side-placed `?` null-allowing guards (`.status ?!= "done"`, `(.finish ?<= 2027-03-15) >= 90%`), scenario-wise `UncertainBoolean` comparisons and explicit confidence thresholds, regex `[?]matches /pattern/imsu`, and crisp 2VL epistemic postfix tests (`is [not] null \| present …`).         |
|      `2`       | `not`                                                                                                                                              | Right (unary) | 4VL negation (swaps `TRUE` ↔ `FALSE`, preserving `VACUOUS` and `INVALID`; inverts `UncertainBoolean` scenario masks `1 - match` with exact `50%` tie-break parity).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
|      `1`       | `and` (explicit `"and"` or implicit whitespace)                                                                                                    |     Left      | 4VL conjunction (`FALSE` dominates; `INVALID` takes priority over `VACUOUS`; scenario-wise `&` on `UncertainBoolean` operands).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `0` (loosest)  | `or`                                                                                                                                               |     Left      | 4VL disjunction (`TRUE` dominates; `INVALID` takes priority over `VACUOUS`; scenario-wise `\|` on `UncertainBoolean` operands).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

### 2.2 Temporal, Duration, Compact Range, Array & Uncertain Literals

- **9 duration units (`DurationLiteral`):** `y` (calendar years), `q` (calendar quarters = `3` months), `mo` (calendar months), `w` (`7` calendar days), `d` (calendar days in active `timeZone`), `h` (`3,600,000 ms`), `min` / alias `m` (`60,000 ms`), `s` (`1,000 ms`), and `ms` (`1 ms`). Longest-unit-first matching keeps `ms`, `min`, and `mo` unambiguous against `m` and `s`.
- **Unquoted ISO temporal literals (`TemporalAtom`):**
  - Years (`YYYY`), months (`YYYY-MM`), quarters (`YYYY-Q[1-4]`), ISO-8601 weeks (`YYYY-W01..W53`, validating 52- vs. 53-week ISO years as Monday-start `[start, end)` local weeks), calendar dates (`YYYY-MM-DD`), and unquoted `T`-separated datetimes (`YYYY-MM-DDTHH:mm[:ss[.sss]][Z|±HH[:]mm]`).
  - Relative `@` anchors (`@now`, `@today`, `@yesterday`, `@tomorrow`, `@(last|this|next)(day|week|month|quarter|year)`).
- **Mandatory spaced `+` / `-` shifts (compact offsets retired):** Binary `+` and `-` always require surrounding whitespace (`@today - 7d`, `2026-12-06 - 14d`, `.start + 3w`, `@now - 30min`, `(@thisquarter - 1q)`). Compact unspaced offsets (`@today-7d`, `@today+3w`, `@today-7`, `2026-12-06-14d`) are retired and fail Pass 1 (`SYNTAX_ERROR`) with an actionable hint (`Surround "+" / "-" with spaces, e.g. "@today - 7d"`).
- **Compact `..` temporal & numeric intervals (`RangeAtom` — unchanged precedence):**
  - Because `RangeAtom` (`RangeEndpoint ( ".." RangeEndpoint )?`) binds tighter than `* / %` and binary `+ -` while accepting signed numeric/percent literals directly in `RangeEndpoint`, signed scalar bounds (`-5..5`, `-10..-1`, `-25%..25%`) parse without parentheses whereas binary arithmetic or duration-shifted endpoints wrap in explicit parentheses: `(@today - 7d)..(@today + 7d)`, `(@today - 7d)..@today`.
  - **Temporal `lhs..rhs`:** (e.g. `2026-Q1..2026-Q3`, `2026-W01..2026-W12`, `(@today - 7d)..@today`) merges half-open `[min(lhs.start, rhs.start), max(lhs.end, rhs.end))` when `lhs.start <= rhs.start` and rejects static reversed bounds in Pass 1.
  - **Numeric `lhs..rhs`:** (e.g. `1..10`, `-5..5`, `-10..-1`, `0%..25%`) constructs a closed numeric interval `[lhs, rhs]` (`lhs <= rhs`, rejecting static reversed bounds such as `1..-5` in Pass 1) evaluated under Rhizome's unified `{==, in, contains, overlaps}` interval algebra (`x in 1..10` tests `1 <= x && x <= 10`; `2..8 in 1..10` tests `2 >= 1 && 8 <= 10`; `1..10 == 1..10` tests `start === 1 && end === 10`).
  - **Uncertain `lhs..rhs` total-function conditioning:** When either endpoint of `lhs..rhs` is uncertain, Rhizome pairs scenarios directly when valid across all `UNCERTAIN_SCENARIO_COUNT` (`2,520`) scenarios, falls back to $O(N)$ sorted-pointer conditioning over the valid triangle when ranges partially overlap, and evaluates to `INVALID` **only** when `100%` of scenario pairs violate ordering (`totalValid === 0`; see [`Uncertainty.md`](./Uncertainty.md) §1 & §3.4).
- **Array literals (`ArrayLiteral` `[...]`):** Flat comma-separated `[AddExpr, ...]` literals (harmonized with Liquid `rhizome-array-literal.ts`; trailing commas before `]` and nested `[...]` are rejected in Pass 1—see §2.3 item 3 for `WikiLinkValue` `[[...]]` lexical disambiguation) enable inline set predicates directly in `{% query %}` (`.role in ["lead", "reviewer"]`, `[.a, .b] contains ["x", "y"]`, `.val in [42, "notes"]`).
- **Unspaced postfix `%` proportions (`PercentLiteral`) vs. spaced `%` modulo:** An unspaced `%` directly following a `NumberLiteral` (`90%`, `12.5%`, `0%`, `100%`) lexes as proportion `n / 100` (`0.9`, `0.125`, `0`, `1`). Binary modulo `%` requires whitespace or a non-numeric preceding token (`a % b`, `(.index) % 2 == 0`).
- **Calibrated Hubbard `~...~` uncertain literals (`UncertainLiteral`):** Single-line outer single-tilde `~...~` literals (`length >= 4`, never opening or closing with `~~`, zero inner `~`, disallowing `\r`, `\n`, `}}`, `%}` so unclosed `~` fails immediately at the opening `~`; see [`Uncertainty.md`](./Uncertainty.md) §2) support three forms:
  1. **Discrete event (`~<p>%~`):** `UncertainBoolean` with exact stratified count `Math.round((p / 100) * UNCERTAIN_SCENARIO_COUNT)` (bare non-percent `~42~` fails Pass 1).
  2. **2-point symmetric 90% PERT (`~[min|]low, high[|max]~`):** Symmetric `pert90` ($\text{Beta}(3, 3)$, $v = 3, w = 3$, implicit midpoint `(low + high) / 2`) calibrated to `P5 = low`, `P95 = high`, optionally clamped to `[min, max]`.
  3. **3-point 90% PERT (`~[min|]low, likely, high[|max]~`):** `pert90` (`confidence = 4`, $v + w = 6$) calibrated to `P5 = low`, mode `likely`, `P95 = high`, optionally clamped to `[min, max]`.

### 2.3 Lexical Disambiguation, Syntactic Guards & Selection Boundaries

1. **Standalone Leaf Guard (Principle #5 — _Explicit Targets Only_):** A leaf clause without a `CompOp`, `is [not] ...`, `GraphArrow`, or `{ ... }` tail must be a `Subject`, `TagLiteral` (`#tag`), or `SearchClause` (`search(...)`). Bare literals, `[...]` arrays, anchors, or standalone arithmetic expressions without a comparison operator (e.g. `42`, `"note"`, `@today + 7d`, `.score + 5`) fail Pass 1 with `SYNTAX_ERROR` and an actionable hint.
2. **Whitespace-Delimited Binary `+` / `-` & Implicit-`and` Footgun Guard:** Binary addition (`+`) and subtraction (`-`) require surrounding whitespace (`a + b`, `a - b`), keeping kebab-case identifiers (`.reading-status`), ISO dates/quarters/weeks/timezone offsets (`2026-12-06`, `2026-Q4`, `2026-W49`, `2026-12-06T14:30:00+02:00`), and operand-position signed literals (`-5`, `+5`, `-7d`, `+7d`) unambiguous. Compact unspaced offsets (`@today-7d`, `@today-7`, `2026-12-06-14d`), unspaced binary arithmetic (`a+b`, `a-b`), or an unspaced signed number/duration immediately following a scalar operand without an explicit `and` (e.g. `.score -5 > 0`, `.due -7d >= @today`) fail Pass 1 with `SYNTAX_ERROR` and an actionable spacing hint (`Surround binary "-" with spaces, e.g. ".score - 5" or "@today - 7d"`).
3. **Contextual `/` Lexing (`Slash` vs. `RegexLiteral`) & `WikiLinkValue` (`[[...]]`) vs. `ArrayLiteral` (`[...]`) Disambiguation:**
   - `RegexLiteral` (`/pattern/imsu`) is lexed **only** immediately after a comparison operator (`[?]matches`, or `[?]==[?]` / `[?]!=[?]` / `[?]<[?]` / `[?]<=[?]` / `[?]>[?]` / `[?]>=[?]` / `[?]in[?]` / `[?]contains[?]` / `[?]overlaps[?]` so operator-misuse hints such as `.title == /foo/` remain intact). After any value, `Subject`, `]`, or `)`, `/` lexes as division `Slash`, preventing multi-division expressions (`(.done / .total) + (.extra / .cap) >= 1`) from greedily lexing across slashes as a regex literal.
   - Custom `WikiLinkValue` token matching (`matchWikiLinkValue` in `tokens.ts`) requires **exactly** two opening `[` (`text.startsWith('[[', pos) && text[pos + 2] !== '['`), a non-empty single-line interior free of `[` and `]` closed by `]]`, and an interior that neither begins with quotes (`"` / `'`, illegal in vault note paths) nor consists of comma-separated scalar literals (`1, 2`, `true, false`). Consequently, unspaced `[[[Ada]], [[Grace]]]` splits cleanly as `LBracket` `[` + `WikiLinkValue` `[[Ada]]`, while nested arrays (`[[]]`, `[["a"]]`, `[[1, 2]]`, `[[1, 2], [3, 4]]`) lex as nested `LBracket` tokens and fail Pass 1 (`SYNTAX_ERROR`: nested arrays are not supported).
4. **`Date - Date` Grain Push-Down, DST Floor & Dimensional Duration Algebra:** Subtracting two temporal expressions (`TemporalA - TemporalB`, such as `.completed - .started` or `@today - .created`) resolves identically across Query and Template to a signed, anchored `Duration` span:
   - **Both calendar grains (`year`, `quarter`, `month`, `week`, `day`):** Coarser intervals push down to their opening calendar date (`2026` $\to$ `2026-01-01`, `2026-Q2` $\to$ `2026-04-01`, `2026-03` $\to$ `2026-03-01`, `2026-W10` $\to$ `2026-03-02`). Because neither operand carries sub-day clock precision to resolve wall-clock hours across a `23h` / `25h` DST transition, both drop to **`day` grain** (`PlainDate` integer calendar days, e.g. `2026-03-09 - 2026-03-08 == 1d` with zero DST distortion).
   - **At least one clock grain (`minute`, `second`, `ms`):** Any coarser calendar operand pushes down to local `00:00:00` in active `timeZone`, and the span resolves at the **finer clock grain** (`minute`, `second`, or `ms`) in exact elapsed UTC milliseconds.
   - **Anchor provenance & dimensional unit cancellation:** Direct `A - B` spans retain their `[B, A]` endpoints in `timeZone` so comparing against variable calendar durations (`(.due - .start) >= 1mo`, `1q`, `1y`) shifts the anchor (`due >= start + 1mo`), preserving `(B - A >= D) <=> (B >= A + D)` across variable-length months and leap years (while fixed units `w`, `d`, `h`, `min`, `s`, `ms` compare directly). Dividing two durations (`Duration / Duration`, e.g. `(this.storyDate - .born) / 1y >= 25`, `(.completed - .started) / 1d`) cancels the time dimension into a finite `number` (`/ 0d` propagates `VACUOUS`), whereas incompatible mixes (`Temporal + Temporal`, `Number + Temporal`, `Duration + Number`) fail Pass 1 with `ERROR_INVALID_OPERATOR_FOR_TYPE`.
5. **Uncorrelated Graph Traversal (`Select` vs. `Shape` Boundary):** Graph subqueries (`-> { ... }`, `<- { ... }`) evaluate strictly against target notes without binding outer-note properties, keeping `computeReachablePaths` in $O(V + E)$ across multi-hop cycles. Cross-note property value joins belong in Template via `| lookup` ($O(N)$ hash join). Filter pipelines (`| ...`) remain Template-only; `#tag/sub` prefix shorthand, `search(...)`, graph arrows, bare `Subject` clauses, and implicit whitespace `and` remain Query-only (`[...]` `ArrayLiteral` is shared across both).
6. **Resource bounds, `null`, comments & retired constructs:** `MAX_QUERY_LENGTH = 4096` characters; `MAX_SYNTACTIC_DEPTH = 16`. `nil` is retired across Query and Liquid templates in favor of `null`. Only `{% # ... %}` inline tag comments are skipped inside `{% query %}` bodies (`{% comment %}...{% endcomment %}` is retired with a Pass-1 hint directing to `{% # ... %}`). Legacy constructs (`@this`, `@query`, `file.order` $\to$ `file.nnOrder`, `file.words`/`file.wordCount`/`file.sentences`/`file.paragraphs` $\to$ `prose.words`/`prose.sentences`/`prose.paragraphs`, compact `@today-7d`, uppercase `AND`/`OR`/`NOT`, prefix `!` / `-`, bracket `[prop:val]`, colon scopes `tag:foo`, single `=`, `file.ext`/`file.ctime`/`file.mtime` in Query, unquoted RHS strings) emit Pass-1 `SYNTAX_ERROR` / `ERROR_UNKNOWN_FIELD` diagnostics with actionable fix-it hints (`Use 'this' instead of '@this'`; `Use 'query.<name>' instead of '@query.<name>'`; `Use 'file.nnOrder' instead of 'file.order'`; `Use 'prose.words' instead of 'file.words'`).

---

## 3. Epistemic 4-Valued Logic (`4VL`), Set/Interval Algebra, & Nullable `?` Semantics

### 3.1 Four Truth States

|   State   | Meaning                                                                                                                                 | Retained by `{% query %}` / `\| where:` | Retained by `\| reject:` |
| :-------: | --------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------: | :----------------------: |
|  `TRUE`   | At least one valid coerced value satisfies the predicate (or a `?`-marked operand is `VACUOUS` while the other is non-`INVALID`).       |                 **Yes**                 |            No            |
|  `FALSE`  | Valid value(s) exist (or a Closed-World set is empty) and none satisfy the predicate.                                                   |                   No                    |         **Yes**          |
| `VACUOUS` | Unmarked Open-World operand is absent, all occurrences are vacuous (`null`, `""`, `[]`), or arithmetic produced vacuous (`/ 0`, `% 0`). |                   No                    |         **Yes**          |
| `INVALID` | Open-World property failed normalization coercion (Rungs 1–2) or query-time target coercion (Rung 3) and no sibling matched `TRUE`.     |                   No                    |         **Yes**          |

- **Closed-World (`2VL`):** `tags`, `aliases`, `cssclasses`, `headings`, `tasks`, `links`, `embeds`, `blocks`, `backlinks`, `mentions`, `file.*`, `prose.*`, graph arrows (`links`, `embeds`, `backlinks`, `mentions`), and `search(...)` evaluate strictly to `{TRUE, FALSE}` (except when combined with a vacuous arithmetic divisor `/ 0`, a `null` `file.nnOrder` on an excluded or uncommitted virtual host note, or an Open-World operand). Negating a Closed-World filter (`not #work`, `tags != "work"`, `not (mentions <- this)`) evaluates to `TRUE` on empty collections.
- **Open-World (`4VL`):** User properties (`.prop`, `properties.prop`, `.(Classifier)`) and nullable task/link sub-fields inside `{ ... }` blocks evaluate to `{TRUE, FALSE, VACUOUS, INVALID}`.
- **Unmarked `!=` Identity:** Unmarked `a != b` is strictly `not (a == b)` (`not4VL` swaps `TRUE` ↔ `FALSE` while preserving `VACUOUS` and `INVALID`). On multi-entry properties, `{ kind: 'null' }` entries act as identity elements when $\ge 1$ non-null entry exists.

### 3.2 Truth Tables (`not`, `and`, `or`)

- **`not`**: `not TRUE = FALSE`, `not FALSE = TRUE`, `not VACUOUS = VACUOUS`, `not INVALID = INVALID`.
- **`and`** (`FALSE` dominates; `INVALID` takes priority over `VACUOUS`):

|   `and`   |  `TRUE`   | `FALSE` | `VACUOUS` | `INVALID` |
| :-------: | :-------: | :-----: | :-------: | :-------: |
|  `TRUE`   |  `TRUE`   | `FALSE` | `VACUOUS` | `INVALID` |
|  `FALSE`  |  `FALSE`  | `FALSE` |  `FALSE`  |  `FALSE`  |
| `VACUOUS` | `VACUOUS` | `FALSE` | `VACUOUS` | `INVALID` |
| `INVALID` | `INVALID` | `FALSE` | `INVALID` | `INVALID` |

- **`or`** (`TRUE` dominates; `INVALID` takes priority over `VACUOUS`; exact De Morgan dual of `and`):

|   `or`    | `TRUE` |  `FALSE`  | `VACUOUS` | `INVALID` |
| :-------: | :----: | :-------: | :-------: | :-------: |
|  `TRUE`   | `TRUE` |  `TRUE`   |  `TRUE`   |  `TRUE`   |
|  `FALSE`  | `TRUE` |  `FALSE`  | `VACUOUS` | `INVALID` |
| `VACUOUS` | `TRUE` | `VACUOUS` | `VACUOUS` | `INVALID` |
| `INVALID` | `TRUE` | `INVALID` | `INVALID` | `INVALID` |

### 3.3 Crisp 2-Valued Epistemic Postfix Operators, Side-Placed `?` Relational Guards, & Null-Combination Lints

Every `is [not] <state>` check evaluates strictly to `TRUE` or `FALSE`:

| Check        | Open-World Property (`.prop` / `.(Classifier)`)                                                                      | Closed-World Collection (`tags`, `tasks`, …) |
| ------------ | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `is missing` | Key absent from note (`0` occurrences).                                                                              | `length === 0`                               |
| `is present` | Key written on note (even if empty/null or invalid).                                                                 | `length > 0`                                 |
| `is null`    | Absent **or** all occurrences are vacuous (`null`, `""`, `[]`).                                                      | `length === 0`                               |
| `is valid`   | At least one non-null entry coerced cleanly at normalization (Rungs 1–3).                                            | `length > 0`                                 |
| `is invalid` | At least one entry failed normalization coercion (Rung 1 `types.json` or Rung 2 frontmatter-propagated inline type). | Always `FALSE`                               |

- **`x == null` / `x != null`** (and `null == x` / `null != x`) lower automatically to `x is null` / `x is not null`.
- **`x == ""` / `x != ""`** (and `"" == x` / `"" != x`) lower to `x is null` / `x is not null` on unassigned and `text` / `multitext` fields, and emit Pass-1 `ERROR_TYPE_MISMATCH` on explicit Rung-1 `number`, `date`, `datetime`, and `checkbox` fields.
- **Side-Placed Nullable `?` Relational Operators (`?<op>`, `<op>?`, `?<op>?`, and `?matches`):**
  - Every relational operator in `{==, !=, <, <=, >, >=, in, contains, overlaps}` accepts optional `?` on the left (`?<op>`), right (`<op>?`), or both sides (`?<op>?`) to grant a missing/vacuous (`VACUOUS`) operand on that side a pass (`TRUE`). `matches` supports left-only `?matches` (`matches?` and `?matches?` fail Pass 1 because `matches` RHS is always a non-null `/regex/` literal).
  - **4-Step Guarded Evaluation Rule** for `a [?]op[?] b`:
    1. If either operand is `INVALID` $\to$ **`INVALID`** (`?` never masks dirty/unparseable data).
    2. Else if an **unmarked** operand is `VACUOUS` $\to$ **`VACUOUS`**.
    3. Else if a **`?`-marked** operand is `VACUOUS` $\to$ **`TRUE`** (so `.status ?!= "done"` keeps notes where `.status` is missing/empty **or** valid and `!= "done"`, and `(.finish ?<= 2027-03-15) >= 90%` keeps notes where `.finish` is missing as `100% >= 90%`).
    4. Else evaluate `a <op> b` (returning 4VL `{TRUE, FALSE, INVALID}` or `UncertainBoolean` when uncertain).
  - **Pass-1 `?` + `null` Rejection:** Combining any `?`-marked operator with literal `null` (`.a ?== null`, `.a ?!= null`, `null ==? .a`) fails Pass 1 (`SYNTAX_ERROR` / `TEMPLATE_SYNTAX_ERROR`) with an actionable hint to write `.a is null` or `.a is not null`.
- **Contradictory & Redundant Null-Combination Lints (CM6 & `rhizome-sample` `Things to Check`):**
  - **Contradictory conjunctions (`WARN_CONTRADICTORY_NULL_CHECK`):**
    - `#1`: `x == v and x is null` — always `FALSE` (a present non-null match cannot simultaneously be `null`).
    - `#2`: `x != v and x is null` — always `FALSE` because unmarked `x != v` evaluates to `VACUOUS` when `x` is `null` (`VACUOUS and TRUE == VACUOUS`); hints `x ?!= v` (matching missing or `!= v`) or `x is null`.
  - **Redundant disjunctions (`WARN_REDUNDANT_NULL_CHECK`):**
    - `#5`: `x == v or x is not null` — `x == v` is already subsumed by `x is not null`; hints simplifying to `x is not null` or checking if `x ?== v` (`x == v or x is null`) was intended.
    - `#6`: `x != v or x is not null` — subsumed by `x is not null` on valid values; hints checking if `x ?!= v` (`x != v or x is null`) or `x is not null` was intended.

### 3.4 Three-Rung Property Type Precedence & Unassigned Target Coercion

1. **Rung 1 — Explicit `.obsidian/types.json` (Strict):** Keys explicitly assigned in `.obsidian/types.json` (and closed-world `file.*` / collection schemas) enforce strict Pass-1 operator and expression type checking (`ERROR_TYPE_MISMATCH`, `ERROR_INVALID_OPERATOR_FOR_TYPE`). Compatible static `~...~` uncertain literals (`number` $\leftarrow$ numeric/`%` `~...~`; `checkbox` $\leftarrow$ `~p%~`; `date`/`datetime` $\leftarrow$ ISO temporal `~...~`; `text` coerced on demand in Rung 3) normalize to compact `48`-byte `UncertainSpec`s (`allowRelative: false`; see [`Uncertainty.md`](./Uncertainty.md) §2.4), while incompatible `~...~` strings flag `invalid`.
2. **Rung 2 — Frontmatter-Propagated Inline Types:** For keys absent from `.obsidian/types.json`, indexed YAML frontmatter occurrences establish a vault-wide propagated inline type via an order-independent widening semilattice join (`null`/`""`/`[]` neutral; `T ⊔ T = T`; `date ⊔ datetime = datetime`; conflicting concrete scalars widen to `text`; conflicting `multitext` widens to `multitext`). Static `~...~` frontmatter occurrences contribute their underlying scalar family (`number`, `checkbox` for `~p%~`, `date`, `datetime`; duration strings remain `text`) so mixing crisp `estimate: 10` and `estimate: ~8, 12, 20~` across notes preserves `'number'` rather than widening to `'text'`. When frontmatter widens a list or heterogeneous YAML array to `'multitext'` (without an explicit Rung-1 `.obsidian/types.json` lock), inline scalar occurrences and inline `[...]` arrays of that key retain per-element scalar type assessment. Propagation is strictly one-way (frontmatter $\to$ inline); inline occurrences never override frontmatter YAML types.
3. **Rung 3 — Per-Occurrence Assessment & Commutative Target Coercion:**
   - Frontmatter occurrences without Rung 1 honor YAML's parsed JS scalars (`number`, `boolean`, quoted `string`), day-precision ISO `date` / `datetime` (`^\d{4}-\d{2}-\d{2}`, keeping year-month, quarter, week, or code strings like `"4000-12"`, `"2026-Q4"`, and `"2026-W1"` as `text`), and static outer single-tilde `~...~` specs (`allowRelative: false`).
   - Standalone inline occurrences (and inline `[...]` scalar array elements) without Rungs 1–2 assess finite JSON-style numbers (`^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$`, keeping leading-zero identifiers like `"007"` as `text`), case-insensitive `true`/`false`, day-precision ISO `date`/`datetime` (`^\d{4}-\d{2}-\d{2}`), and—across `single` (`.` / `!`), `pair` (`~`), and `bare` (`- k:: v`)—static single-tilde `~...~` `UncertainSpec`s (`allowRelative: false`).
   - Unassigned Open-World queries permit arithmetic (`*`, `/`, `%`, `+`, `-`), duration shifts, `Date - Date` duration spans, `Duration / Duration` unit cancellation, `==`, `!=`, `<`, `<=`, `>`, `>=`, `in`, `contains`, `overlaps`, `matches`, nullable `?` forms, and `is` without Pass-1 `ERROR_TYPE_MISMATCH` on the property (while still rejecting ordering on `null`/`boolean`, incompatible temporal/number additions such as `Temporal + Temporal` or `Duration + Number`, and malformed/reversed temporal or numeric ranges).
   - Shared commutative runtime comparison across `{% query %}`, `| where:`, `| reject:`, `| has:`, `{% if %}`, and inline `◊` narrows valid JSON-number strings, `true`/`false` strings, static `~...~` strings on `text` fields, and ISO-temporal strings—including `YYYY-Q[1-4]` and ISO-8601 `YYYY-W01..W53` via `parseSingleTemporalAtom`, plus 4-digit year integers `1000..9999` paired with a temporal operand—toward typed operands (`4.8 > 4.3` $\to$ `TRUE`; `"4.8" > 4.3` $\to$ `TRUE`; `34 == "34"` $\to$ `TRUE`; `"007" == 7` $\to$ `INVALID`; `"TBD" != 4.3` $\to$ `INVALID`), stringifies scalars canonically for string `in` / `contains` / `matches`, and emits query-scoped `DOC_INVALID_PROPERTY_VALUE` diagnostics when an unassigned entry evaluates to `INVALID`.

### 3.5 Scalar/Temporal Arithmetic Propagation, Unified Set/Interval Algebra (`==`, `in`, `contains`, `overlaps`), Uncertain Collapse & 3-Tier Execution

1. **Arithmetic & Temporal-Shift Epistemic Propagation:**
   - **Vacuous propagation (`/ 0`, `% 0`, missing/null):** Crisp division or modulo by zero (`/ 0`, `% 0`), uncertain division `A / B` where all `UNCERTAIN_SCENARIO_COUNT` scenarios of `B` equal `0` (partial-zero `B` resamples valid non-zero quotients; see [`Uncertainty.md`](./Uncertainty.md) §1), and missing/vacuous operands (`{ kind: 'null' }`) produce a vacuous scalar state (`VACUOUS` when compared unless guarded by `?`), preserving Kleene/Belnap symmetry (`(.done / .total > 0.5) == VACUOUS` and `not (.done / .total > 0.5) == VACUOUS` when `.total == 0`).
   - **Invalid propagation:** Non-coercible text on unassigned or mistyped properties inside arithmetic or duration shifts (e.g. `.budget == "TBD"` in `.actual > .budget * 1.1`, or `.start == "soon"` in `.due <= .start + 3w`), unresolved `@import.*` clashes/cycles, and `100%`-impossible `lhs..rhs` intervals (`totalValid === 0`) evaluate that occurrence to `INVALID` and record `DOC_INVALID_PROPERTY_VALUE` (unless another occurrence on the same note satisfies an existential comparison as `TRUE`).
2. **Symmetric `==` & Unified 4-Operator Set/Interval Algebra (`==`, `in`, `contains`, `overlaps`):**
   Across Query and Template, temporal `[start, end)` intervals, closed numeric `[start, end]` intervals, concatenated property/array `[...]` sets, and strings (`in` / `contains`) share one symmetric, directionally explicit 4-operator algebra:
   - **`A == B` — Symmetric Exact Equality ($A = B$, `A != B` $\equiv$ `not (A == B)`):**
     - **Intervals (`Interval == Interval`, `Scalar == Interval`):** Symmetric exact bound equality `A.start === B.start && A.end === B.end` (`2026-03-01 == 2026-03-01` is `TRUE`; `2026-03-01 == 2026-03` and `5 == 1..10` are `FALSE` because day/point bounds do not equal month/range bounds). Static grain-mismatched `==` / `!=` checks (such as `file.created == @today` or `.score == 1..10`) emit a non-blocking lint warning (`WARN_GRAIN_MISMATCH_EQ`) suggesting `in` (`file.created in @today`, `.score in 1..10`).
     - **`Set == Set` (whenever either operand is an explicit `[...]` `ArrayLiteral`, or two set-valued collections are compared set-to-set):** Non-vacuous scalar property values lift to singleton sets $\{x\}$ and `==` evaluates symmetric mutual subset $(A \subseteq B) \land (B \subseteq A)$ (`["a", "b"] == ["b", "a"]` $\to$ `TRUE`; single-occurrence `.role == ["lead"]` $\to$ `TRUE`; `.role == ["lead", "reviewer"]` on single-occurrence `role: "lead"` $\to$ `FALSE` just like multi-occurrence `["lead", "qa"] == ["lead", "reviewer"]` $\to$ `FALSE`—use `in` for subset/element membership; vacuous Open-World properties stay `VACUOUS` unless `?`-marked).
     - **`CollectionProperty == Scalar` / `Scalar == CollectionProperty` (collection or multi-occurrence property vs. non-array scalar):** Existential `or4VL` match across non-null elements (`tags == "work"`, `.cite == "[Smith 2024]"`).
     - **Interval ordering (`<`, `<=`, `>`, `>=`):** `A < B` is `A.end <= B.start` on half-open temporal `[start, end)` or `A.end < B.start` on closed numeric `[start, end]`; `A <= B` is `A.end <= B.end`; `A > B` is `A.start >= B.end` on half-open temporal or `A.start > B.end` on closed numeric; `A >= B` is `A.start >= B.start`.
   - **`A in B` — Subset / Point & Element Containment ($A \subseteq B$):**
     - **Intervals (`Point/Interval in Interval`):** `A.start >= B.start && A.end <= B.end` (`file.created in @today`, `.due in @thismonth`, `@today in .window`, `.score in 1..10`, `2..8 in 1..10`).
     - **Scalar in Set (`Scalar in Set`):** Existential `or4VL` membership across elements of $B$ (`.role in ["lead", "reviewer"]`).
     - **Set in Set (`Set in Set`, e.g. concatenated multi-occurrence `.roles in ["lead", "reviewer", "qa"]` or `["a", "b"] in tags`):** Universal `and4VL` over non-null elements of $A$ ($\forall a \in A, a \in B$; vacuous Open-World $A$ yields `VACUOUS`, empty Closed-World $A$ yields `TRUE`).
     - **Strings (`String in String`):** Substring test (`B.includes(A)`).
   - **`A contains B` — Superset / Converse Containment ($A \supseteq B \iff B \text{ in } A$):**
     - Exact converse of `in` across intervals (`.window contains @today`, `1..10 contains .score`), sets/arrays (`tags contains ["a", "b"]` tests $\forall b \in B, b \in \text{tags}$; `tags contains "a"` tests `"a" \in \text{tags}`), and strings (`.title contains "sub"`).
   - **`A overlaps B` — Symmetric Non-Empty Intersection ($A \cap B \neq \emptyset$):**
     - **Intervals (`Interval overlaps Interval`):** `not (A < B or A > B)`—specifically `A.start < B.end && B.start < A.end` on half-open temporal `[start, end)` intervals and `A.start <= B.end && B.start <= A.end` on closed numeric `[start, end]` intervals.
     - **Sets/Arrays (`Set overlaps Set`):** Symmetric existential `or4VL` intersection ($\exists a \in A, b \in B : a == b$, e.g. `.roles overlaps ["lead", "qa"]`, `tags overlaps ["work", "urgent"]`).
   - **Heterogeneous vs. Homogeneous Target Array Coercion:** When comparing against an **explicitly heterogeneous** target array literal (`[42, "notes"]` spanning multiple scalar families), cross-domain element pairs (`"other"` vs. `42`) evaluate cleanly to **`FALSE`** so valid mismatches never poison the set check as `INVALID`. When the target array is **homogeneous** (`.score in [10, 20]`), non-coercible dirty values on the property (`"TBD"`) preserve **`INVALID`** (`DOC_INVALID_PROPERTY_VALUE`).
3. **Symmetric `>= 50%` `UncertainBoolean` Collapse & Explicit `%` Thresholds ([`Uncertainty.md`](./Uncertainty.md) §3.5):**
   - Scenario-wise comparisons involving `UncertainSpec` / `Uncertain*` operands yield a 4-bucket `UncertainBoolean` (`match`, `earlyOnly`, `lateOnly`, `spansBoth`).
   - **Explicit confidence threshold (`(...) >= 90%`, `(...) < 20%`):** Compares `match` (`0..1`) directly against the numeric/proportion threshold as crisp 2VL (`TRUE` / `FALSE`).
   - **Bare boolean collapse (`match >= 0.50`):** When an `UncertainBoolean` reaches a bare `WHERE`, `| where:`, `| reject:`, or `| has:` root without an explicit threshold, it collapses symmetrically at **`match >= 0.50`** ("more likely than not", flipping exact `1,260 / 2,520` (`UNCERTAIN_SCENARIO_COUNT / 2`) tie parity under `not` so `a != b <=> not (a == b)` and `| where:` $\oplus$ `| reject:` hold universally). Bare filters matching or rejecting notes in the borderline **`40%–60%`** band emit a `Things to Check` notice in `rhizome-sample` pointing to `(...) >= 90%`.
4. **Multi-Occurrence Reduction & Complexity Bounds:**
   - Ordered multi-occurrence properties (`buildPropertiesViews`) fold case-insensitively onto first-seen casing and concatenate frontmatter + inline occurrences in order: existential scalar comparisons (`==`, `!=`, `<`, `<=`, `>`, `>=`, `Scalar in Set`, `overlaps`) combine non-null evaluations via `or4VL`, whereas `Set in Set` (`A in B`) and `Set contains Set` (`A contains B`) combine over the subset side via `and4VL`.
   - Pure ordering comparisons (`<`, `<=`, `>`, `>=`) over scalar or single-property shifted multi-occurrence sides reduce in $O(|L| + |R|)$ via min/max endpoint extrema; binary same-note multi-occurrence arithmetic (`.a + .b > 10`) evaluates bounded non-null occurrence pairs.
5. **3-Tier Query Compilation & Memoized Execution (`execution-plan.ts` / `evaluator.ts`):**
   - **Tier 1 (Compile-Time Constant, `this`, & `@import` Folding):** Subtrees composed solely of literals, `[...]` constant arrays, `@` anchors, `this.*` paths, and `@import.*` exports fold once during Pass-1/plan compilation into unboxed numbers, `DateInterval` bounds, anchored duration spans, folded array sets, or `Uncertain` vectors.
   - **Tier 2 (Pass-Scoped `query.<name>` Folding):** Subtrees referencing `query.<name>.*` fold once per query pass against the upstream wave match set before scanning candidate notes.
   - **Tier 3 (Unboxed Per-Note Evaluation, Calendar-Shift Memo, & Uncertain Pre-Filter):** Candidate-dependent expressions evaluate on unboxed JS primitives, `DateInterval` structs, anchored duration fields (`{ startMs, endMs, days, grain }`), and `48`-byte `UncertainSpec`s without invoking LiquidJS or allocating `Drop` wrappers:
     - Leaf `UncertainSpec` vs. folded constant comparisons binary-search the precomputed `UNCERTAIN_SCENARIO_COUNT`-entry (`2,520`-entry) `UNIT_SYMMETRIC_PERT_QUANTILES` table in $O(\log N)$ across all 2-point and symmetric 3-point `pert90` specs (calling Lentz Incomplete Beta CDF + local sample refinement only on asymmetric 3-point `pert90` specs) with zero sample-array materialization.
     - `Uncertain × Uncertain` comparisons check hard `[effLow, effHigh]` interval disjointness first, then apply Cantelli's one-sided inequality strictly under a **conservative-or-abstain** rule (short-circuiting **only** when the guaranteed one-sided bound alone clears the active threshold $\tau$ on independent seeds), falling back to a bounded `8`-slot (`8 × 20,160 B ≈ 157.5 KiB`) stack-disciplined `Float64Array(UNCERTAIN_SCENARIO_COUNT)` scratch arena (borrowing/releasing slots per AST evaluation depth so compound expressions like `(.a + .b) <= (.c + .d)` never clobber live operands, and allocating ephemerally only if expression depth exceeds `8`) with zero steady-state per-note heap allocations.
     - Clock units (`ms`, `s`, `min`/`m`, `h`) and epoch-day calendar differences compute via direct integer math, and calendar shifts (`d`, `w`, `mo`, `q`, `y` in active `timeZone`) consult a pass-scoped `Map` memo keyed by `(startMs, endMs, unit, amount)` so `@js-temporal/polyfill` runs at most once per distinct date interval per query pass.

---

## 4. Classifier Selectors (`.(<Classifier>)`)

See [`Classifier Algebra.md`](./Classifier%20Algebra.md) for the standalone ingestion grammar (full `classify()` on `pair` `~` write headers and `.(...)` read selectors; linear `>` splitting via `splitLinearContextPath()` on YAML frontmatter keys such as `"rating > book": 4.5`, `single` `.` / `!`, and `bare` `- k:: v`).

In query and template selectors (`.(<Classifier>)`, `properties.(<Classifier>)`, `note.(<Classifier>)`, `this.(<Classifier>)`, `query.<name>.(<Classifier>)`):

1. Unescaped `[\r\n\t]+` whitespace normalizes to single `' '` spaces.
2. Standalone `*` segments match any property key or single context slot (e.g. `.(* > Inciting Incident)`). Leading empty `.( > X)` is rejected in Pass 1 (`SYNTAX_ERROR`) with a hint to write `.(* > X)`.
3. Evaluates via a compiled topological Segment-DAG without the 32-outcome ingestion cap.
4. Matches occurrences by case-insensitive `key` and **case-insensitive ordered context subsequence**.
5. Value comparisons on incompatible `types.json` alternates (e.g. `.(score | due) >= 5`) fail Pass 1 with `ERROR_TYPE_MISMATCH`.

---

## 5. Positional & Block-Aligned Prose Search (`search(...)`)

```liquid
{% query notes %}
  search("synaptic plasticity", "consolidat*", #neuroscience/ltp, near: 12, fuzzy: true)
{% endquery %}
```

1. **Co-locality:** All quoted phrases and inline `#tag` items inside a single `search(...)` call must co-occur within the **same logical block** (`blockId`, aligned via UTF-16 `blockSpans` across paragraphs, headings, non-task & task list items sub-split on internal blank lines, callout/blockquote blocks sub-split on blank `>` lines, and non-delimiter GFM table header + body rows, plus `span-table.ts` tag spans). Separate `search(...) and search(...)` clauses match anywhere across the note.
2. **Symmetric `Intl.Segmenter` tokenization, possessive stemming, & stopword gaps:** `Intl.Segmenter(locale, { granularity: 'word' })` (`isWordLike === true`) word tokenization strips trailing English possessive suffixes (`'s`, `’s`, and plural trailing `'` / `’`) and drops `< 2` / `> 32`-char tokens, pure numbers, hex/high-entropy noise, and closed-class English stopwords (retaining `will`, `can`, `may`, `well`, `right`, `back`, `still`) while advancing `offsetInBlock` once per word segment so `"state of the art"` requires exact `+3` offset spacing and `"Aragorn's"` matches `"Aragorn"` at `1` word slot.
3. **Pre-masking & context-free `` `◊` `` expansion:** Context-free `` `◊ ...` `` expressions expand prior to masking; YAML frontmatter, fenced code blocks (including `rhizome` and `rhizome-sample`), indented code, math (`$$...$$`, `$...$`), remaining inline code, `%%...%%` and `<!--...-->` comments, hidden Dataview `(key::` keys, `#tags` (matched separately via `locations.tags`), `[!type]` callout tokens, task checkboxes `[-*+] [.]`, trailing `^block-id` anchors, HTML tags & decorative Rhizome/SVG spans, inline Markdown formatting delimiters (`==`, `**`, `*`, `__`, flanking `_`, `~~`), `data:` URIs, `[label](url)` link destinations, piped WikiLink target prefixes `[[target|label]]` (keeping visible `label`), and `![[...]]` / `![alt](url)` embeds are masked or unwrapped prior to tokenization while preserving visible text.
4. **Wildcards & `fuzzy: true | false` (`I003`):**
   - `"stem*"` ($\ge 2$ word characters + trailing `*`): exact-stem radix-trie prefix walk (`fuzzy: true` applies only to unstarred whole words; all-starred queries with `fuzzy: true` emit `WARN_FUZZY_ON_PREFIX_ONLY`).
   - `"stem**+"`: collapses to `"stem*"` and emits `HINT_REDUNDANT_PREFIX_WILDCARD`.
   - Leading `"*..."`, interior `"con*solidat"`, `< 2`-char stems (`"*"`, `"c*"`), bare `fuzzy` without `: true | false`, or empty strings emit Pass-1 `SYNTAX_ERROR`.
   - **`fuzzy: true` (default `false`):** Applies **Optimal String Alignment (OSA) Damerau-Levenshtein distance** (insertions, deletions, substitutions, and adjacent-character transpositions each cost `1` edit) per unstarred query word using a length-scaled edit budget:
     - `2–3` chars: `0` edits (exact whole-word match; preserves short words and acronyms).
     - `4–5` chars: `<= 1` edit.
     - `6–11` chars: `<= 2` edits.
     - `12+` chars: `<= 3` edits with a mandatory leading-character match (`term[0] === candidate[0]`) to bound root radix-trie fan-out and prevent unranked boolean precision collapse.
   - `near: N`: requires `maxEndOffset - minStartOffset <= N` across matched items in the candidate block.
5. **Two-plane lazy persistence (shared with `prose.*` & `mentions`):** Stored in a dedicated `'prose_index_cache'` IndexedDB object store (alongside `sentenceWords` and `paragraphSentenceCounts` `Uint16Array` hierarchy slices; see [`Prose Hierarchy and Mentions.md`](./Prose%20Hierarchy%20and%20Mentions.md) §4), hydrated lazily on first `search(...)`, `prose.*`, or `mentions` execution, and isolated from metadata-only edits via a 1000 ms idle debounce and separate `proseRevision`.

---

## 6. Decision Records

### `I001` — Shared Expression Core, Spaced `+`/`-`, & Unified Set/Interval Algebra

```mermaid
flowchart TD
  I001{{"(Rev 1.1)<br/>Issue: How should Rhizome align boolean, arithmetic, and<br/>temporal/set expressions between query blocks and templates<br/>without sacrificing 20k-note scan performance?"}}

  I001 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Literal-only Query RHS;<br/>arithmetic and field math in Template only"])
  I001 ip002@==> P002(["REJECTED<br/>(Rev 1.1)<br/>Embed LiquidJS filter pipelines and<br/>correlated cross-note joins inside Query"])
  I001 ip003@==> P003(["REJECTED<br/>(Rev 1.1)<br/>Shared 6-level scalar and temporal expression core<br/>rejecting Date - Date in Pass 1"])
  I001 ip004@==> P014(["REJECTED<br/>(Rev 1.2)<br/>Shared 6-level core with compact @today-7d offsets,<br/>directional LHS ⊆ RHS ==, and Template-only [...]"])
  I001 ip005@==> P017(["ACCEPTED<br/>(Rev 1.3)<br/>Shared 6-level core with spaced +/-, symmetric ==,<br/>{==, in, contains, overlaps} algebra, and [...] in Query"])

  P003 win001@-- "wins over" --> P001
  P014 win002@-- "wins over" --> P003
  P017 win003@-- "wins over" --> P014

  P001 pro001@-- "+" --> P004["(Rev 1.0 - benefit)<br/>Trivial flat parser and constant<br/>RHS pre-resolution"]
  P001 con001@-. "-" .-> P005["(Rev 1.1 - cost)<br/>Forces Select predicates like .due <= .start + 3w<br/>into post-cutoff Liquid where pipelines"]
  P001 con002@-. "-" .-> P006["(Rev 1.1 - cost)<br/>Diverges on unquoted ISO datetimes,<br/>YYYY-Q / YYYY-W, 9-unit shifts, and =="]

  P002 pro002@-- "+" --> P007["(Rev 1.1 - benefit)<br/>Zero syntactic boundary between<br/>Query and Template expressions"]
  P002 con003@-. "-" .-> P008["(Rev 1.1 - cost)<br/>Per-note LiquidJS Drop and scope allocations<br/>degrade 20k-note mobile scans"]
  P002 con004@-. "-" .-> P009["(Rev 1.1 - cost)<br/>Correlated -> subqueries degrade O(V + E)<br/>graph reachability to O(V * (V + E))"]

  P003 pro003@-- "+" --> P010["(Rev 1.1 - benefit)<br/>Identical 6-level precedence, 9-unit shifts,<br/>YYYY-Q / YYYY-W, and directional == everywhere"]
  P003 pro004@-- "+" --> P011["(Rev 1.1 - benefit)<br/>3-tier folding plus pass-memoized calendar shifts<br/>keep Tier-3 scans unboxed and allocation-free"]
  P003 pro005@-- "+" --> P012["(Rev 1.1 - benefit)<br/>Uncorrelated -> subqueries preserve O(V + E) BFS<br/>while lookup handles O(N) joins in Template"]
  P003 con005@-. "-" .-> P013["(Rev 1.1 - cost)<br/>Requires contextual Slash vs. RegexLiteral lexing<br/>and Pass-1 unspaced binary minus guard"]
  P003 con006@-. "-" .-> P015["(Rev 1.2 - cost)<br/>Rejecting Date - Date blocks character ages,<br/>countdowns, and cycle-time duration rollups"]

  P014 pro006@-- "+" --> P010
  P014 pro007@-- "+" --> P011
  P014 pro008@-- "+" --> P012
  P014 pro009@-- "+" --> P016["(Rev 1.2 - benefit)<br/>Grain push-down with day DST floor and [start, end)<br/>anchors unify Date - Date across Query and Template"]
  P014 con007@-. "-" .-> P013
  P014 con008@-. "-" .-> P018["(Rev 1.3 - cost)<br/>Directional LHS ⊆ RHS == breaks symmetry, compact @today-7d<br/>clashes with subtraction, and Query lacks [...] sets"]

  P017 pro010@-- "+" --> P019["(Rev 1.3 - benefit)<br/>Symmetric == plus in / contains / overlaps and [...]<br/>unify intervals, concatenated properties, and sets"]
  P017 pro011@-- "+" --> P020["(Rev 1.3 - benefit)<br/>Mandatory spaced + / - with unchanged .. precedence<br/>eliminates compact-offset vs. subtraction ambiguity"]
  P017 pro012@-- "+" --> P011
  P017 pro013@-- "+" --> P012
  P017 pro014@-- "+" --> P016
  P017 con009@-. "-" .-> P013

  P011 thus003@---> C003("(Rev 1.1)<br/>3-tier compilation + pass-scoped shiftDateInterval memo")
  P012 thus004@---> C004("(Rev 1.1)<br/>Graph -> subqueries stay uncorrelated; pipelines stay in Template")
  P016 thus005@---> C005("(Rev 1.2)<br/>Date - Date resolves at day floor or finer clock grain; Duration / Duration yields number")
  P019 thus006@---> C006("(Rev 1.3)<br/>Symmetric ==; in (⊆), contains (⊇), overlaps (∩ ≠ ∅), and [...] shared across Query & Template")
  P020 thus007@---> C007("(Rev 1.3)<br/>Binary + and - require spaces everywhere; .. stays tighter than + / -")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I001 issue
  class P001,P002,P003,P014 rejected
  class P017 accepted
  class P004,P005,P006,P007,P008,P009,P010,P011,P012,P013,P015,P016,P018,P019,P020 argument
  class C003,C004,C005,C006,C007 consequence
  class pro001,pro002,pro003,pro004,pro005,pro006,pro007,pro008,pro009,pro010,pro011,pro012,pro013,pro014 linkPro
  class con001,con002,con003,con004,con005,con006,con007,con008,con009 linkCon

  ip005@{ animate: true }
  pro010@{ animate: true }
  pro011@{ animate: true }
  pro012@{ animate: true }
  pro013@{ animate: true }
  pro014@{ animate: true }
  con009@{ animate: true }
  thus003@{ animate: true }
  thus004@{ animate: true }
  thus005@{ animate: true }
  thus006@{ animate: true }
  thus007@{ animate: true }
```

> _Note:_ `C002` / `thus002` (_"Reject Date - Date in Pass 1 with duration-shift hint"_) from `Rev 1.1` was retired at `Rev 1.2`, and `C001` / `thus001` (_"Retire symmetricTemporalEq; directional LHS ⊆ RHS == everywhere"_) from `Rev 1.1` is retired at `Rev 1.3`; neither ID is reused.

### `I002` — Side-Placed Nullable `?` Relational Operators

```mermaid
flowchart TD
  I002{{"(Rev 1.3)<br/>Issue: How should authors opt into matching missing/null<br/>operands in 4VL comparisons without repeating or is null?"}}

  I002 ip001@==> P001(["REJECTED<br/>(Rev 1.3)<br/>Null-coalescing || / ?? value defaults<br/>(e.g. (.status ?? '') != 'done')"])
  I002 ip002@==> P002(["REJECTED<br/>(Rev 1.3)<br/>Symbolic comparison suffixes<br/>(e.g. !=+, !=&, or !=^)"])
  I002 ip003@==> P003(["ACCEPTED<br/>(Rev 1.3)<br/>Side-placed nullable ? on comparison operators<br/>(?<op>, <op>?, ?<op>?, and ?matches)"])

  P002 win001@-- "wins over" --> P001
  P003 win002@-- "wins over" --> P002

  P001 pro001@-- "+" --> P004["(Rev 1.3 - benefit)<br/>Familiar JS/TS nullish-default expression<br/>idiom on scalar strings"]
  P001 con001@-. "-" .-> P005["(Rev 1.3 - cost)<br/>Requires inventing sentinel dummy values for<br/>dates, durations, numbers, and uncertain ranges"]
  P001 con002@-. "-" .-> P006["(Rev 1.3 - cost)<br/>Cannot express symmetric two-sided null<br/>tolerance (.a ?<=? .b) cleanly"]

  P002 pro002@-- "+" --> P007["(Rev 1.3 - benefit)<br/>Avoids inventing typed sentinel values"]
  P002 con003@-. "-" .-> P008["(Rev 1.3 - cost)<br/>Opaque punctuation (+, &, ^) fails to show<br/>which operand is nullable and clashes with math"]

  P003 pro003@-- "+" --> P009["(Rev 1.3 - benefit)<br/>Visual side placement (?<=, <=?, ?<=?) points<br/>directly at the nullable operand across all types"]
  P003 pro004@-- "+" --> P010["(Rev 1.3 - benefit)<br/>4-step guarded rule preserves INVALID dirty-data<br/>diagnostics and composes with >= 90% thresholds"]
  P003 con004@-. "-" .-> P011["(Rev 1.3 - cost)<br/>Requires Pass-1 ?== null rejection and lints<br/>for contradictory/redundant null combinations"]

  P009 thus001@---> C001("(Rev 1.3)<br/>?<op>, <op>?, ?<op>? on 9 relational ops + left-only ?matches")
  P010 thus002@---> C002("(Rev 1.3)<br/>4-step rule: INVALID -> unmarked VACUOUS -> ?-marked VACUOUS (TRUE) -> op")
  P011 thus003@---> C003("(Rev 1.3)<br/>Pass-1 rejects ? with null; CM6/Explain lints flag contradictory/redundant null checks")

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
  class pro001,pro002,pro003,pro004 linkPro
  class con001,con002,con003,con004 linkCon

  ip003@{ animate: true }
  pro003@{ animate: true }
  pro004@{ animate: true }
  con004@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
  thus003@{ animate: true }
```

### `I003` — Length-Scaled `fuzzy: true | false` & Damerau-Levenshtein Transpositions in `search(...)`

```mermaid
flowchart TD
  I003{{"(Rev 1.4)<br/>Issue: How should authors opt into typo tolerance in search(...)<br/>without guessing numeric edit distances or collapsing boolean precision?"}}

  I003 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Author-chosen numeric Levenshtein budget<br/>fuzzy: 0 | 1 | 2"])
  I003 ip002@==> P002(["REJECTED<br/>(Rev 1.4)<br/>Flat clause-wide fuzzy: 3 or bare<br/>unvalued fuzzy keyword flag"])
  I003 ip003@==> P003(["ACCEPTED<br/>(Rev 1.4)<br/>Boolean fuzzy: true | false with length-scaled 0..3<br/>OSA Damerau-Levenshtein & 12+-char first-letter lock"])

  P003 win001@-- "wins over" --> P001

  P001 pro001@-- "+" --> P004["(Rev 1.0 - benefit)<br/>Simple constant maxEdits cap across<br/>the radix-trie walk"]
  P001 con001@-. "-" .-> P005["(Rev 1.4 - cost)<br/>Forces authors to guess how many characters<br/>were mistyped and breaks mixed-length phrases"]
  P001 con002@-. "-" .-> P006["(Rev 1.4 - cost)<br/>Pure Levenshtein charges 2 edits for adjacent<br/>finger swaps (e.g. ending -> neidng costs 2)"]

  P002 pro002@-- "+" --> P007["(Rev 1.4 - benefit)<br/>Forgives 3-edit typos on long technical<br/>and worldbuilding terms"]
  P002 con003@-. "-" .-> P008["(Rev 1.4 - cost)<br/>Flat d=3 matches unrelated short/medium words in<br/>unranked 2VL search and blows up top-level trie fan-out"]
  P002 con004@-. "-" .-> P009["(Rev 1.4 - cost)<br/>Bare fuzzy breaks key: value option uniformity<br/>(exact: true, direct: true, multiple: true)"]

  P003 pro003@-- "+" --> P010["(Rev 1.4 - benefit)<br/>Key: value fuzzy: true matches Rhizome's<br/>option grammar and removes author guesswork"]
  P003 pro004@-- "+" --> P011["(Rev 1.4 - benefit)<br/>OSA transpositions handle adjacent finger swaps<br/>as 1 edit with zero stored-index changes"]
  P003 pro005@-- "+" --> P012["(Rev 1.4 - benefit)<br/>0/1/2/3 length curve + 12+-char first-letter lock<br/>preserves short-word precision and trie pruning"]
  P003 con005@-. "-" .-> P013["(Rev 1.4 - cost)<br/>First-letter typo on a 12+-char word with 3 total<br/>edits is excluded when d > 2"]

  P010 thus001@---> C001("(Rev 1.4)<br/>SearchKwarg uses fuzzy: true | false (default false); bare fuzzy rejected with fix-it hint")
  P011 thus002@---> C002("(Rev 1.4)<br/>ProseRadixTrie.collectFuzzy uses two-row OSA Damerau-Levenshtein DP")
  P012 thus003@---> C003("(Rev 1.4)<br/>Per-word budget: <=3 -> 0, 4..5 -> 1, 6..11 -> 2, 12+ -> 3 with leading-char match")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I003 issue
  class P001,P002 rejected
  class P003 accepted
  class P004,P005,P006,P007,P008,P009,P010,P011,P012,P013 argument
  class C001,C002,C003 consequence
  class pro001,pro002,pro003,pro004,pro005 linkPro
  class con001,con002,con003,con004,con005 linkCon

  ip003@{ animate: true }
  pro003@{ animate: true }
  pro004@{ animate: true }
  pro005@{ animate: true }
  con005@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
  thus003@{ animate: true }
```
