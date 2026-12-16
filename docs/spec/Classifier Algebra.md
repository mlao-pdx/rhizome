# Inline Property Classifier Algebra: Specification

## 1. Scope and Seam

This specification defines two pure, carrier-agnostic header parsers—both taking a raw slice and returning an ordered list of `(key, contexts[])` entries or an invalid-classifier error (`trailing-escape`, `control-character`, `unmatched-paren`, `too-many-outcomes`, `empty-entries`):

1. **`classify(input)` — Full Classifier Algebra:** Supports grouping `( … )`, adjacency concatenation, context `>`, alternate `|` / `\|`, and the 32-outcome expansion cap (§2–§5).
2. **`splitLinearContextPath(input)` — Linear Context Path (`>` only):** Splits strictly on unescaped `>` into a single `(key, contexts[])` entry while treating `(`, `)`, and `|` as ordinary name characters (§1.1).

Neither function knows about assignment tokens (`::`), comment delimiters (`%%`), list markers, or rendering.

### 1.1 `splitLinearContextPath(input)` Rules

`splitLinearContextPath(input)` shares §2's **control-character rule** (`Cc` rejected as `control-character`), **escape unit** (`\` + next character is literal; trailing `\` fails with `trailing-escape`), and **word-boundary `U+0020` trimming** (unescaped leading/trailing `U+0020` stripped per segment; escaped `\ ` and interior spaces preserved), with three simplifications:

