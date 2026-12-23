# Note and collection fields

Every indexed Markdown note in your vault exposes built-in `file.*` metadata, structured collections (`tags`, `tasks`, `headings`, `links`, `embeds`, `blocks`, `backlinks`), and user properties across `{% query %}`, Liquid filters (`| sort:`, `| where:`, `| pick:`), and inline `` `◊ ...` `` expressions.

---

## File metadata (`file.*`)

| Field            | Type               | Description and example                                                                                                                        |
| :--------------- | :----------------- | :--------------------------------------------------------------------------------------------------------------------------------------------- |
| `file.path`      | `text`             | Vault-relative path (`"Projects/Project Atlas.md"`).                                                                                           |
| `file.parent`    | `text`             | Parent folder path (`"Projects"`, or `""` at the vault root).                                                                                  |
| `file.name`      | `text`             | Filename with extension (`"Project Atlas.md"`).                                                                                                |
| `file.basename`  | `text`             | Filename without extension (`"Project Atlas"`).                                                                                                |
| `file.extension` | `text`             | Lowercase extension without the leading dot (`"md"`).                                                                                          |
| `file.created`   | `datetime`         | Creation timestamp to the minute (`"2026-12-08T09:30"`) in your active timezone.                                                               |
| `file.modified`  | `datetime`         | Last-modified timestamp to the minute (`"2026-12-08T14:15"`) in your active timezone.                                                          |
| `file.size`      | `number`           | File size in bytes (`0` or greater).                                                                                                           |
| `file.nnOrder`   | `number` or `null` | `1`-based custom note position (`1` to `N`) from **Notebook Navigator** when enabled, or `null` when disabled or outside the searchable index. |

> [!TIP]
> Inside templates and inline `◊` expressions, `this.file` and matched notes also accept `file.ext`, `file.ctime`, and `file.mtime` as shorthands for `file.extension`, `file.created`, and `file.modified`. Inside `{% query %}`, write the full field names.

---

## Custom note order (`file.nnOrder`)

When the **Notebook Navigator** community plugin is installed and enabled in **Settings → Community plugins**, `file.nnOrder` numbers every searchable Markdown note in your vault from `1` to `N` in top-to-bottom outline order:

1. **Folder Note first (`#1` in its folder):** When folder notes are enabled in Notebook Navigator, a folder's Markdown folder note appears ahead of all other notes and subfolders inside that folder.
2. **Notes in each folder:** Remaining notes in the folder follow that folder's active Notebook Navigator sort setting—such as custom rank properties (`sort_index`), frontmatter display titles, filenames, modified/created dates, or custom frontmatter properties. Notes inside **Rhizome folder** (`templates/`, `partials/`, `layouts/`) and **Settings → Rhizome → Excluded folders** are skipped so searchable notes form a gap-free `1` to `N` sequence.
3. **Subfolders depth-first:** Subfolders follow Notebook Navigator's custom child-folder order (with unlisted folders sorted naturally by folder name).

When **Notebook Navigator** is disabled or not installed, `file.nnOrder` evaluates to `null` on every note—even if notes still contain `sort_index` frontmatter—and `rhizome-sample` adds a **Custom Note Order Inactive (`file.nnOrder`)** reminder under **Things to Check**. Unsaved new-note previews (`{% target %}` before the file exists on disk) and `@created` items also evaluate `file.nnOrder` to `null`:

- Unmarked comparisons (`file.nnOrder < 10`, `file.nnOrder != 1`, `not (file.nnOrder < 10)`) skip notes whose `file.nnOrder` is `null`.
- Nullable comparisons (`file.nnOrder ?<= 10`) and `file.nnOrder is null` / `file.nnOrder is missing` match when `file.nnOrder` is `null`.
- `| sort: file.nnOrder` (and `| sort: file.nnOrder desc`) places `null` entries last.

!!! important "Migration from earlier versions"

    Earlier pre-releases used `file.order`. Replace `file.order` with `file.nnOrder`.

### Manuscript assembly example

Suppose **Notebook Navigator** orders `Book/Act 2` ahead of `Book/Act 1` for a flashback opening, with folder notes enabled and `sort_index` sorting inside `Act 1`:

**Note: `Book/Act 2/Act 2.md`** (`file.nnOrder` = `1`)

```markdown
---
tags: [manuscript]
---
## Act II — Flashforward
```

**Note: `Book/Act 2/Storm.md`** (`file.nnOrder` = `2`)

```markdown
---
tags: [manuscript]
---
The lighthouse beam cut across the harbor.
```

**Note: `Book/Act 1/Arrival.md`** (`file.nnOrder` = `3`, `sort_index: 1`)

```markdown
---
tags: [manuscript]
sort_index: 1
---
Three days earlier, the ferry docked at noon.
```

**Query block:**

````markdown
```rhizome
{%- query scenes -%}
  #manuscript
{%- endquery -%}
{{ query.scenes | sort: file.nnOrder | content: exclude: ["properties"] }}
```
````

**Rendered output:**

```markdown
## Act II — Flashforward

The lighthouse beam cut across the harbor.

Three days earlier, the ferry docked at noon.
```

---

## Built-in note collections

