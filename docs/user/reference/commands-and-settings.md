# Commands and settings

Rhizome ships zero default hotkeys so your existing keyboard shortcuts stay untouched; bind any command in Obsidian's **Settings → Hotkeys**.

---

## Commands

Open the Obsidian Command Palette (`Ctrl+P` / `Cmd+P`) and search for **Rhizome**:

| Command                                             | When available                                                           | Behavior                                                                                                                                                                                                                                                                             |
| :-------------------------------------------------- | :----------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Create new note from template**                   | Always                                                                   | Runs the matching [folder template](glossary.md#folder-template) for the destination folder (or its nearest mapped parent folder) when configured; otherwise opens the template picker.                                                                                              |
| **Create new note from chosen template**            | Always                                                                   | Always opens the template picker to choose a template from `<Rhizome folder>/templates/`, even when the destination folder has a [folder template](glossary.md#folder-template).                                                                                                     |
| **Create new note from unresolved link**            | Cursor inside an unresolved internal Markdown note link                  | Creates the missing `.md` note from a single-note template (using any matching [folder template](glossary.md#folder-template) for the destination folder, or opening the template picker).                                                                                           |
| **Insert from template**                            | Active Markdown editor                                                   | Prompts you to choose an eligible template (containing at least one block without `{% target %}`), evaluates it across every active cursor or selection in one undo step, and applies any companion `{% target %}` notes and `{% frontmatter %}` updates (ignoring folder mapping).  |
| **Insert inline expression**                        | Active Markdown editor                                                   | Inserts an inline `◊` expression wrapper at the cursor with autocomplete.                                                                                                                                                                                                            |
| **Insert uncertain range**                          | Active Markdown editor                                                   | Opens a guided builder for a calibrated `~...~` range or event probability (prompting **Low** and **High** `90%` bounds first, optional peak, and expandable **Hard limits** with a live curve preview), editing an existing `~...~` range in place when the cursor sits inside one. |
| **Calibrate 90% range estimation**                  | Always                                                                   | Runs an offline `10`-question calibration exercise drawn from `200` point-value factoids (saving seen questions and rolling round accuracy locally per vault) to practice setting `90%` (`P5`–`P95`) bounds.                                                                         |
| **Wrap selection as inline property**               | Active Markdown editor                                                   | Wraps each selected single-line text span in `%%~::%%...%%%%` and places the cursor inside `%%~::%%` so you can type the property name (see [Inline property editing and sidebar](inline-property-editing-and-sidebar.md#wrap-selection-as-inline-property)).                        |
| **Cycle inline visibility mode**                    | Active Markdown editor                                                   | Cycles every Rhizome comment property touched by a cursor or selection through `~` → `.` → `!` → `~` in one undo step (see [Inline property editing and sidebar](inline-property-editing-and-sidebar.md#cycle-inline-visibility-mode)).                                              |
| **Toggle plain comment collapsing in Live Preview** | Always                                                                   | Toggles **Collapse plain comments in Live Preview** on or off and refreshes open editors immediately (see [Inline property editing and sidebar](inline-property-editing-and-sidebar.md#collapsing-plain-comments-in-live-preview)).                                                  |
| **Show inline properties**                          | Always                                                                   | Opens or reveals the read-only **Inline properties** view in the right sidebar for the active Markdown note (see [Inline property editing and sidebar](inline-property-editing-and-sidebar.md#inline-properties-sidebar)).                                                           |
| **Collect template inputs**                         | Active note in `<Rhizome folder>/templates/`, `partials/`, or `layouts/` | Runs `{% prompt %}` and `{% suggest %}` modals in memory so live previews display `@input` answers and simulated `@created` notes without creating or editing vault files.                                                                                                           |
| **Reset template preview inputs**                   | Active template, partial, or layout with stored preview inputs           | Clears the stored preview answers for the active file and refreshes its open previews.                                                                                                                                                                                               |

---

## Creating notes from unresolved links

**Purpose:** Create a missing `.md` note directly from an unresolved `[[WikiLink]]` or `[Label](Path/To%20Note.md)` link using a Rhizome template so the link resolves in place.

### Ways to run

- **Click or tap:** Select an unresolved internal Markdown note link in Reading view or collapsed Live Preview (on desktop or mobile).
- **Modifier click:** `Cmd+Click` (`Ctrl+Click` on Windows and Linux) an unresolved link in Source mode or when your cursor is already inside an expanded link in Live Preview (a plain click inside an expanded link moves the cursor without running a template).
- **Editor context menu:** Right-click an unresolved link to select **Create new note from unresolved link**. When the destination folder matches a [folder template](glossary.md#folder-template), the menu also offers **Create new note from unresolved link with chosen template** to open the template picker directly.
- **Command Palette:** Place the cursor inside an unresolved link and run **Create new note from unresolved link**.

### Behavior and constraints

- **Destination path:** Path-qualified links (`[[Projects/Sub/Note]]` or `[Spec](Docs/Spec%20Note.md)`) create that exact `.md` path, reusing the capitalization of any existing parent folders on disk and creating missing subfolders automatically. Bare links (`[[Note]]`) combine `<Note>.md` with **Default new-note folder** and **Fallback new-note folder**.
- **Single-note templates only:** The template picker lists only templates that create one note—either one or more blocks without `{% target %}` (joined with a blank line) or a single `{% target %}` block (whose `{% target %}` tag is ignored so the note is created at the link's exact path). Multi-note templates are omitted; if a folder template points to a multi-note or missing template, Rhizome shows a notice and opens the template picker.
- **Precedence and fallback with Obsidian's default template:** When `<Rhizome folder>/templates/` contains at least one eligible single-note template (or a [folder template](glossary.md#folder-template) matches), clicking or tapping an unresolved link runs Rhizome's template flow instead of Obsidian's **Settings → Files and links → Default template for new notes**. When no single-note template exists and no folder template matches, clicking or tapping delegates to Obsidian's built-in new-note creation (including any **Default template for new notes** configured in Obsidian) without showing an error, while running **Create new note from unresolved link** from the Command Palette or editor context menu shows an explanatory notice.
- **Links ignored by Rhizome:** Embeds (`![[...]]` and `![...](...)`), external URLs (`https://`, `mailto:`, `obsidian://`), same-note links (`[[#Heading]]`, `[[#^block-id]]`, `[Section](#heading)`), and non-Markdown file links (`.canvas`, `.base`, `.pdf`, images, audio, video, and other attachments) are left to Obsidian.
- **No numeric `" 1"` suffixes:** Rhizome never renames the destination note with `" 1"` when creating from an unresolved link. If an existing file blocks a parent folder or a folder already exists at the target `.md` path, Rhizome shows a notice and makes zero changes to your vault.
- **Tab focus:** Follows the template's fence option (`active` focuses the new note and places any `{% cursor %}` selections, `closed` saves the note on disk without opening a tab, and omitting both opens the note in a background tab while keeping your current note focused).

### Example

**Template: `Rhizome/templates/Project.md`**

````markdown
```rhizome active
{%- frontmatter "active" as status, @today as started -%}
# {{ this.file.basename }}

Created from {{ @active | wikilink }}.
{% cursor %}
```
````

**Action:** While editing `Roadmap.md`, click the unresolved link `[[Projects/Orion]]` (with `Projects` mapped to `Project` under **Folder templates**).

**Created note (`Projects/Orion.md`):**

```markdown
---
status: active
started: 2026-12-17
---

# Orion

Created from [[Roadmap|Roadmap]].
```

---

## Settings

Configure Rhizome under **Settings → Rhizome**:

| Setting                                          | Default                          | Description                                                                                                                                                                                                                                                |
| :----------------------------------------------- | :------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Rhizome folder**                               | `Rhizome`                        | Vault-relative root folder holding `templates/`, `partials/`, `layouts/`, and `logs/`. Notes inside this folder are excluded from vault queries.                                                                                                           |
| **Default new-note folder**                      | **Notebook Navigator selection** | Highest-priority location used when creating new notes from templates (**Notebook Navigator selection**, **Obsidian Files setting**, **Active note folder**, or **Fallback folder**, falling back down the list in order).                                 |
| **Fallback new-note folder**                     | `Vault root (/)`                 | Vault-relative folder used when higher-priority folder sources do not resolve to a location (leave empty or enter `/` for the vault root; non-existent subfolders are created when a template saves a note).                                               |
| **Folder templates**                             | _(empty)_                        | Maps non-root vault folders (sorted naturally) to templates in `<Rhizome folder>/templates/`. Subfolders inherit their deepest mapped parent folder; if a mapped template is later moved or deleted, Rhizome shows a notice and opens the template picker. |
| **Excluded folders**                             | _(empty)_                        | Vault-relative folder prefixes excluded from indexing and queries.                                                                                                                                                                                         |
| **Rebuild index**                                | _(button)_                       | Clears the cached metadata index and re-scans all notes in the vault.                                                                                                                                                                                      |
| **Collapse plain comments in Live Preview**      | Off                              | Replaces single-line plain Markdown comments with a compact `%%` badge (and plain `◊prepend` / `◊append` position markers with a `◊` badge) and hover preview while editing in Live Preview.                                                               |
| **Diagnostics → Write diagnostic logs to vault** | Off                              | Writes local troubleshooting logs to `<Rhizome folder>/logs/` (reminding you on startup with **Diagnostic logging is enabled** if left turned on).                                                                                                         |
| **Diagnostics → Reveal log folder**              | _(button)_                       | Opens the logs folder in Notebook Navigator (when active) or Obsidian's file explorer.                                                                                                                                                                     |
| **Diagnostics → Clear logs**                     | _(button)_                       | Deletes all diagnostic log files in the logs folder and removes the folder if empty.                                                                                                                                                                       |
