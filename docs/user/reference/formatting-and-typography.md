# Formatting and typography

Rhizome provides null-safe inline text-mark filters, mode-aware small caps, non-breaking phrase glue, centered header banners, and Chicago Manual of Style (CMoS) prose typography for live dashboards, one-time note templates, and compiled manuscripts. When writing static Markdown prose, type `*italic*`, `**bold**`, `==highlight==`, and `~~strikethrough~~` directly; use the filters below inside expressions, [`| pick`](filters-reshape-and-content.md#pick) / [`| table`](filters-render-and-charts.md#table) projections, and [`| choose`](filters-dates-numbers-and-math.md#choose) branches. Browse every filter alphabetically in the [A–Z lookup index](lookup-index.md).

> [!NOTE]
> Rhizome intentionally omits an underline filter so one-time templates never write raw `<u>` HTML tags into vault notes.

---

## `| highlight`

Wraps non-empty text in standard Obsidian `==...==` highlight markers—optionally prefixed with one of six circle-emoji color tokens—while returning `""` on `null`, missing, or blank inputs so empty `====` markers never appear.

```text
{{ <textExpr> | highlight }}
{{ <textExpr> | highlight: color: "<red | orange | yellow | green | blue | purple>" }}
```

- **Input, output, and `color:` options:**
  - Accepts any string or scalar (`null`, missing, or whitespace-only strings return `""`).
  - `color:` _(optional):_ `"red"` (`==🔴...==`), `"orange"` (`==🟠...==`), `"yellow"` (`==🟡...==`), `"green"` (`==🟢...==`), `"blue"` (`==🔵...==`), or `"purple"` (`==🟣...==`). Re-applying `| highlight: color: "green"` to `"==🔴Draft=="` replaces the leading circle cleanly (`"==🟢Draft=="`).
  - Unrecognized dynamic `color:` strings fall back to plain `==...==` and emit a `Things to Check` warning in `rhizome-sample`.
  - Word counts ([`| words`](filters-links-and-text.md#words), `prose.words`) and unlinked `mentions` ignore `==` delimiters and the leading color circle automatically; strip highlights for clean export with [`| content: exclude: ["highlights"]`](filters-reshape-and-content.md#content).
- **Surfaces and limits:** Available across codeblocks, inline `` `◊ ...` `` expressions, and nested filter expressions. Produces pure Markdown with zero HTML `<mark>` or `<span>` tags.

````markdown
```rhizome
{{ "API review" | highlight: color: "red" }} · {{ null | highlight }}
```
````

**Rendered output:**

```markdown
==🔴API review== ·
```

**See also:** [`| italic`](#italic), [`| bold`](#bold), [`| strike`](#strike), [`| content`](filters-reshape-and-content.md#content).

---

## `| italic`

Wraps non-empty text in `*...*` Markdown emphasis markers, returning `""` when the input is `null`, missing, or blank (`| emphasis` is an exact alias).

```text
{{ <textExpr> | italic }}
```

- **Input, output, and limits:** Takes zero arguments. Trims nothing on interior characters, returns `""` on blank/`null` inputs instead of empty `**`, and works across codeblocks, inline `` `◊ ...` `` spans, and nested filter closures.

````markdown
```rhizome
{{ "In progress" | italic }}
```
````

**Rendered output:**

```markdown
*In progress*
```

**See also:** [`| emphasis`](#emphasis), [`| bold`](#bold), [`| highlight`](#highlight).

---

## `| emphasis`

Alias for [`| italic`](#italic) that wraps non-empty text in `*...*` Markdown emphasis markers and returns `""` on `null`, missing, or blank inputs.

```text
{{ <textExpr> | emphasis }}
```

- **Input, output, and limits:** Identical zero-argument signature, blank-input safety, and surface availability as [`| italic`](#italic).

````markdown
```rhizome
{{ "Field note" | emphasis }}
```
````

**Rendered output:**

```markdown
*Field note*
```

**See also:** [`| italic`](#italic), [`| strong`](#strong).

---

## `| bold`

Wraps non-empty text in `**...**` Markdown strong-emphasis markers, returning `""` when the input is `null`, missing, or blank (`| strong` is an exact alias).

```text
{{ <textExpr> | bold }}
```

- **Input, output, and limits:** Takes zero arguments. Returns `""` on `null` or whitespace-only strings instead of leaving `****` behind, and works across all expression surfaces.

````markdown
```rhizome
{{ "Blocked" | bold }}
```
````

**Rendered output:**

```markdown
**Blocked**
```

**See also:** [`| strong`](#strong), [`| italic`](#italic), [`| strike`](#strike).

---

## `| strong`

Alias for [`| bold`](#bold) that wraps non-empty text in `**...**` Markdown strong-emphasis markers and returns `""` on `null`, missing, or blank inputs.

```text
{{ <textExpr> | strong }}
```

- **Input, output, and limits:** Identical zero-argument signature, blank-input safety, and surface availability as [`| bold`](#bold).

````markdown
```rhizome
{{ "Milestone 1" | strong }}
```
````

**Rendered output:**

```markdown
**Milestone 1**
```

**See also:** [`| bold`](#bold), [`| emphasis`](#emphasis).

---

## `| strike`

Wraps non-empty text in `~~...~~` Markdown strikethrough markers, returning `""` when the input is `null`, missing, or blank.

```text
{{ <textExpr> | strike }}
```

- **Input, output, and limits:** Takes zero arguments (`| strikethrough` is retired with a 1-click quick fix to `| strike`). Available across codeblocks, inline `` `◊ ...` `` spans, and nested filter expressions.

````markdown
```rhizome
{{ "Deferred scope" | strike }}
```
````

**Rendered output:**

```markdown
~~Deferred scope~~
```

**See also:** [`| highlight`](#highlight), [`| italic`](#italic), [`| bold`](#bold).

---

## `| smallcaps`

Formats non-empty text as small capitals—rendering a theme-styled `.rhizome-smallcaps` span (`120%` `all-small-caps`) in live views and emitting a portable `` `◊ "<text>" | smallcaps` `` inline expression during one-time template runs.

```text
{{ <textExpr> | smallcaps }}
{{ <acronymsOrEras> | lower | smallcaps }}
```

- **Input, output, and behavior:**
  - Returns `""` when `<textExpr>` is `null`, missing, or blank.
  - Pipe [`| lower`](filters-links-and-text.md#lower) before `| smallcaps` (`{{ "320 BCE" | lower | smallcaps }}`) when source text is uppercase so uniform small caps preserve lowercase underlying characters for downstream Word/Vellum exports.
  - Counted accurately as normal words by [`| words`](filters-links-and-text.md#words) and `prose.words`.
- **Surfaces and limits:** Takes zero arguments; works across live codeblocks, one-time templates (auto-escaping `|` as `\|` inside Markdown tables), inline `` `◊ ...` `` spans, and nested filter closures.

````markdown
```rhizome
Founded in {{ "320 BCE" | lower | smallcaps }} under {{ "Lord Commander" | smallcaps }}.
```
````

**Rendered output** (in a one-time template):

```markdown
Founded in `◊ "320 bce" | smallcaps` under `◊ "Lord Commander" | smallcaps`.
```

**See also:** [`| lower`](filters-links-and-text.md#lower), [`| nowrap`](#nowrap), [`| typography`](#typography).

---

## `| nowrap`

Replaces spaces and tabs outside HTML tags with non-breaking spaces (`\u00A0`) so short labels, measurements, or icon-plus-label pairs never wrap mid-phrase across lines.

```text
{{ <textExpr> | nowrap }}
```

- **Input, output, and limits:** Takes zero arguments; returns `""` on `null` or empty input. Preserves spaces inside HTML tag attributes (such as rendered [`| icon`](filters-links-and-text.md#icon) spans) untouched. Works across codeblocks, inline `` `◊ ...` `` spans, and nested filter expressions.

````markdown
```rhizome
{{ ("star" | icon: color: "accent") | append: " Featured" | nowrap }} — {{ "100 km/h" | nowrap }}
```
````

**Rendered output** (with `\u00A0` non-breaking spaces):

```text
[star icon] Featured — 100 km/h
```

**See also:** [`| icon`](filters-links-and-text.md#icon), [`| typography`](#typography).

---

## `| banner`

Joins a string or array of lines into a single centered header block—rendering `<div class="rhizome-banner">` in live views and `<center>...</center>` Markdown in one-time templates while skipping blank or `null` lines cleanly.

```text
{{ [<line1>, <line2>, ...] | banner }}
{{ "Line one\nLine two" | banner }}
```

- **Input, output, and behavior:**
  - Accepts an array of strings/scalars or a multi-line string; `null`, missing, and whitespace-only lines are dropped without leaving double `<br><br>` gaps when an optional subtitle is absent. Returns `""` if all lines are blank.
- **Surfaces and limits:** Takes zero arguments. **Codeblock-level only**—disallowed inside inline `` `◊ ...` `` expressions and inside synchronous item-filter closures (`where:`, `map:`, `pick:`, `sort:`, etc.).

````markdown
```rhizome
{{ [
     ("book-open" | icon: size: 2, color: "muted"),
     "**The Northern Reach**",
     (this.properties.subtitle | italic)
   ] | banner }}
```
````

**Rendered output** (one-time template when `subtitle` is `"Book One"`):

```markdown
<center>

`◊ "book-open" | icon: size: 2, color: "muted"`<br>**The Northern Reach**<br>*Book One*

</center>
```

**See also:** [`| heading`](filters-render-and-charts.md#heading), [`| icon`](filters-links-and-text.md#icon).

---

## `| typography`

Applies Chicago Manual of Style (CMoS) micro-typography—curly quotes, measurement primes (`6′2″`), worldbuilding apostrophes (`’Alia`), em/2-em/3-em/en-dashes, non-breaking ellipses, non-breaking spaces, canonical `* * *` scene breaks, and spacing cleanup—while leaving code, math, comments, URLs, embeds, and link targets untouched.

```text
{{ <proseExpr> | typography }}
{{ <proseExpr> | typography: quotes: "<preset>", ellipsis: "<preset>", dashes: "<preset>", nbsp: <boolOrList>, hairspace: <bool>, markdown: <bool> }}
```

### Options and `rhizome.typography.*` house-style defaults

Exporting `rhizome.typography.<key>` in any top-level [`{% export %}`](exports-and-imports.md#export) block sets your vault-wide house style; per-call named options override that house style for one pipeline:

| Option / `rhizome.typography.<key>` | Default    | Accepted values and behavior                                                                                                                                                                                                                                                            |
| :---------------------------------- | :--------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `quotes`                            | `"double"` | `"double"` / `"curly"` (`“...”` and `‘...’`), `"single"` (`‘...’` and `“...”`), `"guillemets"` (`« ... »` and `“...”`), `"german"` (`„...“` and `‚...‘`), `"straight"` / `false` (straight quotes, keep primes), `"none"`, or a 4-string `["open1", "close1", "open2", "close2"]` list. |
| `ellipsis`                          | `"cmos"`   | `"cmos"` (three non-breaking periods `.\u00A0.\u00A0.` and four-dot `.\u00A0.\u00A0.\u00A0.`), `"unicode"` / `"compact"` (`…`), `"ascii"` (`...`), or `"none"` / `false`.                                                                                                               |
| `dashes`                            | `"cmos"`   | `"cmos"` (closed `—`, 2-em `⸺` from `----`, 3-em `⸻` from `------`, and numeric en-dash `1914–1918`), `"spaced-em"` / `"spaced"` (`\u00A0— `), `"endash"` (`\u00A0– `), or `"none"` / `false`.                                                                                          |
| `nbsp`                              | `true`     | `true` (CMoS titles `Mr.\u00A0Smith`, initials `J.\u00A0R.\u00A0R.\u00A0Tolkien`, designators `Chapter\u00A012` / `p.\u00A042`, and units `10\u00A0km`), `false`, or a list of space-sided strings (include unquoted `true` first to keep CMoS defaults, e.g. `[true, "Ser ", " II"]`). |
| `hairspace`                         | `false`    | `true` or `false` — inserts a narrow non-breaking space (`\u202F`) around closed `—` dashes and between adjacent nested quotation marks (`“ ‘Run!’ ”`).                                                                                                                                 |
| `markdown`                          | `true`     | `true` or `false` — normalizes standalone `***`, `---`, and `___` scene breaks to `* * *` (dropping breaks at the top, bottom, or adjacent to headings), collapses double spaces after sentences, and normalizes blank lines.                                                           |

- **Protected spans and link aliases:** Never alters YAML frontmatter, fenced/indented/inline code, `$...$` / `$$...$$` math, `%%...%%` / `<!--...-->` comments, HTML attributes, URLs, `![[...]]` embeds, or `[[Target|Alias]]` target paths (unaliased `[[My--Note]]` expands automatically to `[[My--Note|My—Note]]`).
- **Surfaces and limits:** Synchronous; works in codeblocks, inline `` `◊ ...` `` spans, and nested item expressions. Truly unclosed dialogue quotes surface a `Things to Check` warning in `rhizome-sample`. Honors the active render output budget.

**Note: `Style Sheet.md`** (exporting `[true, "Ser ", " II"] as rhizome.typography.nbsp`) and **Note: `Scenes/01 Arrival.md`** (`tags: [scene]`):

````markdown
```rhizome
{{ '"Wait"--Ser Duncan II paused at 6\'2" tall--"is it ready..."' | typography }}
```
````

**Rendered output:**

```markdown
“Wait”—Ser Duncan II paused at 6′2″ tall—“is it ready . . .”
```

**See also:** [`| content`](filters-reshape-and-content.md#content), [Reserved `rhizome.*` system namespace](exports-and-imports.md#reserved-rhizome-system-namespace), [House style](glossary.md#house-style).
