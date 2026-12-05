---
◊Rhizome:
  "001": "Do not index or query."
---

# Filter Syntax

Rhizome's `{% query <name> %} ... {% endquery %}` filter language is **Liquid-harmonized**: property selectors, file metadata paths, comparison operators, epistemic checks, and four-valued truth tables behave identically across `{% query %}`, Liquid collection filters (`| where:`, `| reject:`, `| find:`, `| has:`), `{% if %}` blocks, and `◊` inline expressions.

See [[Explanation/Four-Valued Logic|Four-Valued Logic]] for the conceptual reasoning behind Open-World vs. Closed-World evaluation, and [[Reference/Property Types and Coercion|Property Types and Coercion]] for type assessment rules.

---

## 1. Document Data Model (`VaultQueryMatch`)

Queries evaluate against the 11-field `VaultQueryMatch` document record with zero hidden scope aliases:

### `file.*` Scalar Metadata (Closed-World `2VL`)

| Field            | Type       | Description                                                                  |
| :--------------- | :--------- | :--------------------------------------------------------------------------- |
| `file.path`      | `text`     | Vault-relative path (`"Documentation/Examples/Project Atlas.md"`).           |
| `file.parent`    | `text`     | Parent folder path (`""` at vault root).                                     |
| `file.name`      | `text`     | Filename with extension (`"Project Atlas.md"`).                              |
| `file.basename`  | `text`     | Filename without extension (`"Project Atlas"`).                              |
| `file.extension` | `text`     | Lowercase dot-stripped extension (`"md"`, or `""` when dotless).             |
| `file.created`   | `datetime` | Minute-grain ISO-8601 timestamp (`"YYYY-MM-DDTHH:mm"`) in active `timeZone`. |
| `file.modified`  | `datetime` | Minute-grain ISO-8601 timestamp (`"YYYY-MM-DDTHH:mm"`) in active `timeZone`. |
| `file.size`      | `number`   | File size in bytes (`number >= 0`).                                          |

### Closed-World String & Object Collections (`2VL`)

- **String collections:**
  - `tags` — Lowercased, `#`-stripped tags from frontmatter and body. The `#tag/sub` shorthand performs case-insensitive prefix-hierarchical matching (`#project` matches both `project` and `project/active`).
  - `aliases` — Frontmatter note aliases.
  - `cssclasses` — Frontmatter CSS classes.
- **Object-array collections:**
  - `headings` — `{ text, level, origin }`
  - `tasks` — `{ text, status, symbol, done, priority, due, scheduled, start, created, completed, cancelled, repeat, id, dependsOn, tags, origin }`
  - `links` — `{ target, path, subpath, label, source, property, origin }`
  - `embeds` — `{ target, path, subpath, label, source, property, origin }`
  - `blocks` — `{ id, origin }`
  - `backlinks` — `{ path, count, origin }`

### Open-World User Properties (`4VL`)

- **Direct selectors:** `.prop`, `."Space Key"`, `.'Space Key'`, `properties.prop`, `properties."Space Key"`
- **Classifier selectors:** `.(<Classifier>)` and `properties.(<Classifier>)` (see [[Reference/Classifier Algebra|Classifier Algebra]])

---

## 2. Grammar & Railroad Diagrams

- **Syntactic limits:** Maximum query length is **`4096` UTF-16 code units**; maximum syntactic nesting depth across unary `not`, parenthesized groups `(...)`, and `{ ... }` subqueries is **`16` levels**.
- **Visual legend:** Blue rounded pills represent lexical terminals; purple boxes reference non-terminal grammar rules.
- **Null literal:** Only `null` is recognized (`nil` is retired).

### Top-Level Query & Boolean Precedence

Operator precedence from loosest to tightest is `or` < `and` (including implicit whitespace conjunction) < `not` < `primary`.

#### `query`

An empty or whitespace-only query matches every indexed note (`MATCH_ALL`).

```ebnf
Query ::= OrExpression? EOF
```

![[assets/query.svg]]

#### `orExpression`

Four-valued disjunction where `TRUE` dominates and `INVALID` takes priority over `VACUOUS`.

```ebnf
OrExpression ::= AndExpression ( "or" AndExpression )*
```

