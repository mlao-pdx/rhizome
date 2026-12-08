---
◊Rhizome:
  "001": "Do not index or query."
---

# Rhizome Documentation

Rhizome is an index and template engine for Obsidian. It indexes YAML frontmatter, Reading-mode zero-leak `%%...%%` inline properties, bare list properties, links, tasks, headings, and prose blocks into an incremental cache, then exposes a unified four-valued query and Liquid template model across live codeblocks, inline expressions, and one-time note generation.

## Documentation Map

Rhizome's documentation follows the four Diátaxis quadrants alongside a live sample dataset:

### Reference

Complete syntax, grammar, type coercion, and normalization specifications:

- [[Reference/Filter Syntax|Filter Syntax]] — Document data model (`VaultQueryMatch`), formal grammar with generated railroad diagrams, boolean/comparison/epistemic operators, graph traversal arrows, correlated subqueries, and positional `search(...)`.
- [[Reference/Template Syntax|Template Syntax]] — LiquidJS `10.31.0` execution model, bare `this` and `query` namespaces, read-only `@*` runtime globals, opening-fence `from "<path>"` host pinning, inline `◊` expressions, partials/layouts, and supported vs. retired tags.
- [[Reference/Property Types and Coercion|Property Types and Coercion]] — Three-rung property type precedence (explicit `.obsidian/types.json`, one-way frontmatter-to-inline propagation, and per-occurrence assessment), symmetric scalar projection, and harmonized runtime target coercion.
- [[Reference/Classifier Algebra|Classifier Algebra]] — Structured `classify()` headers (`(...)`, adjacency concatenation, context `>`, alternate `|`), escaping rules, outcome limits, classified frontmatter keys, and wildcard `.(...)` selectors.
- [[Reference/Inline Properties|Inline Properties]] — Delimited `.` / `!` / `~` comment carriers, `bare` list properties, standalone `◊prepend` / `◊append` PositionMarkers, Unified Scanner excluded ranges, tag attribution, and legacy Dataview fallback.

### Explanation

Architectural rationale and mental models behind Rhizome's design:

- [[Explanation/Four-Valued Logic|Four-Valued Logic]] — Why Open-World user properties evaluate across four epistemic states (`TRUE`, `FALSE`, `VACUOUS`, `INVALID`) while Closed-World collections stay two-valued (`TRUE`, `FALSE`).
- [[Explanation/Reading-Mode Zero-Leak Carriers|Reading-Mode Zero-Leak Carriers]] — How Obsidian `%%...%%` comment pairing preserves clean prose in Reading mode, PDF exports, and static publishing without plugin JavaScript.

### Tutorials & How-To Guides

Guided walkthroughs (`Tutorials/`) and task-focused recipes (`How-To/`) for interactive modals, template triggers, and editor workflows are scheduled alongside final visual captures in Stage 6.

### Live Sample Dataset (`Examples/`)

Self-contained notes indexed by Rhizome for experimenting with queries and expressions:

- [[Examples/Project Atlas|Project Atlas]] — Active project demonstrating YAML frontmatter scalars, `.` / `!` / `~` / `bare` inline properties, inline tag attribution, tasks, and PositionMarkers.
- [[Examples/Project Borealis|Project Borealis]] — Research project illustrating missing properties (`VACUOUS`), frontmatter-propagated inline coercion outliers (`INVALID`), and `\#` tag-escape handling.
- [[Examples/Book - Thinking in Systems|Book - Thinking in Systems]] — Reading note showcasing classified frontmatter keys (`rating > (clarity | depth)`) and `~` prose highlights.
- [[Examples/Book - Designing Data-Intensive Applications|Book - Designing Data-Intensive Applications]] — Reading note demonstrating Rung-3 standalone inline numbers, booleans, ISO dates, leading-zero text identifiers, and multi-hop links.
- [[Examples/Field Notes - Synaptic Plasticity|Field Notes - Synaptic Plasticity]] — Research log exercising block-aligned `search(...)` phrases, `"stem*"` prefix matching, `near:` proximity windows, and co-located `#tags`.
