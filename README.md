# Rhizome

Index frontmatter and inline properties, query notes across messy vaults, and generate or update Markdown from templates in Obsidian.

<!-- release-summary:start -->

> **Latest release (0.2.0):** Introduces Rhizome's initial pre-release engine for Obsidian (`1.14.0+` on desktop and mobile): four-valued vault queries with full-text prose search and graph traversal, reactive Liquid templates and inline `◊` expressions, one-time note generation, and an interactive `rhizome-sample` authoring workbench. See [CHANGELOG.md](CHANGELOG.md) for full details.

<!-- release-summary:end -->

<!-- ◊doc-screenshot: readme-two-pane-hero -->

## Get started in 60 seconds

Prerequisites: Obsidian `1.15.1` or newer with **Rhizome** enabled under **Settings → Community plugins**.

1. Open any scratch note and paste these two inline expressions:

   ```markdown
   Today is `◊ @today` (last edited `◊ this.file.modified | date: "YYYY-MM-DD"`).
   ```

   Move your cursor off the line (or switch to **Reading view**) to see the live dates rendered inline:

   > Today is 2026-12-08 (last edited 2026-12-08).

2. Below that line, paste a `rhizome` codeblock to list your five most recently edited notes as wiki-links:

   ````markdown
   ```rhizome
   {%- query recent -%}
   {%- endquery -%}
   {{ query.recent | sort: file.modified desc | slice: 0, 5 | list: (@item | wikilink) }}
   ```
   ````

   Rhizome renders a live Markdown bullet list that updates automatically as notes change.

3. Change the opening fence from ` ```rhizome ` to ` ```rhizome-sample ` to open the built-in authoring workbench right inside your note—showing a bounded sample preview alongside a plain-language query walkthrough and property diagnostics.

## What you can do with Rhizome

- **Keep Reading view clean with comment-based inline properties:** Record mid-paragraph metadata (`%%.owner:: Ada%%`, `%%!milestone:: Beta%%`) or annotate full sentences (`%%~highlight::%%Key finding%%%%`) inside standard Obsidian `%%...%%` comments so Reading view, PDF exports, and Obsidian Publish stay free of bracket clutter.
- **Query organic vaults without false positives:** Filter by properties, `#tags`, tasks, links, multi-hop backlinks, and block-scoped phrases (`search(...)`). Notes with missing or mistyped properties stay out of `!=` and `not` results until you explicitly ask for `is missing` or `is invalid`.
- **Shape reports and generate notes with one language:** Use the same expressions and filters across inline `` `◊ ...` `` values, live ` ```rhizome ` blocks, and reusable templates that create or update notes.

## Documentation

Full end-user documentation is organized along the four Diátaxis quadrants on the [Rhizome documentation site](https://publish.obsidian.md/rhizome):

- **[Tutorials](https://publish.obsidian.md/rhizome/Documentation/Tutorials)** — Step-by-step lessons starting from `` `◊ @today` `` up to multi-note templates.
- **[How-to guides](https://publish.obsidian.md/rhizome/Documentation/How-to)** — Focused recipes for daily logs, task rollups, and migrating from Dataview, Templater, or QuickAdd.
- **[Reference](https://publish.obsidian.md/rhizome/Documentation/Reference)** — Complete syntax tables for filters, templates, inline properties, classifiers, commands, settings, and the glossary.
- **[Explanation](https://publish.obsidian.md/rhizome/Documentation/Explanation)** — Why missing and invalid properties behave safely in queries, and why inline properties use Obsidian comments.

## Installation and compatibility

- Requires **Obsidian `1.15.1+`** on desktop (macOS, Windows, Linux) and mobile (iOS, iPadOS, Android).
- In Obsidian, open **Settings → Community plugins**, select **Browse**, search for **Rhizome**, select **Install**, and select **Enable**.

## Privacy, network, and vault safety

- **100% local and offline:** Rhizome makes zero network requests, connects to zero external services, and collects zero telemetry or analytics.
- **Read-only indexing and live views:** Indexing stores derived metadata locally in browser IndexedDB. Live `` `◊ ...` `` expressions and ` ```rhizome ` codeblocks never modify files on disk.
- **Opt-in file edits only:** Rhizome creates or edits vault notes only when you explicitly run a template command (such as **Create new note from template** or **Insert from template**). All frontmatter updates use Obsidian's atomic frontmatter API, and deleting or disabling Rhizome leaves your notes as standard Markdown.
- **Local diagnostic logs (off by default):** Optional troubleshooting logs under **Settings → Rhizome → Diagnostics** stay inside `<Rhizome folder>/logs/` in your vault and redact vault text unless you review the marked column before sharing a bug report.

## Issues, feature requests, and project scope

Report bugs or propose features on [GitHub Issues](https://github.com/mlao-pdx/rhizome/issues).

- **Pull requests are not accepted.** Rhizome is maintained solo to keep its language semantics and architecture cohesive. Bug reports with minimal vault reproductions are very welcome.
- **Opinionated feature bar:** Feature requests are welcome, with the forewarning that Rhizome is deliberately opinionated. Proposals must fit our [Design principles](docs/principles.md) and [Language principles](docs/language-principles.md) cleanly—in particular _Language over configuration_: Rhizome avoids adding settings toggles when behavior can be expressed directly in the query or template language.
- For local build, testing, and architectural details, see [Architecture and testing](docs/dev/architecture-and-testing.md).

## License

MIT — see [LICENSE](LICENSE) and [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

## Credits

Originally scaffolded from [obsidian-sample-plugin](https://github.com/obsidianmd/obsidian-sample-plugin) (0BSD).
