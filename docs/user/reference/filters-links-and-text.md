# Filters: links, icons, paths, and text

These twenty-one filters format Obsidian links, media embeds, Lucide icons, file paths, slugs/URIs, string edits, and `@language`-aware paragraph, sentence, and word slices. For inline Markdown text marks (`| highlight`, `| italic`, `| bold`, `| strike`, `| smallcaps`, `| nowrap`, `| banner`) and Chicago Manual of Style [`| typography`](formatting-and-typography.md#typography), see [Formatting and typography](formatting-and-typography.md). Browse every filter alphabetically in the [A–Z lookup index](lookup-index.md).

---

## `| wikilink`

Formats a note, link record, path string, or array of targets into clean Obsidian `[[Target|Label]]` WikiLinks, with optional custom display label and `#Heading` / `^block-id` subpath.

```text
{{ <noteOrPath> | wikilink }}
{{ <noteOrPath> | wikilink: <labelExpr> [, subpath: "<#Heading | ^block-id>"] }}
```

- **Input, output, and options:**
  - Accepts a note (`[[file.path|file.basename]]`), link record, path string, or array (mapping element-by-element; `null` or empty strings return `""`).
  - `<labelExpr>` _(optional 1st positional, evaluated per item when mapping an array):_ Custom display alias; pipes and brackets inside targets/labels are sanitized automatically so Markdown tables stay intact (`embed:` on `wikilink` is retired—use [`| embed`](#embed)).
  - `subpath:` _(optional string):_ Appends `#Heading` or `#^block-id` to the link target.
- **Surfaces and limits:** Synchronous across codeblocks, inline `` `◊ ...` `` spans, and nested filter expressions.

````markdown
```rhizome
{{ "Projects/Atlas.md" | wikilink }} · {{ "Projects/Atlas.md" | wikilink: "Read spec", subpath: "#Overview" }}
```
````

**Rendered output:**

```markdown
[[Projects/Atlas|Atlas]] · [[Projects/Atlas#Overview|Read spec]]
```

**See also:** [`| embed`](#embed), [`| basename`](#basename).

---

## `| embed`

Formats vault notes, images, PDFs, or external `https://` URLs as Obsidian embed syntax (`![[...]]` or `![alt](url)`), supporting image dimensions and PDF page/height fragments.

```text
{{ <targetOrUrl> | embed [: subpath: "<subpath>", size: <widthOrWxH>, page: <int>, alt: "<text>"] }}
```

- **Input, output, and named options (no positional arguments):**
  - `subpath:` _(optional string):_ Appends `#Heading` or `#^block-id` on vault notes.
  - `size:` _(optional positive integer width such as `400`, or `"<width>x<height>"` such as `"400x250"`):_ Formats `![[Img.png|400]]`, `![Alt|400](https://...)`, or `&height=250` on `.pdf` embeds.
  - `page:` _(optional positive integer `>= 1`):_ Appends `#page=<N>` on `.pdf` embeds (`![[Doc.pdf#page=3&height=400]]`).
  - `alt:` _(optional string):_ Alt text or caption label.
  - Maps arrays element-by-element; `null` or blank inputs return `""`.
- **Surfaces and limits:** Synchronous across all surfaces.

````markdown
```rhizome
{{ "Docs/Guide.pdf" | embed: page: 3, size: 400 }}
```
````

**Rendered output:**

```markdown
![[Docs/Guide.pdf#page=3&height=400]]
```

**See also:** [`| wikilink`](#wikilink), [`| content`](filters-reshape-and-content.md#content).

---

## `| icon`

Renders any bundled Obsidian Lucide icon sized to text cap-height and colored with your active Obsidian theme—emitting inline SVG in live views and a portable `` `◊ "<name>" | icon...` `` expression during one-time template runs.

```text
{{ "<lucideIconName>" | icon }}
{{ "<lucideIconName>" | icon: size: <0..10>, color: "<themeColor>" }}
```

- **Input, output, and options:**
  - `<lucideIconName>`: Bundled Lucide icon identifier (`"star"`, `"book-open"`, `"alert-triangle"`; a `"lucide-"` prefix is stripped automatically). Blank or `null` inputs return `""`; unknown icon names render `"circle-help"` and add a `Things to Check` warning in `rhizome-sample`.
  - `size:` _(optional number `> 0` up to **`10`**, default `1`):_ Multiplier in `em` units.
  - `color:` _(optional):_ One of `15` theme tokens (`"normal"`, `"muted"` / `"dimmed"`, `"faint"`, `"accent"`, `"error"`, `"warning"`, `"success"`, `"red"`, `"orange"`, `"yellow"`, `"green"`, `"cyan"`, `"blue"`, `"purple"`, `"pink"`).
- **Surfaces and limits:** Synchronous across live codeblocks, inline `` `◊ ...` `` spans, and one-time templates (contributing `0` words to [`| words`](#words) and escaping table pipes automatically).

````markdown
```rhizome
{{ "check-circle" | icon: size: 1.25, color: "success" }}
```
````

**Rendered output** (in a one-time template):

```markdown
`◊ "check-circle" | icon: size: 1.25, color: "success"`
```

**See also:** [`| nowrap`](formatting-and-typography.md#nowrap), [Typing aids and editor autocomplete](codeblocks-and-inline-expressions.md#typing-aids-and-editor-autocomplete).

---

## `| path`

Extracts the vault-relative file path (stripping any `#Heading` or `#^block-id` subpath) from a note, link/spanned record, path string, or array.

```text
{{ <noteOrLinkOrString> | path }}
```

- **Input, output, and limits:** Takes zero arguments. Maps arrays element-by-element; unresolved link records without a resolved `path` return `null`, and `null` / non-path scalars return `""`. Synchronous across all surfaces.

````markdown
```rhizome
{{ "Projects/Atlas.md#Overview" | path }}
```
````

**Rendered output:**

```markdown
Projects/Atlas.md
```

**See also:** [`| parent`](#parent), [`| basename`](#basename), [`| targets`](filters-reshape-and-content.md#targets).

---

## `| parent`

Extracts the vault-relative parent folder path (`""` for files at the vault root) from a note, link record, path string, or array.

```text
{{ <noteOrLinkOrString> | parent }}
```

- **Input, output, and limits:** Takes zero arguments (`"Projects/Q1/Atlas.md" | parent` → `"Projects/Q1"`; `"Home.md" | parent` → `""`). Maps arrays element-by-element; synchronous across all surfaces.

````markdown
```rhizome
{{ "Projects/Q1/Atlas.md" | parent }}
```
````

**Rendered output:**

```markdown
Projects/Q1
```

**See also:** [`| path`](#path), [`| basename`](#basename).

---

## `| basename`

Extracts the filename without its parent folder or `.md` / file extension from a note, link record, path string, or array.

```text
{{ <noteOrLinkOrString> | basename }}
```

- **Input, output, and limits:** Takes zero arguments (`"Projects/Atlas.md#Goals" | basename` → `"Atlas"`). Maps arrays element-by-element; synchronous across all surfaces.

````markdown
```rhizome
{{ "Projects/Atlas.md" | basename }}
```
````

**Rendered output:**

```markdown
Atlas
```

**See also:** [`| path`](#path), [`| parent`](#parent), [`| wikilink`](#wikilink).

---

## `| slug`

Converts text into a clean lowercase, ASCII-folded, hyphen-separated identifier (`"Crème Brûlée: Part 2!"` → `"creme-brulee-part-2"`), expanding common Latin ligatures (`ß` → `ss`, `æ` → `ae`, `ø` → `o`).

```text
{{ <textExpr> | slug }}
```

- **Input, output, and limits:** Takes zero arguments; returns `""` on `null` or punctuation-only strings. Synchronous across all surfaces.

````markdown
```rhizome
{{ "Chapter 1: The Harbor!" | slug }}
```
````

**Rendered output:**

```markdown
chapter-1-the-harbor
```

**See also:** [`| uri`](#uri), [`| lower`](#lower).

---

## `| uri`

Percent-encodes text for safe use inside Markdown links (`[label](path)`) or query URLs.

```text
{{ <textExpr> | uri }}
{{ <textExpr> | uri: mode: "<component | full>" }}
```

- **Input, output, and options:**
  - `mode:` _(optional, named option only, default `"component"`):_ `"component"` encodes URI components plus `(` and `)` (`%28`, `%29`) so `[Link](My%20Note%20%28Draft%29.md)` never breaks Markdown link parsing; `"full"` preserves URL scheme/path delimiters (`https://`, `/`, `?`, `&`, `=`) while still escaping `(` and `)`. (`"decode"` is retired.)
- **Surfaces and limits:** Synchronous across all surfaces; `null` returns `""`.

````markdown
```rhizome
{{ "My Note (Draft).md" | uri }}
```
````

**Rendered output:**

```markdown
My%20Note%20%28Draft%29.md
```

**See also:** [`| slug`](#slug), [`| wikilink`](#wikilink).

---

## `| lower`

Converts text to lowercase (`"ACTIVE"` → `"active"`).

```text
{{ <textExpr> | lower }}
```

- **Input, output, and limits:** Takes zero arguments; coerces numbers/dates/durations to text and `null` to `""`. Synchronous across all surfaces.

````markdown
```rhizome
{{ "BETA FREEZE" | lower }}
```
````

**Rendered output:**

```markdown
beta freeze
```

**See also:** [`| upper`](#upper), [`| capitalize`](#capitalize), [`| smallcaps`](formatting-and-typography.md#smallcaps).

---

## `| upper`

Converts text to uppercase (`"active"` → `"ACTIVE"`).

```text
{{ <textExpr> | upper }}
```

- **Input, output, and limits:** Takes zero arguments; `null` returns `""`. Synchronous across all surfaces.

````markdown
```rhizome
{{ "active" | upper }}
```
````

**Rendered output:**

```markdown
ACTIVE
```

**See also:** [`| lower`](#lower), [`| capitalize`](#capitalize).

---

## `| capitalize`

Uppercases the first character of a string and lowercases the remaining characters (`"in progress"` → `"In progress"`).

```text
{{ <textExpr> | capitalize }}
```

- **Input, output, and limits:** Takes zero arguments; `null` returns `""`. Synchronous across all surfaces.

````markdown
```rhizome
{{ "in REVIEW" | capitalize }}
```
````

**Rendered output:**

```markdown
In review
```

**See also:** [`| lower`](#lower), [`| upper`](#upper).

---

## `| trim`

Strips leading and/or trailing whitespace (spaces, tabs, and line breaks) from text.

```text
{{ <textExpr> | trim }}
{{ <textExpr> | trim: side: "<left | right>" }}
```

- **Input, output, and options:** Takes **named options only** (no positional arguments). `side:` is optional (`"left"` trims leading whitespace only; `"right"` trims trailing whitespace only; omitting `side:` trims both ends). Synchronous across all surfaces.

````markdown
```rhizome
[{{ "  padded  " | trim: side: "left" }}]
```
````

**Rendered output:**

```markdown
[padded  ]
```

**See also:** [`| squish`](#squish).

---

## `| squish`

Collapses all internal runs of spaces, tabs, and line breaks into single spaces and trims outer whitespace (`"Line 1\n\n  Line 2"` → `"Line 1 Line 2"`).

```text
{{ <textExpr> | squish }}
```

- **Input, output, and limits:** Takes zero arguments; `null` returns `""`. Enforces the active render output budget; synchronous across all surfaces.

````markdown
```rhizome
{{ "First   line\nSecond line" | squish }}
```
````

**Rendered output:**

```markdown
First line Second line
```

**See also:** [`| trim`](#trim), [`| paragraphs`](#paragraphs).

---

## `| append`

Concatenates `<suffixExpr>` onto the end of the input string (`null` coerces to `""`).

```text
{{ <textExpr> | append: <suffixExpr> }}
```

- **Input, output, and limits:** Requires `1` positional argument; synchronous across all surfaces.

````markdown
```rhizome
{{ "Projects/" | append: "Atlas" | append: ".md" }}
```
````

**Rendered output:**

```markdown
Projects/Atlas.md
```

**See also:** [`| prepend`](#prepend), [`| join`](filters-group-and-summarize.md#join).

---

## `| prepend`

Concatenates `<prefixExpr>` onto the front of the input string (`null` coerces to `""`).

```text
{{ <textExpr> | prepend: <prefixExpr> }}
```

- **Input, output, and limits:** Requires `1` positional argument; synchronous across all surfaces.

````markdown
```rhizome
{{ "Atlas" | prepend: "Project: " }}
```
````

**Rendered output:**

```markdown
Project: Atlas
```

**See also:** [`| append`](#append).

---

## `| replace`

Replaces literal occurrences of `<searchExpr>` with `<replacementExpr>` across the entire string—or strictly at the `"first"` or `"last"` match.

```text
{{ <textExpr> | replace: <searchExpr>, <replacementExpr> [, at: "<first | last>"] }}
```

- **Input, output, and options:** Requires **2 positional arguments** (`<searchExpr>, <replacementExpr>`) and optional `at: "first" | "last"`. Checks expanded string length against the active render output cap before allocating. Synchronous across all surfaces.

````markdown
```rhizome
{{ "2026_12_25" | replace: "_", "-", at: "first" }}
```
````

**Rendered output:**

```markdown
2026-12_25
```

**See also:** [`| remove`](#remove).

---

## `| remove`

Deletes literal occurrences of `<subExpr>` across the entire string—or strictly at the `"first"` or `"last"` match.

```text
{{ <textExpr> | remove: <subExpr> [, at: "<first | last>"] }}
```

- **Input, output, and options:** Requires **1 positional argument** (`<subExpr>`) and optional `at: "first" | "last"`. Synchronous across all surfaces.

````markdown
```rhizome
{{ "Draft: Chapter 1" | remove: "Draft: ", at: "first" }}
```
````

**Rendered output:**

```markdown
Chapter 1
```

**See also:** [`| replace`](#replace), [`| trim`](#trim).

---

## `| split`

Splits a string into an array of substrings on every literal occurrence of `<delimiterExpr>`.

```text
{{ <textExpr> | split: <delimiterExpr> }}
```

- **Input, output, and limits:** Requires `1` positional delimiter string (`"a,b,c" | split: ","` → `["a", "b", "c"]`). Synchronous across all surfaces.

````markdown
```rhizome
{{ "red/green/blue" | split: "/" | join: " · " }}
```
````

**Rendered output:**

```markdown
red · green · blue
```

**See also:** [`| join`](filters-group-and-summarize.md#join), [`| words`](#words).

---

## `| truncate`

Shortens text to at most `<length>` characters (default `50`)—or `<length>` whitespace-separated words when `by: "words"` is set (default `15` words)—appending `ellipsis:` (default `"..."`) when truncated.

```text
{{ <textExpr> | truncate [: <length>, by: "words", ellipsis: "<suffix>"] }}
```

- **Input, output, and options:**
  - `<length>` _(optional integer, default `50` characters—including `ellipsis:` length—or `15` words when `by: "words"`)._
  - `by:` _(optional):_ `"words"` (or omit for character count).
  - `ellipsis:` _(optional string, default `"..."`):_ Custom suffix such as `"…"` or `""` (never passed as a 2nd positional argument).
- **Surfaces and limits:** Synchronous across all surfaces.

````markdown
```rhizome
{{ "One two three four five" | truncate: 3, by: "words", ellipsis: "…" }}
```
````

**Rendered output:**

```markdown
One two three…
```

**See also:** [`| slice`](filters-select-and-order.md#slice), [`| words`](#words).

---

## `| paragraphs`

Splits a Markdown string (or array of strings) on blank-line boundaries into trimmed non-empty paragraph strings (`string[]`).

```text
{{ <textOrArray> | paragraphs }}
```

- **Input, output, and limits:** Takes zero arguments; returns `[]` on `null` or blank text. Synchronous across all surfaces; enforces the active render output budget.

````markdown
```rhizome
{{ "First paragraph.\n\nSecond paragraph." | paragraphs | size }}
```
````

**Rendered output:**

```markdown
2
```

**See also:** [`| sentences`](#sentences), [`| words`](#words), [`prose.paragraphs`](note-and-collection-fields.md#prose-counts-and-pacing-prose).

---

## `| sentences`

Segments a string (or array of strings) into trimmed non-empty sentences (`string[]`) using `Intl.Segmenter` in your active `@language` while ignoring decorative [`| icon`](#icon) and sparkline spans.

```text
{{ <textOrArray> | sentences }}
```

- **Input, output, and limits:** Takes zero arguments; returns `[]` on `null` or empty text. Synchronous across all surfaces.

````markdown
```rhizome
{{ "Fog lifted at dawn. The pier stood quiet." | sentences | size }}
```
````

**Rendered output:**

```markdown
2
```

**See also:** [`| paragraphs`](#paragraphs), [`| words`](#words), [`prose.sentences`](note-and-collection-fields.md#prose-counts-and-pacing-prose).

---

## `| words`

Extracts word-like tokens (`string[]`) from a string (or array of strings) using `Intl.Segmenter` in your active `@language`—treating contractions (`"don't"`) as `1` word, unwrapping colored `==🔴...==` highlights and [`| smallcaps`](formatting-and-typography.md#smallcaps) text, and ignoring decorative [`| icon`](#icon) or sparkline HTML.

```text
{{ <textOrArray> | words }}
```

- **Input, output, and limits:** Takes zero arguments (`text | words | size` counts words on arbitrary strings; for indexed whole-note word counts without disk reads, read [`prose.words`](note-and-collection-fields.md#prose-counts-and-pacing-prose) instead). Synchronous across all surfaces.

````markdown
```rhizome
{{ "Don't forget ==🟡the harbor chart==!" | words | size }}
```
````

**Rendered output:**

```markdown
5
```

**See also:** [`prose.words`](note-and-collection-fields.md#prose-counts-and-pacing-prose), [`| sentences`](#sentences), [`| paragraphs`](#paragraphs).
