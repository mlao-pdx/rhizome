---
◊Rhizome:
  "001": "Do not index or query."
---

# Inline Properties

Rhizome indexes structured metadata written directly inside Markdown prose using three native carriers (`single`, `pair`, and `bare`), recognizes standalone template `PositionMarkers`, and preserves read-only compatibility with legacy Dataview inline fields.

For the rationale behind comment-delimited carriers, see [[Explanation/Reading-Mode Zero-Leak Carriers|Reading-Mode Zero-Leak Carriers]]. For header syntax before `::`, see [[Reference/Classifier Algebra|Classifier Algebra]].

---

## 1. Property Carriers & PositionMarkers

| Form               | Syntax                                            | Reading Mode & PDF Visibility          | Live Preview Role                              |
| :----------------- | :------------------------------------------------ | :------------------------------------- | :--------------------------------------------- |
| **Single (`.`)**   | `%%.classifier:: value%%`                         | Completely hidden                      | Quiet inline metadata                          |
| **Single (`!`)**   | `%%!classifier:: value%%`                         | Completely hidden                      | Visible inline property pill/badge             |
| **Pair (`~`)**     | `%%~classifier::%%visible prose%%%%`              | Wrapper comments hidden; prose visible | Annotates visible sentence spans in place      |
| **Bare list**      | `- classifier:: value`                            | Rendered as normal Markdown list item  | Unordered non-task list metadata               |
| **PositionMarker** | `%% ◊append — log %%` / `%%! ◊prepend — inbox %%` | Completely hidden                      | Marks one-time template insertion anchor lines |

### Single (`.` and `!`)

- Must open with `%%.` or `%%!` with **no space** after `%%` (`%% .k:: v%%` is a plain comment) and close with `%%` on the **same line**.
- Everything after the leftmost unescaped `::` up to the closing `%%` forms the raw content.
- Because Obsidian closes a comment on the **first two `%` characters** of any `%%` run, write values ending in `%` with a trailing space (`%%.progress:: 50% %%`), which trims cleanly to `"50%"`.

### Pair (`~`)

