# Rhizome Formatting, Banner, & CMoS Manuscript Typography: Specification

## Terminology

Obsidian terms such as note, frontmatter, callout, heading, table, and vault are assumed to be understood. Syntax elements used in Rhizome are written as `inline code`. Defined domain terms are written in plain text using CamelCase.

- **HighlightColorToken** is one of the `6` closed Obsidian emoji-prefixed highlight color names accepted by `| highlight: color: ...`: `red` (`🔴`), `orange` (`🟠`), `yellow` (`🟡`), `green` (`🟢`), `blue` (`🔵`), or `purple` (`🟣`).
- **TypographyConfig** is the resolved per-vault Chicago Manual of Style (CMoS) and worldbuilding typography configuration hydrated on demand from reserved `rhizome.typography.*` system exports (`B.2`) via `ExportGraph` and `ExportValueCache`, falling back per key to hardcoded CMoS `B.1` defaults (`quotes`, `ellipsis`, `dashes`, `nbsp`, `hairspace`, `markdown`) and optionally overridden per call via `| typography: ...` named arguments.
- **ProseMaskSpan** is a plain-prose UTF-16 slice inside a Markdown document strictly outside Unified Scanner (`src/core/scanner/`) excluded regions—YAML frontmatter, fenced code blocks (` ``` ` / `~~~`), indented code blocks, inline code spans (`` `...` ``, including `` `◊ ...` ``), LaTeX math (`$...$` / `$$...$$`), Obsidian `%%...%%` and HTML `<!--...-->` comments, `<svg>...</svg>` / `<script>...</script>` / `<style>...</style>` element subtrees (such as `.rhizome-icon > svg`), HTML opening/closing tags (`<tag ...>`, while keeping prose text inside inline wrappers like `<u>...</u>` and `<span class="rhizome-smallcaps">...</span>` as `ProseMaskSpan` slices), autolinks / bare URLs (`https://...`), `[label](destination)` link destinations (keeping `label` transformable), `[[target|alias]]` WikiLink target paths (keeping `alias` transformable; when `markdown !== false`, an unaliased `[[target]]` whose display text changes under inline typography expands to `[[target|polishedTarget]]` so vault link resolution never breaks), and `![[...]]` embeds.

---

## 1. Core Design Rules

1. **Filter-only orthogonality (`0` new tags, `0` settings toggles):** Inline text marks (`| highlight`, `| emphasis` / `| italic`, `| strong` / `| bold`, `| strike`, `| smallcaps`, `| nowrap`), centered hero headers (`| banner`), and manuscript polish (`| typography`) are synchronous Pass-2 Liquid filters sharing Rhizome's unified `<ArgList>` grammar (`| underline` is intentionally omitted so one-time templates never write raw `<u>` HTML tags to disk). All `9` inline/prose filters (`8` text-mark & non-breaking filters plus `| typography`) compose across `rhizome` / `rhizome-sample` codeblocks, collection projections (`| pick`, `| map`, `| table`, `| list`), and inline `` `◊ ...` `` expressions; block-level `| banner` runs in `template-outer` and `rhizome-script` (rejected in `inline-lozenge` and synchronous item closures). Vault-wide typography preferences live in `rhizome.typography.*` exports (`Principle #9: Language over configuration`), never in `RhizomeSettings`.
2. **Obsidian Markdown first; mode-aware `◊` emission where Markdown lacks a primitive (`| smallcaps`):**
   - Plain prose authors continue writing native `*emphasis*`, `**strong**`, `==highlight==`, and `~~strikethrough~~` directly in Markdown; the inline mark filters exist for **null-safe expression pipelines, `| pick` / `| table` column projections, `| choose:` branches, and vectorized `string[]` arrays** where static surrounding Markdown would leave stray `****` or `====` delimiters on missing values.
   - Because Markdown has no native small-caps delimiter (and Unicode phonetic `U+1D00..U+1D22` pseudo-small-caps corrupt screen readers, search, and fonts), `| smallcaps` follows `| icon`'s exact `isReactive` split (`docs/spec/Icon.md` §3): emitting single-line `<span class="rhizome-smallcaps">...</span>` (`font-size: 120%; font-variant-caps: all-small-caps;` in `styles.css`, matching Vellum's `24` / `20` half-pt `1.2x` optical scaling) when `isReactive === true` and minimal canonical `` `◊ "<text>" | smallcaps` `` code spans when `isReactive === false`—keeping vault notes clean in Source mode while mapping 1:1 to Word `.docx` `<w:smallCaps/>` / `Vellum Small Caps` ([`Docx Export.md`](./Docx%20Export.md) §3.3, §4.2) and EPUB exports.
3. **Word-count neutrality (`| words`, `prose.*`, & `mentions`):** Formatting wrappers never inflate or erase prose word counts:
   - Decorative icon/chart spans (`.rhizome-icon`, `.rhizome-dist`, `.rhizome-cmp`, `.rhizome-uncertain-inline`) continue stripping to `' '` (`0` words).
   - Text-carrying wrapper tags (`<span class="rhizome-smallcaps">...</span>`, raw HTML `<u>...</u>`, `<div class="rhizome-banner">...</div>`, `<center>...</center>`, `<br>`), `==🔴Important==`..`==🟣Idea==` 6-emoji highlights, and static literal `` `◊ "..." | smallcaps|highlight|...` `` inline expressions unwrap to their inner prose text (with `<br>` and block boundaries normalized to `' '` so adjacent words never fuse) in `src/core/templates/segmenter-filters.ts` and `src/core/scanner/prose-extractor.ts`, preserving exact word and sentence counts (`"Anno Domini" | smallcaps | words | size === 2`).
4. **Scanner-masked manuscript safety (`| typography`):** `| typography` never runs naive global regexes over raw Markdown. Every punctuation, quote, prime, dash, ellipsis, and `\u00A0` rule operates strictly inside `ProseMaskSpan` slices so code, math, HTML attributes (`<span class="rhizome-icon" style="...">`), URLs, and `[[WikiLink]]` target paths are never mutated, while thematic scene breaks standardize strictly on pure Markdown **`* * *`** for downstream manuscript & Vellum `.docx` ([`Docx Export.md`](./Docx%20Export.md) §4) and EPUB compatibility.

