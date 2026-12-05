---
~created: 2026-10-20T17:11:34-07:00
~modified: 2026-12-01T17:45:00-08:00
---

# Rhizome Query & Prose Search Specification

Rhizome's `{% query <name> %} ... {% endquery %}` language is **Liquid-harmonized**: every property accessor, document metadata path, comparison operator, epistemic state check, and 4-valued truth table matches Rhizome's Liquid template expressions (`| where:`, `| reject:`, `| find:`, `| has:`).

---

## 1. Document Data Model (`VaultQueryMatch` & `NormalizedFileInfo`)

Queries operate directly on the exact 11-field `VaultQueryMatch` model with **zero scope aliases**:

- **`file`** (`NormalizedFileInfo`, 8 enumerable fields folded into `coreDigest`):
  - `file.path`: Vault-relative path (`"Notes/Design.md"`).
  - `file.parent`: Parent folder path (`""` at vault root).
  - `file.name`: Filename with extension (`"Design.md"`).
  - `file.basename`: Filename without extension (`"Design"`).
  - `file.extension`: Lowercase dot-stripped extension (`"md"`, `""` when dotless).
  - `file.created`: Minute-grain ISO-8601 datetime (`"YYYY-MM-DDTHH:mm"`) in active `timeZone`.
  - `file.modified`: Minute-grain ISO-8601 datetime (`"YYYY-MM-DDTHH:mm"`) in active `timeZone`.
  - `file.size`: File size in bytes (`number >= 0`).
- **Closed-World string collections:** `tags` (lowercased, `#`-stripped; `#tag/sub` shorthand performs prefix-hierarchical matching), `aliases`, `cssclasses`.
- **Closed-World object-array collections:**
  - `headings` (`text`, `level`, `origin`)
  - `tasks` (`text`, `status`, `symbol`, `done`, `priority`, `due`, `scheduled`, `start`, `created`, `completed`, `cancelled`, `repeat`, `id`, `dependsOn`, `tags`, `origin`)
  - `links` (`target`, `path`, `subpath`, `label`, `source`, `property`, `origin`)
  - `embeds` (`target`, `path`, `subpath`, `label`, `source`, `property`, `origin`)
  - `blocks` (`id`, `origin`)
  - `backlinks` (`path`, `count`, `origin`)
- **Open-World user properties (`properties` / `propertyOccurrences`):**
  - `.prop`, `."Space Key"`, `.'Space Key'`, `properties.prop`, `properties."Space Key"`
  - Classifier selectors: `.(<Classifier>)` and `properties.(<Classifier>)`

---

## 2. Formal Grammar (EBNF)

See [`docs/railroad/README.md`](../railroad/README.md) for Chevrotain-generated SVG railroad diagrams.

```ebnf
Query          ::= OrExpression? EOF
OrExpression   ::= AndExpression ( "or" AndExpression )*
AndExpression  ::= NotExpression ( "and"? NotExpression )*
NotExpression  ::= "not" NotExpression | Primary

Primary        ::= "(" OrExpression ")"
                 | TagLiteral
                 | SearchClause
                 | SubjectClause

SearchClause   ::= "search" "(" SearchItem ( "," SearchItem )* ( "," SearchKwarg )* ")"
SearchItem     ::= QuotedString | TagLiteral
SearchKwarg    ::= "near" ":" PositiveInt
                 | "fuzzy" ":" ( "0" | "1" | "2" )

SubjectClause  ::= Subject ( GraphArrow GraphTarget
                           | "{" OrExpression? "}"
                           | "is" "not"? ( "null" | "present" | "missing" | "valid" | "invalid" )
                           | ( "==" | "!=" | "<" | "<=" | ">" | ">=" | "contains" | "matches" ) RhsOperand )?

Subject        ::= "." ( Identifier | QuotedString | "(" Classifier ")" )
                 | "properties." ( Identifier | QuotedString | "(" Classifier ")" )
                 | "file." ( "path" | "parent" | "name" | "basename" | "extension" | "created" | "modified" | "size" )
                 | CollectionName ( "." SubField )?
                 | SubField                      /* inside correlated `collection { ... }` blocks */

GraphArrow     ::= ( "->" | "<-" ) ( "*" | Int? ".." ( Int | "*" ) )?
GraphTarget    ::= "{" OrExpression? "}" | "@query." Identifier | "@this"

RhsOperand     ::= "null" | "true" | "false" | NumberLiteral | DateTimeLiteral
                 | QuotedString | RegexLiteral | WikiLinkValue
                 | "@this." SegmentChain | "@query." Identifier "." SegmentChain
```