| Collection      | Item fields or matching behavior                                                                                                                                                                                       |
| :-------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tags` (`#tag`) | Lowercased tags without `#` from frontmatter and note prose. Writing `#project` matches `#project` and any nested tag such as `#project/active` (case-insensitive).                                                    |
| `aliases`       | Frontmatter note aliases.                                                                                                                                                                                              |
| `cssclasses`    | Frontmatter CSS classes.                                                                                                                                                                                               |
| `headings`      | `{ text, level, origin }`                                                                                                                                                                                              |
| `tasks`         | `{ text, status, symbol, done, cancelled, priority, planned, started, due, ended, duration, effort, recurrence, created, modified, id, dependsOn, blocked, tags, origin }` (see [Task item fields](#task-item-fields)) |
| `links`         | Outgoing links: `{ target, path, subpath, label, source, property, origin }`                                                                                                                                           |
| `embeds`        | Embedded files and notes: `{ target, path, subpath, label, source, property, origin }`                                                                                                                                 |
| `blocks`        | Block IDs (`^id`): `{ id, origin }`                                                                                                                                                                                    |
| `backlinks`     | Incoming links from other indexed notes: `{ path, count, origin }`                                                                                                                                                     |

---

## Task item fields

Every Markdown task item (`- [ ] ...`) in an indexed note provides these 20 fields across `tasks.<field>`, `tasks { ... }`, and `this.tasks` / `query.<name>.tasks`:

| Field        | Type                  | Description and matching behavior                                                                                                                                                                               |
| :----------- | :-------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `text`       | `text`                | Trimmed task description with peeled task signifiers and trailing `^block-id` removed (keeping inline `#tags` and `[[links]]`).                                                                                 |
| `status`     | `text`                | `"todo"` (`[ ]`, `[?]`, `[h]`, `[!]`), `"in_progress"` (`[/]`), `"done"` (`[x]`, `[X]`), `"cancelled"` (`[-]`), or `"non_task"` (`[~]`, `[Q]`).                                                                 |
| `symbol`     | `text`                | Raw character inside `[<symbol>]`.                                                                                                                                                                              |
| `done`       | `checkbox`            | `true` only when `status == "done"` (`false` on `"cancelled"` and `"non_task"`).                                                                                                                                |
| `cancelled`  | `checkbox`            | `true` only when `status == "cancelled"` (`false` on `"done"` and `"non_task"`).                                                                                                                                |
| `priority`   | `text`                | `"highest"`, `"high"`, `"medium"`, `"normal"`, `"low"`, or `"lowest"` (ranked `highest > high > medium > normal > low > lowest` in `<`, `<=`, `>`; `[!]` and `critical` read as `"highest"`).                   |
| `planned`    | `date`                | Planned start date or `start..scheduled` window (reads `🛫` and `⏳`/`⌛`, or `[start::]` and `[scheduled::]`, combining ordered `start <= scheduled` dates into `start..scheduled`).                           |
| `started`    | `date`                | Actual start date when recorded, or `null`.                                                                                                                                                                     |
| `due`        | `date`                | Target due date or window (reads `📅`/`📆`/`🗓` or `[due::]`).                                                                                                                                                   |
| `ended`      | `date`                | Completion or cancellation date when recorded (reads `✅`/`❌` or `[completion::]`/`[cancelled::]`; stays `null` on plain `- [x] Buy milk` tasks that have no recorded date).                                   |
| `duration`   | `duration`            | Whole-day calendar span from `started` (falling back to `planned`) through the end of `ended` (falling back to `due`); same-day start and due dates measure `1d`, and missing or reversed bounds return `null`. |
| `effort`     | `duration` / `number` | Active work estimate when recorded, or `null` (never defaults to `duration`).                                                                                                                                   |
| `recurrence` | `text`                | Recurrence rule text (reads `🔁` or `[repeat::]`), or `null`.                                                                                                                                                   |
| `created`    | `date`                | Task creation date (reads `➕` or `[created::]`), or `null`.                                                                                                                                                    |
| `modified`   | `date`                | Task last-modified date when recorded, or `null`.                                                                                                                                                               |
| `id`         | `text`                | Task identifier from trailing `^block-id` (falling back to `🆔` or `[id::]` when no `^block-id` is present), or `null`.                                                                                         |
| `dependsOn`  | `list`                | Predecessor task IDs without leading `^` (reads `⛔` or `[dependsOn::]`).                                                                                                                                       |
| `blocked`    | `checkbox`            | `true` when the task is `"todo"` or `"in_progress"` and at least one ID in `dependsOn` resolves uniquely in the vault to a `"todo"` or `"in_progress"` task (`false` when missing or duplicated).               |
| `tags`       | `list`                | Lowercased `#`-stripped inline tags on the task line.                                                                                                                                                           |
| `origin`     | `text`                | Obsidian link target (`"<file.path>#^<block-id>"` when a trailing `^block-id` is present, otherwise the enclosing heading or note path).                                                                        |

!!! important "Migration from earlier versions"

    Earlier pre-releases used `tasks.scheduled`, `tasks.start`, `tasks.repeat`, `tasks.completed`, and status `"on_hold"`, and marked `done` as `true` on cancelled tasks. Use `planned` / `started`, `recurrence`, boolean `done` (`status == "done"`), boolean `cancelled` (`status == "cancelled"`), `ended` for recorded completion or cancellation dates (`tasks { done and ended in @thisweek }`), and `"todo"` (with `symbol == "?"` if checking `[?]` specifically).

---

## User properties

Select frontmatter and inline properties with a leading dot or `properties.`:

- **Standard names:** `.status`, `properties.status`
- **Names with spaces or punctuation:** `."due date"`, `.'due date'`, `properties."due date"`
- **Contextual or alternate classifiers:** `.(rating > clarity)`, `.(rating > (clarity | depth))`, `.(* > Chapter 1)` (see [Classifier syntax](classifier-syntax.md))

**Related:** [Filter syntax](filter-syntax.md), [Classifier syntax](classifier-syntax.md), [Property types and coercion](property-types-and-coercion.md), [Variables and system values](variables-and-system-values.md).
