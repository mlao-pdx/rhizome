# Inline properties

Rhizome indexes metadata written directly inside your note's prose using comment-wrapped properties (`.`, `!`, `~`), bare Markdown list items (`- key:: value`), and legacy Dataview fields (`[key:: value]`), alongside standalone `◊prepend` and `◊append` position markers for templates.

For why Rhizome uses Obsidian comments, see [Why inline properties use comments](../explanation/why-inline-properties-use-comments.md). For Live Preview badges, authoring commands, quick fixes, and the **Inline properties** sidebar, see [Inline property editing and sidebar](inline-property-editing-and-sidebar.md). For adding contexts (`>`) or alternates (`|`) before `::`, see [Classifier syntax](classifier-syntax.md).

---

## Inline property forms and position markers

Rhizome supports four inline property forms depending on whether the metadata should hide behind a badge, stay hidden in prose, annotate a visible sentence, or appear as a normal list bullet, alongside standalone template position markers:

| Form                       | Syntax                            | Reading view & PDF export                    | Editing role                                               |
| :------------------------- | :-------------------------------- | :------------------------------------------- | :--------------------------------------------------------- |
| **Quiet single (`.`)**     | `%%.owner:: Ada Lovelace%%`       | Completely hidden                            | Folds to a subtle `·` badge in Live Preview                |
| **Hidden single (`!`)**    | `%%!milestone:: Beta Freeze%%`    | Completely hidden                            | Hidden in Live Preview (reveal via sidebar or Source mode) |
| **Highlighted pair (`~`)** | `%%~summary::%%Visible prose%%%%` | Wrapper comments hidden; prose stays visible | Annotates a sentence or phrase in place                    |
| **Bare list**              | `- progress:: 75%`                | Visible as a normal bullet item              | Clean list-based note metadata                             |
| **Position marker**        | `%% ◊append — log %%`             | Completely hidden                            | Marks where a template inserts content                     |

### Self-contained example

**Note: `Projects/Atlas.md`**

````markdown
---
status: active
---

# Project Atlas

Lead engineer assigned. %%.owner:: Ada Lovelace%% %%!milestone:: Beta Freeze #release/q4%%

%%~summary::%%Shipped the unified body scanner ahead of schedule.%%%%

- progress:: 75%

```rhizome
- Owner: {{ this.properties.owner }}
- Milestone: {{ this.properties.milestone }}
- Summary: {{ this.properties.summary }}
- Progress: {{ this.properties.progress }}
- Tags: {{ this.tags | join: ", " }}
```
````

**Rendered output in Reading view:**

```markdown
# Project Atlas

Lead engineer assigned.

Shipped the unified body scanner ahead of schedule.

- progress:: 75%

- Owner: Ada Lovelace
- Milestone: Beta Freeze
- Summary: Shipped the unified body scanner ahead of schedule.
- Progress: 75%
- Tags: release/q4
```

---

## Single inline properties

