# Inline Property, Scanner, and Index: Specification

## 1. Scope, Seams, and Coexistence

- **Classifier seam:** Uses full `classify(slice)` on `pair` (`~`) headers, `splitLinearContextPath(slice)` (`>` linear context separator only) on `single` (`.` / `!`), `bare` (`- k:: v`), and YAML frontmatter keys (unless verbatim in `.obsidian/types.json`), plus the backslash escape unit and `Cc` control-character rule from _Inline Property Classifier Algebra_.
- **Reference target:** Comment pairing and hiding rules match Obsidian 1.14 Reading mode and PDF export (§4.8). Hiding is visual only; comment payloads remain in raw Markdown, search, `MetadataCache`, and Obsidian Publish page source.
- **Legacy Dataview coexistence:** To preserve adoption on existing vaults, Rhizome continues reading wrapped Dataview inline fields (`[key:: value]` and `(key:: value)`) on plain-text segments remaining after excluded ranges and Rhizome properties are resolved (§8).
- **Template & `| content` integration:**
  - Template PositionMarkers (`%% ◊prepend ... %%`, `%%. ◊prepend ... %%`, `%%! ◊prepend ... %%`, and their `◊append` counterparts) use leading `◊prepend` / `◊append` inside a single-line comment (optionally preceded by a `.` or `!` Live Preview visibility sigil and optionally followed by free-form explanation text stored as trimmed `label` for `{% target ..., marker: ... %}` slot matching). §4 recognizes them ahead of §5.2 `single` property parsing—emitting structural PositionMarker tokens on standalone lines with zero property index entries and zero `no-assignment` diagnostics, while ignoring any markers inside excluded ranges (including multi-line `BlockComment` ranges).
  - Because delimited Rhizome inline properties and PositionMarkers are standard Obsidian `%%...%%` comments, `| content`'s `exclude: ["comments"]` exclusion strips all `%%...%%` comment spans uniformly—removing plain comments, PositionMarkers, `.` and `!` properties, and `~` header/closer wrappers while leaving `~`'s prose content intact (and `exclude: ["properties"]` additionally strips standalone `bare` `- k:: v` lines and legacy Dataview `[k:: v]` / `(k:: v)` fields).
  - Passing a note object to `{% frontmatter sourceNote %}` copies only `source === 'frontmatter'` entries (excluding `source === 'inline'` and `source === 'dataview'`), whereas `{% frontmatter sourceNote.properties %}` copies the merged `properties` map.

## 2. Carriers and Structure

```text
property        := single | pair | bare
single          := "%%" sigil classifier "::" content "%%"       sigil := "." | "!"
pair            := "%%~" classifier "::" "%%" content closer
closer          := "%%" ( "" | "~" non_header_text ) "%%"
bare            := classifier "::" content                       (unordered non-task list line, §6)
position_marker := "%%" marker_sigil? hspace* "◊" ("prepend" | "append") (hspace+ explanation)? hspace* "%%"
marker_sigil    := "." | "!"
```

- **Sigil:** `.`, `!`, or `~` immediately following the opening `%%` with no intervening space (`%% .k:: v%%` is a plain comment). PositionMarkers optionally accept `marker_sigil` (`.` or `!`, never `~`, with optional spaces/tabs before `◊prepend` / `◊append`) to select Live Preview rendering without indexing a property.
- **Assignment:** The leftmost unescaped `::` starting from the classifier. Single `:` is an ordinary character (`ns:key` and `Chapter 3: Fall` need no escape; `Re\::: v` yields key `Re:`; `a\::b:: v` yields key `a::b`; `%%.k:::: v%%` yields content `:: v`).
- **Explanation (PositionMarkers):** Non-empty single-line text free of `%%` (since §3.2 closes on the first `%%`) and free of `Cc` control characters other than `\t`; trimmed of leading/trailing spaces and tabs when stored as `label`.
- **Whitespace:** Space (`U+0020`) and tab (`U+0009`) only.
- **Single-line rule:** Line breaks are `\n`, `\r\n`, or lone `\r`. Every property opens and closes on a single line.

