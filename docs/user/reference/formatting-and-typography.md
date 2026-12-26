# Formatting and typography

Rhizome provides inline text-mark filters, centered header banners, and Chicago Manual of Style (CMoS) prose typography for live dashboards, one-time note templates, and compiled manuscripts.

---

## Inline text marks (`| highlight`, `| emphasis` / `| italic`, `| strong` / `| bold`, `| strike`)

When you write static Markdown prose, type `*italic*`, `**bold**`, `==highlight==`, and `~~strikethrough~~` directly. Use the filter forms inside expressions, `| pick` / `| table` projections, `| choose:` branches, and string arrays—every inline filter returns `""` when its input is missing, `null`, or blank instead of leaving empty `****` or `====` markers behind.

| Filter                     | Syntax                                   | Output on `"Draft"` | Missing / blank input |
| :------------------------- | :--------------------------------------- | :------------------ | :-------------------- |
| `\| highlight`             | `text \| highlight [: color: "<color>"]` | `==Draft==`         | `""`                  |
| `\| emphasis`, `\| italic` | `text \| italic`                         | `*Draft*`           | `""`                  |
| `\| strong`, `\| bold`     | `text \| bold`                           | `**Draft**`         | `""`                  |
| `\| strike`                | `text \| strike`                         | `~~Draft~~`         | `""`                  |

> [!NOTE]
> Rhizome omits an underline filter so one-time templates never write raw `<u>` HTML tags into vault notes.

### Colored highlights (`| highlight: color: ...`)

`| highlight` supports six native circle-emoji color prefixes (`"red"`, `"orange"`, `"yellow"`, `"green"`, `"blue"`, `"purple"`) inside standard Obsidian `==...==` marks, producing zero HTML `<span>` or `<mark>` tags on disk:

| `color:` value | Output on `"Check timeline"` |
| :------------- | :--------------------------- |
| _(omitted)_    | `==Check timeline==`         |
| `"red"`        | `==🔴Check timeline==`       |
| `"orange"`     | `==🟠Check timeline==`       |
| `"yellow"`     | `==🟡Check timeline==`       |
| `"green"`      | `==🟢Check timeline==`       |
| `"blue"`       | `==🔵Check timeline==`       |
| `"purple"`     | `==🟣Check timeline==`       |

