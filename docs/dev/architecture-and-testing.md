# Architecture and testing

Developer reference for Rhizome's module boundaries, test suites, documentation sync pipeline, and linting rules.

## Hexagonal architecture

Rhizome separates domain logic from Obsidian runtime adapters:

- `src/core` — pure domain logic (scanner, classifier, query compiler/evaluator, and LiquidJS template extensions). Never imports `obsidian` at runtime.
- `src/ports` — technology-agnostic interfaces (`LoggerPort`, etc.). Never imports `obsidian` at runtime.
- `src/adapters` — implements ports against the Obsidian API, CodeMirror 6, and browser IndexedDB.
- `src/ui` and `src/settings.ts` — Obsidian modals, views, and declarative `PluginSettingTab` definitions.
- `src/main.ts` — minimal plugin lifecycle (`onload`, `onunload`, and command/processor registration).

## Testing

Unit tests run on [Vitest](https://vitest.dev/); exploratory property tests run on [fast-check](https://fast-check.dev/); live desktop/mobile end-to-end tests run against Obsidian via `@cucumber/gherkin` and `scripts/obsidian-ctl.mjs`.

```sh
npm test               # run unit tests once
npm run test:watch     # run unit tests in watch mode
npm run test:coverage  # unit tests with a local coverage report (./coverage/)
```

There are three test tiers:

- `*.test.ts` — fast, deterministic unit and regression tests. Enforced in CI (`lint.yml`) and by the `pre-push` git hook.
- `*.properties.test.ts` — [fast-check](https://fast-check.dev/) property tests. **Local-only**: never run in CI or git hooks so CI stays fast and deterministic.
- `tests/obsidian/features/*.feature` — live-Obsidian BDD scenarios executed via `npm run test:obsidian` when Obsidian desktop is open with the `obsidian-narradin` vault loaded.

Run property tests locally with:

```sh
npm run test:properties
npm run test:properties:watch
```

### Promoting a `fast-check` finding to a permanent regression

When a property test fails, it writes a JSON counterexample artifact to `.fast-check-findings/<id>.json` (gitignored, local debugging artifact):

1. Run `npm run test:properties` locally.
2. A failing property writes `.fast-check-findings/<id>.json`.
3. Run `npm run test:promote` and select the finding. This appends a permanent entry to `docs/dev/fast-check-log.md` (tracked, append-only) so the counterexample is recorded even if the scratch JSON file is deleted.
4. Copy the printed regression template into the matching `*.test.ts` file, fill in the assertion, and verify it fails against the current code.
5. Fix the implementation until both the new regression test and the original property test pass.
6. Delete the scratch finding via the promote script prompt (or manually).

Conventions:

- `assertProperty(id, property)` uses a stable slug `<module-path>__<short-description>`, e.g. `smoke/clamp__result-within-bounds`.
- Colocate shared `fast-check` arbitraries in `<module>.arbitraries.ts` beside the module under `src/core` or `tests/`, imported from both `.test.ts` and `.properties.test.ts`.

## User documentation sync & grammar diagrams

- User documentation lives in `docs/user/` (governed by `.kilo/skill/user-documentation/SKILL.md` and `docs/spec/User Documentation Pipeline Specification.md`) and syncs into `obsidian-narradin/Documentation/` via:
  ```sh
  npm run docs:sync
  npm run docs:check
  ```
- Developer query-grammar railroad diagrams in `docs/railroad/` regenerate via `npm run docs:railroad` (also run automatically during `npm run build`).

## Linting, formatting, and bundle auditing

Lint runs on [ESLint](https://eslint.org/) (`eslint.config.mts`); formatting runs on [Prettier](https://prettier.io/).

```sh
npm run typecheck      # tsc --noEmit
npm run lint           # ESLint (obsidianmd + boundary + tsdoc rules)
npm run format         # Prettier write
npm run check:licenses # production license allowlist check
npm run build && npm run audit:bundle
```

- `eslint-plugin-obsidianmd`'s recommended config provides the base Obsidian API ruleset.
- `eslint-config-prettier` disables stylistic ESLint rules owned by Prettier.
- `src/core/**` and `src/ports/**` enforce `no-restricted-imports` banning `obsidian` imports (`src/core/README.md`). Never suppress this boundary rule with `eslint-disable`—fix the import boundary instead.
- TSDoc conventions are documented in `docs/dev/tsdoc-conventions.md`.