---

## 2. Inline Text-Mark & Non-Breaking Filters

All `8` inline text filters below (`highlight`, `emphasis`, `italic`, `strong`, `bold`, `strike`, `smallcaps`, `nowrap`) check `ctx.renderLimit` every `FILTER_LIMIT_CHECK_STRIDE` (`1,024`) elements via `mapScalarOrArray`, enforce `checkFilterOutputSize` against the active render budget, accept **zero** `asc`/`desc` direction modifiers and **zero** `as <TargetPath>` clauses on the filter itself (wrap in parentheses to alias a projected column, e.g. `(.status | highlight: color: "green") as Status`), coerce non-vacuous scalar `number` / `boolean` / `TemporalDrop` / `DurationDrop` values via `coerceTextString`, and return `""` silently with `0` diagnostics when input is `null`, `undefined`, `""`, or whitespace-only (`trimmed.length === 0`).

### 2.1 CommonMark Flanking Space Rule (`flankOutside`)

For delimiter-wrapped Markdown marks (`highlight`, `emphasis`, `strong`, `strike`), leading and trailing horizontal whitespace (`[ \t]+`) on a non-empty single-line/multi-line input is hoisted **outside** the opening and closing delimiters (`"  urgent  "` + `strong` $\to$ `"  **urgent**  "`) so CommonMark left/right-flanking delimiter rules always activate cleanly without emitting broken `* urgent *` syntax. Internal newlines inside `emphasis`, `strong`, `strike`, and `highlight` split and wrap each non-empty line independently so paragraph or `<br>` line breaks never break inline CommonMark parsing.

### 2.2 `| highlight [: color: <ColorExpr>]` — Closed 6-Color Emoji Convention

```liquid
{{ <TextExpr> | highlight [: color: <ColorExpr>] }}
```

