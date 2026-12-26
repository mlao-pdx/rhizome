# Codeblocks and inline expressions

Rhizome runs in two Markdown containers inside your notes: multi-line `rhizome` (or `rhizome-sample`) fenced codeblocks for queries, pipelines, and note templates, and compact `` `◊ ...` `` inline code spans for single live values inside prose.

See [How codeblocks power live views and templates](../explanation/live-views-vs-one-time-templates.md) for why both live views and note templates use the same codeblocks, [Variables and system values](variables-and-system-values.md) for `this`, `query`, and `@` values, and [Template tags](template-tags.md) and [Template filters](template-filters.md) for tags and filter pipelines.

---

## How codeblocks behave by note location

A `rhizome` codeblock does different jobs depending on which vault folder holds the note. Viewing any note directly in Obsidian is always read-only—files are created or modified only when you run a template command:

| Note location                                       | Role of `rhizome` codeblocks                                                                 | Viewing the note directly                                                                                                                     |
| :-------------------------------------------------- | :------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------- |
| **Normal vault note**                               | Read-only live dashboard, rollup, or `{% export %}` publisher (any number of blocks).        | Renders live output in place (`this` is the note itself, or the `from "<path>"` note).                                                        |
| **`<Rhizome folder>/templates/`**                   | One-time note generator or updater (1 or more blocks; surrounding prose documents the file). | Renders an in-memory simulated preview without touching disk. Run **Collect template inputs** to test `{% prompt %}` and `{% suggest %}`.     |
| **`<Rhizome folder>/partials/`** and **`layouts/`** | Presentation-only snippet or wrapper (**1 closed block**; no `{% query %}`).                 | Renders a standalone preview using `{% mock %}` preview inputs; surrounding prose is ignored when loaded by `{% render %}` or `{% layout %}`. |

See [One-time template tags](one-time-template-tags.md#codeblocks-by-note-location) for the full invocation matrix across **Create new note from template**, **Insert from template**, and **Create new note from unresolved link**.

### Live dashboard example

**Note: `Projects/Atlas.md`**

```markdown
---
tags: [project]
due: 2026-12-20
---
```

**Note: `Projects/Borealis.md`**

```markdown
---
tags: [project]
due: 2027-01-15
---
```

**Dashboard block:**

````markdown
```rhizome
{%- query projects -%}
  #project
{%- endquery -%}
{{ query.projects | sort: .due asc | list: (@item | wikilink) }}
```
````

**Rendered output:**

```markdown
- [[Projects/Atlas|Atlas]]
- [[Projects/Borealis|Borealis]]
```

---

## Fence options

You can customize how a codeblock previews, resolves `this`, or opens tabs by adding options after `rhizome` or `rhizome-sample` on the opening fence line:

````text
```rhizome [from "<vault-relative-path>"] [active | closed]
```rhizome-sample [from "<vault-relative-path>"] [active | closed]
````

- **`rhizome` vs. `rhizome-sample`:**
  - `rhizome` renders clean live output (with a hover **Copy Markdown** button on healthy blocks).
  - `rhizome-sample` opens the [sample workbench](glossary.md#sample-workbench) inside your note, showing a bounded `Sample preview` above `Template Walkthrough`, per-query `Query` walkthroughs, and nested `Concepts Reference` cards (see [Reading sample walkthroughs](../explanation/reading-sample-walkthroughs.md)).
- **`from "<vault-relative-path>"`:** Pins `this` across the entire block to another note in your vault (for example, `from "Projects/Atlas"`—`.md` is added automatically if omitted). It cannot be combined with `{% target %}` in the same codeblock; if the referenced file does not exist yet, the block renders cleanly with `this.file == null` and `rhizome-sample` notes the missing target.
- **`active` or `closed`:** Controls tab focus when a one-time template creates a note (`active` focuses the new note; `closed` writes the file without opening a tab; omitting both opens the note in a background tab).
- **Authoring capability badges:** Inside `<Rhizome folder>/templates/`, `partials/`, and `layouts/`, Live Preview and Source mode show an icon capability pill on each codeblock indicating which template commands run that block (see [One-time template tags](one-time-template-tags.md#codeblock-capability-badges-in-live-preview-and-source-mode)).

### Host-pinning example (`from`)

**Note: `Projects/Atlas.md`**

```markdown
---
status: active
owner: Ada Lovelace
---
```

**Codeblock in any other note:**

````markdown
```rhizome from "Projects/Atlas"
**{{ this.file.basename }}** — {{ this.properties.status }} ({{ this.properties.owner }})
```
````

**Rendered output:**

```markdown
**Atlas** — active (Ada Lovelace)
```

---

## Inline expressions

Write an inline code span starting with `◊` followed by a space (or type `` `loz `` and press **Enter**) to render a live value inline in both Live Preview and Reading view.

**Note: `Projects/Atlas.md`**

```markdown
---
status: active
---

Status: `◊ this.properties.status | upper`
Incoming links: `◊ this.backlinks | size`
Last updated: `◊ this.file.modified | date: "YYYY-MM-DD"`
```

**Rendered output:**

```markdown
Status: ACTIVE
Incoming links: 2
Last updated: 2026-12-17
```

Inline `◊` expressions read `this.*`, `@*` system values (including `@import.*`), and synchronous filter pipelines:

- Inside Markdown tables, write `\|` inside `` `◊ ...` `` spans you type by hand so the table column does not split; when a one-time template outputs a table row containing `` `◊ ...` ``, Rhizome escapes unescaped `|` pipes automatically.
- Vault-wide `{% query %}` blocks, `| content`, and `| banner` are codeblock-only; `query` is empty (`{}`) inside inline spans.

---

## Editor autocomplete

While editing Markdown notes in Live Preview or Source mode, Rhizome provides inline autocomplete popups for expressions, Lucide icons, and theme colors:

| What you type                                      | Where it triggers                                                   | What selecting an item inserts                                                                        |
| :------------------------------------------------- | :------------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------- |
| `` `lo `` or `` `loz ``                            | Note prose, headings, lists, callouts, and Markdown table cells     | `` `◊ ` `` with the cursor placed inside the inline expression.                                       |
| `` `ic ``, `` `ico ``, or `` `icon <search> ``     | Note prose, headings, lists, callouts, and Markdown table cells     | `` `◊ "<icon>" \| icon` `` (automatically escaping the pipe as `\|` inside Markdown table cells).     |
| `icon` or `icon <search>`                          | Start of an expression inside `` `◊ ...` `` or `rhizome` codeblocks | `"<icon>" \| icon` (or `"<icon>" \\                                                                   | icon` inside a Markdown table inline expression). |
| `"<search>" \| icon`                               | Inside the quotes before `\| icon`                                  | Replaces the quoted name with the selected Lucide icon name.                                          |
| `color: ` or `color: "<search>"` inside `\| icon:` | After `color:` in an `\| icon:` filter                              | Inserts `"<token>"` with live theme-text and theme-color swatches (matching `"dimmed"` to `"muted"`). |