![[assets/orExpression.svg]]

#### `andExpression`

Four-valued conjunction where `FALSE` dominates and `INVALID` takes priority over `VACUOUS`. Adjacent expressions without an explicit `and` keyword are conjoined automatically.

```ebnf
AndExpression ::= NotExpression ( "and"? NotExpression )*
```

![[assets/andExpression.svg]]

#### `notExpression`

Unary four-valued negation (`not` swaps `TRUE` ↔ `FALSE` while leaving `VACUOUS` and `INVALID` unchanged).

```ebnf
NotExpression ::= "not" NotExpression | Primary
```

![[assets/notExpression.svg]]

#### `primary`

Atomic filter unit: parenthesized boolean group, `#tag` shorthand, positional `search(...)` prose clause, or subject-led clause.

```ebnf
Primary ::= Parenthesized | TagShorthand | SearchClause | SubjectClause
```

![[assets/primary.svg]]

#### `parenthesized`

```ebnf
Parenthesized ::= "(" OrExpression ")"
```

![[assets/parenthesized.svg]]

#### `tagShorthand`

```ebnf
TagShorthand ::= TagLiteral
```

![[assets/tagShorthand.svg]]

### Positional Prose & Co-Located Tag Search (`search(...)`)

#### `searchClause`

```ebnf
SearchClause ::= "search" "(" ( SearchArg ( "," SearchArg )* )? ")"
```

![[assets/searchClause.svg]]

#### `searchArg`

```ebnf
SearchArg ::= Identifier ":" ( NumberLiteral | QuotedString | Identifier | BooleanLiteral ) | QuotedString | TagLiteral
```

![[assets/searchArg.svg]]

### Subjects, Epistemic Checks, & Comparisons

#### `subjectClause`

```ebnf
SubjectClause ::= Subject ( GraphArrow GraphTarget | Subquery | EpistemicTail | ComparisonTail )?
```

![[assets/subjectClause.svg]]

#### `subject`

```ebnf
Subject ::= DotSelector | DottedPath | Identifier
```

![[assets/subject.svg]]

#### `epistemicTail`

```ebnf
EpistemicTail ::= "is" "not"? ( "null" | Identifier )
```

![[assets/epistemicTail.svg]]

#### `comparisonTail`

```ebnf
ComparisonTail ::= ( CompOp | "contains" | "matches" ) RhsOperand
```

![[assets/comparisonTail.svg]]

#### `rhsOperand`

```ebnf
RhsOperand ::= "null" | BooleanLiteral | NumberLiteral | DateTimeLiteral | QuotedString | RegexLiteral | WikiLinkValue | ThisReference | QueryReference | Identifier
```

![[assets/rhsOperand.svg]]

### Correlated Collection Blocks & Graph Traversal

#### `graphTarget`

```ebnf
GraphTarget ::= Subquery | QueryReference | ThisReference
```

![[assets/graphTarget.svg]]

#### `subquery`

```ebnf
Subquery ::= "{" OrExpression? "}"
```

![[assets/subquery.svg]]

---

## 3. Operators & Epistemic Checks

### Value Comparisons

| Operator             | Supported Operands                                              | Behavior                                                                                                  |
| :------------------- | :-------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------- |
| `==`, `!=`           | `null`, `boolean`, `number`, temporal, `string`, `[[wikilink]]` | Typed equality and 4VL negation (`a != b` is strictly `not (a == b)`).                                    |
| `<`, `<=`, `>`, `>=` | `number`, ISO/relative `date` & `datetime`, `string`            | Numeric, half-open temporal interval, or Unicode code-point ordering. Disallowed on `null` and `boolean`. |
| `contains`           | `string` or `[[wikilink]]`                                      | Case-sensitive substring match on scalars or element match across multi-value collections.                |
| `matches`            | `/pattern/imsu`                                                 | Regular expression test (`i`, `m`, `s`, `u` flags supported).                                             |

Temporal literals include ISO dates (`2026-12-15`), datetimes (`2026-11-28T09:30`), quarters (`2026-Q4`), weeks (`2026-W49`), relative anchors (`@today`, `@today-7d`, `@now`), and inclusive `..` ranges (`2026-01-01..2026-12-31`).

