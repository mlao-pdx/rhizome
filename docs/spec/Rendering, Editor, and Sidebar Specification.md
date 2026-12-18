# Inline Property Rendering, Editor, and Sidebar: Specification

## 1. Overview and Core Guarantees

| Form                         | Source Mode | Live Preview (Collapsed)                                        | Live Preview (Revealed / Touched)    | Reading Mode & PDF                |
| :--------------------------- | :---------- | :-------------------------------------------------------------- | :----------------------------------- | :-------------------------------- |
| **`~` (`pair`)**             | Full syntax | Content with dotted underline (not dimmed)                      | Header & closer reveal independently | Content only (native Obsidian)    |
| **`.` (`single`)**           | Full syntax | Interpunct `·` + hover preview tooltip                          | Full syntax                          | Hidden (native Obsidian)          |
| **`!` (`single`)**           | Full syntax | Hidden (single-stop atomic caret)                               | Full syntax                          | Hidden (native Obsidian)          |
| **`bare`**                   | Full syntax | Content with dotted underline (`::` if empty)                   | Nothing hidden                       | Plain list text (native Obsidian) |
| **PositionMarker (`plain`)** | Full syntax | Muted Obsidian comment (or marker badge when plain-collapse on) | Full syntax                          | Hidden (native Obsidian)          |
| **PositionMarker (`.`)**     | Full syntax | Marker badge + hover tooltip (`◊prepend`/`◊append` + note)      | Full syntax                          | Hidden (native Obsidian)          |
| **PositionMarker (`!`)**     | Full syntax | Hidden (single-stop atomic caret; line break preserved)         | Full syntax                          | Hidden (native Obsidian)          |

- **Zero Reading-mode post-processing:** Because `.`, `!`, the header/closer of `~`, and all PositionMarkers are valid Obsidian comments (§3.7 of the Inline spec), Obsidian natively hides them in Reading mode, PDF export, Canvas cards, Hover Previews, and Publish without `registerMarkdownPostProcessor` DOM tree-walking.
- **View-only:** Rendering never mutates vault text. Whitespace (including `\n` around standalone PositionMarker lines) outside hidden comment ranges is never invented or deleted.

## 2. Live Preview Behavior (CodeMirror 6)

### 2.1 Collapsed Appearance and Hover Preview

- **`~` (`pair`):** `Decoration.replace` hides the header comment (`%%~...::%%`) and closer comment (`%%%%` / `%%~...%%`) independently; `Decoration.mark` applies a dotted underline to the content between them (without dimming).
- **`.` (`single` & PositionMarker):**
  - For `.` properties (`%%.k:: v%%`), `Decoration.replace` replaces the entire comment with an interpunct widget (`·`) carrying an accessible `aria-label` **and a hover tooltip** showing the formatted `key`, `contexts`, and `value` so authors can inspect `.` metadata without moving the caret or reflowing the line.
  - For `.` PositionMarkers (`%%. ◊prepend [explanation] %%` / `%%. ◊append [explanation] %%`), `Decoration.replace` replaces the comment with a distinct marker badge (`◊` / dedicated CSS class) carrying an `aria-label` and hover tooltip displaying `◊prepend` or `◊append` alongside any trailing explanation text.
- **`!` (`single` & PositionMarker):** `Decoration.replace` hides `%%!k:: v%%` and `%%! ◊prepend ... %%` / `%%! ◊append ... %%` with no widget, paired with `EditorView.atomicRanges` and caret/deletion transaction filters:
  - Positions immediately before and after collapsed `!` (or adjacent collapsed `!` spans) form **one caret stop**; Left/Right arrows step one visible character across it, typing lands outside on the arrival side, and bare-caret Backspace/Delete deletes the visible character beyond the hidden span.
  - Opens when overlapped by a non-empty selection, jumped into programmatically (search, undo, sidebar), or created live at the caret; collapses again once no selection touches it (so authors can also inspect or edit `!` PositionMarkers freely in the Template or in Source mode).
- **`bare`:** Nothing hidden; `Decoration.mark` styles the content range (or `::` when content is empty/whitespace) with a dedicated CSS class for themeable dotted underlining.
- **Optional Plain-Comment Collapse Toggle (Off by default):** A user setting and command allow collapsing non-property **single-line** inline comments (`%% ... %%`) in Live Preview into a muted comment badge with hover preview. Multi-line block comments are never collapsed (avoiding multi-line viewport jumps), and plain PositionMarkers (`%% ◊prepend [explanation] %%` / `%% ◊append [explanation] %%`) remain visually distinct when collapsed (displaying their marker kind and explanation on hover).

### 2.2 Touch-to-Reveal & Editing Safety

- Touching any hidden range of `~` or `.` (including `.` PositionMarkers) with a caret or selection reveals its raw syntax in the same CM6 transaction (`StateField` update).
- Selections overlapping hidden `!` syntax (including `!` PositionMarkers) reveal it first (_what you can't see, you can't accidentally delete_, except explicit whole-line commands like Delete Line).
- Visibility freezes during active IME composition (`compositionstart` .. `compositionend`).

### 2.3 Typing Aid (`EditorView.inputHandler`) & Prose Inline Commands

Active in Source mode and Live Preview outside excluded ranges (freezing during active IME composition; see [`Editor Ergonomics and Autocomplete.md`](./Editor%20Ergonomics%20and%20Autocomplete.md) §1, §3.2, & §4.1 for full zone, `EditorSuggest`, and command rules):

