# Rhizome

Index frontmatter and inline properties, query notes across messy vaults, and generate or update Markdown from templates in Obsidian.

<!-- release-summary:start -->

> **Latest release (0.3.0):** Adds range-based uncertainty and forecasting (`~low, high~`, `| estimate`, `| plot`, and `| drivers`), cross-note `{% export %}` and `@import.*` value sharing, interactive template prompts and note-editing modes, unresolved-link note creation and folder templates, Live Preview inline-property badges with an **Inline properties** sidebar, and rich prose, duration, task-dependency, icon, and typography filters (requires Obsidian `1.15.1+`). See [CHANGELOG.md](CHANGELOG.md) for full details.

<!-- release-summary:end -->

<!-- ◊doc-screenshot: readme-two-pane-hero -->

## Get started in 60 seconds

Prerequisites: Obsidian `1.15.1` or newer with **Rhizome** enabled under **Settings → Community plugins**.

1. Open any scratch note, **type** ``Today is `loz``, and press **Enter**—Rhizome expands it to `` `◊ ` `` with your cursor inside so you never have to copy-paste `◊`. Type `@today`, press **Tab** to step outside the backticks, and add a second inline expression for the note's modified date:

   ```markdown
   Today is `◊ @today` (last edited `◊ this.file.modified | date: "YYYY-MM-DD"`).
   ```

   Move your cursor off the line (or switch to **Reading view**) to see the live dates rendered inline:

   > Today is 2026-12-25 (last edited 2026-12-25).

2. Below that line, paste a `rhizome-sample` codeblock to find notes modified between the start of the year and today (`@thisyear..@today`), then sort, slice, and list the five newest as wiki-links:

   ````markdown
   ```rhizome-sample
   {%- query recent -%}
     file.modified in @thisyear..@today
   {%- endquery -%}
   {{ query.recent | sort: file.modified desc | slice: 0, 5 | list: (@item | wikilink) }}
   ```
   ````

   `rhizome-sample` opens Rhizome's built-in authoring workbench right inside your note—showing a bounded **Sample preview** above expandable **Template Walkthrough** and **Query `recent`** callouts that explain how many vault notes matched and show the exact local calendar boundaries for `@thisyear..@today` (whereas leaving a `{% query %}` body empty selects your entire vault).

3. Once the preview and walkthrough look right, change the opening fence from ` ```rhizome-sample ` to ` ```rhizome ` to render clean live Markdown that updates automatically as notes change.

## What you can do with Rhizome

- **Keep Reading view clean with comment-based inline properties:** Record mid-paragraph metadata (`%%.owner:: Ada%%`, `%%!milestone:: Beta%%`) or annotate full sentences (`%%~highlight::%%Key finding%%%%`) inside standard Obsidian `%%...%%` comments so Reading view, PDF exports, and Obsidian Publish stay free of bracket clutter.
- **Query organic vaults without false positives:** Select notes by properties, `#tags`, tasks, links, multi-hop backlinks, and block-scoped phrases (`search(...)`). Notes with missing or mistyped properties stay out of `!=` and `not` results until you ask for `is missing`, `is invalid`, or a nullable `?` operator.
- **Shape reports and generate notes with one language:** Use the same expressions and filter pipelines across inline `` `◊ ...` `` values, live ` ```rhizome ` blocks, cross-note `{% export %}` / `@import.*` values, and reusable templates that create or update notes.

## Documentation

Full end-user documentation is published on the [Rhizome documentation site](https://mlao-pdx.github.io/rhizome/):

- **[Reference](https://mlao-pdx.github.io/rhizome/reference/query-syntax/)** — Complete syntax tables and self-contained copyable examples for queries, codeblocks, inline `◊` expressions, template tags and filter pipelines, inline properties, classifiers, commands, settings, and the [glossary](https://mlao-pdx.github.io/rhizome/reference/glossary/).
- **[Concept explanations](https://mlao-pdx.github.io/rhizome/explanation/select-vs-shape/)** — How queries and filter pipelines fit together, how live codeblocks and one-time templates share one language, why missing and invalid properties stay out of `!=` and `not`, and how range-based forecasting works.
- **[Build with AI](https://mlao-pdx.github.io/rhizome/ai-guide/)** — Version-matched AI authoring guide, [`llms.txt`](https://mlao-pdx.github.io/rhizome/llms.txt) / `.md` documentation twins, and pre-filled Duck.ai links for generating or converting queries and templates.

## Installation and compatibility

- Requires **Obsidian `1.15.1+`** on desktop (macOS, Windows, Linux) and mobile (iOS, iPadOS, Android).
- In Obsidian, open **Settings → Community plugins**, select **Browse**, search for **Rhizome**, select **Install**, and select **Enable**.

## Privacy, network, and vault safety

- **100% local and offline:** Rhizome makes zero network requests, connects to zero external services, and collects zero telemetry or analytics.
- **Read-only indexing and live views:** Indexing stores derived metadata and exported path declarations locally in browser IndexedDB. Live `` `◊ ...` `` expressions, ` ```rhizome ` codeblocks, and `{% export %}` / `{% import %}` evaluations run in memory on demand (with reserved `rhizome.*` settings as the sole implicit-read exception) and never modify files on disk.
- **Opt-in file edits only:** Rhizome creates or edits vault notes only when you explicitly run a template command (such as **Create new note from template** or **Insert from template**). All frontmatter updates use Obsidian's atomic frontmatter API, and deleting or disabling Rhizome leaves your notes as standard Markdown.
- **Local diagnostic logs (off by default):** Optional troubleshooting logs under **Settings → Rhizome → Diagnostics** stay inside `<Rhizome folder>/logs/` in your vault and redact vault text unless you review the marked column before sharing a bug report.

## Issues, feature requests, and project scope

Report bugs or propose features on [GitHub Issues](https://github.com/mlao-pdx/rhizome/issues).

- **Pull requests are not accepted.** Rhizome is maintained solo to keep its language semantics and architecture cohesive. Bug reports with minimal vault reproductions are very welcome.
- **Opinionated feature bar:** Feature requests are welcome, with the forewarning that Rhizome is deliberately opinionated. Proposals must fit our [Design principles](docs/principles.md) and [Language principles](docs/language-principles.md) cleanly—in particular _Language over configuration_: Rhizome avoids adding settings toggles when behavior can be expressed directly in the query or template language.

I make Rhizome available in the hope that it’s useful to others. I intend for it to remain local-only and will work to address security issues and bugs reported to me. Rhizome is a personal project, maintained without a commitment to accept contributions or implement feature requests.

## License

MIT — see [LICENSE](LICENSE) and [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

## Credits

Originally scaffolded from [obsidian-sample-plugin](https://github.com/obsidianmd/obsidian-sample-plugin) (0BSD).
