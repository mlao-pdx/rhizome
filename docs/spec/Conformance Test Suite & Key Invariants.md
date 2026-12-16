# Inline Property Conformance Tests & Invariants

## Key Invariants (Summary)

- **P1 (Lossless segmentation):** Concatenating `raw(seg)` across all returned segments reproduces the input UTF-16 string exactly with no empty or adjacent text segments.
- **P2 (Reading-mode leak zero):** Every recognized `.` or `!` property, every header/closer of a `~` property, and every recognized PositionMarker lies strictly inside comment ranges hidden by Obsidian 1.14 Reading mode (verified both statically against scanner rules in Vitest and end-to-end against live Obsidian 1.14 Reading mode via the BDD and soak suites in `docs/spec/Live Obsidian Testing and Soak Specification.md`).
- **P3 (Leftmost non-nesting):** Bare attempt runs first on eligible non-task unordered list lines; otherwise inline comments scan left-to-right; recognized properties never nest.
- **P4 (Classifier laws — `pair` `~` writes & `.(...)` read selectors):** On `pair` (`~`) headers and read `.(...)` selectors, associativity of `|`, `>`, and concatenation; idempotence `E(A|A) ≡ E(A)`; identity of empty operands `E(A|) ≡ E(A>) ≡ E(A()) ≡ E(A)`; right-distributivity `E((B|C)>A) ≡ E((B>A)|(C>A))`; `E(A\|B) ≡ E(A|B)`; max 32 raw outcomes. On YAML frontmatter, `single` (`.` / `!`), and `bare` (`- k:: v`), `splitLinearContextPath` splits strictly on unescaped `>` (`(`, `)`, and `|` stay literal).
- **P5 (Tag excision & `\#` unescape):** Index value equals `content` with contained `MetadataCache` tags (and preceding whitespace) excised, odd-backslash `\#` unescaped to `#`, trimmed, and null-normalized (`""`, `null`, `Null`, `NULL` -> `null`).
- **P6 (Stage `5.5a` Scanner vs. `@core/uncertain` boundary & `◊` tilde error spans):**
  1. **Call-graph isolation:** `scanUnifiedMarkdown`, `parseInlineDocument`, and `scanNoteBody` (`src/core/scanner/body-scanner.ts`) never import or invoke `@core/uncertain`—verified by static module-dependency / spy assertions in Vitest.
  2. **Coexistence of `pair` `~` carriers and inline `` `◊ ~...~` `` spans (`P1` & `P3`):** Adjacent `%%~k::%%~10,20,30~%%%%` and `` `◊ ~10,20,30~` `` on the same line preserve lossless segmentation (`P1`) and leftmost non-nesting (`P3`), keeping `pair` `~`'s parser-level string as `'~10,20,30~'` while `InlineCode` isolates `` `◊ ~10,20,30~` `` for expression evaluation; downstream in §8 index normalization, static single-tilde `~...~` (`never` opening or closing with `~~`, zero inner `~`) normalizes identically to `48`-byte `UncertainSpec` across `frontmatter`, `single` (`.` / `!`), `pair` (`~`), `bare` (`- k:: v`), and `[...]` scalar array elements (leaving legacy `dataview` `[k:: v]` as plain text).
  3. **Exact Pass-1 tilde error spans:** Malformed `` `◊ ~~10,20~` `` fails Pass 1 anchored at the opening consecutive `~~` (`[tildeOffset, tildeOffset + 2)`), and unclosed `` `◊ ~10,20` `` fails Pass 1 anchored at the opening `~` (`[tildeOffset, exprEnd)`).

## Representative YAML Test Cases

