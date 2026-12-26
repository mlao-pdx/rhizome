# Why inline properties use comments

Rhizome is built around a strict vault-safety rule: **your notes must remain clean, readable Markdown even if Rhizome is disabled, uninstalled, exported to PDF, or published to the web.**

---

## The problem with bracketed inline metadata

YAML frontmatter works well for whole-note fields such as `author`, `status`, or `due`. However, research notes, book reviews, and project logs often record metadata mid-paragraph: a rating for a specific chapter, a milestone tag, or a highlighted claim.

Bracket-based inline syntax such as `[rating:: 4.5]` or `(owner:: Ada)` leaks raw punctuation into Reading view, PDF exports, and static web pages whenever the plugin that created it is not running. Wrapping a full sentence inside `[highlight:: Feedback loops govern resilience]` is even more disruptive—turning ordinary prose into a metadata widget or bracketed code.

---

## How Obsidian `%%...%%` comments keep prose clean

Obsidian natively hides `%%...%%` comments in **Reading view**, **PDF exports**, and **Obsidian Publish**, while keeping the plain-text characters inside your `.md` file on disk. Rhizome builds its [inline properties](../reference/inline-properties.md) directly on top of this built-in Obsidian behavior:

1. **Quiet and hidden single properties (`%%.key:: value%%` and `%%!key:: value%%`):**
   - Because the entire property lives inside a single-line `%%...%%` comment, Reading view and PDF exports hide it completely without leaving stray spaces or brackets behind.
   - While editing in Live Preview, `.` folds to a subtle `·` badge with a hover preview and click-to-reveal, while `!` stays hidden in the paragraph (with single-step arrow navigation) and remains inspectable anytime in the [Inline properties sidebar](../reference/inline-property-editing-and-sidebar.md#inline-properties-sidebar) or Source mode.
2. **Highlighted prose spans (`%%~key::%%visible text%%%%`):**
   - Instead of putting your sentence _inside_ a comment, `~` places **two separate comments** around normal Markdown prose:
     ```markdown
     %%~highlight > (Chapter 1 | systems)::%%Feedback loops govern long-term system resilience.%%~ch1%%
     ```
   - When Obsidian renders the note in Reading view or PDF export, both wrapper comments disappear. Readers see natural prose—complete with bold text, links, inline code, and `#tags`—while Rhizome indexes the exact text between the markers.
3. **Template position markers (`%% ◊append — log %%`):**
   - Insertion anchors for one-time templates are also standalone `%%...%%` comments, staying invisible in Reading view while remaining ready in the file for future template runs.

---

## Why spacing and indentation rules match Obsidian's parser

Comment-wrapped properties stay invisible only if Rhizome and Obsidian agree on where every comment begins and ends. That is why [Inline properties](../reference/inline-properties.md) enforces three formatting rules:

- **Avoid 4-space indentation before standalone comments:** In Markdown, indenting a line by 4 spaces (or a tab) after a blank line creates an indented code block, where Obsidian displays `%%` characters literally. Rhizome ignores indented code blocks and requires `0–3` leading spaces on position markers so metadata never leaks as visible code.
- **Add a space after values ending in `%` (`%%.progress:: 50% %%`):** Obsidian closes a comment on the **first two `%` characters** it encounters. Writing `%%.progress:: 50%%%` closes the comment after `50` and leaves a stray `%` visible in Reading view. Adding a space (`50% %%`) keeps Reading view clean and trims to `"50%"` in the index.
- **No space between `%%` and `.`, `!`, or `~`:** Requiring `%%.`, `%%!`, or `%%~` with no space ensures your ordinary prose comments (such as `%% .gitignore reminder %%` or `%% draft notes %%`) are never treated as properties.

---

## Choosing visible list properties or keeping Dataview fields

You can mix comment-carried properties with visible list metadata or existing Dataview fields in the same vault:

- **When you _want_ metadata visible in Reading view:** Write a bare list property (`- progress:: 75%`). Obsidian renders it as a standard Markdown bullet list item with or without Rhizome installed.
- **When you already have Dataview notes:** Rhizome indexes existing `[key:: value]` and `(key:: value)` fields read-only out of the box, so you can query older notes immediately and adopt `%%` inline properties at your own pace.
