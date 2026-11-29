# `src/core/`

Domain logic with **zero runtime imports from `obsidian`**.
Everything here depends only on interfaces in `src/ports/` (via the
`@ports/*` alias), never on the Obsidian API or browser IndexedDB
directly.

## What belongs here

Pure algorithms and domain logic that must stay swappable and
unit-testable against fakes: business rules and derivations that
take/return plain data and depend only on `@ports/*` interfaces, never on
a concrete adapter. If it can be unit-tested with an in-memory fake
instead of the real Obsidian API or browser IndexedDB, it belongs
here.

### Current modules

- `src/core/search/` — Chevrotain lexer/parser (`SearchLexer`, `SearchParser`, including skipped Liquid comments `{% # ... %}` and `{% comment %}...{% endcomment %}`), metadata normalizer, semantic validator, linter, execution planner, evaluator, and progressive-shrinking `explainQuery` plan generator.
- `src/core/templates/` — Pure LiquidJS template engine (`renderRhizomeTemplate`), unified `<ArgList>` / `@*` kernel extensions (`rhizome-arg-parser.ts`, `rhizome-array-literal.ts`, `rhizome-operators.ts`, `rhizome-context-scope.ts`), custom tags (`{% query <name> [, cutoff: <Expr>] %}`, `{% target <Expr> %}`, `{% frontmatter <ArgList> %}`, `{% heading <Expr> %}`, `{% rhizome %}`), single-word filter library, and static codeblock/inline analyzers (`analyzeRhizomeCodeBlock`, `analyzeInlineRhizomeSpan`). See `docs/spec/Template Syntax.md` for the full grammar.

## What does not belong here

- Anything that touches `metadataCache`, `vault`, or `indexedDB` directly — that
  is adapter code, living outside `src/core`/`src/ports`.
- UI/consumer code (CodeMirror view plugins, sidebars, modals) — those
  depend on the Obsidian API directly and belong outside `src/core`.

## Enforcement

`eslint.config.mts` enforces this boundary via a `no-restricted-imports`
override on `src/core/**` and `src/ports/**`. A runtime import of `obsidian`
(or its subpaths) fails `npm run lint` / CI — never suppress
this rule with `eslint-disable`.

See `src/ports/README.md` for the full port/adapter boundary rationale. See
`docs/dev/tsdoc-conventions.md` for the doc-comment format used throughout
this codebase.
