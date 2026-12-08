---
◊Rhizome:
  "001": "Do not index or query."
---

# Template Syntax

Rhizome templates combine **LiquidJS `10.31.0`** control flow and filters with Rhizome's four-valued data model (`this`, `query.<name>`, `.prop`, `.(<Classifier>)`), 9-unit temporal durations, isolated partials (`{% render %}`), and shared-scope layouts (`{% layout %}` / `{% block %}`).

See [[Reference/Filter Syntax|Filter Syntax]] for `{% query %}` filter grammar and [[Explanation/Four-Valued Logic|Four-Valued Logic]] for Open-World vs. Closed-World truth tables.

---

## 1. Execution Context & Namespaces

### Reserved Root Keywords (`this` and `query`)

- **`this`:** Read-only `VaultQueryMatch` snapshot of the hosting note (`this.file.basename`, `this.tags`, `this.properties.status`, `this.(rating > clarity)`). When no host note exists (or a pinned `from "<path>"` note is missing on disk), `this` resolves to an empty `NULL_MATCH_PROTO` snapshot (`this.file == null`, empty collections, and `{}` properties).
- **`query`:** Frozen map of `{% query <name> %}` result arrays (`query.tasks`, `query.projects | size`).
- **Unshadowable keywords:** `this` and `query` are reserved keywords and cannot be overwritten by `{% assign %}`, `{% capture %}`, `{% for %}`, `{% render %}` arguments, `{% query %}` names, or unquoted `as` aliases, nor shadowed by item keys inside collection pipes (`| where:`, `| map:`, `| pick:`, `| sort:`).
- **Frontmatter keys named `this` or `query`:** User frontmatter properties literally named `this` or `query` remain accessible via `.this` / `.query` or `properties.this` / `properties.query` (and can be projected with quoted `as "this"` / `as "query"`).

### Read-Only `@*` Runtime Globals

All `@`-prefixed identifiers are read-only system values:

| Global                                                                                                 | Description                                                                                                        |
| :----------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------- |
| `@now`, `@today`, `@yesterday`, `@tomorrow`, `@thisweek`, `@thismonth`, `@thisquarter`, `@thisyear`, … | Relative temporal `TemporalDrop` anchors evaluated at the render's pinned reference timestamp.                     |
| `@vault`, `@tz`, `@language`, `@platform.*`                                                            | Active vault name, IANA timezone, UI locale, and platform booleans (`isDesktop`, `isMobile`, …).                   |
| `@trigger`, `@template`, `@target`, `@frontmatter`                                                     | Active execution mode (`"dynamicCodeblock"`, `"newNote"`, `"atCursor"`), template file, and staged note state.     |
| `@loop`                                                                                                | Loop iteration metadata inside `{% for %}` (`index`, `index0`, `rindex`, `first`, `last`, `length`, `parentloop`). |
| `@item`                                                                                                | Current element inside collection filter expressions (`\| where:`, `\| map:`, `\| pick:`, `\| agg:`).              |
| `@input`                                                                                               | Collected user values from interactive `{% prompt %}` / `{% suggest %}` tags (`{}` in reactive previews).          |

> [!NOTE] Retired `@this` and `@query` Sigils
> Legacy `@this` and `@query` are rejected in Pass 1 with fix-it hints (`Use 'this' instead of '@this'`; `Use 'query.<name>' instead of '@query.<name>'`). Relative temporal anchors such as `@thisweek`, `@thismonth`, `@thisquarter`, `@thisyear`, and `@thisday` keep their `@` prefix.

---

## 2. Codeblock Fences & `from "<path>"` Host Pinning

Rhizome handles two fenced codeblock flavors — `rhizome` (live rendered output) and `rhizome-sample` (two-region authoring workbench with `Sample preview` and `Explain Plan` callouts):

````markdown
```rhizome
{%- query open_tasks -%}
  #task and links -> this and not tasks.done
{%- endquery -%}
{{ query.open_tasks | list: (@item | wikilink) }}
```
````

### Opening Fence Options

````ebnf
OpeningFence ::= ("```" | "~~~") ("rhizome" | "rhizome-sample") (TabMode | FromClause)*
TabMode      ::= "active" | "closed"
FromClause   ::= "from" ('"' VaultRelativePath '"' | "'" VaultRelativePath "'")
````

