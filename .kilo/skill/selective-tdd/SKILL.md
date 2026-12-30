---
name: selective-tdd
description: Architecture-tiered Contract & Conformance First (Selective TDD) workflow for Rhizome — when to write failing tests first vs. test-after, the 4-step seam-driven chunk loop, the Defect-First rule for bugs/reviews/promotions, and bundle-purity guardrails. Load when picking up a roadmap chunk, implementing `@core` or stateful index/cache adapters, or fixing bugs, code-review findings, or `/audit-architecture` blockers.
---

# Selective Contract & Conformance TDD in Rhizome

Rhizome follows an architecture-tiered **Contract & Conformance First (Selective TDD)** workflow (`docs/spec/Architecture and Code Health Specification.md` §1.2, §5, §6 `I003`). It eliminates post-hoc confirmation bias on deterministic domain and stateful index seams while preserving fast interactive iteration on Obsidian UI, CodeMirror 6, and live BDD surfaces.

## 1. Fit matrix: when to write tests first vs. test-after

| Architectural Layer / Activity                                                                                                                                                                                              | Workflow Mode                                                | Rationale & Seam Target                                                                                                                                                              |
| :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Pure domain logic (`src/core/**`)** — scanner, classifier, Chevrotain search/evaluator, Liquid tags/filters, `UncertainSpec`, task parser/recurrence/holidays, `CompletionRegistry`, `@core/docx` ZIP/OOXML               | **Test-First (`RED -> GREEN -> REFACTOR`)**                  | Deterministic inputs and outputs specified upfront in `docs/spec/*.md`; public facades take plain data with zero host mocking.                                                       |
| **Port contracts (`src/ports/**`) & reference oracles (`tests/helpers/oracle/`)**                                                                                                                                           | **Test-First (`RED -> GREEN -> REFACTOR`)**                  | Lock `@ports` types and implement independent reference `oracle` logic directly from spec prose _before_ writing optimized production code.                                          |
| **Stateful index, cache, & sync adapters (`src/adapters/*`)** — `TaskBlockIndex`, `VaultTreeOrderIndex`, `NotebookNavigatorOrderAdapter`, `MentionIndex`, `ExportGraph`, `ExportValueCache`, `PluginDataStore`, `PublicApi` | **Test-First (`RED -> GREEN -> REFACTOR`)**                  | Symmetric invalidation (`create`, `modify`, `delete`, `rename`, `resolve`), `digest()` parity, leases, and clobber guards tested against shared typed fakes in `tests/helpers/`.     |
| **All defects & review findings (any layer)** — bug reports, code-review fixes, `/audit-architecture` runtime Must-Fix blockers, `npm run test:promote` counterexamples, quarantined soak findings                          | **Test-First (`RED -> GREEN`)**                              | Reproducing the exact failure before editing `src/**` proves root-cause diagnosis and guarantees the test can actually fail.                                                         |
| **Interactive host & visual adapters (`src/ui/**`, CM6 `StateField`/`ViewPlugin`, `EditorSuggest` DOM, `.theme-light` `<canvas>` rasterizers, `RhizomeSettingTab`)**                                                        | **Test-After / Probe-Driven (`IMPLEMENT -> PROBE -> LOCK`)** | Layout, focus, IME composition, and theme CSS variables depend on live Electron/Chromium behavior; build thin over tested `@core` logic, probe via `/verify-in-obsidian`, then lock. |
| **Generative & end-to-end suites (`*.properties.test.ts`, `tests/obsidian/features/*.feature`)**                                                                                                                            | **Amplify / Lock After `GREEN`**                             | `fast-check` explores broad invariant spaces once core contracts compile and pass `RED -> GREEN`; Gherkin `.feature` scenarios lock settled user-visible workflows in live Obsidian. |
| **Pure structural decompositions (`r`-chunks: `< 350`-LOC splits)**                                                                                                                                                         | **Existing-Seam Green**                                      | Splitting oversized modules must preserve existing public-seam tests without coupling new micro-tests to private split internals.                                                    |

---

## 2. The 4-step seam-driven chunk loop

When picking up a capability chunk from `docs/spec/Phased Implementation.md`, execute tests at the **capability / public-module seam** rather than dogmatic single-line micro-cycles:

1. **Step 1 — Lock types, `@ports`, & reference oracle (`tests/helpers/oracle/`):**
   - Read the chunk's **Authoritative Specs** and define the public TypeScript types, `@ports` interfaces, and public module entry points with `throw new Error('Not implemented')` bodies so `npm run typecheck` passes cleanly.
   - When the chunk extends query fields, operators, or calendar/task evaluation, update `tests/helpers/oracle/` directly from the specification prose _before_ writing the production implementation so the oracle remains an independent holdout rather than a copy of production logic.