- **Resource bounds:** `MAX_QUERY_LENGTH = 4096` characters; `MAX_SYNTACTIC_DEPTH = 16`.
- **`null` only:** `nil` is retired across both Query and Liquid templates in favor of `null`.
- **Retired legacy constructs** (uppercase `AND`/`OR`/`NOT`, prefix `!` / `-`, bracket `[prop:val]`, colon scopes `tag:foo`, single `=`, `file.ext`/`file.ctime`/`file.mtime`, unquoted RHS strings) emit Pass-1 `SYNTAX_ERROR` / `ERROR_UNKNOWN_FIELD` diagnostics with actionable fix-it hints.

---

## 3. Epistemic 4-Valued Logic (`4VL`) vs. Closed-World (`2VL`)

### 3.1 Four Truth States

|   State   | Meaning                                                                                                                             | Retained by `{% query %}` / `\| where:` | Retained by `\| reject:` |
| :-------: | ----------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------: | :----------------------: |
|  `TRUE`   | At least one valid coerced value satisfies the predicate.                                                                           |                 **Yes**                 |            No            |
|  `FALSE`  | Valid value(s) exist (or a Closed-World set is empty) and none satisfy the predicate.                                               |                   No                    |         **Yes**          |
| `VACUOUS` | Open-World property is absent or all occurrences are vacuous (`null`, `""`, `[]`).                                                  |                   No                    |         **Yes**          |
| `INVALID` | Open-World property failed normalization coercion (Rungs 1–2) or query-time target coercion (Rung 3) and no sibling matched `TRUE`. |                   No                    |         **Yes**          |

- **Closed-World (`2VL`):** `tags`, `aliases`, `cssclasses`, `headings`, `tasks`, `links`, `embeds`, `blocks`, `backlinks`, `file.*`, graph arrows, and `search(...)` evaluate strictly to `{TRUE, FALSE}`. Negating a Closed-World filter (`not #work`, `tags != "work"`) evaluates to `TRUE` on empty collections.
- **Open-World (`4VL`):** User properties (`.prop`, `properties.prop`, `.(Classifier)`) and nullable task/link sub-fields inside `{ ... }` blocks evaluate to `{TRUE, FALSE, VACUOUS, INVALID}`.
- **`!=` Identity:** `a != b` is strictly `not (a == b)` (`not4VL` swaps `TRUE` ↔ `FALSE` while preserving `VACUOUS` and `INVALID`). On multi-entry properties, `{ kind: 'null' }` entries act as identity elements when $\ge 1$ non-null entry exists, and non-null entries combine via `or4VL`.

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

### 3.3 Crisp 2-Valued Epistemic Postfix Operators & `== null` / `== ""` Lowering

Every `is [not] <state>` check evaluates strictly to `TRUE` or `FALSE`:

| Check        | Open-World Property (`.prop` / `.(Classifier)`)                                                                      | Closed-World Collection (`tags`, `tasks`, …) |
| ------------ | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `is missing` | Key absent from note (`0` occurrences).                                                                              | `length === 0`                               |
| `is present` | Key written on note (even if empty/null or invalid).                                                                 | `length > 0`                                 |
| `is null`    | Absent **or** all occurrences are vacuous (`null`, `""`, `[]`).                                                      | `length === 0`                               |
| `is valid`   | At least one non-null entry coerced cleanly at normalization (Rungs 1–3).                                            | `length > 0`                                 |
| `is invalid` | At least one entry failed normalization coercion (Rung 1 `types.json` or Rung 2 frontmatter-propagated inline type). | Always `FALSE`                               |

- **`x == null` / `x != null`** lower automatically to `x is null` / `x is not null`.
- **`x == ""` / `x != ""`** lower to `x is null` / `x is not null` on unassigned and `text` / `multitext` fields, and emit Pass-1 `ERROR_TYPE_MISMATCH` on explicit Rung-1 `number`, `date`, `datetime`, and `checkbox` fields.

### 3.4 Three-Rung Property Type Precedence & Unassigned Target Coercion

