# Architecture and testing

Developer reference for Rhizome's module boundaries, test suites, Zensical documentation pipeline, and linting rules.

## Hexagonal architecture

Rhizome separates domain logic from Obsidian runtime adapters:

- `src/core` — pure domain logic (scanner, classifier, query compiler/evaluator, bounded LRU caches, and LiquidJS template extensions). Never imports `obsidian`, `@codemirror/*`, `fake-indexeddb`, or adapter/UI modules. Differential test oracles move to `tests/helpers/oracle/` in `Chunk 4.1r1` and must never live in `src/`.
- `src/ports` — technology-agnostic interfaces (`LoggerPort`, `IconPort`, etc.). Never imports `obsidian`, `@codemirror/*`, or `fake-indexeddb`.
- `src/adapters` — implements ports against the Obsidian API, CodeMirror 6, and browser IndexedDB (coordinating IndexedDB lifecycles in `IdbConnection` from `Chunk 4.1r1`, index lifecycle in `VaultIndexCoordinator` and `.obsidian/types.json` in `VaultPropertyTypeStore` from `Chunk 4.1r2`, and codeblock mounts in `CodeBlockMountController` from `Chunk 4.1r3`).
- `src/ui` and `src/settings.ts` — Obsidian modals, views, and declarative `PluginSettingTab` definitions.
- `src/main.ts` — minimal plugin lifecycle (non-blocking `onload`, `onunload`, and command/processor/extension registration; reduced to `<= 250` lines in `Chunk 4.1r2`).
- `tests/helpers/` — shared typed Obsidian/DOM fakes and differential reference oracles (`Chunk 4.1r1`+) so `src/adapters` and `src/ui` never carry mock-accommodating casts.

## Testing

