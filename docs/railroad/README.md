# Filter Syntax Railroad Diagrams

> **Auto-generated from [`src/core/search/parser.ts`](../../src/core/search/parser.ts) and [`src/core/search/tokens.ts`](../../src/core/search/tokens.ts).**
> Normative semantics, type coercion, and diagnostic rules are specified in [`docs/spec/Filter Syntax.md`](../spec/Filter%20Syntax.md).

## Overview

Rhizome parses filter queries with a single-pass Chevrotain lexer and a disambiguated LL(k) `CstParser` (`SearchParser`) comprising **19 grammar productions** and **36 lexical tokens** (plus skipped whitespace).

### Visual Legend

- **Rounded pills** (blue) represent **lexical terminals** consumed directly from the token stream (labelled with their human-readable token `label`, e.g. `'['`, `'OR'`, `'quoted string'`, `'comparison operator'`).
- **Rectangular boxes** (purple) represent **non-terminal subrules** referencing another production in this document.
- **Syntactic Resource Limits**: Maximum query length is **`4096` UTF-16 code units**; maximum syntactic nesting depth across unary negation (`NOT` / `!`) and parenthesized groups (`(...)`) is **`16` levels**.

## 1. Top-Level Query & Boolean Expressions

These productions define top-level query entry, operator precedence (`or` < `and` < `not`), implicit whitespace conjunction, parenthesized grouping, and `#tag` shorthands.

### `query`

Entry rule for Liquid-harmonized filter queries. An empty or whitespace-only query lowers to `MATCH_ALL`.

```ebnf
Query ::= OrExpression? EOF
```

![query](./assets/query.svg)

### `orExpression`

Document-level 4-valued disjunction (`or`, where `TRUE` dominates and `INVALID` beats `VACUOUS`). Lower precedence than `and` and unary `not`.

```ebnf
OrExpression ::= AndExpression ( "or" AndExpression )*
```

![orExpression](./assets/orExpression.svg)

### `andExpression`

Document-level 4-valued conjunction (`and`, where `FALSE` dominates and `INVALID` beats `VACUOUS`). Adjacent expressions without an explicit `and` keyword are implicitly conjoined.

```ebnf
AndExpression ::= NotExpression ( "and"? NotExpression )*
```

![andExpression](./assets/andExpression.svg)

### `notExpression`

Unary 4-valued negation (`not`, swapping `TRUE` ↔ `FALSE` while preserving `VACUOUS` and `INVALID`) or a `Primary` filter atom. Increments syntactic nesting depth by `+1`.

```ebnf
NotExpression ::= "not" NotExpression | Primary
```

![notExpression](./assets/notExpression.svg)

### `primary`

Disambiguated atomic filter unit: `#tag` shorthand, positional `search(...)` prose clause, or a 6-level expression/subject/collection/graph clause.

```ebnf
Primary ::= TagShorthand | SearchClause | ClauseExpression
```

![primary](./assets/primary.svg)

### `parenthesized`

Groups a boolean filter or scalar arithmetic subexpression inside `(...)`. Increments syntactic nesting depth by `+1`.

```ebnf
Parenthesized ::= "(" OrExpression ")"
```

![parenthesized](./assets/parenthesized.svg)

### `tagShorthand`

Closed-World `#tag` shorthand (e.g. `#work/urgent`) matching exact or prefix-hierarchical nested tags case-insensitively.

```ebnf
TagShorthand ::= TagLiteral
```

![tagShorthand](./assets/tagShorthand.svg)

## 2. Positional Prose & Co-Located Tag Search (`search(...)`)

`search(...)` matches phrases, `"stem*"` prefixes, bounded `fuzzy: 1 | 2` Levenshtein whole words, `near: N` proximity windows, and inline `#tag` spans within the same logical prose block.

### `searchClause`

Positional block-aligned prose search requiring all quoted phrases and inline `#tag` items in a single `search(...)` call to co-occur within the same logical prose block.

```ebnf
SearchClause ::= "search" "(" ( SearchArg ( "," SearchArg )* )? ")"
```

![searchClause](./assets/searchClause.svg)

### `searchArg`

Single argument inside `search(...)`: a quoted word/phrase (supporting trailing `"stem*"` prefix wildcards), an inline `#tag`, or keyword options `near: <PositiveInt>` and `fuzzy: <0 | 1 | 2>`.

```ebnf
SearchArg ::= Identifier ":" ( "-"? NumberLiteral | QuotedString | Identifier | BooleanLiteral ) | QuotedString | TagLiteral
```

![searchArg](./assets/searchArg.svg)

## 3. 6-Level Scalar/Temporal Expressions, Comparisons & Epistemic Checks

Subjects, literals, `this.*`, and `query.<name>.*` compose through left-associative `* / %` and `+ -` arithmetic/duration-shift expressions into non-chaining 4VL comparisons or 2-valued `is [not] ...` epistemic tests.