| Carrier               | Header Range                       | Content Range                                  | Trailer Range         |
| :-------------------- | :--------------------------------- | :--------------------------------------------- | :-------------------- |
| **single** (`.`, `!`) | `%%` + sigil + classifier + `::`   | after `::`, up to closing `%%`                 | closing `%%`          |
| **pair** (`~`)        | entire `%%~classifier::%%` comment | text between header comment and closer comment | entire closer comment |
| **bare**              | classifier + `::`                  | after `::` to end of line                      | empty                 |

## 3. The Unified Scanner

Before property recognition, a single stateful left-to-right pass over the full note (UTF-16 code unit offsets) marks **excluded ranges** and pairs **inline comments**. Whatever opens first wins.

| Scanner State    | Recognizes                                                                    | Terminates At                                     |
| :--------------- | :---------------------------------------------------------------------------- | :------------------------------------------------ |
| **Normal**       | Frontmatter (line 1 only), FencedCode, IndentedCode, InlineCode, `%%` openers | n/a                                               |
| **Frontmatter**  | closing `---` or `...` line                                                   | end of closing line (§3.5)                        |
| **FencedCode**   | matching closing backtick/tilde fence line                                    | end of closing line (§3.5)                        |
| **IndentedCode** | non-indented non-blank line                                                   | start of first non-indented non-blank line (§3.5) |
| **BlockComment** | next textual `%%` (or blank-line bound for Container blocks)                  | after closing `%%` or bound (§3.4)                |

### 3.1 Percent Escapes (Normal State Only)

In `Normal` state, a `%` directly preceded by an odd number of backslashes (`\%`, `\\\%`) is escaped as plain text; scanning resumes at the very next character. Thus `\%%.k:: v%%` is plain text, `\\%%.k:: v%%` is `\` followed by a property, and in `\%%%.k:: v%%` the second and third `%` open a property. Backslashes have **no** escaping effect on closers inside a comment, inside code, or inside frontmatter.

### 3.2 Comment Openers and Textual Closers

- An unescaped `%%` in `Normal` state opens a comment candidate.
- Its closer is the **first two `%` characters** of the next `%%` run after the opener, found purely textually—neither backslashes (`\%%`), inline backticks, nor code fences protect a closer once a comment has opened.
  - Because `50%%%` closes on the first two `%` leaving a stray visible `%`, percent-ending values are written with a trailing space (`%%.progress:: 50% %%`, which trims to `"50%"`).
- **Inline comment:** Closer is on the same line. Scanning resumes in `Normal` state immediately after the two-character closer.
- **Block comment:** No closer on the same line, and the opener **begins its line** (§3.3).
- **Stray:** No closer on the same line, and the opener does **not** begin its line. Left as plain text; scanning continues right after `%%`.

### 3.3 Prefix Definitions (Kept Distinct)

| Prefix Kind                  | Where Used                              | Exact Pattern Before Token                                                                                                                                                            |
| :--------------------------- | :-------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Fence prefix**             | Opening/closing fenced code (§3.5)      | Zero or more spaces (`0..3` at root), tabs, `>`, and ordered (`1.`, `1)`) or unordered (`-`, `*`, `+`) list markers followed by space/tab.                                            |
| **Plain comment prefix**     | Unbounded block comment (§3.4)          | Nothing, or `1` to `3` spaces (`U+0020` only; no tabs, no markers).                                                                                                                   |
| **Container comment prefix** | Blank-line-bounded block comment (§3.4) | Spaces/tabs combined with **at least one** `>` character or list marker (`-`, `*`, `+`, `1.`, `1)` followed by space/tab, optionally followed by a task box `[x]`/`[ ]` + space/tab). |
| **Bare-line prefix**         | Bare inline properties (§6)             | Zero or more spaces, tabs, and `>` characters, then **exactly one** unordered marker (`-`, `*`, or `+`) followed by one space or tab, **not** followed by a task box (`[?] `).        |

Four or more leading spaces (or a leading `\t`) with no `>` or list marker, `#` heading markers, or prior prose text on the line do **not** begin a comment line.

### 3.4 Block Comments