- Re-applying `| highlight: color: "green"` to `"==🔴Draft=="` replaces the leading circle cleanly (`"==🟢Draft=="`).
- Word counts (`| words`, `prose.words`, `prose.sentences`) and unlinked `mentions` ignore the `==` delimiters and leading color circle automatically.
- To strip all plain and colored highlights when compiling a clean submission draft, pass `exclude: ["highlights"]` to [`| content`](template-filters.md#note-content-and-manuscript-cleanup-content).
- If a dynamic `color:` expression evaluates to an unrecognized color name at runtime, Rhizome renders a plain `==...==` highlight and adds a warning under **Things to Check** in `rhizome-sample`.

````markdown
```rhizome
{%- query tasks -%}
  #project
{%- endquery -%}
{{ query.tasks
   | pick:
       (@item | wikilink) as Project,
       (.blocker | highlight: color: "red") as Blocker,
       (.owner | italic) as Owner
   | table }}
```
````

**Rendered output** (for `Projects/Atlas.md` with `blocker: "API review"`, `owner: null`):

```markdown
| Project                  | Blocker          | Owner |
| ------------------------ | ---------------- | ----- |
| [[Projects/Atlas\|Atlas]]| ==🔴API review== |       |
```

---

## Small caps and non-breaking phrases (`| smallcaps`, `| nowrap`)

`| smallcaps` and `| nowrap` keep abbreviations, eras, titles, and measurements clean across both live views and one-time generated notes.

### Small caps (`| smallcaps`)

**Syntax:**

```text
{{ <text> | smallcaps }}
{{ <acronymsOrEras> | lower | smallcaps }}
```

- **Live views (`rhizome`, `rhizome-sample`, inline `◊`):** Renders `<span class="rhizome-smallcaps">...</span>` styled at `120%` `all-small-caps` with your active Obsidian theme font and text color.
- **One-time templates (`isReactive` off):** Writes a compact `` `◊ "<text>" | smallcaps` `` inline expression onto disk (escaping `|` as `\|` automatically inside Markdown pipe tables) so Source mode stays readable and downstream Word/EPUB exports can style small caps cleanly.
- **Uniform eras and acronyms:** Pipe `| lower | smallcaps` (`{{ "BCE" | lower | smallcaps }}`, `{{ "3:00 AM" | lower | smallcaps }}`) when source text is uppercase and you want lowercase text stored inside one-time `` `◊` `` spans for downstream `.docx` `<w:smallCaps/>` export.
- **Word counts:** Both live `.rhizome-smallcaps` spans and one-time `` `◊ "..." | smallcaps` `` expressions count their inner words accurately in `| words` and `prose.words`.

````markdown
```rhizome
Founded in {{ "320 BCE" | lower | smallcaps }} under {{ "Lord Commander" | smallcaps }}.
```
````

### Non-breaking spaces (`| nowrap`)

**Syntax:**

```text
{{ <text> | nowrap }}
```

Replaces spaces and tabs outside HTML tags with non-breaking spaces (`\u00A0`) so short labels, measurements, or icon-plus-label pairs stay together on one line:

````markdown
```rhizome
{{ ("star" | icon: color: "accent") | append: " Featured release" | nowrap }} — {{ "100 km/h" | nowrap }}
```
````

---

## Centered block headers (`| banner`)

`| banner` joins non-empty lines into a centered title or chapter header block inside `rhizome` and `rhizome-sample` codeblocks:

**Syntax:**

```text
{{ [<line1>, <line2>, ...] | banner }}
{{ "Line one\nLine two" | banner }}
```

- **Purpose:** Reduces a string or list of lines into a single centered header block for dashboards, title pages, and chapter openers.
- **Missing lines skipped:** Blank, `null`, or missing array items are dropped automatically without leaving empty `<br><br>` gaps when an optional subtitle or tagline is absent.
- **Live vs. one-time output:** Live codeblocks emit a Markdown-rendered `<div class="rhizome-banner">` block; one-time templates emit standard `<center>...</center>` Markdown so generated notes stay centered even if Rhizome is disabled.
- **Constraints:** Takes zero arguments and runs at codeblock level only (not inside inline `` `◊ ...` `` spans or nested item filters such as `| map:`).

````markdown
```rhizome
{{ [
     ("book-open" | icon: size: 3, color: "muted"),
     "**The Northern Reach**",
     (this.properties.subtitle | italic)
   ] | banner }}
```
````

**Rendered output** (in a one-time template when `subtitle` is `"Book One"`):

```markdown
<center>

`◊ "book-open" | icon: size: 3, color: "muted"`<br>**The Northern Reach**<br>*Book One*

</center>
```

---

## Manuscript polish (`| typography` and `rhizome.typography.*`)

`| typography` applies Chicago Manual of Style (CMoS) micro-typography and Markdown cleanup while protecting non-prose regions—YAML frontmatter, fenced and indented code blocks, inline `` `...` `` code spans, `$...$` and `$$...$$` math, `%%...%%` and `<!--...-->` comments, HTML tag attributes, URLs, `[label](url)` link destinations, `![[...]]` embeds, and `[[Target|Alias]]` target paths. When an unaliased `[[My--Note]]` link's display text changes under typography, Rhizome expands it to `[[My--Note|My—Note]]` so the vault link keeps resolving while Reading view displays polished punctuation.

**Syntax:**

```text
{{ <prose> | typography }}
{{ <prose> | typography: quotes: "guillemets", dashes: "spaced-em", nbsp: [true, "Ser ", " II"] }}
```

### Options and `rhizome.typography.*` house-style defaults

Set vault-wide house style once in any top-level `{% export %}` codeblock (for example, in `Style Sheet.md`); per-call options on `| typography:` override the exported house style for that call:

| Option / `rhizome.typography.<key>` | Default    | Accepted values and behavior                                                                                                                                                                                                                                                            |
| :---------------------------------- | :--------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `quotes`                            | `"double"` | `"double"` / `"curly"` (`“...”` and `‘...’`), `"single"` (`‘...’` and `“...”`), `"guillemets"` (`« ... »` and `“...”`), `"german"` (`„...“` and `‚...‘`), `"straight"` / `false` (straight quotes, keep primes), `"none"`, or a 4-string `["open1", "close1", "open2", "close2"]` list. |
| `ellipsis`                          | `"cmos"`   | `"cmos"` (three non-breaking periods `.\u00A0.\u00A0.` and four-dot `.\u00A0.\u00A0.\u00A0.`), `"unicode"` / `"compact"` (`…`), `"ascii"` (`...`), or `"none"` / `false`.                                                                                                               |
| `dashes`                            | `"cmos"`   | `"cmos"` (closed `—`, 2-em `⸺` from `----`, 3-em `⸻` from `------`, and numeric en-dash `1914–1918`), `"spaced-em"` / `"spaced"` (`\u00A0— `), `"endash"` (`\u00A0– `), or `"none"` / `false`.                                                                                          |
| `nbsp`                              | `true`     | `true` (CMoS titles `Mr.\u00A0Smith`, initials `J.\u00A0R.\u00A0R.\u00A0Tolkien`, designators `Chapter\u00A012` / `p.\u00A042`, and units `10\u00A0km`), `false`, or a list of space-sided strings (include unquoted `true` first to keep CMoS defaults).                               |
| `hairspace`                         | `false`    | `true` or `false` — inserts a narrow non-breaking space (`\u202F`) around closed `—` dashes and between adjacent nested quotation marks (`“ ‘Run!’ ”`).                                                                                                                                 |
| `markdown`                          | `true`     | `true` or `false` — normalizes standalone `***`, `---`, and `___` scene breaks to `* * *` (dropping breaks at the top, bottom, or adjacent to headings), collapses double spaces after sentences, and normalizes blank lines.                                                           |

### Dialogue, primes, and worldbuilding names

- **Primes vs. quotes:** Digits followed by `'` or `"` format as measurement primes (`6'2"` becomes `6′2″`, even inside `"He stood 6'2" tall"`).
- **Apostrophes and constructed names:** Contractions (`don’t`), decades (`’90s`), dialect elisions (`’tis`, `’cause`, `rock ’n’ roll`), and worldbuilding names with internal or unmatched initial apostrophes (`Sha’ira`, `’Alia`) emit `’` without inverting single-quote pairing later in the paragraph.
- **Interrupted and multi-paragraph speech:** Action beats (`"Wait"--he reached out--"don't go."` -> `“Wait”—he reached out—“don’t go.”`) and multi-paragraph dialogue (where a paragraph stays unclosed because the next paragraph opens with `"`) curl accurately. Truly unclosed dialogue quotes emit a warning under **Things to Check** in `rhizome-sample`.
- **Space-sided `nbsp` worldbuilding rules:** Where you place the space in each string controls where `\u00A0` binds:
  - Trailing space (`"Ser "`, `"King "`) glues to the **following** word (`Ser\u00A0Duncan`).
  - Leading space (`" II"`, `" gp"`) glues to the **preceding** word or number (`Duncan\u00A0II`, `25\u00A0gp`).
  - Spaces on both sides (`" of "`, `" of House "`) glue **both** sides (`Lady\u00A0Jessica\u00A0of\u00A0House\u00A0Atreides`).

### Vault house-style and manuscript compilation example

**Note: `Style Sheet.md`**

````markdown
```rhizome
{%- export [true, "Ser ", " II", " of House "] as rhizome.typography.nbsp -%}
```
````

**Note: `Scenes/01 Arrival.md`** (`tags: [scene]`)

```markdown
# Arrival

"Wait"--Ser Duncan II paused at 6'2" tall--"is that ==🔴draft note== ready..."

---
```

**Compiled manuscript block:**

````markdown
```rhizome
{%- query scenes -%}
  #scene
{%- endquery -%}
{{ query.scenes
   | sort: file.nnOrder asc
   | content: exclude: ["title", "comments", "properties", "highlights"]
   | typography }}
```
````

**Rendered output** (updating `Style Sheet.md` refreshes open live manuscript blocks and inline `◊ ... | typography` spans automatically):

```markdown
“Wait”—Ser Duncan II paused at 6′2″ tall—“is that draft note ready . . .”
```

**Related:** [Template filters](template-filters.md), [Exports and imports](exports-and-imports.md#reserved-rhizome-system-namespace), [Note and collection fields](note-and-collection-fields.md#custom-note-order-filennorder).