- **`from "<vault-relative-path>"`:** Pins `this` (both in `{% query %}` and in Liquid expressions) to the specified vault note instead of the note physically containing the codeblock.
  - `.md` is appended automatically if omitted (`from "Projects/Alpha"` normalizes to `"Projects/Alpha.md"`).
  - Empty paths, `.` / `..` traversal segments, and vault configuration paths (`.obsidian/...`) fail Pass 1 (`TEMPLATE_SYNTAX_ERROR`).
  - Combining `from "<path>"` on a fence with `{% target %}` inside the block (or its partials/layouts) fails Pass 1 (`TEMPLATE_SYNTAX_ERROR`).
  - Inside `templatesFolder`, `from "<path>"` disables simulated `"newNote"` preview mode, displays a `From: <path>` pill in `rhizome-sample`, and warns in `Template Explain Plan` when `<path>` does not yet exist on disk.
  - Renaming a note on disk never mutates a static `from "<path>"` fence: renaming the target away transitions `this` to the empty snapshot (`this.file == null`), and creating or renaming a note to `<path>` hydrates `this` live.
- **`active` / `closed`:** Controls post-creation tab focus for one-time `newNote` template blocks (defaulting to background tab creation when omitted).

---

## 3. Inline `◊` Expressions

Inline code spans beginning with `◊ ` evaluate a single filtered Liquid expression against the hosting note's `this` context in both Reading mode and Live Preview:

```markdown
Current status: `◊ this.properties.status | upper`
Backlinks: `◊ this.backlinks | size`
```

- Inline expressions have full access to `this.*`, `@*` globals, and pure formatting/shaping filters, while `query` is always `{}` (referencing `query.*` in an inline span emits `INLINE_QUERY_SCOPE_UNAVAILABLE`).

---

## 4. Supported Tags, Scripts, & Comments

| Construct                                                                   | Purpose                                                                                                                                                                       |
| :-------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{% query <name> [, cutoff: <Expr>] %}...{% endquery %}`                    | Declares a named vault query bound to `query.<name>` (default cutoff `5,000`; `cutoff: 0` disables truncation).                                                               |
| `{% if %} / {% elsif %} / {% else %} / {% endif %}`                         | Four-valued conditional branching (`not (...)` replaces retired `{% unless %}`).                                                                                              |
| `{% case %} / {% when %} / {% endcase %}`                                   | Multi-way equality dispatch.                                                                                                                                                  |
| `{% for <var> in <Expr> %}...{% endfor %}`                                  | Iteration with `@loop` metadata, `{% break %}`, and `{% continue %}`.                                                                                                         |
| `{% assign <var> = <Expr> %}` / `{% capture <var> %}...{% endcapture %}`    | Binds local variables in the current scope.                                                                                                                                   |
| `{% echo <Expr> %}`                                                         | Outputs a filtered expression (especially inside `{% rhizome ... %}` script tags).                                                                                            |
| `{% render "partial", key: <Expr> %}`                                       | Renders `partials/<name>.md` in an isolated variable scope (`this`, `query`, and `@*` globals stay shared).                                                                   |
| `{% layout "frame", key: <Expr> %}` / `{% block <name> %}...{% endblock %}` | Wraps output in `layouts/<name>.md` sharing outer variables. Reading `@input.*` outside `{% block %}` under an interactive layout emits `LAYOUT_INPUT_OUTSIDE_BLOCK_WARNING`. |
| `{% heading <level\|"demote"\|"promote"> %}...{% endheading %}`             | Shifts nested `\| heading` output relative to the hosting section's Markdown heading depth.                                                                                   |
| `{% target <Expr> [, mode: <Expr>] %}` / `{% frontmatter <ArgList> %}`      | Stages output note path (`@target`) and YAML frontmatter (`@frontmatter`), updating virtual `this` in `"newNote"` mode.                                                       |
| `{% raw %}...{% endraw %}`                                                  | Emits template delimiters verbatim without evaluation.                                                                                                                        |
| `{% # ... %}`                                                               | Inline comment across templates and `{% query %}` blocks (`# ...` lines inside `{% rhizome ... %}`).                                                                          |
| `{% rhizome ... %}`                                                         | Multi-line tagless script block supporting `assign`, `echo`, `if`/`for`/`case`, `render`, `target`, `frontmatter`, `query ... endquery`, and `#` line comments.               |

### Retired Liquid Constructs

Rhizome rejects legacy Liquid constructs in Pass 1 with targeted fix-it hints:

- `{% unless %}` → use `{% if not (...) %}`.
- `{% comment %}...{% endcomment %}` (and `comment ... endcomment` inside `{% rhizome %}` or `{% query %}`) → use `{% # ... %}` (or `# ...` lines inside `{% rhizome %}`).
- `{% render "card", for: items as item %}` and `as` on `{% render %}` → wrap `{% render "card", item: item %}` inside `{% for item in items %}...{% endfor %}`.
- `{% include %}` → use `{% render %}`; `{% liquid %}` → use `{% rhizome %}`; `{% cycle %}`, `{% tablerow %}`, `{% increment %}`, and `{% decrement %}` → use `{% for %}` with `@loop` and `{% assign %}` arithmetic.
