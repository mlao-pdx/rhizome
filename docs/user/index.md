---
◊Rhizome:
  "001": "Do not index or query."
---

# Rhizome documentation

Rhizome indexes note properties, tags, tasks, headings, links, and prose blocks in your Obsidian vault, then lets you query, format, and generate Markdown using one consistent language.

## Documentation map

Rhizome's documentation is organized into four sections based on what you want to accomplish, backed by a live sample dataset you can query directly:

### Tutorials

Step-by-step lessons (`Tutorials/`) that build from inline `◊` values up to multi-note templates are scheduled alongside final interactive visual captures.

### How-to guides

Goal-focused recipes (`How-to/`)—including migration guides for Dataview, Templater, and QuickAdd—are scheduled alongside final interactive visual captures.

### Reference

Complete factual guides for syntax, properties, commands, and settings:

- [[Reference/Glossary|Glossary]] — Plain-language definitions of Rhizome terms.
- [[Reference/Filter syntax|Filter syntax]] — Note fields, boolean logic, comparisons, date math, missing/invalid checks, linked-note traversal, and `search(...)`.
- [[Reference/Template syntax|Template syntax]] — Codeblock options (`rhizome`, `rhizome-sample`, `from`), inline `◊` expressions, `this` and `query`, `@` system values, tags, filters (`| icon`, `| embed`, `| table`, and more), editor autocomplete, commands, and settings.
- [[Reference/Inline properties|Inline properties]] — Comment-wrapped `.`, `!`, and `~` properties, `- key:: value` list properties, `◊prepend` and `◊append` position markers, and legacy Dataview fields.
- [[Reference/Classifier syntax|Classifier syntax]] — Grouping and scoping properties with contexts (`>`), alternates (`|`), parentheses, and wildcards (`.(...)`).
- [[Reference/Property types and coercion|Property types and coercion]] — How Obsidian property types, frontmatter values, and inline values determine numbers, dates, checkboxes, and text.

### Explanation

Background on how Rhizome handles real-world vaults:

- [[Explanation/How missing and invalid properties behave|How missing and invalid properties behave]] — Why missing or mistyped properties stay out of `!=` and `not` results instead of flooding your queries with unrelated notes.
- [[Explanation/Reading sample walkthroughs|Reading sample walkthroughs]] — How to inspect `Sample preview`, `Template Walkthrough`, `Query` walkthroughs, `Things to Check`, and `Concepts Reference` inside a `rhizome-sample` block.
- [[Explanation/Why inline properties use comments|Why inline properties use comments]] — How wrapping inline metadata in `%%...%%` comments keeps Reading view, PDF exports, and Obsidian Publish clean.

### Live sample dataset (`Examples/`)

Self-contained notes indexed by Rhizome for testing queries and templates:

- [[Examples/Project Atlas|Project Atlas]] — Active project note with frontmatter properties, `.` / `!` / `~` / list inline properties, tasks, and an `◊append` position marker.
- [[Examples/Project Borealis|Project Borealis]] — Research project showing how missing properties and non-numeric placeholders (`priority:: TBD`) behave in queries, plus `\#` tag escaping.
- [[Examples/Book - Thinking in Systems|Thinking in Systems]] — Reading note using contextual frontmatter keys (`rating > clarity`) and `~` multi-context sentence highlights (`highlight > (Chapter 1 | systems)`).
- [[Examples/Book - Designing Data-Intensive Applications|Designing Data-Intensive Applications]] — Reading note demonstrating inline numbers, checkboxes, ISO dates, leading-zero codes (`0042`), and outgoing links.
- [[Examples/Field Notes - Synaptic Plasticity|Field Notes - Synaptic Plasticity]] — Research log exercising `search(...)` phrases, `"stem*"` prefix matching, `near:` word proximity, and inline `#tags`.