### Crisp Two-Valued Epistemic Operators (`is [not] ...`)

Every `is [not] <state>` check resolves strictly to `TRUE` or `FALSE`:

| Check        | Open-World Property (`.prop` / `.(Classifier)`)                           | Closed-World Collection (`tags`, `tasks`, …) |
| :----------- | :------------------------------------------------------------------------ | :------------------------------------------- |
| `is missing` | Key is absent from the note (`0` occurrences).                            | `length === 0`                               |
| `is present` | Key is written on the note (even if empty/null or invalid).               | `length > 0`                                 |
| `is null`    | Key is absent **or** every occurrence is vacuous (`null`, `""`, `[]`).    | `length === 0`                               |
| `is valid`   | At least one non-null occurrence coerced cleanly during normalization.    | `length > 0`                                 |
| `is invalid` | At least one occurrence failed normalization coercion (Rung 1 or Rung 2). | Always `FALSE`                               |

- `x == null` and `x != null` lower automatically to `x is null` and `x is not null`.
- `x == ""` and `x != ""` lower to `x is null` and `x is not null` on unassigned and `text` / `multitext` properties, while reporting Pass-1 `ERROR_TYPE_MISMATCH` on explicit Rung-1 `number`, `date`, `datetime`, and `checkbox` properties.

---

## 4. Correlated Collection Blocks & Graph Arrows

### Correlated `{ ... }` Subqueries

Attach `{ ... }` directly to an object collection (`tasks`, `headings`, `links`, `embeds`, `blocks`, `backlinks`) to test whether **at least one** item satisfies all predicates inside the block simultaneously:

```liquid
{% query open_project_tasks %}
  file.parent == "Documentation/Examples"
  and tasks { not done and text contains "backlink" }
{% endquery %}
```

### Graph Traversal (`->` and `<-`)

Traverse outgoing (`links ->`, `embeds ->`) or incoming (`backlinks <-` / `links <-`) note edges across 1 hop or bounded multi-hop ranges (`*`, `..3`, `2..4`):

```liquid
{% query connected_to_atlas %}
  file.parent == "Documentation/Examples"
  and links ->1..2 { file.basename == "Project Atlas" }
{% endquery %}
```

Graph targets can be an inline `{ ... }` subquery, a prior `@query.<name>` result set, or the hosting note `@this`.

---

## 5. Positional Prose Search (`search(...)`)

```liquid
{% query ltp_notes %}
  search("synaptic plasticity", "consolidat*", #neuroscience/ltp, near: 12, fuzzy: 1)
{% endquery %}
```

1. **Block co-locality:** Every quoted phrase and inline `#tag` inside a single `search(...)` call must co-occur within the **same logical prose block** (paragraph, heading, or list item). Use separate `search(...) and search(...)` clauses to match across different blocks in the same note.
2. **Pre-masking:** YAML frontmatter, fenced and indented code blocks, inline code, `$$...$$` / `$...$` math, `%%...%%` and `<!--...-->` comments, `data:` URIs, and Markdown link URLs are masked before tokenization while keeping `[label]` link text searchable.
3. **Stopwords & exact phrase spacing:** Closed-class stopwords are skipped in the inverted index while preserving raw word offsets, so `"state of the art"` requires exact `+3` word spacing.
4. **Prefix wildcards, proximity, & fuzzy matching:**
   - `"stem*"` (`>= 2` word characters plus trailing `*`) performs an exact-stem prefix lookup. Leading `"*foo"`, interior `"con*solidat"`, and `< 2`-char stems (`"*"`, `"a*"`) fail Pass 1 with `SYNTAX_ERROR`.
   - `near: N` requires `maxEndOffset - minStartOffset <= N` across matched items in the candidate block.
   - `fuzzy: 0 | 1 | 2` allows bounded Levenshtein edit distance on unstarred whole words.

---

## 6. Retired Legacy Constructs

Uppercase boolean keywords (`AND`, `OR`, `NOT`), prefix `!` / `-` negation, single `=` equality, unquoted RHS strings, colon scopes (`tag:work`), and legacy Dataview field aliases (`file.ext`, `file.ctime`, `file.mtime`) are rejected in Pass 1 with targeted fix-it hints.