1. **Why 6 emoji tokens (distinct from `| icon`'s 15 CSS-variable tokens):** Obsidian's native `==...==` highlight syntax has a single default highlight style; Obsidian themes and snippets (Minimal, Things, community highlight palettes) colorize `==...==` marks in pure Markdown via a leading colored circle emoji inside `==<emoji><text>==`. `| highlight` therefore uses its own closed `6`-color vocabulary and **never** accepts `| icon`'s `--text-*` tokens or `cyan`/`pink`:

   | Canonical `color:` Token    | Emoji Prefix | Emitted Markdown (`"Important"`) |
   | :-------------------------- | :----------: | :------------------------------- |
   | _(omitted / `null` / `""`)_ |   _(none)_   | `==Important==`                  |
   | `"red"`                     |     `🔴`     | `==🔴Important==`                |
   | `"orange"`                  |     `🟠`     | `==🟠Follow up==`                |
   | `"yellow"`                  |     `🟡`     | `==🟡Remember this==`            |
   | `"green"`                   |     `🟢`     | `==🟢Completed==`                |
   | `"blue"`                    |     `🔵`     | `==🔵Reference==`                |
   | `"purple"`                  |     `🟣`     | `==🟣Idea==`                     |

2. **Idempotence & re-coloring:**
   - Outer `==...==` wrappers on an already-highlighted string are unwrapped before applying `highlight`, and if `color:` is specified on text that already begins with one of `{🔴, 🟠, 🟡, 🟢, 🔵, 🟣}`, that leading circle emoji (plus at most one optional space if originally spaced) is replaced rather than doubled (`"==🔴Draft==" | highlight: color: "green"` $\to$ `"==🟢Draft=="`).
   - Inner `==` runs inside `<TextExpr>` are escaped as `\==` so inner equals signs never close the highlight prematurely.
   - Identical output in both reactive (`isReactive === true`) and one-time (`isReactive === false`) modes—100% pure Obsidian Markdown with zero `<mark>` or `<span>` HTML on disk. Clean submission manuscripts strip `==...==` and 6-emoji `==🔴...==`..`==🟣...==` marks via `| content: exclude: ["highlights"]`.
3. **Pass-1 vs. Pass-2 validation:**
   - **Pass 1 (`TEMPLATE_SYNTAX_ERROR`):** Rejects positional arguments, `asc`/`desc`, `as <TargetPath>`, unknown option keys outside `{'color'}`, and static `color:` literals outside `{"red", "orange", "yellow", "green", "blue", "purple"}` (case-insensitive, trimmed) with an explicit 6-color hint (noting that `--text-*` tokens belong on `| icon`).
   - **Pass 2 ("Judge, don't sentence"):** Dynamic `null` / `undefined` / `""` `color:` emits plain `==<text>==` silently; unrecognized non-empty dynamic `color:` logs once via `LoggerPort` (`source: 'template.typography'`), emits plain `==<text>==`, and records a non-blocking `HIGHLIGHT_COLOR_FALLBACK_WARNING` `TemplateDiagnostic` surfaced in `rhizome-sample` `Things to Check`.

### 2.3 `| emphasis` / `| italic`, `| strong` / `| bold`, & `| strike`

| Filter                | Signature             | Output (`isReactive` `true` & `false`) | Escaping & Edge-Case Rules                                                                                                                                                                                                         |
| :-------------------- | :-------------------- | :------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `emphasis` / `italic` | `emphasis` / `italic` | `*<text>*`                             | Zero arguments (`italic` is a first-class syntactic-sugar alias of `emphasis`). Hoists outer `[ \t]+` outside `*...*`; escapes unescaped inner `*` as `\*` so embedded asterisks never corrupt delimiter pairing.                  |
| `strong` / `bold`     | `strong` / `bold`     | `**<text>**`                           | Zero arguments (`bold` is a first-class syntactic-sugar alias of `strong`). Hoists outer `[ \t]+` outside `**...**`; preserves valid inner `*emphasis*` while escaping stray unmatched `**`.                                       |
| `strike`              | `strike`              | `~~<text>~~`                           | Zero arguments (`\| strikethrough` fails Pass 1 with `"Filter 'strikethrough' is not supported."` and hint `"Use '\| strike' instead"`). Hoists outer `[ \t]+` outside `~~...~~`; escapes inner `~` runs of length `>= 2` as `\~`. |

### 2.4 `| smallcaps` — Mode-Aware Small Caps (`120%` `all-small-caps` + `| lower` Composition)

```liquid
{{ <TextExpr> | smallcaps }}
```

1. **Zero arguments & `| lower` composition:**
   - `| smallcaps` takes **zero** positional or named arguments (`| underline` is intentionally unregistered so one-time templates never write raw `<u>` HTML tags to vault notes).
   - Composes cleanly with `| lower` (`{{ "BCE" | lower | smallcaps }}` or `{{ "3:00 AM" | lower | smallcaps }}`) so both Obsidian reactive rendering (`font-size: 120%; font-variant-caps: all-small-caps;`, matching Vellum's `24` / `20` half-pt `1.2x` optical scaling) and downstream Word `.docx` `<w:smallCaps/>` + `Vellum Small Caps` export ([`Docx Export.md`](./Docx%20Export.md) §3.3, §4.2) render uniform small capitals identically!
2. **Reactive mode (`TemplateTargetState.isReactive === true`):**
   - Hoists outer horizontal whitespace (`[ \t]+`) outside `<span>`, HTML-escapes `&`, `<`, `>`, and `"` on core text, normalizes `\r\n|\r|\n` onto a single line (`' '`), and emits:
     ```html
     <span class="rhizome-smallcaps"><escapedText></span>
     ```
   - Styled in `styles.css` via `.rhizome-smallcaps { font-size: 120%; font-variant-caps: all-small-caps; }` (inheriting `currentColor` and surrounding font family with zero hardcoded `#hex` or `rgb()` colors).
3. **One-time mode (`TemplateTargetState.isReactive === false`):**
   - Evaluates `<TextExpr>` at template run time and emits the minimal canonical `this`-free inline code span (hoisting outer `[ \t]+` spaces outside the backticks):
     `` `◊ "<serializedText>" | smallcaps` ``
     (using single-line string escaping for `\` and `"`, `N + 1` backtick outer fences when `<TextExpr>` contains backticks, and automatic `|` $\to$ `\|` escaping on GFM table rows via `docs/spec/Template Syntax.md` §3.3's scanner-backed output finalizer).
   - Under `| content` (`docs/spec/Icon.md` §3.3 parity): reactive `| content` evaluates `` `◊ "bce" | smallcaps` `` to `<span class="rhizome-smallcaps">bce</span>`, while one-time `| content` re-emits `` `◊ "bce" | smallcaps` `` cleanly with zero HTML span bloat on disk.

### 2.5 `| nowrap` — Dynamic Non-Breaking Phrase Filter

```liquid
{{ <TextExpr> | nowrap }}
```

- Zero arguments; vectorized over `string[]` via `mapScalarOrArray` (`null` / `""` / whitespace-only $\to$ `""`).
- Replaces every contiguous horizontal whitespace run (`[ \t]+`) **outside** HTML tags (`<...>`) with a single non-breaking space `\u00A0` (`U+00A0`), trimming leading/trailing spaces—so `"100 km/h" | nowrap` $\to$ `"100\u00A0km/h"` and `("star" | icon) | append: " Featured" | nowrap` keeps `<span class="rhizome-icon" aria-hidden="true">` tag attributes intact while binding the icon to `"Featured"` via `\u00A0`.

---

## 3. Centered Block Headers (`| banner`)

```liquid
{{ <LineOrArrayExpr> | banner }}
```

1. **Zero arguments & layout-reducer shape (`string | string[] -> string`):**
   - Pass 1 rejects all positional arguments, named options, `asc`/`desc` modifiers, and `as` clauses. Pass 1 also rejects `| banner` inside `inline-lozenge` (`` `◊ ...` ``) and synchronous collection-filter item closures (`where:`, `pick:`, `map:`, etc.), matching block-level `| plot`.
   - Unlike element-wise inline filters, `| banner` reduces an array into a **single centered header block**:
     - **Scalar input:** Trims outer blank lines; preserves explicit `<br>` / `<br/>` tags and converts `\r\n|\r|\n` newlines into `<br>` soft line breaks (`""` when vacuous).
     - **Array input (`unknown[]`):** Coerces each element via `coerceTextString`, **skips vacuous (`null`, `undefined`, `""`, whitespace-only) elements** so optional subtitles or taglines leave zero empty `<br><br>` gaps, converts inner newlines to `<br>`, and joins the remaining lines with `<br>`:
       ```liquid
       {{ [
            ("apple" | icon: size: 4, color: "muted"),
            "**Example Dashboard Title**",
            (.subtitle | emphasis)
          ] | banner }}
       ```
       Or inline with `<br>` on a scalar:
       ```liquid
       {{ ("apple" | icon: size: 4, color: "muted") | append: "<br>**Example Dashboard Title**" | banner }}
       ```
2. **Rendering & Markdown compatibility:**
   - **Reactive mode (`isReactive === true`):** Emits `\n\n<div class="rhizome-banner">\n\n<joinedLinesWithBr>\n\n</div>\n\n`. Separating `<div class="rhizome-banner">` and `</div>` from `<joinedLinesWithBr>` with blank lines closes CommonMark HTML Block Type 6 immediately after the opening tag so Obsidian's `MarkdownRenderer` parses inner `**Example Dashboard Title**`, `*emphasis*`, `[[WikiLinks]]`, and `<span class="rhizome-icon">` spans natively as a `<p>` child.
   - **`styles.css` geometry (`.rhizome-banner`):**
     ```css
     .rhizome-banner {
     	margin-block: 1.5em;
     	text-align: center;
     }
     .rhizome-banner > p {
     	line-height: 1.4;
     	margin-block: 0;
     }
     ```
     Paired with `.rhizome-icon`'s `vertical-align: calc(0.5cap - <HalfS>em)` (`docs/spec/Icon.md` §2.2), large `size: 4` stacked icons expand their line box cleanly without colliding with the bold title below `<br>` or wrapped prose beneath the banner.
   - **One-time mode (`isReactive === false`):** Emits `\n\n<center>\n\n<joinedLinesWithBr>\n\n</center>\n\n` so generated notes remain 100% self-contained in standard Obsidian without requiring `.rhizome-banner` plugin CSS if Rhizome is disabled (_Principle #3: Vault is truth_).

---

## 4. CMoS & Worldbuilding Manuscript Engine (`| typography` & `rhizome.typography.*`)

```liquid
{{ <ProseOrArrayExpr> | typography [: quotes: <Expr>, ellipsis: <Expr>, dashes: <Expr>, nbsp: <Expr>, hairspace: <BoolExpr>, markdown: <BoolExpr>] }}
```

`| typography` is a synchronous Pass-2 prose and Markdown normalizer (`string -> string`, vectorized over `string[]` via `mapScalarOrArray`) tailored to **The Chicago Manual of Style (CMoS 17th/18th ed.)** and fiction/worldbuilding manuscripts (including `{{ query.scenes | sort: file.nnOrder | content: exclude: ["title", "comments", "properties", "highlights"] | typography }}`).

### 4.1 Reserved `rhizome.typography.*` System Exports (`B.2 ▷ B.1` + Per-Call Overrides)

Vault-wide house style is declared in any pure top-level `{% export %}` codeblock (e.g., `Style Sheet.md`) under the reserved `rhizome.typography.*` namespace (`docs/spec/Exports and Imports.md` §1.3):

1. **Resolution order (`Call Option ▷ B.2 rhizome.typography.* ▷ B.1 CMoS Default`):**
   - When `| typography` executes without a given named option, it reads the vault's resolved `TypographyConfig` from `ExportGraph` / `ExportValueCache` (recording `'rhizome.typography'` in reverse subscriptions so editing `Style Sheet.md` reactively refreshes open manuscript views and inline `` `◊` `` spans).
   - Per-key validation ("Judge, don't sentence"): if an exported `rhizome.typography.<key>` has an invalid type/value or `'INVALID'` clash/cycle sentinel, Rhizome logs a diagnostic warning via `LoggerPort` (`source: 'template.typography'`) and falls back to the `B.1` CMoS default for that key alone.
   - Explicit named arguments on `| typography: ...` override `B.2`/`B.1` for that filter invocation only (`0` positional arguments; Pass 1 validates static option literals and `rhizome.typography.*` paths, attaching 1-click Levenshtein `Diagnostic.actions` quick-fixes on single-edit-distance typos such as `rhizome.typograpy.quotes` or `rhizome.typography.elipsis`).

2. **Schema & `B.1` CMoS Defaults:**

   | `<ExportPath>` / Option Key    | `B.1` Default | Accepted Values & Semantics                                                                                                                                                                                                                                                                                                                |
   | :----------------------------- | :-----------: | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | `rhizome.typography.quotes`    |  `"double"`   | `"double"` / `"curly"` (US CMoS `“...”` / `‘...’`), `"single"` (UK `‘...’` / `“...”`), `"guillemets"` (`«\u202F...\u202F»` / `“...”`), `"german"` (`„...“` / `‚...‘`), `"straight"` / `false` (disable quote curling; primes still apply unless `"none"`), `"none"`, or a 4-string `[openOuter, closeOuter, openInner, closeInner]` array. |
   | `rhizome.typography.ellipsis`  |   `"cmos"`    | `"cmos"` (CMoS three NBSP-spaced periods `.\u00A0.\u00A0.` from `...` / `. . .` / `…` & 4-dot `.\u00A0.\u00A0.\u00A0.`), `"unicode"` / `"compact"` (`…`, `U+2026`), `"ascii"` (`...`), or `"none"` / `false`.                                                                                                                              |
   | `rhizome.typography.dashes`    |   `"cmos"`    | `"cmos"` (closed unspaced em-dash `—`, 2-em `⸺`, 3-em `⸻`, and numeric en-dash `–`), `"spaced-em"` / `"spaced"` (`\u00A0— `), `"endash"` (`\u00A0– `), or `"none"` / `false`.                                                                                                                                                              |
   | `rhizome.typography.nbsp`      |    `true`     | `true` (built-in CMoS glue rules), `false` (disabled), or `(boolean \| string)[]`: an array **without** `true` (`["Ser ", " II"]`) applies **only** the listed custom rules; including unquoted `true` (`[true, "Ser ", " II", " of "]`) applies all built-in CMoS rules **plus** the custom worldbuilding rules (§4.3.4).                 |
   | `rhizome.typography.hairspace` |    `false`    | `boolean` — when `true`, inserts a narrow non-breaking space (`\u202F`) around closed em-dashes (`word\u202F—\u202Fword`) and between adjacent nested single and double quotation marks (`“\u202F‘Run!’\u202F”`, CMoS §6.11).                                                                                                              |
   | `rhizome.typography.markdown`  |    `true`     | `boolean` — normalizes thematic scene breaks to `* * *` (stripping heading/EOF orphans), enforces single spaces after sentence punctuation, ensures blank lines around block structures, and collapses `3+` blank lines to `\n\n` (§4.2).                                                                                                  |

### 4.2 Structural Markdown & Scene-Break Normalization (`markdown: true`)

Executed first across non-excluded top-level lines (skipping YAML frontmatter, fenced code blocks, indented code blocks, and `%%...%%` / HTML block comments via `scanUnifiedMarkdown`):

1. **Canonical `* * *` scene-break dinkus (CMoS §1.59, Vellum & EPUB safe):**
   - Any standalone CommonMark thematic-break line (`***`, `* * *`, `---`, `- - -`, `___`, `_ _ _`, outside YAML frontmatter and GFM table alignment rows `| --- |` and Setext underlines) is normalized to **`* * *`** surrounded by single blank lines.
   - **Orphan dinkus removal:** Consecutive thematic breaks collapse into one `* * *`, and any orphan `* * *` at the very start of the document, immediately preceding an ATX heading (`#`..`######`), or at the very end of the document is stripped cleanly so concatenated `| content` scenes never emit a trailing scene break right before `# Chapter 2` or EOF.
2. **Block-boundary blank-line guards:**
   - Inserts a single blank line before (when not at BOF or immediately inside a parent blockquote/callout header) and after ATX headings (`#`..`######`), fenced code blocks, GFM pipe tables, and blockquotes / Obsidian callouts (`> ...`)—preventing CommonMark "lazy continuation" where prose following a callout or concatenated scene note accidentally fuses into the previous block—and ensures blank lines separate top-level paragraphs from list blocks (`- `, `* `, `+ `, `1. `).
3. **Blank-line & sentence-space cleanup (CMoS §2.9 / §6.12):**
   - Collapses runs of `3+` consecutive blank lines to `1` blank line (`\n\n`).
   - Within `ProseMaskSpan` text (strictly after leading line/list/blockquote indentation and excluding intentional trailing two-space `  \n` line breaks), collapses `2+` consecutive ASCII spaces following sentence/clause punctuation (`[.!?:;,"'”’)\]]`) or mid-sentence prose words into a single `' '`.

### 4.3 CMoS Prose Micro-Typography (`ProseMaskSpan` Pipeline)

Applied strictly within `ProseMaskSpan` slices—polishing prose inside inline wrappers (`<u>...</u>`, `<span class="rhizome-smallcaps">...</span>`, `[label](...)`, and `[[...|alias]]`, and expanding unaliased `[[Target]]` to `[[Target|Polished]]` when `markdown !== false` and inline typography changes `Target`) while keeping code, math, comments, `<svg>`/`<script>`/`<style>` subtrees, HTML opening/closing tag attributes, URLs, `[[Target|` target paths, and `[...](url)` destinations byte-for-byte untouched:

#### 1. Double-Space Collapse & Ellipses (`ellipsis: "cmos"` — CMoS §13.50–13.58)

- Converts `3`-dot ASCII `...`, spaced `. . .`, and Unicode `…` (`U+2026`, often inserted by OS auto-correct) into three periods joined by **non-breaking spaces (`\u00A0`)**: `.\u00A0.\u00A0.`.
- **Mid-sentence spacing:** `word... word`, `word ... word`, `word . . . word`, and `word… word` normalize to `word .\u00A0.\u00A0. word` (`\u00A0` between the three periods so the ellipsis never splits across lines; normal breakable space after the final period so the browser/typesetter can wrap cleanly after the ellipsis, and `\u00A0` before the first dot when glued to a closing quote `Wait\u00A0.\u00A0.\u00A0.”`).
- **Four-dot sentence-ending ellipsis:** `word....` or `word. ...` or `word. …` normalizes to `word.\u00A0.\u00A0.\u00A0.` (terminal period tight against `word`, followed by three `\u00A0`-joined periods).

#### 2. Multi-Em, Em-, & En-Dashes (`dashes: "cmos"` — CMoS §6.75–6.93)

Matched longest-first so multi-em dashes never fragment:

- **3-em dash (`------` / `6` hyphens):** Emits `⸻` (`U+2E3B`, CMoS §6.93 whole-word omission).
- **2-em dash (`----` / `4` hyphens):** Emits `⸺` (`U+2E3A`, CMoS §6.92 omitted/redacted name in fiction, e.g., `General ----` $\to$ `General ⸺`, `Mr. D----` $\to$ `Mr.\u00A0D⸺`).
- **Em-dash (`---`, `--`, or `-` inline, or spaced `—`):**
  - Under `"cmos"` (default): emits closed unspaced `—` (`U+2014`, collapsing surrounding spaces in `word -- word`, `word - word`, or `word — word` to `word—word`).
  - Under `"spaced-em"` / `"spaced"`: emits `\u00A0— ` (non-breaking space before `—` so `—` never starts a wrapped line, normal space after, except tight next to quotes).
  - Under `"endash"`: emits `\u00A0– ` (`U+2013`).
- **Numeric en-dash (`–`, `U+2013`, CMoS §6.78):**
  - Replaces a single hyphen `-` between two digit/year/time tokens (`1914-1918` $\to$ `1914–1918`, `pp. 14-28` $\to$ `pp.\u00A014–28`, `3:00-5:00` $\to$ `3:00–5:00`) **only** when the token contains a single `-` (leaving ISO dates `2026-12-18` with `2` hyphens and negative numbers `-5` untouched).

#### 3. Primes vs. Smart Quotes & Fiction Dialogue (`quotes` — CMoS §6.115, §10.66, §13.32–13.43)

Evaluated per paragraph across the logical sequence of `ProseMaskSpan` and inline masked tokens (resetting quote stack at paragraph breaks so CMoS §13.32 **multi-paragraph run-on dialogue** opens every continuation paragraph with an opening quote `“` rather than inverting polarity, and treating masked inline word-bearing constructs—`[[WikiLink]]`, `[label](url)`, inline `` `◊ ...` ``, and `<u>`/`<span>` tags—as word-adjacent characters so `[[Frodo]]'s` emits possessive `[[Frodo]]’s` and `"Ask [[Gandalf]]"` closes with `”`):

1. **Measurement primes (`′` `U+2032` & `″` `U+2033`, CMoS §10.66):**
   - Immediately after an ASCII digit (`0–9`):
     - `'` followed by a digit, whitespace, punctuation, `″`/`"`, or end-of-clause (and **not** followed by `s\b` as in `1990's` or `'90s`) emits single prime `′` (`6'2"` $\to$ `6′2″`, `a 10' pole` $\to$ `a 10′ pole`, `45° 12' N` $\to$ `45° 12′ N`).
     - `"` emits double prime `″` whenever **no** unclosed outer `"` dialogue quote is currently open on the paragraph stack (or when immediately following `<digit>′<digit>`, e.g., `"He stood 6'2" tall"` $\to$ `“He stood 6′2″ tall”`, while `"Take the 10"` closes the open quote as `“Take the 10”`!).
2. **Apostrophes, decades, dialect, & constructed worldbuilding names (`’` `U+2019`):**
   - Word-internal `'` between letters (`don't`, `Muad'Dib`, `T'Challa`, `K'rrik`, `rock 'n' roll`) always emits `’` (`U+2019`).
   - Leading `'` before two digits (`'90s`, `'20s`) and classic CMoS elisions (`'tis`, `'twas`, `'twere`, `'cause`, `'em`, `'til`, `'neath`, `'round`, `'scuse`, case-insensitive) always emit apostrophe `’` (`U+2019`), **never** opening `‘`.
   - **Paragraph-parity lookahead for worldbuilding glottal/initial apostrophes (`'Alia`, `'Artagnan`):** When `'` appears before a letter at word start and is **not** matched by a closing `'` before the end of the current outer quote or paragraph, it resolves deterministically to apostrophe `’` (`U+2019`) instead of stranding an unclosed opening `‘` and corrupting downstream single quotes.
3. **Interrupted dialogue & action-beat em-dashes (CMoS §13.41, §13.43):**
   - Interrupted speech at quote end: `"Wait a second--"` $\to$ `“Wait a second—”` (`"` after `—` when an outer quote is open closes the quote!).
   - Action beat interrupting a single sentence outside quotes: `"I told you"--he slammed the map--"the pass is sealed."` $\to$ `“I told you”—he slammed the map—“the pass is sealed.”` (because the outer quote closed before the first `—`, the `"` after the second `—` **opens** a new quote `“` despite following non-whitespace!).
4. **Optional hair space (`hairspace: true`, CMoS §6.11):**
   - Inserts `\u202F` (narrow no-break space) around closed em-dashes (`word\u202F—\u202Fword`) and between adjacent opening (`“\u202F‘`) and adjacent closing (`’\u202F”`) primary/secondary quotation marks.
5. **Unclosed dialogue diagnostic in `rhizome-sample` (`Things to Check`):**
   - If a paragraph ends with an unclosed outer quotation mark **and** the immediately following paragraph does **not** begin with an opening outer quotation mark (distinguishing an accidental missing quote from valid CMoS §13.32 multi-paragraph dialogue!), `| typography` records a non-blocking Pass-2 warning `TemplateDiagnostic` (`UNCLOSED_DIALOGUE_QUOTE_WARNING`) surfaced in `rhizome-sample` under `Template Walkthrough -> Things to Check`.

#### 4. Non-Breaking Space Glue (`nbsp` — CMoS & WYSIWYG Space-Sided Worldbuilding Rules)

1. **Built-in CMoS rules (active when `nbsp === true` or when `nbsp` is an array containing unquoted `true`):**
   - **Courtesy, civic, military, & academic titles before a Capitalized name:** `Mr.`, `Mrs.`, `Ms.`, `Mx.`, `Dr.`, `Prof.`, `Rev.`, `Fr.`, `St.`, `Sr.`, `Jr.`, `Hon.`, `Gov.`, `Sen.`, `Rep.`, `Gen.`, `Col.`, `Maj.`, `Capt.`, `Lt.`, `Sgt.`, `Cpl.`, `Pvt.` (`Dr.\u00A0Jekyll`, `St.\u00A0 Augustine` $\to$ `St.\u00A0Augustine`).
   - **Personal initials:** Single capital letter + period before a Capitalized surname or next initial (`J.\u00A0R.\u00A0R.\u00A0Tolkien`, `T.\u00A0S.\u00A0Eliot`).
   - **Manuscript & bibliographic designators before numbers or Roman numerals:** `Chapter`, `Ch.`, `Part`, `Book`, `Act`, `Scene`, `Vol.`, `No.`, `Fig.`, `Table`, `Sec.`, `p.`, `pp.`, `§` (`Chapter\u00A012`, `Part\u00A0II`, `pp.\u00A014–28`).
   - **Numbers before common units, eras, & clock designators:** `<digits> + <unit>` across `a.m.`, `p.m.`, `AM`, `PM`, `BCE`, `CE`, `BC`, `B.C.`, `A.D.`, `km`, `m`, `cm`, `mm`, `mi`, `ft`, `in`, `yd`, `kg`, `g`, `mg`, `lb`, `oz`, `L`, `mL`, `hr`, `min`, `sec`, `%` (`3\u00A0a.m.`, `10\u00A0km`, `300\u00A0BCE`).
2. **Custom worldbuilding array (`nbsp: ["Ser ", " II", " of "]` or `[true, "Ser ", " II", " of House "]`):**
   - **Override vs. extend:** Passing a `string[]` without `true` replaces the built-in CMoS list completely; including unquoted `true` anywhere in the array (`[true, "Ser ", " II"]`) runs all built-in CMoS rules first and then applies the custom entries in order.
   - **WYSIWYG space-position rule (`0` special `<` / `>` sigils):** Where you type the space in the string is where `\u00A0` binds!
     - **Trailing space (`"Ser "`, `"Archmage "`, `"HMS "`):** **Prefix rule** — matches whole-word `Ser` followed by horizontal space before the next word, replacing that space with `\u00A0` (`"Ser Frodo"` $\to$ `"Ser\u00A0Frodo"`).
     - **Leading space (`" II"`, `" III"`, `" IV"`, `" gp"`, `" leagues"`, `" TA"`, `" DR"`):** **Suffix rule** — matches horizontal space followed by whole-word `II` / `gp` / `TA` after a preceding word or number, replacing that space with `\u00A0` (`"Frodo II"` $\to$ `"Frodo\u00A0II"`, `"25 gp"` $\to$ `"25\u00A0gp"`, `"3019 TA"` $\to$ `"3019\u00A0TA"`).
     - **Both leading & trailing spaces (`" of "`, `" the "`, `" of House "`):** **Infix connector rule** — replaces internal and flanking spaces with `\u00A0` (`"Lady Jessica of House Atreides"` with `[true, "Lady ", " of House "]` $\to$ `"Lady\u00A0Jessica\u00A0of\u00A0House\u00A0Atreides"`).
     - **Chaining:** Prefix and suffix rules compose across the same phrase, so `["Ser ", " II"]` transforms `"Ser Frodo II"` $\to$ `"Ser\u00A0Frodo II"` $\to$ `"Ser\u00A0Frodo\u00A0II"` (one completely unbreakable unit!).
     - **Forgiving space-free token:** If an array string has neither leading nor trailing spaces (e.g. `"Ser"`), Rhizome treats it forgivingly as a prefix (`"Ser "`) and emits a non-blocking `Things to Check` hint in `rhizome-sample` explaining `"Ser "` (prefix), `" II"` (suffix), and `" of "` (both sides).

---

## 5. Editor Autocomplete & `rhizome-sample` Explain Integration

1. **`CompletionRegistry` & `RhizomeLanguageSuggest` (`docs/spec/Editor Ergonomics and Autocomplete.md`):**
   - Registers `highlight`, `emphasis`, `italic`, `strong`, `bold`, `strike`, `smallcaps`, `nowrap`, `banner`, and `typography` in `@core` `CompletionRegistry` (omitting block-level `banner` in `inline-lozenge` and sync item closures; `underline` is omitted).
   - Completes `color:` inside `| highlight:` with the closed `6` emoji-backed tokens (`"red"`, `"orange"`, `"yellow"`, `"green"`, `"blue"`, `"purple"`, rendering their `🔴`..`🟣` badge in `.suggestion-icon`).
   - Completes `quotes:`, `ellipsis:`, `dashes:`, `nbsp:`, `hairspace:`, and `markdown:` inside `| typography:` along with their closed string-literal presets (`"double"`, `"curly"`, `"single"`, `"guillemets"`, `"german"`, `"straight"`, `"cmos"`, `"unicode"`, `"compact"`, `"ascii"`, `"spaced-em"`, `"spaced"`, `"endash"`, `"none"`).
   - Extends the reserved `rhizome.*` export catalog in `{% export <Expr> as rhizome.^ %}` and `@import.rhizome.^` with `rhizome.typography.quotes`, `rhizome.typography.ellipsis`, `rhizome.typography.dashes`, `rhizome.typography.nbsp`, `rhizome.typography.hairspace`, and `rhizome.typography.markdown` (plus 1-click Levenshtein quick-fixes on single-edit-distance typos, and `| strikethrough` $\to$ `| strike`).
2. **`rhizome-sample` Walkthrough & `manuscript-typography` Concept Card (`docs/spec/Extended Explain Plan.md`):**
   - `Template Walkthrough` narrates `| typography` with the active resolved style summary (e.g., _`Polishes prose with CMoS typography (double quotes, . . . ellipses, closed — dashes, * * * scene breaks; custom nbsp rules from [[Style Sheet]])`_), surfaces `UNCLOSED_DIALOGUE_QUOTE_WARNING`, `HIGHLIGHT_COLOR_FALLBACK_WARNING`, and space-free `nbsp` hints under `Things to Check`, and triggers a concise **`CMoS Typography & Formatting (`| typography`, `| highlight`, `| smallcaps`, `| banner`)`** concept card in `Concepts Reference`.

---

## 6. Decision Records

### `I001` — Formatting, Special Characters, & Banner Surface Design

```mermaid
flowchart TD
  I001{{"(Rev 1.1)<br/>Issue: How should Rhizome support inline text formatting,<br/>non-breaking spaces/typography, and centered codeblock banners?"}}

  I001 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Verbose {{ emdash }} / {{ non-breaking space }} tags,<br/>bare -- / ^^ prose rewrites, and {% section %} block tag"])
  I001 ip002@==> P002(["REJECTED<br/>(Rev 1.0)<br/>Include | underline (<u>...</u>) and 100% font-variant-caps:<br/>small-caps without italic/bold aliases"])
  I001 ip003@==> P011(["ACCEPTED<br/>(Rev 1.1)<br/>Null-safe inline filters (6-emoji highlight, emphasis/italic,<br/>strong/bold, strike, 120% all-small-caps smallcaps, nowrap),<br/>0-arg | banner, and scanner-masked | typography"])

  P002 win001@-- "wins over" --> P001
  P011 win002@-- "wins over" --> P002

  P001 pro001@-- "+" --> P003["(Rev 1.0 - benefit)<br/>Bare -- and ^^ require zero filter syntax<br/>when typing prose directly"]
  P001 con001@-. "-" .-> P004["(Rev 1.0 - cost)<br/>Bare -- and ^^ collide with YAML ---, GFM tables,<br/>Mermaid arrows, and Obsidian ^block-ids"]
  P001 con002@-. "-" .-> P005["(Rev 1.0 - cost)<br/>{% section %} duplicates {% callout %} fold chrome<br/>and pushes Rhizome toward a UI layout DSL"]

  P002 pro002@-- "+" --> P006["(Rev 1.0 - benefit)<br/>6-emoji ==🔴text== highlight and * / ** / ~~ emit<br/>idiomatic Obsidian Markdown safely on null/projected fields"]
  P002 pro003@-- "+" --> P007["(Rev 1.0 - benefit)<br/>Mode-aware | smallcaps keeps ◊ spans clean on disk, preserves<br/>word counts, and maps 1:1 to Vellum .docx and EPUB"]
  P002 pro004@-- "+" --> P008["(Rev 1.0 - benefit)<br/>0-arg | banner over <br> or string[] skips null subtitles<br/>without backslash-space string-escape traps"]
  P002 pro005@-- "+" --> P009["(Rev 1.0 - benefit)<br/>Explicit scanner-masked | typography protects code, math,<br/>HTML tags, and [[WikiLink]] target paths"]
  P002 con003@-. "-" .-> P010["(Rev 1.0 - cost)<br/>Requires unwrapping .rhizome-smallcaps, <u>, and<br/>.rhizome-banner tags inside | words and prose.*"]
  P002 con004@-. "-" .-> P012["(Rev 1.1 - cost)<br/>| underline writes raw HTML <u> tags onto disk in one-time<br/>templates and 100% small-caps lacks Vellum 1.2x scaling"]

  P011 pro006@-- "+" --> P006
  P011 pro007@-- "+" --> P007
  P011 pro008@-- "+" --> P008
  P011 pro009@-- "+" --> P009
  P011 pro010@-- "+" --> P013["(Rev 1.1 - benefit)<br/>Omitting | underline keeps one-time output pure Markdown,<br/>italic/bold aliases aid muscle memory, and 120% all-small-caps<br/>matches Vellum's 24/20 half-pt optical scaling"]
  P011 con005@-. "-" .-> P010

  P006 thus001@---> C001("(Rev 1.0)<br/>| highlight validates the closed 6-emoji color set separately from | icon's 15 CSS tokens")
  P008 thus003@---> C003("(Rev 1.0)<br/>| banner takes zero arguments, joining non-vacuous array items with <br> inside centered Markdown")
  P010 thus004@---> C004("(Rev 1.0)<br/>segmenter-filters.ts and prose-extractor.ts unwrap text-carrying spans so word counts stay exact")
  P013 thus005@---> C005("(Rev 1.1)<br/>.rhizome-smallcaps uses font-size: 120%; font-variant-caps: all-small-caps;, italic/bold alias emphasis/strong, | underline is omitted, and | content exclude: ['highlights'] unwraps ==...==")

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
  class P003,P004,P005,P006,P007,P008,P009,P010,P012,P013 argument
  class C001,C003,C004,C005 consequence
  class pro001,pro002,pro003,pro004,pro005,pro006,pro007,pro008,pro009,pro010 linkPro
  class con001,con002,con003,con004,con005 linkCon

  ip003@{ animate: true }
  pro006@{ animate: true }
  pro007@{ animate: true }
  pro008@{ animate: true }
  pro009@{ animate: true }
  pro010@{ animate: true }
  con005@{ animate: true }
  thus001@{ animate: true }
  thus003@{ animate: true }
  thus004@{ animate: true }
  thus005@{ animate: true }
```

> _Note:_ `C002` / `thus002` (`Rev 1.0` `font-variant-caps: small-caps` phrasing) is retired at `Rev 1.1` in favor of `C005` / `thus005` and never reused.

### `I002` — `rhizome.typography.*` Configuration & Space-Sided Worldbuilding `nbsp` Rules

```mermaid
flowchart TD
  I002{{"(Rev 1.0)<br/>Issue: How should novelists configure house quote/dash/ellipsis<br/>conventions and custom worldbuilding non-breaking glue?"}}

  I002 ip001@==> P001(["REJECTED<br/>(Rev 1.0)<br/>Plugin settings toggles plus separate nbspPrefixes /<br/>nbspSuffixes arrays or < / > directional sigils"])
  I002 ip002@==> P002(["ACCEPTED<br/>(Rev 1.0)<br/>Reserved rhizome.typography.* exports (B.2 ▷ B.1 CMoS),<br/>[true, 'Ser ', ' II', ' of '] WYSIWYG nbsp, and * * * dinkuses"])

  P002 win001@-- "wins over" --> P001

  P001 pro001@-- "+" --> P003["(Rev 1.0 - benefit)<br/>GUI toggles require no Style Sheet note"]
  P001 con001@-. "-" .-> P004["(Rev 1.0 - cost)<br/>Hides manuscript house style in data.json (violating<br/>Principles #3 & #9) and splits prefix/suffix config"]
  P001 con002@-. "-" .-> P005["(Rev 1.0 - cost)<br/>Directional ['Ser>', '<II'] sigils are easy to invert<br/>and cannot express two-sided infix connectors cleanly"]

  P002 pro002@-- "+" --> P006["(Rev 1.0 - benefit)<br/>Reuses ExportGraph / ExportValueCache (B.2 ▷ B.1)<br/>with Pass-1 schema lints and live Style Sheet refresh"]
  P002 pro003@-- "+" --> P007["(Rev 1.0 - benefit)<br/>Leading/trailing spaces ('Ser ', ' II', ' of ') express<br/>prefix, suffix, and infix glue with zero sigils"]
  P002 pro004@-- "+" --> P008["(Rev 1.0 - benefit)<br/>Unquoted true inside nbsp array extends CMoS defaults;<br/>omitting true cleanly overrides them"]
  P002 pro005@-- "+" --> P009["(Rev 1.0 - benefit)<br/>Standardizing scene breaks on * * * preserves pure<br/>Markdown ahead of future Vellum .docx and EPUB export"]
  P002 con003@-. "-" .-> P010["(Rev 1.0 - cost)<br/>Documented alongside calendar and tasks under the<br/>sole rhizome.* implicit-import exception"]

  P006 thus001@---> C001("(Rev 1.0)<br/>Invalid rhizome.typography.* keys log a warning and fall back per key to CMoS B.1 defaults")
  P007 thus002@---> C002("(Rev 1.0)<br/>['Ser ', ' II'] chains into Ser\u00A0Frodo\u00A0II; space-free strings warn in rhizome-sample")
  P009 thus003@---> C003("(Rev 1.0)<br/>Orphan * * * breaks before headings or at BOF/EOF are stripped automatically")

  classDef issue fill:#2d3748,stroke:#4a5568,color:#fff
  classDef rejected fill:#f00,stroke:#f33,color:#fff
  classDef accepted fill:#0f0,stroke:#3f3,color:#fff
  classDef argument fill:#2c5282,stroke:#2b6cb0,color:#fff
  classDef consequence fill:#2d3748,stroke:#4a5568,color:#fff
  classDef linkPro stroke:#3f3
  classDef linkCon stroke:#f33
  class I002 issue
  class P001 rejected
  class P002 accepted
  class P003,P004,P005,P006,P007,P008,P009,P010 argument
  class C001,C002,C003 consequence
  class pro001,pro002,pro003,pro004,pro005 linkPro
  class con001,con002,con003 linkCon

  ip002@{ animate: true }
  pro002@{ animate: true }
  pro003@{ animate: true }
  pro004@{ animate: true }
  pro005@{ animate: true }
  con003@{ animate: true }
  thus001@{ animate: true }
  thus002@{ animate: true }
  thus003@{ animate: true }
```