Unit tests run on [Vitest](https://vitest.dev/); exploratory property tests run on [fast-check](https://fast-check.dev/); live desktop/mobile end-to-end tests run against Obsidian via `@cucumber/gherkin` and `scripts/obsidian-ctl.mjs`.

```sh
npm test               # run unit tests once
npm run test:watch     # run unit tests in watch mode
npm run test:coverage  # unit tests with a local coverage report (./coverage/)
npm run check:commits    # Conventional Commit check on unpushed commits (also enforced by .husky/commit-msg)
npm run docs:check       # local Zensical strict build + llms.txt/.md twin check (auto-bootstraps .venv via uv/python3)
npm run verify:push      # tiered + tree-hash-stamped pre-push gate (scripts/verify-push.mjs; pass --full via verify:push:full)
```

There are three test tiers:

- `*.test.ts` — fast, deterministic unit and regression tests. Enforced locally by `npm run verify:push` (`scripts/verify-push.mjs`, which classifies diffs into 4 tiers—Tier 0 internal/spec docs, Tier 1 `chore(release)` commits, Tier 2 user docs + local Zensical `docs:check`, and Tier 3 full `typecheck` + `check:health` + `check:knip` + `lint` + `npm test`, recording a content-addressed Git blob manifest stamp in `node_modules/.cache/verify-push-stamp.json` so pre-commit verification never re-runs identically on `git push`), during `npm run release` (`tests/unit/user-docs.test.ts` + `docs:check`), and on clean-room tag builds in `.github/workflows/release.yml`.
- `*.properties.test.ts` — [fast-check](https://fast-check.dev/) property tests. **Local-only**: never run in CI or git hooks so CI stays fast and deterministic.
- `tests/obsidian/features/*.feature` — live-Obsidian BDD scenarios executed via `npm run test:obsidian` (which wraps Vitest in `caffeinate -di` on macOS so display/idle sleep and Electron App Nap never throttle unfocused CDP/IPC runs) when Obsidian desktop is open with the `obsidian-narradin` vault loaded:
  - **Targeted feature/tag runs (fast iteration, default 2-minute shell timeout is sufficient):** `npm run test:obsidian -- -t "Feature: <Name>"` or `RHIZOME_BDD_TAGS="@tag" npm run test:obsidian`.
  - **Full serial suite (`npm run test:obsidian`):** Always pass a **20-minute shell timeout (`timeout: 1200000` ms)**—never run the unfiltered 160+ scenario serial suite under a 2-minute (`120000` ms) timeout, which terminates Vitest mid-run before `Test/` teardown completes.

Run property tests locally with:

```sh
npm run test:properties
npm run test:properties:watch
```

### Selective TDD: Test-First vs. Test-After by Layer

Rhizome follows an architecture-tiered **Contract & Conformance First (Selective TDD)** workflow (governed by `.kilo/skill/selective-tdd/SKILL.md` and `docs/spec/Architecture and Code Health Specification.md` §1.2, §5, §6 `I003`):

- **Test-First (`RED -> GREEN -> REFACTOR`):** Mandatory for (a) all bug fixes, code-review findings, runtime `/audit-architecture` Must-Fix blockers, and promoted `fast-check` / soak counterexamples across _any_ layer, and (b) pure `@core` domain logic, `@ports` interfaces, independent reference evaluators in `tests/helpers/oracle/`, and stateful index/cache/sync adapters (`TaskBlockIndex`, `VaultTreeOrderIndex`, `MentionIndex`, `ExportGraph`, `PluginDataStore`, `PublicApi`) tested against shared typed fakes in `tests/helpers/`.
- **Test-After / Probe-Driven (`IMPLEMENT -> PROBE -> LOCK`):** Used for interactive Obsidian & CodeMirror 6 surfaces (`src/ui/**`, `RhizomeSettingTab`, CM6 `StateField`/`ViewPlugin` decorations, `EditorSuggest` DOM rendering, offscreen `.theme-light` `<canvas>` rasterizers), generative `*.properties.test.ts` amplification, and live-Obsidian `.feature` BDD scenarios—plus `r`-chunk `< 350`-LOC splits, which keep existing public-seam tests green rather than coupling micro-tests to private split helpers.
- **4-step seam loop:** (1) Stub public signatures (`throw new Error('Not implemented')`) so `npm run typecheck` compiles, and update `tests/helpers/oracle/` directly from spec prose first; (2) write public-seam conformance & symmetric invalidation tests (`*.test.ts`) and run `npx vitest run <test-file>` once to confirm behavioral `RED`; (3) implement to `GREEN` and refactor under `npm run check:health` (`<= 350` LOC, `BoundedLruMap`) and `npm run lint` without `*ForTesting` leaks or private helper exports; (4) amplify with `fast-check` properties, probe UI/CM6 via `/verify-in-obsidian`, and lock end-to-end UX with `.feature` scenarios.

### Promoting a `fast-check` finding to a permanent regression

When a property test fails, it writes a JSON counterexample artifact to `.fast-check-findings/<id>.json` (gitignored, local debugging artifact):

1. Run `npm run test:properties` locally.
2. A failing property writes `.fast-check-findings/<id>.json`.
3. Run `npm run test:promote` and select the finding. This appends a permanent entry to `docs/dev/fast-check-log.md` (tracked, append-only) so the counterexample is recorded even if the scratch JSON file is deleted.
4. Copy the printed regression template into the matching `*.test.ts` file, fill in the assertion, and run `npx vitest run <test-file>` **before** editing `src/**` to confirm behavioral `RED` (per the Defect-First rule in `.kilo/skill/selective-tdd/SKILL.md`).
5. Fix the implementation at its architectural root cause until both the new regression test and `npm run test:properties` pass (`GREEN`).
6. Delete the scratch finding via the promote script prompt (or manually).

Conventions:

- `assertProperty(id, property)` uses a stable slug `<module-path>__<short-description>`, e.g. `smoke/clamp__result-within-bounds`.
- Colocate shared `fast-check` arbitraries in `<module>.arbitraries.ts` beside the module under `src/core` or `tests/`, imported from both `.test.ts` and `.properties.test.ts`.

## User documentation pipeline & grammar diagrams

- End-user documentation lives in `docs/user/` (`index.md`, `ai-guide.md`, `reference/*.md`, `explanation/*.md`, `assets/*.png`, governed by `.kilo/skill/user-documentation/SKILL.md` and `docs/spec/User Documentation Pipeline Specification.md`) and is configured in root `zensical.toml` + `docs/requirements.txt` (`zensical==0.1.6`):
  - **Local headless & Zensical verification:** `npm test` runs `tests/unit/user-docs.test.ts` in pure Node (verifying kebab-case filenames, pillar-specific line and UTF-8 byte budgets, `zensical.toml` `nav` parity, CommonMark relative link and `#heading-slug` resolution, anti-jargon and admonition hygiene, Chevrotain/Liquid syntax validity across every authored `rhizome` / `rhizome-sample` / `◊` example, and `docs/user/ai-guide.md` version-stamp parity), and `npm run docs:check` (invoked automatically by `verify:push` whenever `docs/user/**`, `zensical.toml`, or `docs/requirements.txt` change, and during `npm run release`) auto-bootstraps `.venv` via `uv` (or `python3 -m venv`) and runs `zensical build --clean --strict` + `/llms.txt` and `.md` twin checks locally.
  - **CI strict build & release-locked GitHub Pages deployment:** `.github/workflows/lint.yml` runs `zensical build --clean --strict` (including `/llms.txt`, `/llms-full.txt`, and `.md` twins) on pushes and pull requests. `.github/workflows/docs.yml` deploys `https://mlao-pdx.github.io/rhizome/` strictly on `release: types: [published]` from `refs/tags/${{ github.event.release.tag_name }}` (plus manual `workflow_dispatch`).
  - **One-time GitHub repository prerequisite:** Enable **Settings → Pages → Build and deployment → Source: GitHub Actions** once in the GitHub repository settings before the first `docs.yml` deployment.
- Developer query-grammar railroad diagrams in `docs/railroad/` regenerate via `npm run docs:railroad` (also run automatically during `npm run build`).

## Linting, formatting, and bundle auditing

Lint runs on [ESLint](https://eslint.org/) (`eslint.config.mts`); formatting runs on [Prettier](https://prettier.io/); code-health ratchets run via `scripts/check-code-health.mjs` (`Chunk 4.1r1`+).

```sh
npm run typecheck      # tsc --noEmit
npm run lint           # ESLint (obsidianmd + boundary + tsdoc rules)
npm run check:health   # module line ceilings, mutable global state, boundary & manifest checks
npm run format         # Prettier write
npm run check:licenses # production license allowlist check
npm run build && npm run audit:bundle
```

- `eslint-plugin-obsidianmd`'s recommended config provides the base Obsidian API ruleset.
- `eslint-config-prettier` disables stylistic ESLint rules owned by Prettier.
- `src/core/**` and `src/ports/**` enforce `no-restricted-imports` (`src/core/README.md`). `Chunk 4.1r1` reorders `eslint.config.mts` so the `src/core/**` + `src/ports/**` block appears _after_ `src/**/*.ts` (preventing flat-config rule replacement) with the full union of `obsidian`, `@codemirror/*`, `fake-indexeddb`, and relative adapter/UI bans. Never suppress this boundary rule with `eslint-disable`—fix the import boundary instead.
- TSDoc conventions are documented in `docs/dev/tsdoc-conventions.md`.

## Code health and smell re-assessment

Normative rules live in `docs/spec/Architecture and Code Health Specification.md`:

- **Module size ratchet (`npm run check:health`):** Newly created and unlisted `src/**/*.ts` modules are capped at `<= 350` lines (targeting `200–300` lines per `AGENTS.md`). Existing oversized files are tracked in a downward-only ceiling table that fails on growth and tightens whenever a file shrinks by `>= 25` lines (or drops `<= 350` lines).
- **Bounded state & lifecycles:** Dynamic memoization caches key on `BoundedLruMap` rather than unbounded module-global `Map`/`Set` instances; IndexedDB stores share `IdbConnection` (`1,500 ms` open timeout, error/block promise reset, unload `close()`); `.obsidian/types.json` is read once through `stat`-gated `VaultPropertyTypeStore`; and Pass-1 `ParsedRhizomeTemplate` ASTs stay deeply immutable with Pass-2 state isolated on per-render `TemplateTargetState`.
- **Stage-boundary smell gates (`/audit-architecture`):** Scheduled `r`-chunks (`5.4r`, `5.6r`) and Post-Core gates (`T.4`, `D.2`, `P.1`, `A.1`) run `.kilo/command/audit-architecture.md` against the 8-point rubric in `docs/spec/Architecture and Code Health Specification.md` (§5) to catch architectural smells before advancing stages (keeping `/release` strictly focused on packaging and release-note synthesis).
