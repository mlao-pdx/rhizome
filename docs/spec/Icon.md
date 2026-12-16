# Rhizome Theme-Aware Icons (`| icon`): Specification

## Terminology

Obsidian terms such as note, frontmatter, tag, callout, and vault are assumed to be understood. Syntax elements used in Rhizome are written as `inline code`. Defined domain terms are written in plain text using CamelCase.

- **Rhizome** is the Obsidian plugin (`minAppVersion: "1.15.1"`, using Obsidian's built-in Lucide icon set via `getIcon()`, `getIconIds()`, and `setIcon()` with `0` icon-catalog bytes bundled into `main.js`).
- **IconPort** is a synchronous hexagonal port (`resolveIconSvg(name: string): string | null`) injected via `TemplateRuntimeContext` that resolves a normalized Lucide icon identifier to single-line `<svg>...</svg>` markup (or `null` when unknown), keeping `src/core/` completely free of DOM and `obsidian` runtime dependencies while backed in `src/adapters/` by Obsidian's `getIcon()`.
- **IconThemeTextToken** is one of the `7` canonical theme-text color tokens backed by Obsidian's `--text-*` CSS variables: `normal`, `muted` (accepting `dimmed` case-insensitively as a forgiving alias normalized to `muted`), `faint`, `accent`, `error`, `warning`, or `success`.
- **IconThemeColorToken** is one of the `8` canonical semantic palette tokens backed by Obsidian's `--color-*` CSS variables: `red`, `orange`, `yellow`, `green`, `cyan`, `blue`, `purple`, or `pink`.
- **RhizomeIconSuggest** is an Obsidian `EditorSuggest` (`this.registerEditorSuggest()`) providing fuzzy Lucide icon discovery and live CSS-variable color completion across prose triggers, expression-start triggers, `"..." | icon` string literals, and `| icon: color: ...` option slots.

## 1. Core Design Rules

1. **Filter-only orthogonality (no duplicate `{% icon %}` tag):** `| icon` is a synchronous Pass 2 Liquid filter sharing Rhizome's unified `<ArgList>` grammar. It composes identically across `rhizome` and `rhizome-sample` code blocks (`{{ ... | icon }}`, `{% echo ... | icon %}`), collection projections (`| pick`, `| map`, `| table`, `| list`), and synchronous inline `` `◊ ...` `` expressions. No separate `{% icon %}` tag is introduced, and `rotate` and `spin` / animation options are explicitly out of scope.
2. **Strict theme push-down (modifier classes only; zero hardcoded colors):** `| icon` never emits inline `color:` CSS declarations and never accepts `#hex`, `rgb()`, `hsl()`, `var(...)`, or arbitrary CSS named colors. When `color:` is omitted, `.rhizome-icon` inherits `currentColor` from its surrounding heading, callout, link, or body text. When `color:` is supplied, Rhizome attaches a `.rhizome-icon-<token>` modifier class resolved in `styles.css` against Obsidian's live `--text-*` and `--color-*` variables so Light/Dark mode and community theme switches apply instantaneously without re-rendering.
3. **`0.5cap` square line-centering geometry:** Every icon renders inside a `<S>em × <S>em` `inline-flex` square (`display: inline-flex; align-items: center; justify-content: center`) centered on the active font's capital-letter axis via `vertical-align: calc(0.5cap - <S/2>em)` (with `vertical-align: middle` progressive fallback in `styles.css` for the default `size: 1`). Icons larger than `1lh` expand only their own line box symmetrically around `0.5cap` without overlapping adjacent wrapped lines.
4. **Single-line `<span>`-wrapped HTML safety:** Reactive HTML output is always wrapped in an outer `<span class="rhizome-icon ...">...</span>` (avoiding CommonMark HTML Block Type 6 termination hazards caused by column-0 `<svg>` tags) and contains **zero** newline characters (`\r`, `\n`) and **zero** pipe characters (`|`), so icons render safely inside headings, blockquotes, callouts, list items, and GFM table cells.
5. **Hexagonal `IconPort` isolation:** `| icon` executes synchronously in `src/core/templates/` against `IconPort` (`resolveIconSvg(name): string | null`), checking `ctx.renderLimit` every `FILTER_LIMIT_CHECK_STRIDE` (`1,024`) elements on array inputs and accounting emitted string length against the active render output budget (`InteractiveRenderBudget` or `LongFormRenderBudget`).

## 2. Signature, Parameters, Normalization, & Vectorization

```liquid
{{ <NameExpr> | icon [: size: <NumberExpr>, color: <ColorExpr>] }}
```

`| icon` accepts **zero** positional arguments, **zero** `asc`/`desc` direction modifiers, and **zero** `as <TargetPath>` clauses on the filter itself (field naming in projections wraps the pipeline as usual, e.g. `((.statusIcon | icon: color: .statusColor) as Status)`).

### 2.1 `<NameExpr>` Normalization & Null Propagation

1. **Silent null propagation:** When `<NameExpr>` evaluates to `null`, `undefined`, `""`, or a whitespace-only string (`trimmed.length === 0`), `| icon` returns `""` silently with zero diagnostics.
2. **Canonical Lucide name normalization:** Non-empty string inputs are trimmed of leading/trailing whitespace, lowercased (ASCII `A-Z` $\to$ `a-z`), and stripped of at most one leading `"lucide-"` prefix when followed by at least one character (so `"lucide-Alert-Triangle"`, `"alert-triangle"`, and `"  lucide-star  "` normalize to `"alert-triangle"` and `"star"`, while bare `"lucide-"` remains `"lucide-"` and is treated as an unknown non-empty icon name across both reactive and one-time modes).

### 2.2 `size: <NumberExpr>` Bounds, Rounding, & CSS Geometry

- **Default & domain:** `size:` is optional and defaults to `1` (`1em × 1em`). Valid values are finite numbers in `(0, 10]` (`size > 0 && size <= 10`, coerced via `parseFiniteRangeNumber` in Pass 2). Passing `null`, `undefined`, or `""` dynamically in Pass 2 uses the default `1` silently.
- **Float canonicalization:** Valid numbers are rounded to at most `4` decimal places with trailing fractional zeros stripped (`Math.round(n * 10_000) / 10_000`; `-0` normalized to `0`), e.g. `1.5000` $\to$ `1.5`, `1.333333` $\to$ `1.3333`, `1.00001` $\to$ `1`.
- **Default CSS (`size === 1` after rounding):** Emits **no** `style` attribute on `<span class="rhizome-icon">`. Base geometry lives in `styles.css`:
  ```css
  .rhizome-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1em;
    height: 1em;
    vertical-align: middle;
    vertical-align: calc(0.5cap - 0.5em);
    line-height: 1;
  }

  .rhizome-icon > svg {
    width: 100%;
    height: 100%;
    display: block;
    flex-shrink: 0;
  }
  ```
- **Custom size inline geometry (`size !== 1` after rounding):** Emits `style="width: <S>em; height: <S>em; vertical-align: calc(0.5cap - <HalfS>em);"` where `<S>` is the 4-decimal canonical size and `<HalfS>` is `Math.round((S / 2) * 10_000) / 10_000` (for example, `size: 1.5` emits `style="width: 1.5em; height: 1.5em; vertical-align: calc(0.5cap - 0.75em);"`).

### 2.3 `color: <ColorExpr>` Closed 15-Token Theme Vocabulary

- **Default:** `color:` is optional. When omitted (or dynamically `null`, `undefined`, or `""`), no `.rhizome-icon-<token>` modifier class is emitted and the icon inherits `currentColor`.
- **Two-tier theme token table:** Non-empty string inputs are trimmed and matched case-insensitively against the closed `15`-token vocabulary below (plus `"dimmed"`, accepted case-insensitively as a forgiving alias normalized to canonical `"muted"`):

| Canonical Token | Accepted Input(s)     | Tier          | Modifier Class          | Obsidian CSS Variable |
| :-------------- | :-------------------- | :------------ | :---------------------- | :-------------------- |
| `normal`        | `"normal"`            | `Theme text`  | `.rhizome-icon-normal`  | `var(--text-normal)`  |
| `muted`         | `"muted"`, `"dimmed"` | `Theme text`  | `.rhizome-icon-muted`   | `var(--text-muted)`   |
| `faint`         | `"faint"`             | `Theme text`  | `.rhizome-icon-faint`   | `var(--text-faint)`   |
| `accent`        | `"accent"`            | `Theme text`  | `.rhizome-icon-accent`  | `var(--text-accent)`  |
| `error`         | `"error"`             | `Theme text`  | `.rhizome-icon-error`   | `var(--text-error)`   |
| `warning`       | `"warning"`           | `Theme text`  | `.rhizome-icon-warning` | `var(--text-warning)` |
| `success`       | `"success"`           | `Theme text`  | `.rhizome-icon-success` | `var(--text-success)` |
| `red`           | `"red"`               | `Theme color` | `.rhizome-icon-red`     | `var(--color-red)`    |
| `orange`        | `"orange"`            | `Theme color` | `.rhizome-icon-orange`  | `var(--color-orange)` |
| `yellow`        | `"yellow"`            | `Theme color` | `.rhizome-icon-yellow`  | `var(--color-yellow)` |
| `green`         | `"green"`             | `Theme color` | `.rhizome-icon-green`   | `var(--color-green)`  |
| `cyan`          | `"cyan"`              | `Theme color` | `.rhizome-icon-cyan`    | `var(--color-cyan)`   |
| `blue`          | `"blue"`              | `Theme color` | `.rhizome-icon-blue`    | `var(--color-blue)`   |
| `purple`        | `"purple"`            | `Theme color` | `.rhizome-icon-purple`  | `var(--color-purple)` |
| `pink`          | `"pink"`              | `Theme color` | `.rhizome-icon-pink`    | `var(--color-pink)`   |

### 2.4 Vectorization Over `string[]` (`mapScalarOrArray`)

Matching `| wikilink` and `| embed`, when `<NameExpr>` evaluates to an array, `| icon` evaluates `size:` and `color:` once in the outer scope and maps over the array element-wise via `mapScalarOrArray` (checking `ctx.renderLimit` every `FILTER_LIMIT_CHECK_STRIDE` items), returning `string[]` (with vacuous array elements yielding `""`) so pipelines such as `{{ .badges | icon: color: "accent" | join: " " }}` compose directly.

## 3. Mode-Aware Output (`isReactive`) & `| content` / `| words` Interaction

### 3.1 Reactive Mode (`TemplateTargetState.isReactive === true`)

During reactive codeblock rendering (`ReactiveInsertBlock`, both `rhizome` and `rhizome-sample`) and synchronous inline `` `◊ ...` `` evaluation (in Reading mode, CodeMirror 6 Live Preview `InlineRhizomeWidget`, and reactive `| content` previews):

1. Resolves `iconPort.resolveIconSvg(canonicalName)` (where `ObsidianIconAdapter` calls `getIcon('lucide-' + canonicalName) ?? getIcon(canonicalName)` and serializes the detached `<svg>` element).
2. Normalizes the `<svg>` string onto a single line (collapsing any `\r`/`\n` whitespace runs to `' '` and stripping any `|` characters) and wraps it in a decorative `<span>`:
   ```html
   <span class="rhizome-icon[ rhizome-icon-<canonicalColor>]" aria-hidden="true"[ style="width: <S>em; height: <S>em; vertical-align: calc(0.5cap - <HalfS>em);"]><svg ...>...</svg></span>
   ```

### 3.2 One-Time Mode (`TemplateTargetState.isReactive === false`)

During all one-time TemplateTriggers (`NewNoteFromTemplate`, `InsertTemplateAtSelections`, and `NewNoteFromUnresolvedLink`), `| icon` evaluates `<NameExpr>`, `size:`, and `color:` at template run time (resolving any `this`, `query`, `@input`, or loop variables) and emits the **minimal canonical `this`-free inline code span** instead of raw `<svg>` markup:

- Both `size` (`1`) and `color` (omitted) at defaults:
  `` `◊ "<canonicalName>" | icon` ``
- Non-default `size` only (`size !== 1`):
  `` `◊ "<canonicalName>" | icon: size: <S>` ``
- `color` only (`size === 1`):
  `` `◊ "<canonicalName>" | icon: color: "<canonicalColor>"` ``
- Both non-default `size` and `color`:
  `` `◊ "<canonicalName>" | icon: size: <S>, color: "<canonicalColor>"` ``

The `<canonicalName>` string literal is serialized via `JSON.stringify(canonicalName)` (escaping `"`, `\`, `\r`, `\n`, `\t`, and `U+0000`–`U+001F` control characters onto a single line), any backtick runs inside the serialized expression upgrade the outer code-span delimiter length (`N + 1` backticks with single-space CommonMark padding), and—when finalized onto a GFM table row outside fenced code blocks (`docs/spec/Template Syntax.md` §3.3, including values interpolated via `{% capture %}`)—unescaped `|` inside the `` `◊ ...` `` span is automatically escaped as `\|` so the Markdown code span is always single-line, column-safe in hand-typed GFM tables, and round-trips losslessly into `evaluateInlineRhizomeExpression`.

### 3.3 `| content` Idempotence, Markdown/GFM Boundaries, & `| words` Zero-Word Guarantee

1. **Idempotence under `| content`:** Because `| content` evaluates synchronous `` `◊ ...` `` spans outside excluded code/comment/`{% raw %}` regions against each source note as `this` while propagating `TemplateTargetState.isReactive`:
   - In **reactive** `| content` (`isReactive === true`), `` `◊ .statusIcon | icon` `` and `` `◊ "star" | icon` `` evaluate to `<span class="rhizome-icon" ...><svg ...>...</svg></span>`.
   - In **one-time** `| content` (`isReactive === false`), host-relative `` `◊ .statusIcon | icon: color: .statusColor` `` resolves against the source note and emits `` `◊ "star" | icon: color: "green"` ``, while already-canonical `` `◊ "star" | icon: color: "green"` `` re-emits identically—keeping compiled vault notes clean in Source mode and completely free of multi-hundred-byte `<svg>` path dumps.
2. **Markdown & GFM construct handling:**
   - **Obsidian `[[Note|alias]]` wikilinks:** Obsidian's wikilink parser treats `<span ...>` inside `[[Note|alias]]` literally rather than rendering HTML. Place icons adjacent to wikilinks (`{{ "book" | icon }} [[Note]]`) or inside standard Markdown links (`[{{ "book" | icon }} Note](Note.md)`).
   - **GFM tables in reactive and one-time templates:** Reactive `<span class="rhizome-icon">` HTML contains zero `\n` and zero `|` characters and works inside any table. In one-time templates (`isReactive === false`), both `| table` (`escapeTableCell`) and hand-typed GFM pipe rows (including `{% capture %}` interpolations, via `docs/spec/Template Syntax.md` §3.3's scanner-backed output finalizer) emit `` `◊ "..." \| icon` `` automatically (unescaped on read by `unescapeTablePipes` in `inline-expression.ts`) while skipping fenced code blocks and never double-escaping.
3. **`0`-word guarantee in `| words`:** `| words` (`src/core/templates/segmenter-filters.ts`) strips `<span class="rhizome-icon"...>...</span>` spans (replacing them with `' '` so adjacent words do not fuse) before running `Intl.Segmenter(..., { granularity: 'word' })`, ensuring reactive prose-analytics pipelines (`{{ note | content | words | size }}`) add `0` words per rendered icon.

## 4. Pass-1 Validation vs. Pass-2 Vault-Chaos Diagnostics

### 4.1 Pass-1 Static Validation (Blocking `TEMPLATE_SYNTAX_ERROR`)

`registerFilterPass1Validator('icon', ...)` rejects author syntax mistakes at compile time with actionable hints:

1. **Positional arguments:** `| icon: "red"` or `| icon: 2` fails Pass 1 (`'| icon' takes no positional arguments; pass named options 'size:' and/or 'color:' (e.g. '"star" | icon: size: 1.5, color: "accent"').`).
2. **Direction modifiers & `as` clauses:** `asc`, `desc`, and `as <TargetPath>` on `| icon` fail Pass 1 (`Wrap the icon pipeline in parentheses to name a projected field, e.g. '("star" | icon) as Status'.`).
3. **Unknown option keys:** Any named key outside `{'size', 'color'}` (including `rotate:`, `spin:`, or `fill:`) fails Pass 1 naming the allowed options `size:` and `color:`.
4. **Invalid static `size:` literals:** When `size:` is a static literal (number, string, boolean, `null`), Pass 1 requires a finite numeric literal in `(0, 10]`, rejecting `0`, negative numbers, `> 10`, or quoted/boolean literals with an explicit `(0, 10]` range hint.
5. **Invalid static `color:` literals:** When `color:` is a static literal, Pass 1 requires a string literal matching one of the `15` canonical tokens (or `"dimmed"`), rejecting `#hex`, `rgb(...)`, or unknown color names with a hint listing the `Theme text` (`normal`, `muted`, `faint`, `accent`, `error`, `warning`, `success`) and `Theme color` (`red`, `orange`, `yellow`, `green`, `cyan`, `blue`, `purple`, `pink`) tokens.

### 4.2 Pass-2 Dynamic Tolerance ("Judge, Don't Sentence")

When `<NameExpr>`, `size:`, or `color:` comes from dynamic vault properties, `@input`, or expressions at runtime, Pass 2 **never aborts** template rendering on dirty vault values:

1. **Vacuous `<NameExpr>` (`null`, `undefined`, `""`, whitespace-only):** Returns `""` silently with `0` diagnostics.
2. **Unrecognized non-empty icon name (`iconPort.resolveIconSvg(canonicalName) === null`) or non-string non-vacuous `<NameExpr>`:**
   - **Reactive mode (`isReactive === true`):** Renders fallback Lucide icon `"circle-help"` (`iconPort.resolveIconSvg('circle-help')`, or an inline minimal fallback `<svg>` if `IconPort` is unconfigured in headless unit tests) inside `<span class="rhizome-icon ...">` with the resolved `size:` / `color:`.
   - **One-time mode (`isReactive === false`):** Preserves normalized non-empty string names in the emitted `` `◊ "<canonicalName>" | icon...` `` span so the user can see and fix the authored name in the generated note (emitting `""` if `<NameExpr>` was a non-string object/number/boolean).
   - **Diagnostic:** Records a non-blocking Pass-2 warning `TemplateDiagnostic` (surfaced in `rhizome-sample` under `Template Walkthrough` $\to$ `Things to Check` with a `**Fix**:` hint suggesting checking the Lucide icon name or using `RhizomeIconSuggest` autocomplete).
3. **Out-of-range or non-numeric dynamic `size:` (when not `null`/`undefined`/`""`):** Falls back to `size: 1` and records a non-blocking Pass-2 warning `TemplateDiagnostic` explaining that `size:` must be a number greater than `0` and at most `10`.
4. **Unrecognized dynamic `color:` (when not `null`/`undefined`/`""`):** Falls back to `currentColor` (omitting any `.rhizome-icon-<token>` modifier class in reactive mode and omitting `color:` in one-time `` `◊ ...` `` emission) and records a non-blocking Pass-2 warning `TemplateDiagnostic` listing the `15` supported theme text and theme color tokens.

## 5. Editor Autocomplete (`RhizomeIconSuggest`)

`RhizomeIconSuggest` extends Obsidian's `EditorSuggest` (`this.registerEditorSuggest()`), using `limit = 50`, `prepareFuzzySearch()`, `renderResults()`, and `setIcon()`:

### 5.1 Zero-Bundle-Weight Lucide Catalog Discovery

- Never bundles a static Lucide icon list into `main.js`.
- Lazily queries Obsidian's `getIconIds()` on first trigger after `app.workspace.onLayoutReady`, filters IDs starting with `'lucide-'`, strips the `'lucide-'` prefix, deduplicates and sorts canonically in ascending ASCII order, and caches the frozen `readonly string[]` list for subsequent triggers.

### 5.2 Four Trigger Contexts

1. **Prose shortcut trigger (`` `ic `` / `` `icon ``):**
   - When the line prefix before `cursor` ends with `` `ic ``, `` `ico ``, or `` `icon `` (optionally followed by whitespace and fuzzy query text before any closing backtick) at an eligible prose offset (`isEligibleInlineSuggestPosition`—outside YAML frontmatter, fenced/indented code blocks, `%%...%%` / `<!--...-->` comments, `$...$` / `$$...$$` math, and pre-existing inline code spans), opens the Lucide icon picker with `EditorSuggestTriggerInfo.query` set to `""` when only the trigger keyword is present, or to the trimmed text typed after `` `icon `` whitespace (stripping an optional `"lucide-"` prefix).
   - Selecting `<name>` replaces the entire trigger span (consuming a single auto-paired closing backtick immediately after `end` when present, and escaping `|` as `\|` when the cursor sits inside a GFM table cell) with `` `◊ "<name>" | icon` `` (or `` `◊ "<name>" \| icon` `` in a GFM table cell) and places the cursor immediately after the closing backtick.
2. **Expression-start trigger (`icon` inside Rhizome expressions):**
   - Inside an inline `` `◊ ...` `` code span or a fenced `rhizome` / `rhizome-sample` template region (strictly outside `{% query %}...{% endquery %}` bodies, comments, string literals, `.icon` / `properties.icon` property paths, and `| icon` filter-name slots), typing `icon` (optionally followed by whitespace and fuzzy query text) in expression-start position—immediately after `◊ `, `{{`, `{% echo`, `(`, `[`, `,`, or `:` (with optional whitespace)—opens the Lucide icon picker with `EditorSuggestTriggerInfo.query` set to `""` when only `icon` is present, or to the trimmed text typed after `icon ` (stripping an optional `"lucide-"` prefix).
   - Selecting `<name>` replaces the matched `icon[ <query>]` span with `"<name>" | icon` (or `"<name>" \| icon` inside a GFM table inline `` `◊ ...` `` span).
3. **In-place icon string trigger (`"<cursor>" | icon`):**
   - When the cursor sits inside a single- or double-quoted string literal immediately followed by optional whitespace and `| icon` (or `\| icon` inside a GFM table inline span, e.g. `{{ "al<cursor>" | icon: color: "warning" }}` or `` `◊ "ch<cursor>" \| icon` ``), fuzzy-matches Lucide icon names against the string prefix/interior (stripping an optional typed `lucide-` prefix from the search query) and replaces the string literal's interior with `<name>`, positioning the cursor after the closing quote.
4. **`color:` value trigger (`| icon: ... color: <cursor>`):**
   - When the cursor sits in the value slot of `color:` inside `| icon: ...` (or `\| icon: ...` in a GFM table inline span), either unquoted (`color: <cursor>`) or inside quotes (`color: "<cursor>"` / `color: '<cursor>'`), switches `RhizomeIconSuggest` into color-token mode:
     - **Empty query order:** Lists all `7` **`Theme text`** tokens first (`normal`, `muted`, `faint`, `accent`, `error`, `warning`, `success`), followed by all `8` **`Theme color`** tokens (`red`, `orange`, `yellow`, `green`, `cyan`, `blue`, `purple`, `pink`).
     - **Fuzzy matching & `"dimmed"` alias:** Filters via `prepareFuzzySearch(query)`. Queries matching `"dimmed"` surface canonical `muted` (appending `(alias: dimmed)` in `.suggestion-note` when matched via `"dimmed"` while still inserting canonical `"muted"`).
     - **Replacement:** Replaces the unquoted token or quoted string literal with `"<canonicalToken>"` and places the cursor after the closing quote.

### 5.3 `.suggestion-item.mod-complex` DOM Structure

Every suggestion item adds `.mod-complex` to `el` and renders idiomatic Obsidian suggestion anatomy:

- **Lucide icon items:**
  - `<div class="suggestion-icon">`: Live SVG rendered via `setIcon(iconEl, 'lucide-' + item.name)`.
  - `<div class="suggestion-content"><div class="suggestion-title">`: Canonical icon name (`alert-triangle`, `book-open`, …) with matched characters highlighted via `renderResults()`.
- **Theme color items:**
  - `<div class="suggestion-icon">`: Contains `<span class="rhizome-icon-color-swatch rhizome-icon-<token>" aria-hidden="true"></span>` (`0.75em × 0.75em` rounded circle filled with `background-color: currentColor` so `.rhizome-icon-<token>` previews the live active-theme `--text-*` or `--color-*` color without inline styles).
  - `<div class="suggestion-content"><div class="suggestion-title">`: Canonical token name (`normal`, `muted`, …, `pink`) highlighted via `renderResults()`.
  - `<div class="suggestion-aux"><span class="suggestion-note">`: Displays **`Theme text`** for the `7` `--text-*` tokens and **`Theme color`** for the `8` `--color-*` tokens.
