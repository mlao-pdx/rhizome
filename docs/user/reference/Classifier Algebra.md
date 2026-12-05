---
◊Rhizome:
  "001": "Do not index or query."
---

# Classifier Algebra

Rhizome's `classify(input)` algebra lets a single inline property header or YAML frontmatter key attach hierarchical **contexts** (`>`) or fan a value out across multiple **alternates** (`|`) in one compact expression.

---

## 1. Where Classifiers Apply

1. **Inline property headers:** Everything before the leftmost unescaped `::` in `.` / `!` (`single`), `~` (`pair`), and `- key:: value` (`bare`) properties is parsed with `classify()`. If `classify()` fails, a sigiled inline property reports `invalid-classifier` (while a `bare` candidate falls back silently to ordinary list prose).
2. **YAML frontmatter keys:** Frontmatter normalizes keys through `classify()` (for example, `"rating > (clarity | depth)": 4.8` in [[Examples/Book - Thinking in Systems|Thinking in Systems]]). If `classify()` fails on a frontmatter key, Rhizome falls back gracefully to treating the raw key string as a single property key with `contexts: []`.
3. **Query & Liquid selectors:** `.(<Classifier>)`, `properties.(<Classifier>)`, `note.(<Classifier>)`, `@this.(<Classifier>)`, and `@query.<name>.(<Classifier>)` select occurrences by key and ordered context subsequence.

---

## 2. Characters, Words, & Escapes

- **Reserved characters:** `(`, `)`, `>`, `|`, and `\`.
  - Single `:` is an ordinary character (`ns:key` and `Chapter 3: Fall` require no escape). Inside inline properties, escape a literal double colon as `\::` (`Re\::: ok` yields key `Re:`, value `"ok"`).
- **Backslash escape unit:** `\` turns the immediately following non-control character into an ordinary name character (`\>`, `\(`, `\)`, `\\`, `\ `). A trailing `\` at the end of the classifier fails with `trailing-escape`.
- **Markdown table pipe rule (`\|`):** `\|` is **not** an escaped literal pipe—it is treated identically to the alternate operator `|` so alternates can be written inside Markdown pipe tables without breaking table columns. No property key or context name can contain `|`.
- **Control characters (`Cc`):** Tabs (`\t`), carriage returns (`\r`), newlines (`\n`), and all other Unicode `Cc` characters are rejected (`control-character`), even after `\`.
- **Word space trimming:**
  - Interior spaces (`U+0020`) inside a word are preserved (`due date` → `due date`).
  - Unescaped leading and trailing spaces at word boundaries are stripped (`( clarity | depth )` → `clarity` and `depth`).
  - Escaped spaces (`\ `) are never stripped (`due\ (date|time)` expands to `due date` and `due time`).

---

## 3. Operators & Precedence

From tightest to loosest binding:

| Precedence | Operator      | Syntax                   | Expansion Semantics                                                                                   |
| :--------: | :------------ | :----------------------- | :---------------------------------------------------------------------------------------------------- |
|   **1**    | Grouping      | `( ... )`                | Overrides precedence; parentheses must balance (`unmatched-paren` otherwise).                         |
|   **2**    | Concatenation | `a(b)`, `(a)b`, `(a)(b)` | Cartesian product joining the last name of the left outcome with the first name of the right outcome. |
|   **3**    | Context       | `A > B`                  | Cartesian product appending each right outcome's name list onto each left outcome's name list.        |
|   **4**    | Alternate     | `A \| B` (or `A \\       | B`)                                                                                                   | Ordered concatenation of all outcomes of `A` followed by all outcomes of `B`. |

Note that in `a (b)`, the unescaped trailing space on the word `a` trims before concatenating with `(b)`, yielding `ab`. Write `a\ (b)` to preserve a space before the group.

### Examples

| Classifier Header                   | Normalized `(key, contexts)` Entries                                |
| :---------------------------------- | :------------------------------------------------------------------ |
| `rating > pacing`                   | `("rating", ["pacing"])`                                            |
| `rating > (clarity \| depth)`       | `("rating", ["clarity"])`, `("rating", ["depth"])`                  |
| `(plot \| prose) > Act 1 > Scene 2` | `("plot", ["Act 1", "Scene 2"])`, `("prose", ["Act 1", "Scene 2"])` |
| `due\ (date \| time)`               | `("due date", [])`, `("due time", [])`                              |

---

## 4. Outcome Cap & Entry Normalization

During ingestion (`classify()`):

1. **32-outcome cap:** Raw Cartesian outcomes are counted _before_ empty-name removal (`|A | B| = |A| + |B|`, `|A > B| = |A| * |B|`). Exceeding **32** raw outcomes fails with `too-many-outcomes`.
2. **Empty-name removal:** Missing operands (such as `(a | )`) produce `""`, which is stripped from each outcome; outcomes with zero remaining names are discarded.
3. **Key & context assignment:** The first remaining name becomes `key`; subsequent names form ordered `contexts`, deduplicated case-sensitively while preserving first-seen order (`a > b > c > b` → key `"a"`, contexts `["b", "c"]`; `a > a` → key `"a"`, contexts `["a"]`).
4. **Entry deduplication:** Identical `(key, contexts)` pairs are deduplicated case-sensitively. If zero entries remain, `classify()` fails with `empty-entries`.

---

## 5. Query & Template Classifier Selectors (`.(...)`)

When querying classified properties via `.(<Classifier>)` or `properties.(<Classifier>)`:

- **Ordered context subsequence matching:** Both `key` and `contexts` match case-insensitively, and queried contexts match as an **ordered subsequence**—so `.(rating)` matches `("rating", [])`, `("rating", ["clarity"])`, and `("rating", ["Act 1", "pacing"])`, while `.(rating > pacing)` matches `("rating", ["Act 1", "pacing"])`.
- **Wildcard `*` segments:** A standalone `*` matches any property key or any single context slot:
  - `.(* > Chapter 1)` matches any property carrying context `"Chapter 1"` (such as `highlight > Chapter 1` in [[Examples/Book - Thinking in Systems|Thinking in Systems]]).
  - `.(rating > *)` matches `rating` occurrences that carry at least one context, excluding bare uncontextualized `rating`.
  - Writing a leading empty context `.( > Chapter 1)` is rejected in Pass 1 (`SYNTAX_ERROR`) with a hint to write `.(* > Chapter 1)`.
- **Unbounded DAG evaluation:** Selector evaluation compiles into a topological Segment-DAG and is not subject to the 32-outcome ingestion cap.
- **Rung-1 type compatibility:** Value comparisons across alternates with conflicting explicit `.obsidian/types.json` assignments (for example, `.(score | due) >= 5` when `score` is `number` and `due` is `date`) fail Pass 1 with `ERROR_TYPE_MISMATCH`.