2. **Step 2 — Author executable conformance tests (`RED`):**
   - Translate the spec's normative tables, boundary vectors, Pass-1 diagnostic codes and `[start, end)` spans, and symmetric file-event transitions (`create`, `modify`, `delete`, `rename` on both `oldPath` and `file.path`, `resolve`, plus incremental-vs-`rebuildIndex()` `digest()` parity) into focused `*.test.ts` suites using shared typed fakes from `tests/helpers/`.
   - Run `npx vitest run <test-file>` once and confirm **behavioral failure** (`Error: Not implemented` or unmet assertions—never syntax, import, or TypeScript compile errors).
   - When delegating implementation to a subagent or coding pass, treat these `*.test.ts` assertions as immutable holdout criteria during Step 3: do not weaken or rewrite test expectations to match convenient implementation shortcuts unless a genuine spec contradiction is surfaced first.
3. **Step 3 — Implement to `GREEN` & refactor under ratchets:**
   - Implement `@core` modules and stateful adapters until `npx vitest run <test-file>` passes (`GREEN`).
   - Refactor immediately while tests are green to satisfy `npm run check:health` (`<= 350` LOC per new `src/**/*.ts` module, `200–300` target; `BoundedLruMap` on dynamic caches; zero module-global mutable `Map`/`Set`) and `npm run lint` (`no-restricted-imports`, `import { Temporal } from '@js-temporal/polyfill'`, zero `localStorage`).
4. **Step 4 — Amplify & lock live surfaces (`AMPLIFY`):**
   - Layer `fast-check` invariants in `*.properties.test.ts` (`npm run test:properties`) against reference oracles, round-trip laws, and idempotence properties.
   - Build thin Obsidian UI, modal, and CodeMirror 6 adapters over the verified `@core` / index primitives, inspect live behavior with `/verify-in-obsidian`, and lock end-to-end behavior in `tests/obsidian/features/*.feature` (`npm run test:obsidian -- -t "Feature: ..."` for fast targeted checks; **always pass `timeout: 1200000` (20 minutes) to the `bash` tool** when running the unfiltered `npm run test:obsidian` suite—never under the 2-minute default, which kills the serial run mid-suite; `package.json` wraps it in `caffeinate -di` to prevent macOS display/idle sleep and Electron App Nap throttling) alongside modular `docs/user/` updates.

---

## 3. Defect-first rule (bugs, review findings, & smell remediations)

Whenever fixing a bug, addressing a local or remote code-review finding, resolving a runtime/behavioral **Must-Fix Blocker** from `/audit-architecture`, or promoting a `fast-check` / Markov soak counterexample:

1. **Write the failing reproduction first (`RED`):** Add a minimal deterministic test in the nearest `*.test.ts` suite (or `tests/obsidian/features/*.feature` when the defect exists strictly in live Obsidian DOM/CDP wiring) before touching `src/**`.
2. **Observe the failure:** Run `npx vitest run <test-file>` (or `npm run test:obsidian -- -t "Feature: ..."` for a targeted live scenario; if running the full `npm run test:obsidian` suite, always pass `timeout: 1200000`) and verify the test fails for the exact expected reason.
3. **Fix at the architectural root cause (`GREEN`):** Apply the production fix in `src/**` without stacking ad-hoc flags, and re-run the test suite plus `npm run verify:push` (and `npm run test:properties` if promoted from `fast-check`).

_(Exception: purely static/compile-time remediations—such as stripping dead `knip` exports, splitting a module below `350` LOC, tightening `eslint.config.mts`, or removing hardcoded CSS `#hex` literals—are verified directly by `npm run check:knip`, `npm run check:health`, `npm run typecheck`, and `npm run lint`.)_

---

## 4. Anti-damage guardrails (`Architecture Spec §1.2` & `knip`)

Test-first discipline must never degrade Rhizome's hexagonal boundaries, bundle size, or module encapsulation:

1. **Test public seams, never private sub-helpers:** Target `@core` public entry points (`src/core/*/index.ts` or public module facades) and `@ports` contracts. Never add `export` to module-internal helper functions solely to unit-test them in isolation—doing so couples tests to internal decomposition choices and trips `npm run check:knip` (`Chunk 5.6r`+) unused/barrel-export hygiene (`.kilo/skill/knip/SKILL.md`).
2. **Zero bundle-polluting hooks or mock casts (`Architecture Spec §1.2`):**
   - Never add `*ForTesting` mutators or state dumpers to `src/**` unless strictly gated behind `if (__DEV__)` (so `esbuild` tree-shakes them to `0` bytes in `main.js`).
   - Never introduce mock-accommodating casts in `src/**` (e.g., `mockPath`, `(vault as { getAllFolders?: ... })`, `typeof el.createEl === 'function'`). Extend the shared typed fakes under `tests/helpers/` instead.
3. **Structural assertions over brittle prose snapshots:** During initial `RED`, assert stable structural contracts—diagnostic `code` / `severity` / `[start, end)` UTF-16 spans, 4VL truth values, normalized AST/IR fields, and `digest()` strings—rather than full human-facing paragraph prose that may be refined for sentence-case/anti-jargon UX polish.
