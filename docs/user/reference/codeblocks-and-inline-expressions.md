# Codeblocks and inline expressions

Rhizome runs expressions in two containers inside your Markdown notes: multi-line `rhizome` (or `rhizome-sample`) fenced codeblocks for queries, tables, and note generation, and compact `` `◊ ...` `` inline code spans for single values inside prose.

See [Variables and system values](variables-and-system-values.md) for `this`, `query`, and `@` keywords, and [Template tags](template-tags.md) and [Template filters](template-filters.md) for tags and formatting filters.

---

## Codeblocks and live output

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

````text
```rhizome [from "<vault-relative-path>"] [active | closed]
```rhizome-sample [from "<vault-relative-path>"] [active | closed]
````

- **`rhizome` vs. `rhizome-sample`:**
  - `rhizome` renders clean live output (with a hover **Copy Markdown** button on healthy blocks).
  - `rhizome-sample` opens the [sample workbench](glossary.md#sample-workbench) inside your note, showing a bounded `Sample preview` above `Template Walkthrough`, per-query `Query` walkthroughs, and nested `Concepts Reference` cards (see [Reading sample walkthroughs](../explanation/reading-sample-walkthroughs.md)).
- **`from "<vault-relative-path>"`:** Pins `this` across the entire block to another note in your vault (for example, `from "Projects/Atlas"`—`.md` is added automatically if omitted).
  - Cannot be combined with `{% target %}` in the same codeblock.
  - If the referenced file does not exist yet, the block renders cleanly with `this.file == null` instead of failing, and `rhizome-sample` notes the missing target.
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

Write an inline code span starting with `◊` followed by a space to render a live value inline in both Live Preview and Reading view.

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

- Inline `◊` expressions can read `this.*`, `@*` values, and synchronous formatting and collection filters.
- Inside Markdown tables, write `\|` inside `` `◊ ...` `` spans you type by hand so the table column does not split; when a one-time template outputs a table row containing `` `◊ ...` ``, Rhizome escapes unescaped `|` pipes automatically.
- Vault-wide `{% query %}` blocks and `| content` are codeblock-only; `query` is empty (`{}`) inside inline spans.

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