```yaml
# ---------- A. Sigils and comment carriers ----------
- {id: A01, input: '%%.k:: v%%', expect: [{prop: [['k', [], 'v']], sigil: '.'}]}
- {id: A02, input: '%%!k:: v%%', expect: [{prop: [['k', [], 'v']], sigil: '!'}]}
- {id: A03, input: '%%~k::%%v%%%%', expect: [{prop: [['k', [], 'v']], sigil: '~', content: 'v'}]}
- {id: A04, input: '%%~k::%%v%%~ closer note%%', expect: [{prop: [['k', [], 'v']], sigil: '~', content: 'v'}]}
- {id: A05, input: '%% .k:: v%%', expect: TEXT}          # leading space -> plain comment
- {id: A06, input: '%%.k: v%%', expect: TEXT}            # single colon -> fails (lints "no :: found")
- {id: A07, input: '%%~k:: stray%%v%%%%', expect: TEXT}  # text-after-header fails
# Forgotten ~ closer does NOT swallow a following ~ property header as its closer:
- {id: A08, input: '%%~a::%%foo %%~b::%%bar%%%%', expect: [{text: '%%~a::%%foo '}, {prop: [['b', [], 'bar']], sigil: '~'}]}
# Plain comment before property pairs first:
- {id: A09, input: '%% note %%.k:: v%%', expect: TEXT}
# PositionMarkers (plain, '.', and '!', with optional trailing explanation):
- {id: A10, input: '%% ◊prepend %%', expect: [{marker: 'prepend', sigil: null, label: ''}]}
- {id: A11, input: '%%. ◊prepend — newest entries first %%', expect: [{marker: 'prepend', sigil: '.', label: '— newest entries first'}]}
- {id: A12, input: '%%!◊append Keep at bottom%%', expect: [{marker: 'append', sigil: '!', label: 'Keep at bottom'}]}
- {id: A13, input: '%% Note: uses ◊append %%', expect: TEXT}                 # non-leading ◊append -> plain comment, zero lint
- {id: A14, input: '%%.doc:: Uses ◊append%%', expect: [{prop: [['doc', [], 'Uses ◊append']], sigil: '.'}]}
- {id: A15, input: '%% ◊ decorative divider %%', expect: TEXT}               # un-sigiled '◊ ' -> plain comment, zero lint
- {id: A16, input: '%%! ◊apend %%', expect: TEXT, lint: 'invalid-position-marker'}
- {id: A17, input: '## Log %% ◊append %%', expect: TEXT, lint: 'mid-line-position-marker'}
- {id: A18, input: '%% ◊prepend %% %% note %%', expect: TEXT, lint: 'mid-line-position-marker'}
- {id: A19, input: "- item\n\t%% ◊append %%", expect: TEXT, lint: 'mid-line-position-marker'}

# ---------- B. Percent runs, colons, and null values ----------
- {id: B01, input: '%%.progress:: 50% %%', expect: [{prop: [['progress', [], '50%']], content: ' 50% '}]}
- {id: B02, input: '%%.progress:: 50%%%', expect: [{prop: [['progress', [], '50']]}, {text: '%'}]}
- {id: B03, input: '%%.time:: 10:30%%', expect: [{prop: [['time', [], '10:30']]}]}
- {id: B04, input: '%%.k:::: v%%', expect: [{prop: [['k', [], ':: v']], content: ':: v'}]}
- {id: B05, input: '%%.ns:key:: v%%', expect: [{prop: [['ns:key', [], 'v']]}]}
- {id: B06, input: '%%.Re\::: v%%', expect: [{prop: [['Re:', [], 'v']]}]}
- {id: B07, input: '%%.k::%%', expect: [{prop: [['k', [], null]], content: ''}]}
- {id: B08, input: '%%.k:: NULL%%', expect: [{prop: [['k', [], null]]}]}
- {id: B09, input: '%%.k:: ~%%', expect: [{prop: [['k', [], '~']]}]}

# ---------- C. Classifier algebra (pair '~' full algebra vs. single '.'/'!' linear '>') ----------
- {id: C01, input: '%%~rating>(book|author)::%%4.5%%%%', expect: [{prop: [['rating', ['book'], '4.5'], ['rating', ['author'], '4.5']], sigil: '~', content: '4.5'}]}
- {id: C02, input: '%%~due\ (date\|time)::%%2026-03-01%%%%', expect: [{prop: [['due date', [], '2026-03-01'], ['due time', [], '2026-03-01']], sigil: '~', content: '2026-03-01'}]}
- {id: C03, input: '%%~(a|a)(a|a)(a|a)(a|a)(a|a)|a::%%v%%%%', expect: TEXT, lint: 'invalid-classifier'} # 33 raw outcomes > 32
- {id: C04, input: '%%.Cost (USD):: 50%%', expect: [{prop: [['Cost (USD)', [], '50']], sigil: '.'}]}
- {id: C05, input: '%%.rating > book:: 4.5%%', expect: [{prop: [['rating', ['book'], '4.5']], sigil: '.'}]}

# ---------- O. Percent escapes ----------
- {id: O01, input: '\%%.k:: v%%', expect: TEXT}
- {id: O02, input: '\\%%.k:: v%%', expect: [{text: '\\'}, {prop: [['k', [], 'v']]}]}
- {id: O03, input: '\%%%.k:: v%%', expect: [{text: '\%'}, {prop: [['k', [], 'v']]}]}
- {id: O04, input: '%%%.k:: v%%', expect: TEXT}          # payload starts with %, no sigil

# ---------- R. Bare properties & Task / Dataview coexistence ----------
- {id: R01, input: '- age>ch3:: 34 #character', expect: [{text: '- '}, {prop: [['age', ['ch3'], '34 #character']], bare: true}]}
- {id: R02, input: "-\tk:: v", expect: [{text: "-\t"}, {prop: [['k', [], 'v']], bare: true}]}
- {id: R03, input: '1. k:: v', expect: TEXT}             # ordered list never starts bare
- {id: R04, input: '- a\:: b', expect: TEXT}             # escaped colon forces plain list text
# Task lines are excluded from bare properties so task & Dataview scanners own them:
- {id: R05, input: '- [ ] Call Ada [due:: 2026-11-30]', expect: TEXT}
# Unescaped '[' in bare classifier fails bare attempt, falling through to legacy Dataview reader:
- {id: R06, input: '- Buy milk [shop:: groceries]', expect: TEXT}
# Balanced parenthetical key + linear '>' context works on bare lines (distinct from Dataview '(k:: v)'):
- {id: R07, input: '- Cost (USD) > Q1:: 50', expect: [{text: '- '}, {prop: [['Cost (USD)', ['Q1'], '50']], bare: true}]}
- {id: R08, input: '- (status:: active)', expect: TEXT}  # unclosed '(' before '::' (bare-guard) -> falls through to Dataview

# ---------- S. Unified scanner (fences, indented code, block comments) ----------
- {id: S01, input: "---\nk: '%%.a:: b%%'\n---\n%%.j:: w%%", expect: [{text: "---\nk: '%%.a:: b%%'\n---\n"}, {prop: [['j', [], 'w']]}]}
- {id: S02, input: "~~~\n%%.k:: v%%\n~~~\n%%.j:: w%%", expect: [{text: "~~~\n%%.k:: v%%\n~~~\n"}, {prop: [['j', [], 'w']]}]}
# Indented code (4 spaces or leading tab after blank line) excludes %% just like Reading mode:
- {id: S03, input: "\t%%\nx", expect: TEXT}
- {id: S04, input: "\n\t%%.k:: v%%", expect: TEXT}
# Plain block comment (0..3 spaces) crosses blank lines to next textual %%:
- {id: S05, input: "   %%.k:: v\n\n%%.j:: w%%", expect: TEXT}
# Container block comment requires >=1 '>' or list marker, and stops before blank line:
- {id: S06, input: "- %%.k:: v\n\ntext\n%%.j:: w%%", expect: [{text: "- %%.k:: v\n\ntext\n"}, {prop: [['j', [], 'w']]}]}
# Textual closer inside backticks closes an open comment:
- {id: S07, input: '%%.k:: a `b%%` c', expect: [{prop: [['k', [], 'a `b']]}, {text: '` c'}]}

# ---------- T. Index tag attribution, \# unescaping, inline [...] arrays, & concatenation (§8) ----------
- {id: T01, input: '- age>ch3:: 34 #character', cache_tags: ['#character'], expect: [{text: '- '}, {prop: [['age', ['ch3'], '34']], tags: ['#character']}]}
- {id: T02, input: '%%.k:: #onlytag%%', cache_tags: ['#onlytag'], expect: [{prop: [['k', [], null]], tags: ['#onlytag']}]}
- {id: T03, input: '%%.color:: #ff0000%%', cache_tags: ['#ff0000'], expect: [{prop: [['color', [], null]], tags: ['#ff0000']}]}
- {id: T04, input: '%%.color:: \#ff0000%%', cache_tags: [], expect: [{prop: [['color', [], '#ff0000']], tags: []}]}
- {id: T05, input: '- color:: \#ff0000', cache_tags: [], expect: [{text: '- '}, {prop: [['color', [], '#ff0000']], tags: []}]}
- {id: T06, input: '%%.items:: [42, "notes", 2026-03-01]%%', expect_index: {items: [42, 'notes', '2026-03-01']}}
- {id: T07, input: '%%.ref:: [[Ada Lovelace]]%%', expect_index: {ref: '[[Ada Lovelace]]'}}
- {id: T08, input: '%%.code:: `[1, 2]`%%', expect_index: {code: '`[1, 2]`'}}
- {id: T09, input: "%%.Cite:: [Smith 2024]%%\n%%.cite:: [Beppie 2026]%%", expect_index: {Cite: ['[Smith 2024]', '[Beppie 2026]']}}

# ---------- U. Stage 5.5a uncertain literal & scanner boundary ----------
- {id: U01, input: '%%~k::%%~10,20,30~%%%% `◊ ~10,20,30~`', expect: [{prop: [['k', [], '~10,20,30~']], sigil: '~', content: '~10,20,30~'}, {text: ' `◊ ~10,20,30~`'}]} # parser keeps string; §8 normalizes '~' to 48-byte UncertainSpec
- {id: U02, input: '%%.k:: ~10,20,30~%%', expect: [{prop: [['k', [], '~10,20,30~']], sigil: '.'}]}   # parser keeps string; §8 normalizes '.', '!', '~', and bare to 48-byte UncertainSpec
- {id: U03, inline_expr: '◊ ~~10,20~', expect_pass1_error_span: [2, 4]}                              # anchored at opening '~~'
- {id: U04, inline_expr: '◊ ~10,20', expect_pass1_error_span: [2, 8]}                                # anchored at unclosed opening '~'
```
