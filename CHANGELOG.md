# Changelog

All notable changes to Rhizome are documented in this file.

## [0.2.0] - 2026-12-02

Introduces Rhizome's initial pre-release engine for Obsidian (`1.14.0+` on desktop and mobile): four-valued vault queries with full-text prose search and graph traversal, reactive Liquid templates and inline `◊` expressions, one-time note generation, and an interactive `rhizome-sample` authoring workbench.

### Features

- **Vault indexing and four-valued query language:** Filter frontmatter, inline properties, tags, links, backlinks, and tasks using four-valued epistemic logic, temporal literals and ranges (`@today` and relative offsets), full-text prose `search()` (phrase, proximity, and fuzzy matching), `@this` host-note references, multi-hop link traversal, and `@query` wave composition.
- **Reactive `rhizome` code blocks and Liquid templates:** Render live-updating vault queries with `{% query %}` (including configurable `cutoff` limits), partials, layouts, and built-in filters for sorting, grouping, aggregation, Markdown `table` and `list` output, recursive `heading` trees, spatial/location projections, wikilinks, and Moment.js/strftime `date` formatting.
- **`rhizome-sample` authoring workbench and explain plans:** Preview sampled query results alongside plain-English filter narratives, template scope and output-size diagnostics, and footnoted concept references before deploying queries in live notes.
- **Inline `◊` expressions:** Evaluate host-note properties and Liquid filter pipelines directly in Live Preview and Reading view, with editor autocomplete and the **Insert inline expression** command.
- **One-time note and cursor templates:** Generate notes or insert rendered content with **Create new note from template** and **Insert from template**, supporting `{% target %}` destination paths (`active` and `closed` tab modes), atomic `{% frontmatter %}` updates, and a configurable **Default new-note folder** fallback ladder.
- **Editor linting and render safety:** Surface query and template diagnostics inline in the editor, display standby callouts during heavy renders, and quarantine runaway templates behind a crash sentinel so vault navigation stays responsive.
- **Folder exclusions and plugin settings** (**Settings → Rhizome**): Configure the root **Rhizome folder** (`◊Rhizome` by default), exclude vault-relative folder prefixes with live cache eviction under **Excluded folders**, trigger **Rebuild index**, and opt into segmented Markdown logs under **Diagnostics**.

### Performance improvements

- **Incremental IndexedDB-backed caching:** Hydrate scanned note bodies and prose indexes from IndexedDB, time-slice background vault reconciliation, and debounce vault/metadata refresh passes to keep Obsidian startup light.
- **Fast pane switching and link rebinding:** Cache rendered code blocks across remounts and rebind resolved links in place so switching tabs or editing unrelated notes avoids redundant query passes.