### `clauseExpression`

Unified clause supporting graph traversal (`->`, `<-`), correlated collection `{ ... }` blocks, 2-valued epistemic `is [not] ...` tests, general LHS/RHS scalar comparisons, parenthesized boolean groups, or bare `Subject` truthiness.

```ebnf
ClauseExpression ::= AdditiveExpr ( GraphArrow GraphTarget | Subquery | EpistemicTail | ComparisonTail )?
```

![clauseExpression](./assets/clauseExpression.svg)

### `subject`

Property selector (`.prop`, `."Space Key"`, `.(Classifier)`), dotted path (`file.name`, `tasks.status`, `properties.prop`, `properties.(Classifier)`), or collection/sub-field identifier.

```ebnf
Subject ::= DotSelector | DottedPath | Identifier
```

![subject](./assets/subject.svg)

### `epistemicTail`

Crisp 2-valued epistemic state test (`is [not] null | present | missing | valid | invalid`), always evaluating to `TRUE` or `FALSE`.

```ebnf
EpistemicTail ::= "is" "not"? ( "null" | Identifier )
```

![epistemicTail](./assets/epistemicTail.svg)

### `comparisonTail`

Non-chaining infix value comparison (`==`, `!=`, `<`, `<=`, `>`, `>=`), substring/element check (`contains`), or regular expression test (`matches /pattern/imsu`) over scalar/temporal expressions.

```ebnf
ComparisonTail ::= ( CompOp | "contains" | "matches" ) AdditiveExpr
```

![comparisonTail](./assets/comparisonTail.svg)

### `additiveExpr`

Left-associative numeric addition/subtraction and 9-unit temporal duration shifting (`Temporal ± Duration`, `Duration + Temporal`). Binary `-` requires surrounding whitespace.

```ebnf
AdditiveExpr ::= MultiplicativeExpr ( ( "+" | "-" ) MultiplicativeExpr )*
```

![additiveExpr](./assets/additiveExpr.svg)

### `multiplicativeExpr`

Tightest binary precedence level: left-associative floating-point multiplication (`*`), division (`/`), and modulo (`%`), propagating `VACUOUS` on `/ 0` and `% 0`.

```ebnf
MultiplicativeExpr ::= UnaryScalarExpr ( ( "*" | "/" | "%" ) UnaryScalarExpr )*
```

![multiplicativeExpr](./assets/multiplicativeExpr.svg)

### `unaryScalarExpr`

Unary numeric/duration sign prefix (`-`, `+`) or an atomic `ScalarAtom` operand.

```ebnf
UnaryScalarExpr ::= ( "-" | "+" ) UnaryScalarExpr | ScalarAtom
```

![unaryScalarExpr](./assets/unaryScalarExpr.svg)

### `scalarAtom`

Atomic scalar or parenthesized expression: `(...)`, `Subject`, `null`, boolean, 9-unit `DurationLiteral`, number, ISO/relative temporal literal (`YYYY-Q[1-4]`, `YYYY-W01..W53`, `..` range), string, contextual `/regex/imsu`, `[[wikilink]]`, `this.<path>`, or `query.<name>.<path>`.

```ebnf
ScalarAtom ::= Parenthesized | Subject | "null" | BooleanLiteral | DurationLiteral | NumberLiteral | DateTimeLiteral | QuotedString | RegexLiteral | WikiLinkValue | ThisReference | QueryReference
```

![scalarAtom](./assets/scalarAtom.svg)

## 4. Correlated Collection Blocks & Graph Traversal

Brace `{ ... }` blocks act as correlated existential item filters on object collections (`tasks`, `headings`, `links`, `embeds`, `blocks`, `backlinks`) and as target subqueries after graph arrows (`->`, `<-`, `*`, `..N`, `M..N`).

### `graphTarget`

Target node set for a graph traversal arrow: an inline `{ ... }` subquery, a sibling `query.<name>` result set, or the hosting note `this`.

```ebnf
GraphTarget ::= Subquery | QueryReference | ThisReference
```

![graphTarget](./assets/graphTarget.svg)

### `subquery`

Brace-delimited inner query used either as a correlated existential collection block (`tasks { status == "open" }`) or as a graph traversal target (`links -> { #goal }`). Increments syntactic nesting depth by `+1`.

```ebnf
Subquery ::= "{" OrExpression? "}"
```

![subquery](./assets/subquery.svg)

## 5. Lexical Tokens Reference

Tokens are evaluated by `SearchLexer` in priority order (`ALL_TOKENS`). Every non-skipped token defines a concise `label` used in both the railroad diagrams above and runtime `SYNTAX_ERROR` messages.