- Runs from the line-starting `%%` to the next textual `%%` on a later line, or EOF (ignoring fences, backticks, callouts, lists, and tables).
- **Plain** block comments cross blank lines up to `%%` or EOF.
- **Container** block comments end at the next `%%` **or** immediately before the first blank line (empty or spaces/tabs only), whichever comes first.
- Forms an **excluded range**. If closed by `%%` mid-line, `Normal` scanning resumes immediately after that `%%` on the same line.

### 3.5 Other Excluded Ranges

1. **Frontmatter:** Closed `---` ... `---`/`...` block starting on line 1 (optional trailing spaces/tabs).
2. **Fenced code:** `>= 3` backticks (with no backtick in info string) or `>= 3` tildes after a Fence prefix, running to a closing fence of at least equal length or EOF.
3. **Indented code:** Outside list/blockquote continuations, a line indented by `>= 4` columns (`4` spaces or `\t`) following a blank line (or start of body after frontmatter), running through subsequent `>= 4`-column indented or blank lines. Because Obsidian renders `%%` literally inside indented code in Reading mode, excluding it preserves the §3.7 hiding guarantee.
4. **Inline code:** In `Normal` state, a run of `N` backticks closed by the next run of `N` backticks on the same line (unclosed backticks are plain text).

An opener inside an excluded range is never tried, and a bare attempt whose classifier starts inside an excluded range is never made.

### 3.6 Scanner Observations

The scanner records positions and metadata for: (a) **Block comments** (range, plain vs. container, terminator kind, line count), (b) **Strays** (unpaired mid-line `%%`), and (c) **Percent runs** (`>= 3` consecutive `%`).

### 3.7 Conformance Invariant

Every recognized `.` or `!` property, every header and closer comment of a recognized `~` property, and every recognized PositionMarker is hidden by Obsidian 1.14 in Reading mode and PDF export.

## 4. Choosing Properties and PositionMarkers on a Line

On each line outside full-line excluded ranges:

1. Try **bare** (§6) at the start of the line. If valid, it consumes through EOL and nothing else on the line is tried (any comments inside bare content are inert).
2. Otherwise iterate the scanner's **inline comments** on that line left-to-right:
   - **PositionMarker check (leading `◊`):** Inspect the comment payload after an optional leading `.` or `!` sigil and optional spaces/tabs (`U+0020` / `U+0009`). When that slice begins with `◊` (`U+25CA`):
     - If un-sigiled and `◊` is followed directly by whitespace or closing `%%` (e.g., `%% ◊ section divider %%`), consume the comment whole as a plain decorative comment with zero diagnostics.
     - Otherwise, if `◊` is immediately followed by `prepend` or `append` and then either closing `%%` (after optional spaces/tabs) or at least one space/tab plus `explanation` text (§2, containing no `Cc` control characters other than `\t`):
       - When the line slice before this `InlineComment` (`[lineStart, comment.from)`) consists solely of `0..3` spaces (`U+0020` only, matching §3.3 `Plain comment prefix` so preserved marker lines can never become CommonMark `IndentedCode` after edits) and the slice after it (`[comment.to, lineEnd)`) consists solely of spaces/tabs (`[ \t]*`), emit a **PositionMarker** (`kind: 'prepend' | 'append'`, `sigil: null | '.' | '!'`, `label: explanation.trim()`, spanning `[comment.from, comment.to)`) with zero property index entries and zero diagnostics.
       - Otherwise (indented by `>= 4` columns / `\t` in a list continuation, or sharing the line with any other text or comment), consume only this comment as plain text and report `mid-line-position-marker` (§9).
     - Otherwise (e.g., `%% ◊preprend %%` or `%%! ◊apend — tasks %%`), consume only this comment as plain text and report `invalid-position-marker` (§9) without attempting §5.2 `single`.
   - Comments not starting with `.`, `!`, or `~` are plain non-property comments (consumed whole; e.g., `%% user note %%` or `%% note mentioning ◊append %%`).
   - Comments starting with `.` or `!` attempt **single** (§5.2) (so `%%.doc:: Uses ◊append%%` parses as property `doc`). On failure, only that comment is consumed as plain text.
   - Comments starting with `~` attempt **pair** (§5.3). On success, both header comment and closer comment (and the content between them) form one property; on failure, only the header comment is consumed, leaving the candidate closer comment free to be evaluated on its own.