- **Only `>` and `\` are special:** `(`, `)`, and `|` are ordinary characters (`Cost (USD)` -> key `'Cost (USD)'`; `A | B` -> key `'A | B'`; `\|` unescapes via the standard escape unit to literal `|`).
- **Linear `>` split:** Input splits strictly on unescaped `>` into ordered segments. Each segment trims unescaped leading/trailing `U+0020` and resolves escape units (`\>` -> `>`).
- **Single-entry normalization:** Empty (`""`) segments are removed (`a > > b` -> `['a', 'b']`). If zero non-empty segments remain, fail with `empty-entries`. Otherwise the first non-empty segment is `key`, and subsequent segments form `contexts` in order, deduplicated case-sensitively keeping the first occurrence (`a > b > c > b` -> key `'a'`, contexts `['b', 'c']`; `a > a` -> key `'a'`, contexts `['a']`).

### 1.2 Consumers by Carrier

1. **`pair` inline properties (`%%~ classifier ::%% content %%%%`):** Pass the header slice preceding the leftmost unescaped `::` to full **`classify(slice)`**, enabling multi-key/multi-context prose tagging without duplicating visible text.
2. **Read-side `.(<Classifier>)` selectors (Query & Template):** Pass the parenthesized selector body to full **`classify(slice)`** so read expressions can fan out across alternate keys and contexts (`note.((rating | score) > book)`).
3. **`single` (`%%.k:: v%%`, `%%!k:: v%%`) and `bare` (`- k:: v`) inline properties:** Pass the header slice preceding the leftmost unescaped `::` to **`splitLinearContextPath(slice)`** (after `bare`'s unclosed-`(` guard for legacy Dataview `- (k:: v)` coexistence; see _Inline Property, Scanner, and Index Specification_ §6).
4. **YAML frontmatter normalizer:** For each raw frontmatter key `k`:
   - If `k` exists verbatim in `.obsidian/types.json`, preserve `k` literally as a single entry `(k, [])` without splitting on `>`.
   - Otherwise call **`splitLinearContextPath(k)`** (`rating > book: 4.5` -> key `'rating'`, contexts `['book']`). When `splitLinearContextPath(k)` returns invalid, fall back to treating the raw key `k` as a single literal key with `contexts: []`.

## 2. Characters, Names, and Escapes

- **Reserved characters:** `(`, `)`, `>`, `|`, and `\`.
  - Note: Single `:` and `::` are ordinary name characters to `classify` when called standalone (inline callers stop at the leftmost unescaped `::` before invoking `classify`).
- **Escape unit:** A backslash `\` makes the character immediately following it an ordinary name character (`\>`, `\:`, `\(`, `\)`, `\[`, `\\`, `\ `). A backslash before any unreserved character is dropped (`a\b` produces `ab`). A trailing `\` at the end of input is a syntax error (`trailing-escape`).
- **Pipe exception (`\|`):** `\|` is **not** an escaped literal pipe—it is the alternate operator, identical to `|`, so alternates can be written inside Markdown table cells without breaking table columns. Consequently, no key or context name can ever contain `|`.
- **Control characters:** Any Unicode control character (category `Cc`, including `\t`, `\r`, and `\n`), escaped or unescaped, makes the classifier invalid (`control-character`).
- **Whitespace:** Space (`U+0020`) is the only trimmable word-boundary whitespace (`\t` is rejected as `Cc`, and `U+00A0` is an ordinary name character).
- **Words:** A word is a maximal run of unreserved characters and escape units:
  - Interior spaces inside a word are preserved (`due date` -> `due date`; `a  b` -> `a  b`).
  - Unescaped leading and trailing spaces at the edges of a word are stripped (`k` -> `k`; `( a )` -> `a`).
  - Escaped spaces are never stripped (`\ a\ ` -> `a`; `a \ ` -> `a  `; `due\ (date|time)` -> `due date` and `due time`).
  - Quotes (`"`, `'`) and keywords (`null`, `nil`) are ordinary characters with no special meaning.

## 3. Operators and Precedence

From tightest to loosest binding:

1. **Grouping:** `( … )`
2. **Concatenation:** Adjacency between a word and a group, or between two groups (`a(b)`, `(a)b`, `(a)(b)`). Note that `a (b)` has an unescaped trailing space on the word `a`, which trims to `a` before concatenating with `b` to yield `ab`.
3. **Context:** `>`
4. **Alternate:** `|` (or `\|`)

Additional syntax rules:

- **Missing operands:** Permitted at the start/end of input, on either side of `>` or `|`, and inside `()`, evaluating to a single outcome containing one empty name `[""]`.
- **Parentheses:** Must balance and may nest arbitrarily. Any unmatched `(` or `)` is a syntax error (`unmatched-paren`).

## 4. Expansion Semantics

Every sub-expression evaluates to an ordered list of **outcomes**, where each outcome is an ordered list of **names** (`string[][]`, where individual names may be `""`):

- **Alternate (`A | B`):** Concatenates the outcome list of `A` followed by the outcome list of `B`.
- **Context (`A > B`):** Cartesian product of `A` and `B` (`A` outer/slowest, `B` inner/fastest), concatenating each left outcome's name list with each right outcome's name list (`[...leftNames, ...rightNames]`).
- **Concatenation (`AB`):** Cartesian product of `A` and `B` (`A` outer/slowest, `B` inner/fastest), joining the **last** name of the left outcome with the **first** name of the right outcome (`[...leftNames.slice(0, -1), leftLast + rightFirst, ...rightNames.slice(1)]`), where `"" + x = x`, `x + "" = x`, and `"" + "" = ""`.

## 5. Outcome Limit and Entry Normalization

1. **Outcome cap:** Count total raw outcomes _before_ empty-name removal and deduplication (`|A|B| = |A| + |B|`, `|A>B| = |A| * |B|`, `|(A)(B)| = |A| * |B|`). If raw outcomes exceed **32**, the classifier is invalid (`too-many-outcomes`).
2. **Normalize each outcome in order:** 3. Remove all empty names (`""`). If no names remain, discard the outcome. 4. The first remaining name is the `key`; all subsequent names form `contexts` in order. 5. Deduplicate `contexts` case-sensitively within the same entry, keeping the first occurrence (`a>b>c>b` -> key `a`, contexts `['b', 'c']`). A context _may_ equal its own `key` (`a>a` -> key `a`, contexts `['a']`).
3. **Deduplicate entries:** Drop any `(key, contexts)` entry that is case-sensitively identical in both `key` and ordered `contexts` to an earlier entry.
4. **Non-empty requirement:** If zero entries remain after normalization, the classifier is invalid (`empty-entries`).

---

## 6. Decision Record

```mermaid
flowchart TD
  I001{{"(Rev 1.0)<br/>Issue: Which property carriers should evaluate the full<br/>parenthesized and alternating classifier algebra vs. linear > paths?"}}

  I001 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Universal classify() across all inline carriers<br/>and YAML frontmatter keys"])
  I001 ip002@==> P002(["ACCEPTED<br/>(Rev 1.1)<br/>Carrier-scoped: full classify() on pair (~) writes and<br/>.(...) read selectors; linear > split everywhere else"])

  P002 win001@-- "wins over" --> P001

  P001 pro001@-- "+" --> P003["(Rev 1.0 - benefit)<br/>Single parser function shared across<br/>every property write carrier"]
  P001 con001@-. "-" .-> P004["(Rev 1.1 - cost)<br/>Concatenates Cost (USD) into CostUSD and splits<br/>A | B on ordinary YAML, single, and bare keys"]
  P001 con002@-. "-" .-> P005["(Rev 1.1 - cost)<br/>Overrides verbatim .obsidian/types.json keys<br/>containing > on YAML frontmatter"]

  P002 pro002@-- "+" --> P006["(Rev 1.1 - benefit)<br/>Natural keys like Cost (USD) and A | B stay<br/>literal without backslash ceremony on YAML, ., !, and bare"]
  P002 pro003@-- "+" --> P007["(Rev 1.1 - benefit)<br/>Preserves multi-key/context fan-out where prose<br/>cannot be duplicated (pair ~ writes) and on .(...) reads"]
  P002 pro004@-- "+" --> P008["(Rev 1.1 - benefit)<br/>Verbatim .obsidian/types.json check honors<br/>explicit user frontmatter registrations before > split"]
  P002 con003@-. "-" .-> P009["(Rev 1.1 - cost)<br/>Requires explicit unclosed-( bare-guard so legacy<br/>Dataview - (status:: active) still falls through"]

  P007 thus001@---> C001("(Rev 1.1)<br/>classify() scoped to pair (~) writes and .(...) read selectors")
  P006 thus002@---> C002("(Rev 1.1)<br/>splitLinearContextPath() (> only) on frontmatter, single (. / !), and bare")
  P008 thus003@---> C003("(Rev 1.1)<br/>YAML frontmatter checks verbatim .obsidian/types.json before > split")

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
  class P003,P004,P005,P006,P007,P008,P009 argument
  class C001,C002,C003 consequence
  class pro001,pro002,pro003,pro004 linkPro
  class con001,con002,con003 linkCon

  ip002@{ animate: true }
  pro002@{ animate: true }
  pro003@{ animate: true }
  pro004@{ animate: true }
  con003@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
  thus003@{ animate: true }
```
