# Variables and system values

Rhizome provides two reserved keywords (`this` and `query`) alongside read-only `@`-prefixed system values across queries, templates, and inline `◊` expressions.

---

## Reserved keywords (`this` and `query`)

Every Rhizome evaluation binds `this` to the host or target note and `query` to any `{% query %}` results declared in the current codeblock:

- **`this`:** Read-only snapshot of the [host note](glossary.md#host-note) (`this.file.basename`, `this.file.nnOrder`, `this.tags`, `this.properties.status`, `this.(rating > clarity)`). On indexed notes when **Notebook Navigator** is enabled, `this.file.nnOrder` holds the note's `1`-based custom tree position (see [Note and collection fields](note-and-collection-fields.md#custom-note-order-filennorder)); when **Notebook Navigator** is disabled, on excluded or template notes, or on unsaved `{% target %}` new-note previews and `@created` items, `file.nnOrder` is `null`. If no host note exists—or if a `from "<path>"` note does not exist on disk yet—`this.file` is `null` and collections and properties are empty.
- **`query`:** Read-only map of results from `{% query <name> %}` blocks in the current codeblock (`query.projects`, `query.projects | size`).
- Both `this` and `query` are reserved keywords and cannot be overwritten by `{% assign %}`, `{% for %}`, or `as` aliases. If your note has a YAML frontmatter key literally named `this` or `query`, read it via `.this` / `.query` or `properties.this` / `properties.query`.

### Example

**Note: `Projects/Atlas.md`**

````markdown
---
status: active
---

```rhizome
{%- query siblings -%}
  file.parent == this.file.parent and file.path != this.file.path
{%- endquery -%}
Host: {{ this.file.basename }} ({{ this.properties.status }})
Other notes in {{ this.file.parent }}: {{ query.siblings | size }}
```
````

**Rendered output (when `Projects/Borealis.md` also exists):**

```markdown
Host: Atlas (active)
Other notes in Projects: 1
```

---

## Read-only system values

Every `@`-prefixed name is read-only and provided by Rhizome (user variables cannot start with `@`):

| Name                                                                                                   | Value                                                                                                                                                                                                                                                                    |
| :----------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@now`, `@today`, `@yesterday`, `@tomorrow`, `@thisweek`, `@thismonth`, `@thisquarter`, `@thisyear`, … | Relative dates and times pinned to a single timestamp for the entire render pass.                                                                                                                                                                                        |
| `@vault`, `@tz`, `@language`, `@platform.isDesktop`, `@platform.isMobile`                              | Current vault name, timezone (`America/Los_Angeles`, etc.), interface language, and device flags.                                                                                                                                                                        |
| `@trigger`, `@template`, `@target`, `@frontmatter`                                                     | Active execution mode, template path, staged output note path, and staged YAML frontmatter.                                                                                                                                                                              |
| `@active`                                                                                              | Snapshot of the note focused in your workspace when you ran a one-time template command or activated an unresolved link (`null` when no Markdown note was focused, on excluded notes, or inside live views).                                                             |
| `@created`                                                                                             | Ordered list of notes created or updated by earlier `{% target %}` blocks during **Create new note from template**, for the current selection in **Insert from template**, or simulated by **Collect template inputs** (`[]` in un-seeded live views).                   |
| `@selection`                                                                                           | Selected text for the editor selection currently being evaluated in **Insert from template**, or the first editor selection in **Create new note from template** and **Create new note from unresolved link** (`""` for a collapsed cursor or inside live views).        |
| `@selections`                                                                                          | Array of selected text strings across all editor selections captured in document order when a one-time template command starts (`""` for each collapsed cursor; `[]` when no Markdown editor was active or inside live views).                                           |
| `@clipboard`                                                                                           | Plain text read once from the system clipboard when referenced by **Create new note from template**, **Create new note from unresolved link**, or **Insert from template** (`""` when unreferenced, unavailable, or inside live views, which never read your clipboard). |
| `@loop`                                                                                                | Loop counters and neighbors inside `{% for %}` (`index`, `index0`, `rindex`, `first`, `last`, `length`, `prev`, `next`, `parentloop`).                                                                                                                                   |
| `@item`                                                                                                | The current element inside collection filters such as `\| where:`, `\| map:`, `\| pick:`, and `\| list:`.                                                                                                                                                                |
| `@index`                                                                                               | The `0`-based step position (`0..count - 1`) of the current element inside collection filters (`null` outside item expressions).                                                                                                                                         |
| `@prev`, `@next`                                                                                       | The previous and next sequence elements inside collection filters after `\| window` (`null` at sequence boundaries or when unpinned).                                                                                                                                    |
| `@input`                                                                                               | Read-only record of user answers collected by `{% prompt %}` and `{% suggest %}` during **Create new note from template**, **Create new note from unresolved link**, **Insert from template**, or **Collect template inputs** (`{}` in un-seeded live views).            |
| `@import`                                                                                              | Read-only namespace of values exported by `{% export %}` across live `rhizome` codeblocks (`@import.project.finish`, `@import.metrics["q1 pace"]`; see [Exports and imports](exports-and-imports.md)).                                                                   |

### Inline system-value example

```markdown
Vault `◊ @vault` (`◊ @tz`) — week of `◊ @thisweek | date: "YYYY-MM-DD"`.
```

**Rendered output:**

```markdown
Vault Research (America/Los_Angeles) — week of 2026-12-14.
```

---

## Default folder fallback order (`@template.folders.*`)

Each `@template.folders.*` property resolves to a vault-relative folder path without leading or trailing `/` (or `""` for the vault root):

| Value                                 | How it resolves                                                                                                                                                                                                |
| :------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@template.folders.notebookNavigator` | Folder selected in the Notebook Navigator plugin when enabled; otherwise falls back to `@template.folders.obsidianFiles`.                                                                                      |
| `@template.folders.obsidianFiles`     | Folder from Obsidian's **Settings → Files and links → Default location for new notes** when set to a custom folder or to the current file's folder while a note is open; otherwise falls back to `activeNote`. |
| `@template.folders.activeNote`        | Parent folder of `@active` (`""` when `@active` is at the vault root); falls back to `@template.folders.fallback` when no note was focused.                                                                    |
| `@template.folders.fallback`          | Folder configured in **Settings → Rhizome → Fallback new-note folder** (`""` for the vault root when left empty or set to `/`).                                                                                |
| `@template.folders.default`           | Starts at the source selected in **Settings → Rhizome → Default new-note folder** and steps down through the remaining sources above.                                                                          |

- **Unopinionated Obsidian Files defaults defer down the list:** When Obsidian's **Default location for new notes** is set to **Vault folder** (factory default), left unset, set to **In the folder specified below** with an empty path, or set to **Same folder as current file** when no note is open, `@template.folders.obsidianFiles` defers to `activeNote` and then `fallback`. When a note at the vault root (such as `Home.md`) is open, `activeNote` resolves to `""` (vault root) rather than falling through to `fallback`.
- **Protected folders are skipped:** Any candidate folder inside **Rhizome folder** (`templates/`, `partials/`, `layouts/`, `logs/`), `.obsidian`, or hidden dot-folders is skipped automatically on every step.