3. Properties and PositionMarkers never nest.

## 5. Delimited Properties

### 5.1 Shared Header Scan

Scanning left-to-right from the start of the header slice with a carrier-selected parser (`classify` for `pair`; `splitLinearContextPath` for `single` and `bare`):

1. Backslash escape unit (`\` + next char, unless next char is `Cc`): advance 2 chars.
2. Unescaped `::`: marks the assignment; pass preceding slice to the carrier's header parser (`classify` on `pair`, `splitLinearContextPath` on `single` and `bare`). If that parser fails, fail with `invalid-classifier`.
3. Any `Cc` control character: fail with `control-character`.
4. End of slice before `::`: fail with `no-assignment` (recording whether an unescaped single `:` was seen).

### 5.2 Single (`.` and `!`)

Payload after `.` or `!` is scanned via §5.1 using `splitLinearContextPath` (`>` linear context separator only, keeping `(`, `)`, and `|` literal without escaping); everything after `::` up to the closing `%%` is the content.

### 5.3 Pair (`~`)

1. **Header comment:** Payload after `~` is scanned via §5.1 using full `classify` (`()`, adjacency concatenation, `>`, `|` / `\|`, 32-outcome cap). Any character (including whitespace) between `::` and the header's closing `%%` fails with `text-after-header`.
2. **Closer comment:** The next `%%` found by the scanner after the header comment must form an **inline comment** on the same line (otherwise fail with `no-closer`). Its payload must be either `""` (`%%%%`) **or** start with `~` while **not** itself forming a valid `~` header `%%~...::%%` (otherwise fail with `bad-closer`, preventing a forgotten closer from swallowing a subsequent `~` property on the same line).
3. **Content:** The slice between the header comment and closer comment (may contain inline code with `%%`, escaped `\%`, formatting, links, and tags; cannot contain an unescaped inline comment).

## 6. Bare Properties

- Must begin with a **Bare-line prefix** (§3.3)—excluding ordered lists (`1.`) and task items (`- [ ] `, `- [x] `, etc.).
- Header is scanned via §5.1 using `splitLinearContextPath` (`>` linear context separator only) from right after the list marker's space/tab.
- Fails silently (falling back to step 2 of §4 with zero diagnostics) if:
  1. Header start lies inside an excluded range (e.g., `- ` followed immediately by `` `k:: v` ``),
  2. Header contains an unescaped `%%` comment opener,
  3. Header contains an unescaped `[` (preventing list items with trailing legacy Dataview fields like `- Call Ada [due:: Friday]` from matching as bare properties),
  4. **Unclosed-`(` `bare-guard`:** Unescaped `(` and `)` in the header slice preceding `::` do not balance (paren depth drops below `0` or ends `> 0`), returning `bare-guard` so legacy Dataview wrapped fields like `- (status:: active)` fall through cleanly to §7's `(key:: value)` fallback while balanced parenthetical keys like `- Cost (USD):: 50` and `- Cost (USD) > Q1:: 50` parse as `bare` properties, or
  5. §5.1 fails (`no-assignment`, `control-character`, `invalid-classifier`).
- Content runs from `::` to EOL. Escaping one colon (`- a\:: b`) forces plain list text.

## 7. Content, Parser Value, and Legacy Dataview Fallback

- **Parser value:** `content` trimmed of leading/trailing spaces (`U+0020`) and tabs (`U+0009`). If empty or case-sensitively equal to `null`, `Null`, or `NULL`, the value is `null`; otherwise the trimmed string (`~`, `~10, 20~`, `[1, 2]`, `nil`, `nuLL`, and `""` remain strings at the scanner/parser layer).
- **Scanner/uncertain boundary isolation:** `scanUnifiedMarkdown`, `parseInlineDocument`, and `scanNoteBody` (`src/core/scanner/`) **never** import or enter `@core/uncertain`; `InlineCode` (`§3.5`) protects inline `` `◊ ~...~` `` spans from comment/property scanning, and `~...~` uncertain assessment and `[...]` inline array assessment occur strictly in §8 index normalization.
- **Legacy Dataview fallback:** On any text segment remaining after step 2 of §4 (outside excluded ranges and outside all comments), Rhizome scans non-nesting `[key:: value]` (excluding `[[WikiLink::Title]]`) and `(key:: value)` spans, emitting single entries with `contexts: []` and `source: 'dataview'`.

## 8. Tag Attribution, Index Value, and Normalized Schema

The parser stays tag-agnostic; the indexer joins parsed property content ranges with `CachedMetadata.tags` (UTF-16 offsets):

1. **Containment attribution:** Any Obsidian-recognized tag whose `[start, end)` offset range lies completely inside a property's content range (across `single`, `pair`, `bare`, and `dataview` forms) is attributed to that property (`tags: readonly string[]`).
2. **Index value derivation:** 3. Excise each attributed tag together with any immediately preceding run of spaces/tabs from `content`. 4. Unescape odd-backslash `\#` sequences (`\#` -> `#`, `\\\#` -> `\#`), matching Obsidian's tag-escape display. 5. Trim leading and trailing spaces/tabs. 6. Apply §7's exact null rule (`""`, `null`, `Null`, `NULL` -> `null`), then run inline `[...]` array assessment and Rhizome's three-rung property-type assessment and coercion:
   - **Flat scalar `ArrayLiteral` `[...]` assessment (Rhizome inline carriers):** On non-legacy Rhizome inline occurrences (`single`, `pair`, and `bare`; legacy `dataview` `[k:: v]` stays scalar), if the tag-excised trimmed string begins with `[` at offset `0` and ends with the matching `]` at `trimmed.length - 1` outside inline code (`lineInlineCodes`), attempt to parse it as a flat comma-separated Rhizome scalar `ArrayLiteral`:
     - Permitted element literals: quoted strings (`"..."` or `'...'`, including `"[[WikiLink]]"`), finite JSON numbers (`STRICT_NUMBER_RE`), case-insensitive `true` / `false`, `null` / `Null` / `NULL`, day-precision ISO `date` / `datetime` (and static `..` scalar ranges), and static single-tilde `~...~` `UncertainSpec`s (`allowRelative: false`, once Stage `5.5a` lands). Empty `[]` parses as `[]`.
     - Nested `[...]` and `{...}` are out of scope and rejected. Any non-matching bracketed text—including `` `[1, 2]` `` inside inline code, standalone `[[WikiLink]]`, Markdown `[label](url)` links, `[a] and [b]`, and unquoted prose citations like `[Smith 2024]`—falls back cleanly to scalar `'text'` assessment without data loss.
     - Parsed array elements are assessed individually per element (allowing heterogeneous scalar arrays such as `[42, "notes", 2026-03-01]` unless Rung 1 `.obsidian/types.json` explicitly constrains the property key).
   - **Static single-tilde `~...~` assessment across all Rhizome carriers (`allowRelative: false`):** Outer-fenced single-tilde `~...~` uncertain strings (`length >= 4`, single line, never opening or closing with `~~`, zero inner `~`, static finite number / `%` / duration / ISO `date` / `datetime` endpoints only so `NormalizedDocumentCache` stays clock-independent; see [`Uncertainty.md`](./Uncertainty.md) §2.1, §2.3–§2.4) assess identically into compact `48`-byte `UncertainSpec`s across YAML frontmatter scalars and array elements, `single` (`.` / `!`), `pair` (`~`), `bare` (`- k:: v`), and parsed inline `[...]` scalar array elements. Legacy `dataview` (`[k:: v]`, `(k:: v)`) keeps `~...~` strings as plain text, and strict single-tilde outer framing keeps GFM `~~strikethrough~~` and open `~approx` prose untouched.
   - **Rung 1 (`.obsidian/types.json`):** Explicit vault property types coerce strictly (`STRICT_NUMBER_RE`, `true`/`false`, ISO temporal, plus domain-matching static `~...~` `UncertainSpec`s on `number`, `checkbox`, `date`, and `datetime`, and on-demand target coercion on `text`).
   - **Rung 2 (Frontmatter $\to$ Inline propagation):** For unassigned keys, non-vacuous YAML frontmatter occurrences across the vault join via a commutative widening semilattice (`T ⊔ T = T`, `date ⊔ datetime = datetime`, incompatible concrete scalars $\to$ `text`, `multitext` top)—with static `~...~` frontmatter occurrences contributing their underlying scalar family (`number`, `checkbox` for `~p%~`, `date`, `datetime`; duration strings remain `text`) so mixing crisp `estimate: 10` and `estimate: ~8, 12, 20~` preserves `'number'`—and constrain inline occurrences one-way without inline values ever overriding frontmatter YAML types. When frontmatter widens a list or heterogeneous YAML array to `'multitext'` (and Rung 1 `.obsidian/types.json` does not explicitly constrain the key), inline scalar occurrences and inline `[...]` arrays of that key retain per-element scalar type assessment (`number`, `boolean`, `date`/`datetime`, `UncertainSpec`, `string`).
   - **Rung 3 (Standalone inline assessment):** Unconstrained inline strings (and unconstrained inline `[...]` elements) assess finite JSON numbers without multi-digit leading zeros (`^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$`, keeping `"007"` as `text`), case-insensitive `true`/`false`, day-precision ISO `date`/`datetime` (`^\d{4}-\d{2}-\d{2}`, keeping `"4000-12"` as `text`), and—across `single` (`.` / `!`), `pair` (`~`), and `bare` (`- k:: v`)—static `48`-byte `UncertainSpec`s (`allowRelative: false`).
3. **Symmetric projection, case-insensitive folding, & ordered multi-occurrence concatenation:** Coerced `TypedPropertyValue` entries project back onto `PropertyOccurrence.rawValue` as native JS scalars, assessed arrays, or compact `48`-byte `UncertainSpec`s (`number` $\to$ `number`, `checkbox` $\to$ `boolean`, `date`/`datetime` $\to$ trimmed ISO `string`, `uncertain` $\to$ `UncertainSpec` seeded per occurrence from `(docPath, lowerPropertyKey, occurrenceIndex)` and inflated into Uncertain Drops on template property reads, `null` $\to$ `null` while preserving `""` inside array elements, `invalid` $\to$ raw fallback scalar so user data is never dropped). Each entry emits a Stage-0 `PropertyOccurrence` (with canonical `origin` target string, `contexts`, and `tags`), inflates lazily on Stage 2 (`note.locations.properties`, or `notes | map: locations.properties | flatten` across note arrays) into a `NormalizedPropertyLocation` carrying `{ property, contexts, tags, value, source: 'frontmatter' | 'rhizome' | 'dataview', origin }`, and merges into Stage 1 `match.properties` via `buildPropertiesViews`:
   - **Case-insensitive key folding:** Occurrences matching on `property.toLowerCase()` fold onto a single entry in `match.properties` keyed by **first-seen casing** (YAML frontmatter key casing first when present on the note, otherwise the first inline occurrence's key casing in document order).
   - **Ordered multi-occurrence concatenation:** Frontmatter and inline occurrences of the same folded key concatenate **in order of appearance** (frontmatter occurrence first, followed by inline occurrences top-to-bottom; array occurrences contribute their elements in order; a single non-array occurrence remains a scalar, while multiple non-vacuous occurrences or an explicit `[...]` array form an ordered array). Vacuous occurrences (`null`, `""`, `[]`) are skipped whenever at least one non-vacuous occurrence exists for that key.

## 9. Parser Failure Reports

Failed sigiled property attempts (`%%.`, `%%!`, `%%~` outside excluded ranges) and failed PositionMarker attempts (§4) report their opening `%%` offset and reason: `unclosed`, `no-assignment` (with `hasSingleColon` flag), `control-character`, `invalid-classifier`, `text-after-header`, `no-closer`, `bad-closer`, `invalid-position-marker`, or `mid-line-position-marker`, alongside §3.6 scanner observations. Valid PositionMarkers, bare property attempts, and ordinary un-sigiled comments (including `%% ◊ ... %%` with whitespace right after `◊`) are never reported.
