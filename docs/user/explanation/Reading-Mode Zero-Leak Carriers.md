---
◊Rhizome:
  "001": "Do not index or query."
---

# Reading-Mode Zero-Leak Carriers

One of Rhizome's foundational principles (**Vault is truth; never leave the vault worse than a manual edit would**) requires that notes remain clean, readable Markdown even when Rhizome is disabled, uninstalled, exported to PDF, viewed on another device, or published to a static Obsidian Publish site where community plugin JavaScript never runs.

---

## 1. The Metadata Clutter Problem in Prose

YAML frontmatter works well for whole-note attributes (`status`, `author`, `due`), but narrative and research notes often carry fine-grained metadata mid-paragraph: chapter-specific ratings, inline provenance, review milestones, or highlighted claims.

Bracket-based inline fields such as `[rating:: 4.5]` or `(owner:: Ada)` expose raw syntax in plain Markdown viewers, PDF exports, and static Obsidian Publish pages whenever the originating plugin is absent. Worse, wrapping a full sentence inside `[highlight:: Feedback loops govern resilience]` forces the entire sentence to render as an awkward metadata widget or raw bracketed code.

---

## 2. Obsidian `%%...%%` Comment Pairing as a Zero-Leak Carrier

Obsidian natively strips `%%...%%` comments in **Reading mode**, **PDF export**, and **Obsidian Publish** HTML output while preserving the raw characters in the `.md` file on disk. Rhizome builds its delimited inline carriers directly on top of that native guarantee:

1. **Hidden & Badge Single Properties (`%%.key:: value%%` and `%%!key:: value%%`):**
   - Because the entire property sits inside a single-line `%%...%%` comment, Reading mode and PDF exports hide it completely with zero residual punctuation or whitespace artifacts.
   - In Live Preview (when Rhizome is active), `.` stays unobtrusive while `!` can surface an interactive badge.
2. **Paired Prose Annotations (`%%~key::%%visible prose%%%%` / `%%~closer%%`):**
   - Instead of trapping prose _inside_ a comment, `~` places **two separate inline comments** around ordinary Markdown prose: an opening `%%~highlight > Chapter 1::%%` header and a closing `%%%%` (or labeled `%%~ch1%%`) marker.
   - When Obsidian renders the paragraph in Reading mode, PDF export, or Obsidian Publish, both wrapper comments vanish and the reader sees only natural, uninterrupted prose—complete with bolding, links, inline code, and `#tags`—while Rhizome indexes the exact span in between!
3. **Standalone `PositionMarkers` (`%% ◊append — log %%`):**
   - Template insertion anchors are likewise standard `%%...%%` comments on standalone lines, remaining invisible in published notes while staying available for future template runs.

---

## 3. Why Scanner Rules Mirror Obsidian 1.14 Exactly

A comment-based carrier only stays zero-leak if Rhizome and Obsidian agree 100% on where comments start and end. Every edge rule in [[Reference/Inline Properties|Inline Properties]] exists to preserve this invariant:

- **Indented code exclusion (`>= 4` columns after a blank line):** CommonMark treats 4-space indented blocks as literal `<pre><code>` blocks where Obsidian renders `%%` visibly. Rhizome's Unified Scanner excludes `IndentedCode` ranges (and requires `0..3` leading spaces on standalone `PositionMarkers`) so no recognized property or marker can ever leak inside an indented code block.
- **Purely textual `%%` closers & the `50% %%` rule:** Once `%%` opens a comment, Obsidian closes on the first two `%` characters of the next `%%` run regardless of backslashes or backticks. Writing `%%.progress:: 50%%%` would close after `50` and leak a stray `%` into Reading mode; requiring a trailing space (`%%.progress:: 50% %%`) keeps Reading mode clean and trims to `"50%"` in the index.
- **Strict sigil adjacency (`%%.k:: v%%` vs. `%% .k:: v%%`):** Requiring `.`, `!`, or `~` immediately after `%%` ensures ordinary prose comments (`%% .gitignore notes %%` or `%% GENERATED FROM ... %%` provenance stamps) are never mistaken for malformed properties.
- **Plain vs. container block comments:** Block comments inside blockquotes (`> %%`) or lists terminate automatically before a blank line in Obsidian, whereas root-level `%%` block comments span blank lines. Matching both rules prevents state desynchronization across the rest of the note.

---

## 4. Clean `| body` Transclusion & Coexistence

Because `.` / `!` properties, `~` wrappers, and `PositionMarkers` are standard Obsidian comments:

- Stripping Obsidian comments during template transclusion (`| body: exclude: ["comments"]`) removes `.` and `!` metadata, `PositionMarkers`, and `~` wrapper comments in one uniform pass—leaving `~`-annotated prose sentences intact in the transcluded output!
- For visible list-style metadata where you _want_ the key and value rendered in Reading mode without plugin JS, `- key:: value` (`bare` list properties) renders natively as a standard Markdown bullet item.
- Existing vaults using YAML frontmatter and legacy Dataview `[key:: value]` / `(key:: value)` fields continue indexing seamlessly alongside Rhizome's zero-leak carriers.