1. **Rung 1 — Explicit `.obsidian/types.json` (Strict):** Keys explicitly assigned in `.obsidian/types.json` (and closed-world `file.*` / collection schemas) enforce strict Pass-1 operator and literal checking (`ERROR_TYPE_MISMATCH`, `ERROR_INVALID_OPERATOR_FOR_TYPE`).
2. **Rung 2 — Frontmatter-Propagated Inline Types:** For keys absent from `.obsidian/types.json`, indexed YAML frontmatter occurrences establish a vault-wide propagated inline type via an order-independent widening semilattice join (`null`/`""`/`[]` neutral; `T ⊔ T = T`; `date ⊔ datetime = datetime`; conflicting concrete scalars widen to `text`; conflicting `multitext` widens to `multitext`). Propagation is strictly one-way (frontmatter $\to$ inline); inline occurrences never override frontmatter YAML types.
3. **Rung 3 — Per-Occurrence Assessment & Commutative Target Coercion:**
   - Frontmatter occurrences without Rung 1 honor YAML's parsed JS scalars (`number`, `boolean`, quoted `string`) plus day-precision ISO `date` / `datetime` (`^\d{4}-\d{2}-\d{2}`, keeping year-month/identifier strings like `"4000-12"` as `text`).
   - Standalone inline occurrences without Rungs 1–2 assess finite JSON-style numbers (`^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$`, keeping leading-zero identifiers like `"007"` as `text`), case-insensitive `true`/`false`, and day-precision ISO `date`/`datetime`.
   - Unassigned Open-World queries permit `==`, `!=`, `<`, `<=`, `>`, `>=`, `contains`, `matches`, and `is` without Pass-1 `ERROR_TYPE_MISMATCH` on the property (while still rejecting ordering on `null`/`boolean`, non-string `contains` literals, and malformed/reversed temporal ranges).
   - Shared commutative runtime comparison across `{% query %}`, `| where:`, `| reject:`, `{% if %}`, and inline `◊` narrows valid JSON-number strings, `true`/`false` strings, and ISO-temporal strings (plus 4-digit year integers `1000..9999` paired with a temporal operand) toward typed operands (`4.8 > 4.3` $\to$ `TRUE`; `"4.8" > 4.3` $\to$ `TRUE`; `34 == "34"` $\to$ `TRUE`; `"007" == 7` $\to$ `INVALID`; `"TBD" != 4.3` $\to$ `INVALID`), stringifies scalars canonically for `contains` / `matches`, and emits query-scoped `DOC_INVALID_PROPERTY_VALUE` diagnostics when an unassigned entry evaluates to `INVALID`.

---

## 4. Classifier Selectors (`.(<Classifier>)`)

See [`Classifier Algebra.md`](./Classifier%20Algebra.md) for the standalone ingestion grammar (also wired onto YAML frontmatter keys such as `"rating > (book | author)": 4.5`).

In query and template selectors (`.(<Classifier>)`, `properties.(<Classifier>)`, `note.(<Classifier>)`, `@this.(<Classifier>)`, `@query.<name>.(<Classifier>)`):

1. Unescaped `[\r\n\t]+` whitespace normalizes to single `' '` spaces.
2. Standalone `*` segments match any property key or single context slot (e.g. `.(* > Inciting Incident)`). Leading empty `.( > X)` is rejected in Pass 1 (`SYNTAX_ERROR`) with a hint to write `.(* > X)`.
3. Evaluates via a compiled topological Segment-DAG without the 32-outcome ingestion cap.
4. Matches occurrences by case-insensitive `key` and **case-insensitive ordered context subsequence**.
5. Value comparisons on incompatible `types.json` alternates (e.g. `.(score | due) >= 5`) fail Pass 1 with `ERROR_TYPE_MISMATCH`.

---

## 5. Positional & Block-Aligned Prose Search (`search(...)`)

```liquid
{% query notes %}
  search("synaptic plasticity", "consolidat*", #neuroscience/ltp, near: 12, fuzzy: 1)
{% endquery %}
```

1. **Co-locality:** All quoted phrases and inline `#tag` items inside a single `search(...)` call must co-occur within the **same logical prose block** (`blockId`, aligned via UTF-16 `blockSpans` from `MetadataCache.sections` + `listItems` and `span-table.ts` tag spans). Separate `search(...) and search(...)` clauses match anywhere across the note.
2. **Symmetric tokenization & stopword gaps:** Unicode lowercase word tokenization drops `< 2` / `> 32`-char tokens, pure numbers, hex/high-entropy noise, and closed-class English stopwords (retaining `will`, `can`, `may`, `well`, `right`, `back`, `still`) while advancing `offsetInBlock` on every raw word so `"state of the art"` requires exact `+3` offset spacing.
3. **Pre-masking:** YAML frontmatter, fenced code blocks (including `rhizome` and `rhizome-sample`), indented code, math (`$$...$$`, `$...$`), inline code, `%%...%%` and `<!--...-->` comments, `data:` URIs, and `[label](url)` link destinations are masked prior to tokenization while preserving `[label]` text.
4. **Wildcards & `fuzzy:`:**
   - `"stem*"` ($\ge 2$ word characters + trailing `*`): exact-stem radix-trie prefix walk (`fuzzy:` applies only to unstarred whole words; all-starred queries with `fuzzy > 0` emit `WARN_FUZZY_ON_PREFIX_ONLY`).
   - `"stem**+"`: collapses to `"stem*"` and emits `HINT_REDUNDANT_PREFIX_WILDCARD`.
   - Leading `"*..."`, interior `"con*solidat"`, `< 2`-char stems (`"*"`, `"c*"`), or empty strings emit Pass-1 `SYNTAX_ERROR`.
   - `near: N`: requires `maxEndOffset - minStartOffset <= N` across matched items in the candidate block.
5. **Two-plane lazy persistence:** Stored in a dedicated `'prose_index_cache'` IndexedDB object store (`SCANNER_SCHEMA_VERSION = 3`), hydrated lazily on first `search(...)` execution, and isolated from metadata-only edits via a 1000 ms idle debounce and separate `proseRevision`.