- Opens with `%%~classifier::%%` (zero characters—not even spaces—are allowed between `::` and the header's closing `%%`, which otherwise reports `text-after-header`).
- Closes on the **same line** with either an empty comment `%%%%` or a tilde closer `%%~label%%` (for example, `%%~ch1%%` in [[Examples/Book - Thinking in Systems|Thinking in Systems]]).
- To prevent an unclosed `~` property from accidentally swallowing a second `~` property later on the same line, a closer comment that itself matches a valid `%%~...::%%` header is rejected (`bad-closer`).

### Bare List Properties

- Recognized on unordered list lines (`- `, `* `, or `+ `, optionally preceded by spaces, tabs, and `>` blockquote markers) that are **not** task items (`- [ ] `, `- [x] `).
- Rejected silently (as ordinary list text with zero diagnostics) if:
  1. The classifier starts inside inline code (`` - `k:: v` ``),
  2. The classifier contains an unescaped `%%` comment opener,
  3. The classifier contains an unescaped `[` (so `- Review [due:: Friday]` falls through to legacy Dataview scanning instead of capturing `Review [due` as a bare key), or
  4. `classify()` or `::` scanning fails.
- Escape one colon (`- ratio\:: 3:1`) to keep an unordered list line as plain text.

### Standalone `PositionMarkers` (`◊prepend` / `◊append`)

```markdown
%% ◊prepend %%
%%. ◊prepend — inbox items %%
%%! ◊append — log %%
```

- Recognized on standalone lines (`0..3` leading spaces `U+0020` before `%%`, optional `.` or `!` visibility sigil, optional spaces/tabs, `◊prepend` or `◊append`, optional label, and only trailing spaces/tabs after `%%`).
- Emits a structural `PositionMarker` token with **zero** property index entries and **zero** lint errors.
- Placing a `PositionMarker` mid-line alongside other text or indenting it by `>= 4` columns reports `mid-line-position-marker`; misspelling the directive (such as `%% ◊apend %%`) reports `invalid-position-marker`. An unsigiled `%% ◊ section divider %%` with whitespace right after `◊` is treated as a plain decorative comment.

---

## 2. Unified Scanner & Excluded Ranges

Before recognizing properties or `PositionMarkers`, Rhizome scans each note in a single left-to-right pass that matches Obsidian 1.14's parser:

1. **YAML Frontmatter:** Closed `---` ... `---` / `...` block starting on line 1.
2. **Fenced Code Blocks:** `>= 3` backticks or tildes up to a matching closing fence of at least equal length.
3. **Indented Code Blocks:** Lines indented by `>= 4` columns (`4` spaces or `\t`) following a blank line outside list/blockquote continuations. Excluding indented code guarantees Rhizome never treats literal `%%` inside code blocks as hidden comments.
4. **Inline Code Spans:** Matching runs of `N` backticks on the same line.
5. **Multi-Line Block Comments:**
   - **Plain block comments** (`0..3` leading spaces before line-starting `%%` with no same-line closer) run across blank lines to the next `%%` or EOF.
   - **Container block comments** (`>` blockquote or list markers before line-starting `%%` with no same-line closer) end at the next `%%` **or** immediately before the first blank line, whichever comes first.

In `Normal` prose state, an odd number of backslashes before `%` (`\%`) escapes the percent sign as literal text (`\%%.k:: v%%` is plain text). Once a comment opens, its closing `%%` is matched purely textually—neither `\%%` nor backticks delay closure.

---

## 3. Value Normalization, Tag Attribution, & Dataview Fallback

### Null Normalization

Raw content is trimmed of leading and trailing spaces (`U+0020`) and tabs (`U+0009`). Empty content (`""`) and exact case-sensitive `null`, `Null`, or `NULL` normalize to `null` (`VACUOUS` in Open-World queries). Strings such as `"~"` and `"nil"` remain literal text.

### Tag Containment Attribution & `\#` Unescaping

1. **Tag attribution:** Any Obsidian-recognized `#tag` whose character span lies completely inside a property's content range (for example, `%%!milestone:: Beta Freeze #release/q4%%` in [[Examples/Project Atlas|Project Atlas]]) is attributed to that property occurrence (`location.tags`) **and** excised (along with immediately preceding spaces/tabs) from the property's scalar value (`"Beta Freeze"`).
2. **Tag-escape unescaping:** Odd-backslash `\#` sequences inside property content unescape (`\#` → `#`, `\\\#` → `\#`), so `%%.ticket:: Issue \#42%%` in [[Examples/Project Borealis|Project Borealis]] indexes with value `"Issue #42"` and zero tag pollution.

### Legacy Dataview Fallback

On plain-text segments remaining outside excluded ranges and outside all `%%...%%` comments, Rhizome reads non-nesting `[key:: value]` (excluding `[[WikiLink::Title]]`) and `(key:: value)` fields with `contexts: []` and `source: "dataview"`.

---

## 4. Parser Failure Diagnostics

Malformed sigiled comments (`%%.`, `%%!`, `%%~`) and malformed `PositionMarkers` outside excluded ranges report structured editor diagnostics without corrupting surrounding prose:

- `unclosed` — Comment has no closing `%%` on the same line.
- `no-assignment` — Missing unescaped `::` inside `single` or `pair` header.
- `control-character` — Classifier or marker contains a `Cc` control character.
- `invalid-classifier` — Header before `::` failed `classify()` (unmatched paren, trailing `\`, `> 32` outcomes, or empty result).
- `text-after-header` — Characters appear between `::` and `%%` in `%%~classifier::%%`.
- `no-closer` / `bad-closer` — `~` pair property lacks a valid same-line `%%%%` or `%%~...%%` closer.
- `invalid-position-marker` / `mid-line-position-marker` — Unknown `◊` directive or non-standalone marker placement.