| Priority | Token Name            | Diagram & Diagnostic `label`  | Pattern                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| -------- | --------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1        | `WhiteSpace`          | _(skipped)_                   | `/\s+/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 2        | `LiquidInlineComment` | _(skipped)_                   | `/\{%-?[ \t]*#[^\r\n]*?(?:-?%\}\|(?:\r?\n[ \t]*(?:#[^\r\n]*?)?)*?-?%\})/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 3        | `WikiLinkValue`       | `'[[wikilink]]'`              | `/\[\[[^\]\r\n]+\]\]/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 4        | `AtThis`              | `'retired @this'`             | _(custom matcher)_                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 5        | `AtQuery`             | `'retired @query'`            | _(custom matcher)_                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 6        | `ThisReference`       | `'this reference'`            | _(custom matcher)_                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 7        | `QueryReference`      | `'query reference'`           | _(custom matcher)_                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 8        | `DateTimeLiteral`     | `'date/time literal'`         | `/(?:(?:(?:@[a-zA-Z]+(?:[+-]\d+[a-zA-Z]*)?\|\d{4}-(?:Q\d+\|W\d+\|\d{2}(?:-\d{2}(?:[+-]\d+(?:[mM][sS]\|[mM][iI][nN]\|[mM][oO]\|[yYqQwWdDhHmMsS])(?![a-zA-Z0-9_])\|T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z\|[+-]\d{2}:?\d{2})?)?)?))\|\d{4})\.\.(?:(?:@[a-zA-Z]+(?:[+-]\d+[a-zA-Z]*)?\|\d{4}-(?:Q\d+\|W\d+\|\d{2}(?:-\d{2}(?:[+-]\d+(?:[mM][sS]\|[mM][iI][nN]\|[mM][oO]\|[yYqQwWdDhHmMsS])(?![a-zA-Z0-9_])\|T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z\|[+-]\d{2}:?\d{2})?)?)?))\|\d{4})\|(?:@[a-zA-Z]+(?:[+-]\d+[a-zA-Z]*)?\|\d{4}-(?:Q\d+\|W\d+\|\d{2}(?:-\d{2}(?:[+-]\d+(?:[mM][sS]\|[mM][iI][nN]\|[mM][oO]\|[yYqQwWdDhHmMsS])(?![a-zA-Z0-9_])\|T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z\|[+-]\d{2}:?\d{2})?)?)?)))(?![a-zA-Z0-9_])/` |
| 9        | `DurationLiteral`     | `'duration literal'`          | `/\d+(?:ms\|min\|mo\|y\|q\|w\|d\|h\|m\|s)(?![a-zA-Z0-9_])/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 10       | `NumberLiteral`       | `'number'`                    | `/(?:0\|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?(?![a-zA-Z0-9_])/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 11       | `DotSelector`         | `'.property / .(classifier)'` | _(custom matcher)_                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 12       | `DottedPath`          | `'dotted field path'`         | _(custom matcher)_                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 13       | `GraphArrow`          | `'graph arrow (-> / <-)'`     | `/(?:->[^\s{@\]()]*\|<-+(?:\*\|\d*\.\.(?:\d+\|\*))?(?![^\s{@\]()]))/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 14       | `CompOp`              | `'comparison operator'`       | `/==\|!=\|>=\|<=\|>\|</`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 15       | `LParen`              | `'('`                         | `/\(/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 16       | `RParen`              | `')'`                         | `/\)/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 17       | `LBrace`              | `'{'`                         | `/\{/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 18       | `RBrace`              | `'}'`                         | `/\}/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 19       | `Comma`               | `','`                         | `/,/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 20       | `Colon`               | `':'`                         | `/:/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 21       | `And`                 | `'and'`                       | _(custom matcher)_                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 22       | `Or`                  | `'or'`                        | _(custom matcher)_                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 23       | `Not`                 | `'not'`                       | _(custom matcher)_                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 24       | `IsKw`                | `'is'`                        | _(custom matcher)_                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 25       | `ContainsKw`          | `'contains'`                  | _(custom matcher)_                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 26       | `MatchesKw`           | `'matches'`                   | _(custom matcher)_                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 27       | `SearchKw`            | `'search'`                    | _(custom matcher)_                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 28       | `NullKw`              | `'null'`                      | _(custom matcher)_                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 29       | `BooleanLiteral`      | `'boolean (true / false)'`    | _(custom matcher)_                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 30       | `RegexLiteral`        | `'/regex/flags'`              | _(custom matcher)_                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 31       | `Star`                | `'*'`                         | `/\*/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 32       | `Slash`               | `'/'`                         | `/\//`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 33       | `Percent`             | `'%'`                         | `/%/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 34       | `Plus`                | `'+'`                         | `/\+/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 35       | `Minus`               | `'-'`                         | `/-/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 36       | `QuotedString`        | `'quoted string'`             | `/"(?:\\.\|[^"\\\r\n])*"\|'(?:\\.\|[^'\\\r\n])*'/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 37       | `TagLiteral`          | `'#tag'`                      | _(custom matcher)_                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 38       | `Identifier`          | `'identifier'`                | _(custom matcher)_                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