Use `.` (`%%.key:: value%%`) for inline metadata that folds to a subtle `·` badge while editing in Live Preview, and `!` (`%%!key:: value%%`) for metadata that stays hidden in Live Preview until you inspect the [**Inline properties** sidebar](inline-property-editing-and-sidebar.md#inline-properties-sidebar) or Source mode:

```text
%%.<key [> context ...]> :: <value>%%
%%!<key [> context ...]> :: <value>%%
```

- Open with `%%.` or `%%!` with **no space** after `%%`, followed by `key:: value` (or `key > context:: value`), and close with `%%` on the **same line**. (`%% .owner:: Ada%%` with a leading space is treated as a regular Obsidian comment.)
- Parentheses and pipes before `::` stay literal characters in your property name (`%%.Cost (USD):: 50%%`; only `>` acts as a context separator).
- Everything after the first unescaped `::` up to the closing `%%` is trimmed of leading and trailing spaces and tabs, coerced according to [Property types and coercion](property-types-and-coercion.md), and supports `[...]` scalar lists, `~...~` uncertain ranges, and `#tag` attribution.

!!! warning "Values ending with a `%` sign"

    Obsidian closes a comment on the **first two `%` characters** it sees. Write a space between a trailing `%` and the closing `%%`—for example, `%%.progress:: 50% %%`—so the `%` stays inside the comment and indexes cleanly as `"50%"`.

---

## Paired prose properties

Use `~` (`%%~classifier::%%visible text%%%%`) when a visible sentence or phrase inside your paragraph is itself the property value you want to index:

```text
%%~<classifier>::%%<visible prose>%%%%
%%~<classifier>::%%<visible prose>%%~<label>%%
```

- Open with `%%~classifier::%%` (nothing—not even spaces—may appear between `::` and `%%` in the opening tag). Unlike `.`, `!`, and bare list items, `~` headers evaluate full `( ... )` groups and `|` alternates (up to `32` expanded paths per header; see [Classifier syntax](classifier-syntax.md)) so you can tag one visible sentence under multiple contexts at once:
  ```markdown
  %%~highlight > (Chapter 1 | systems)::%%Feedback loops govern long-term system resilience.%%~ch1%%
  ```
- Close on the **same line** with either an empty comment `%%%%` or a labeled `%%~label%%` comment.
- Closing tags cannot themselves look like an opening `%%~...::%%` header, preventing an unclosed `~` tag from accidentally swallowing a second `~` property later on the same line.

---

## Bare list properties

Use a bare list property (`- key:: value`) when you want metadata to remain visible as a normal Markdown bullet in Reading view and PDF exports:

- Written on unordered list lines (`- `, `* `, or `+ `, including inside `>` blockquotes) that are **not** task checkboxes (`- [ ] `).
- Balanced parentheses in property names work directly (`- Cost (USD) > Q1:: 50`).
- Treated as ordinary list text without warnings when:
  - `::` is escaped with a backslash (`- ratio\:: 3:1`),
  - the text before `::` starts inside inline code, contains `%%` or `[`, or has an unclosed `(` at `::` (allowing `- Review [due:: Friday]` and `- (status:: active)` to read as legacy Dataview fields), or
  - the text before `::` has no non-empty key segment.

---

## Position markers

Place a [position marker](glossary.md#position-marker) on its own line (`0–3` leading spaces, optional `.` or `!` sigil, `◊prepend` or `◊append`, and an optional label):

```markdown
%% ◊prepend %%
%%. ◊prepend — inbox %%
%%! ◊append — log %%
```

- Position markers guide one-time template `"prepend"` and `"append"` edits (see [`{% target %}`](one-time-template-tags.md#target)) and do not create property entries in the index.
- An unsigiled comment with a space right after `◊` (such as `%% ◊ section divider %%`) is treated as a decorative comment rather than a marker.

---

## Where Rhizome ignores inline syntax

Matching Obsidian's Markdown parser, Rhizome never scans properties or position markers inside:

1. **YAML frontmatter** (`---` ... `---` at line 1).
2. **Fenced code blocks** (` ``` ` or `~~~`).
3. **Indented code blocks** (lines indented by 4 spaces or a tab after a blank line outside lists and blockquotes).
4. **Inline code spans** (`` `...` ``).
5. **Multi-line `%%` block comments** (lines opening `%%` without a closing `%%` on the same line).

In normal prose, prefix `%` with a backslash (`\%%.owner:: Ada%%`) to display literal `%` characters instead of opening a comment.

---

## Lists, blank values, inline `#tags`, and Dataview fields

Values across frontmatter and inline properties share consistent list, empty-value, `#tag`, and Dataview compatibility rules.

### Inline `[...]` lists and repeated properties

- **Inline `[...]` lists:** Enclose comma-separated numbers, `true`/`false` booleans, `null`, ISO dates/ranges, or quoted strings in `[...]` on any Rhizome inline property (`%%.items:: [42, "notes", 2026-03-01]%%`, `%%.refs:: ["[[Project Atlas]]"]%%`). Bracketed prose that is not a comma-separated scalar list—such as standalone `[[Project Atlas]]` links, `[Smith 2024]` citations, `[label](https://example.com)`, or `` `[1, 2]` `` inline code—stays plain text without losing content.
- **Combining repeated occurrences:** When the same property name appears more than once in a note (matched case-insensitively across YAML frontmatter and inline properties), `note.properties.<key>` keeps the first occurrence's spelling and combines non-empty values in top-to-bottom document order:
  ```markdown
  %%.Cite:: [Smith 2024]%%
  %%.cite:: [Beppie 2026]%%
  ```
  Result on `this.properties.Cite`: `["[Smith 2024]", "[Beppie 2026]"]`.

### Blank and `null` values

Empty values (`%%.owner:: %%`) and case-sensitive `null`, `Null`, or `NULL` normalize to empty (`null`), which behaves as [vacuous](glossary.md#vacuous) in queries. Words such as `"~"` or `"nil"` stay literal text, while `%%.items:: []%%` indexes an empty `[]` list.

### `#tags` inside property values

1. **Automatic tag attribution:** Any `#tag` inside a property's value—such as `%%!milestone:: Beta Freeze #release/q4%%`—is indexed as a note tag **and** trimmed from the property's text value (yielding `"Beta Freeze"`).
2. **Keeping literal `#` characters:** Escape `#` with a backslash (`\#`) when the value is an issue number or label rather than a tag. `%%.ticket:: Issue \#42%%` indexes as `"Issue #42"` without creating a `#42` tag.

### Existing Dataview fields

Outside comments and code blocks, Rhizome reads non-nested `[key:: value]` and `(key:: value)` Dataview inline fields read-only as scalar values (ignoring `[[WikiLink::Title]]` links) so existing notes work in queries without edits.

---

## Troubleshooting malformed inline properties

If a sigiled comment (`%%.`, `%%!`, `%%~`) or position marker is mistyped, Rhizome leaves your surrounding prose untouched and underlines the issue in the editor with one-click quick fixes where available (see [Editor diagnostics and quick fixes](inline-property-editing-and-sidebar.md#editor-diagnostics-and-quick-fixes)):

| Issue                              | Cause and fix                                                                                                                                |
| :--------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------- |
| **Unclosed comment**               | Add a closing `%%` on the same line.                                                                                                         |
| **Missing `::`**                   | Add `::` after the property name (`%%.status:: active%%`), or add a space after `%%` (`%% .note %%`) if you meant to write a plain comment.  |
| **Invalid classifier**             | Provide a non-empty property name before `::`, remove trailing `\`, and on `~` headers balance `( ... )` and keep expansions to 32 or fewer. |
| **Text inside `~` opener**         | Move the property value _after_ the opening `%%~key::%%` comment (`%%~key::%%value%%%%`).                                                    |
| **Missing or invalid `~` closer**  | End a `~` span on the same line with `%%%%` or `%%~label%%`.                                                                                 |
| **Misplaced or misspelled marker** | Put `◊prepend` or `◊append` on its own line with fewer than 4 leading spaces and check spelling.                                             |