- **Paired sigiled openers:** Typing `.` or `!` immediately after `%%` completes the closing comment pair around the caret: `%%.^%%` or `%%!^%%` (serving both `single` inline properties and `.` / `!` PositionMarkers).
- **`~` pair skeleton & `::` / `Tab` slot jump:** Typing `~` immediately after `%%` inserts the paired skeleton `%%~^::%%%%%%`. Pressing `Tab` (when no `EditorSuggest` popup is open) or typing `::` while inside the `~` classifier steps over `::%%` directly into the content slot (`%%~k::%%^%%%%`).
- **Eat-on-close overtype, empty-`Backspace` cleanup, & stateless `Tab` exit:** Typing `%` immediately before a closing `%%` or `%%%%` steps over the closer instead of duplicating `%`; pressing `Backspace` inside an empty newly paired `%%.^%%`, `%%!^%%`, or `%%~^::%%%%%%` removes both sides cleanly; and pressing `Tab` (when no `EditorSuggest` popup is open) immediately before closing `%%`, `%%%%`, or the closing backtick run of an `` `◊ ...` `` span hops the caret past the closing delimiter.
- **Percentage closer-run guard (`50% %%`):** Typing `%` immediately before closing `%%` inside a `.` or `!` inline property (`%%.pct:: 50^%%` + `%`) inserts `"% "` (`%%.pct:: 50% ^%%`) so percentage values never fuse with `%%` into a malformed `%%%` closer run.
- **Prose authoring commands (zero default hotkeys):**
  - **Wrap selection as inline property** (`id: 'wrap-selection-inline-property'`): Wraps a non-empty prose selection `<sel>` as `%%~^::%%<sel>%%%%` with the caret placed in the key/classifier slot (or inserts `%%.^%%` at an empty cursor).
  - **Cycle inline visibility mode** (`id: 'cycle-inline-visibility-mode'`): Cycles `.` $\to$ `!` $\to$ `~` $\to$ `.` losslessly on Rhizome inline properties (preserving key, classifier contexts, tags, and value—escaping/unescaping `(`, `)`, and `|` across `.`/`!` $\leftrightarrow$ `~` and expanding multi-entry `~` headers cleanly) and `plain` $\to$ `.` $\to$ `!` $\to$ `plain` on standalone PositionMarkers.

### 2.4 Linter Diagnostics & Quick-Fixes (`@codemirror/lint`, No Gutter)

Runs in Source mode and Live Preview, suppressing diagnostics on whichever attempt the caret currently touches, and attaching 1-click CodeMirror 6 `Diagnostic.actions` buttons wherever a single deterministic rewrite resolves the hazard ([`Editor Ergonomics and Autocomplete.md`](./Editor%20Ergonomics%20and%20Autocomplete.md) §4.2):

- **Unclosed plain-line `%%` (`warning` severity):** Reports how many lines (up to line `X` or EOF) are hidden by the unclosed block comment, plus warnings when closed inside a table or across mismatched blocks.
- **Unclosed container-line `%%` (`info` severity):** Notes bounded hiding up to the next blank line.
- **Failed sigiled property attempts (`info` severity):**
  - `no-assignment` with `hasSingleColon`: _"no `::` found"_ (`Diagnostic.actions`: **Change `:` to `::`**).
  - `text-after-header` on `~`: _"Move value after closing `%%`: `%%~key::%%value%%%%`"_ (`Diagnostic.actions`: **Move value into `~` content**).
  - `no-closer` / `bad-closer` on `~`, `invalid-classifier`, `control-character`.
  - Percent-run / closer-escape hazard (`%%%` or `\%%` at closer): suggests adding a space before closing `%%` (`50% %%`; `Diagnostic.actions`: **Insert space before `%%`**).
- **Failed PositionMarker attempts (`info` severity):**
  - `invalid-position-marker` (unknown leading `◊<word>` directive such as `%% ◊preprend %%` or sigiled `%%! ◊apend %%`): suggests `◊prepend` or `◊append` (rather than `"no :: found"`, with `Diagnostic.actions`: **Change to `◊prepend`** / **`◊append`**).
  - `mid-line-position-marker` (valid `◊prepend` / `◊append` comment sharing a line with other text/comments or indented by `>= 4` columns / `\t`, such as `## Log %% ◊append %%`): notes that a PositionMarker must sit alone on a non-indented (`0..3`-space) line to act as an insertion anchor.

## 3. Read-Only Inline Properties Sidebar & Settings

- **Sidebar:** Lists active Markdown view's live parsed inline data properties (`Line`, `Key`, `Contexts`, `Value`—showing raw parser value so unsaved edits update immediately without waiting on disk cache; structural PositionMarkers are omitted), highlighting and scrolling along with the primary caret line in Source/Live Preview, and jumping the caret after the opener (or after `::` for `bare`) when a row is clicked.
- **Settings:** Live Preview inline property rendering and editor `@codemirror/lint` diagnostics are always active when Rhizome is installed (per Principle 9: _Language over configuration_ — inline visibility is authored directly via `.`, `!`, and `~`). Plain single-line comment collapsing (**Collapse plain comments in Live Preview**, paired with the zero-default-hotkey `toggle-plain-comment-collapse` command) is opt-in and off by default (Principle 5: _Opt-in first_). Setting changes never affect indexing or the sidebar.
