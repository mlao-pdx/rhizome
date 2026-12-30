# Inline property editing and sidebar

While [Inline properties](inline-properties.md) stay invisible or clean in Reading view, Rhizome provides Live Preview badges, single-step cursor navigation across hidden properties, multi-cursor authoring commands, gentle inline diagnostics with one-click fixes, and a read-only **Inline properties** sidebar for inspecting and jumping to every inline property in the open note.

---

## Live Preview rendering

In **Live Preview**, Rhizome folds comment delimiters out of your way while keeping every property editable in place. Switching to **Source mode** displays the full raw Markdown text with no badges or hidden spans.

<!-- ◊doc-screenshot: inline-property-live-preview-badges -->

| Syntax form                                 | Collapsed Live Preview display                                                         | Revealing raw syntax                                                                                                         |
| :------------------------------------------ | :------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------- |
| **Quiet single (`%%.key:: value%%`)**       | Compact `·` badge; hover previews `<header>: <value>` without moving your cursor       | Select the `·` badge or move your cursor onto it                                                                             |
| **Hidden single (`%%!key:: value%%`)**      | Hidden in prose; `ArrowLeft` and `ArrowRight` step across the hidden span in one press | Select its row in the [Inline properties sidebar](#inline-properties-sidebar), select across it, or switch to Source mode    |
| **Paired prose (`%%~key::%%text%%%%`)**     | Hides `%%~key::%%` and `%%%%` independently while highlighting `text` (`∅` when empty) | Move your cursor onto the opening `%%~key::%%` or closing `%%%%` / `%%~label%%` marker (revealing only the marker you touch) |
| **Bare list (`- key:: value`)**             | Highlights `value` in place (or mutes `::` when the value is blank)                    | Always visible in place                                                                                                      |
| **`. ` position marker (`%%. ◊append %%`)** | Compact `◊` badge; hover previews `◊append` (and any label)                            | Select the `◊` badge or move your cursor onto it                                                                             |
| **`!` position marker (`%%! ◊append %%`)**  | Hidden on the line with the same single-step cursor behavior as `!` properties         | Select across the line or switch to Source mode                                                                              |

### Typing and deleting next to hidden `!` properties

Because `%%!key:: value%%` and `%%! ◊append %%` leave no visible badge in Live Preview, Rhizome protects them from accidental edits when your cursor sits on an adjacent character:

- **Arrow keys:** Pressing `ArrowRight` or `ArrowLeft` steps cleanly across a collapsed `!` property (or a run of adjacent collapsed `!` properties) in one keystroke.
- **Typing:** Characters you type next to a collapsed `!` span are inserted into the visible prose outside the hidden comment.
- **Single-character `Backspace` and `Delete`:** Pressing `Backspace` after (or `Delete` before) a collapsed `!` span removes the visible character on the far side while keeping the hidden `!` property intact.
- **Range deletion:** Selecting prose that crosses a collapsed `!` property and pressing `Backspace` or `Delete` **reveals** the raw `%%!...%%` text first without deleting anything; press `Backspace` or `Delete` a second time to delete the selection.

### Collapsing plain comments in Live Preview

By default, ordinary single-line Obsidian comments (`%% draft note %%`) and unsigiled position markers (`%% ◊append — log %%`) stay expanded while you edit.

Turn on **Collapse plain comments in Live Preview** under **Settings → Rhizome** (or run [**Toggle plain comment collapsing in Live Preview**](commands-and-settings.md#toggle-plain-comment-collapsing-in-live-preview) from the Command Palette) to fold them in Live Preview:

- Single-line plain `%% ... %%` comments collapse to a `%%` badge with a hover preview and click-to-reveal.
- Unsigiled `%% ◊prepend %%` and `%% ◊append %%` position markers collapse to a `◊` badge so you can distinguish template anchors from editorial notes at a glance.
- Multi-line `%%` block comments and comments with an active syntax hint remain visible.

---

## Prose authoring commands

Open the Command Palette (`Ctrl+P` / `Cmd+P`) in any Markdown editor to run [**Wrap selection as inline property**](commands-and-settings.md#wrap-selection-as-inline-property) or [**Cycle inline visibility mode**](commands-and-settings.md#cycle-inline-visibility-mode) across one or more cursors in a single undo step (bind optional shortcuts in **Settings → Hotkeys**). For automatic `%%.` / `%%!` / `%%~` delimiter pairing, `Tab` hopping, and live property/context autocomplete while typing, see [Typing aids and editor autocomplete](codeblocks-and-inline-expressions.md#typing-aids-and-editor-autocomplete):

### Wrap selection as inline property

- **Purpose:** Turn selected single-line prose into a `~` paired inline property without typing delimiters by hand.
- **Behavior:** Wraps each non-empty single-line selection in `%%~::%%<selection>%%%%` and places your cursor right before `::` (`%%~|::%%`) so you can type the property name immediately. If the selected text ends with `%`, Rhizome inserts a space before `%%%%` automatically (`50% %%%%`).
- **Constraints:** Skips empty cursors, multi-line selections, YAML frontmatter, code blocks, inline code, and selections that overlap an existing `%%` comment.

### Cycle inline visibility mode

- **Purpose:** Switch an existing Rhizome comment property between visible prose (`~`), quiet badge (`.`), and hidden (`!`) modes without retyping delimiters.
- **Cycle order:** `~` → `.` → `!` → `~` for every Rhizome comment property touched by a cursor or selection.
- **Lossless escaping:**
  - Cycling `~` to `.` inserts a protective space before `%%` when the value ends with `%` (`%%.progress:: 50% %%`).
  - Cycling `.` or `!` to `~` escapes literal `(`, `)`, and `|` characters in the property name (`%%.Cost (USD):: 50%%` → `%%~Cost \(USD\)::%%50%%%%`) so `~` keeps the exact same property name.
  - Multi-entry `~` headers that use `|` alternates (`%%~tag > (a | b)::%%text%%%%`) stay untouched and show an explanatory notice because `.` and `!` properties record a single property entry.

---

## Editor diagnostics and quick fixes

When a sigiled comment, position marker, or multi-line `%%` comment has a formatting mistake, Rhizome underlines the problem once your cursor moves off that property or line. Hover the underline to read a plain-English explanation and apply one-click quick fixes where available:

| Situation                                                   | Quick-fix button                         | Result                                              |
| :---------------------------------------------------------- | :--------------------------------------- | :-------------------------------------------------- |
| Single colon in a `.` or `!` comment (`%%.status: draft%%`) | **Change ':' to '::'**                   | Rewrites the colon to `%%.status:: draft%%`         |
| Value placed inside `~` opener (`%%~role:: Scout%%`)        | **Move value into '~' content**          | Rewrites to `%%~role::%%Scout%%%%`                  |
| Trailing `%` touching closer (`%%.progress:: 50%%%`)        | **Insert space before** `'%%'`           | Inserts a space before `%%` or `%%%%` (`50% %%`)    |
| Typo in standalone marker (`%% ◊apend — log %%`)            | **Change to '◊append'** / **'◊prepend'** | Corrects the marker keyword while keeping its label |

Rhizome also warns when an unclosed `%%` comment hides text to the end of the note or closes across a Markdown table, blockquote, or list boundary.

---

## Inline properties sidebar

**Purpose:** Inspect every inline data property in the open Markdown note—including hidden `!` properties—and jump directly to any occurrence.

<!-- ◊doc-screenshot: inline-properties-sidebar -->

### Opening and behavior

- **Open:** Run [**Show inline properties**](commands-and-settings.md#show-inline-properties) from the Command Palette to open or focus the **Inline properties** tab in Obsidian's right sidebar.
- **Columns:** Displays `Line`, `Key`, `Contexts`, and `Value` in top-to-bottom document order across `.`, `!`, `~` (listing one row per `(Key, Contexts)` pair on multi-entry `~` headers), bare `- key:: value` list items, and `[key:: value]` / `(key:: value)` Dataview fields. Blank or `null` values appear as `null`; raw `#tags` inside values remain visible; `◊prepend` and `◊append` position markers are omitted.
- **Live updates:** Updates as you type in the editor without waiting for the file to save on disk, and highlights the row(s) matching your cursor's current line. Selecting inside the sidebar keeps the current Markdown note pinned until you switch to another Markdown tab.
- **Jump to property:** Select any row (or focus a row with `Tab` and press `Enter` or `Space`) to focus the note, scroll to that line, and place your cursor inside the property—revealing collapsed `!`, `.`, and `~` properties in Live Preview, or switching out of Reading view back into your editing mode automatically.

### Self-contained example

**Note: `Projects/Orion.md`**

```markdown
# Project Orion

Kickoff complete. %%.lead:: Ada Lovelace%% %%!budget > Q4:: 12000 #finance%%

%% ◊append — updates %%
%%~highlight > (summary | risks)::%%Vendor handoff is on track.%%%%

- status:: active
- blocker::
```

**Rows shown in the Inline properties sidebar:**

| Line | Key         | Contexts  | Value                         |
| :--- | :---------- | :-------- | :---------------------------- |
| `3`  | `lead`      | —         | `Ada Lovelace`                |
| `3`  | `budget`    | `Q4`      | `12000 #finance`              |
| `6`  | `highlight` | `summary` | `Vendor handoff is on track.` |
| `6`  | `highlight` | `risks`   | `Vendor handoff is on track.` |
| `8`  | `status`    | —         | `active`                      |
| `9`  | `blocker`   | —         | `null`                        |
