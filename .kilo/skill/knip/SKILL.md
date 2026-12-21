---
name: knip
description: Authoritative configuration, reachability-graph rules, built-in plugin auto-detection, top-down cleanup workflow, and suppression guardrails for Knip (`knip.json` and `npm run check:knip`) in Rhizome. Load whenever setting up, running, triaging, or updating `knip.json` or resolving unused-file, unused-export, or dependency findings.
---

# Knip dead-code & dependency hygiene in Rhizome

This skill governs how Knip (`knip` in `devDependencies`, scheduled in `Chunk 5.6r`) is configured, taught about Rhizome's repository graph, and triaged across module splits and stage-boundary `/audit-architecture` gates.

## 1. Core principle: teach Knip the graph, never blindfold it

Knip builds a reachability graph starting from **entry files** (`entry` + plugin-discovered entries), resolves every static `import` / `export`, and reports `project - reachable` (`https://knip.dev/explanations/how-knip-works`):

1. **Findings cascade from the root down:** One unreached entry file makes that file, every module only it imports, every export in those modules, and every npm package only they import look unused simultaneously.
2. **Always triage strictly top-down (`https://knip.dev/overview/first-cleanup`):**
   - **Step 1 — Configuration hints & Unused files (`npx knip --files`):** Fix reachability gaps first before touching a single `export` or `package.json` entry.
   - **Step 2 — Unresolved imports (`npx knip --include unresolved`):** Verify `@core/*` and `@ports/*` aliases and `.d.mts` companions resolve cleanly.
   - **Step 3 — Dependencies & binaries (`npx knip --dependencies`):** Reconcile genuinely unused vs. unlisted (phantom transitive) packages.
   - **Step 4 — Unused exports & types (`npx knip --exports`):** Strip dead `export` keywords left behind by `<350`-LOC module decompositions (`npx knip --fix --exports` for value/type exports, then re-run `tsc --noEmit` to catch newly exposed `noUnusedLocals`).
3. **Never reach for `ignore` / `ignoreIssues` to silence a reachability gap:** If a file or export is genuinely used at runtime, in tests, in in-app Obsidian probes, or in CLI scripts, **add its true root entry** to `knip.json` rather than hiding it under `ignore`.

---

## 2. Built-in Knip plugins (zero extra npm packages)

Knip ships 200+ **built-in** plugins inside the single `knip` package (`https://knip.dev/explanations/plugins`). Do **not** install separate `knip-plugin-*` packages (none exist/are needed). Knip auto-enables built-in plugins based on `package.json` dependencies and repo files:

| Built-in Knip Plugin    | Auto-enabled in Rhizome by                   | What it teaches Knip automatically (and what still needs explicit config)                                                                                                                                                                                                                                                                                                                    |
| :---------------------- | :------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **TypeScript**          | `typescript` in `devDependencies`            | Reads `tsconfig.json` (`paths` for `@core/*` and `@ports/*`, `include` globs).                                                                                                                                                                                                                                                                                                               |
| **Vitest**              | `vitest` in `devDependencies`                | Reads `vitest.config.ts` (`@vitest/coverage-v8` provider + test globs). **Gap to configure:** explicitly list all three configs in `knip.json` (`vitest.config.ts`, `vitest.properties.config.ts`, `vitest.obsidian.config.ts`) so property and live-Obsidian `.obsidian.test.ts` suites are always in graph!                                                                                |
| **ESLint**              | `eslint` in `devDependencies`                | Loads `eslint.config.mts`, resolving `@eslint/js`, `typescript-eslint`, `eslint-config-prettier`, `eslint-plugin-obsidianmd`, `eslint-plugin-tsdoc`, `globals`, and local `./eslint-rules/*.ts`. **Note:** `jiti` is required by ESLint 9 at runtime to load `.mts` configs without a direct import—keep `jiti` in `ignoreDependencies` if ESLint's Knip plugin does not emit it on Node 24. |
| **Prettier**            | `prettier` in `devDependencies`              | Tracks Prettier config and CLI usage across `package.json` scripts and `lint-staged`.                                                                                                                                                                                                                                                                                                        |
| **Husky & lint-staged** | `husky` & `lint-staged` in `devDependencies` | Parses `.husky/*` hooks and `package.json#lint-staged` via Knip's script parser.                                                                                                                                                                                                                                                                                                             |
| **GitHub Actions**      | `.github/workflows/*.yml` presence           | Parses `run:` steps in `lint.yml`, `release.yml`, `docs.yml`, and `.github/actions/*/action.yml` to mark invoked `scripts/*.mjs` files as entries.                                                                                                                                                                                                                                           |
| **Node script parser**  | `package.json#scripts`                       | Traces `node esbuild.config.mjs`, `node version-bump.mjs`, `node scripts/generate-railroad.mjs`, `node scripts/check-code-health.mjs`, `node scripts/check-licenses.mjs`, `node scripts/audit-bundle.mjs`, `node scripts/promote-fast-check.mjs`, and `node scripts/release.mjs`.                                                                                                            |

_(Note: Knip does **not** need `esbuild` or `typedoc` plugin packages—`esbuild.config.mjs` is invoked directly via `node esbuild.config.mjs` in `package.json#scripts`, so we declare `src/main.ts` explicitly in `entry`.)_

---

## 3. Rhizome-specific reachability culprits & canonical `knip.json`

When running Knip on Rhizome, six architectural conventions look "unreachable" unless declared in `knip.json`:

1. **Obsidian plugin bundle root (`src/main.ts`):** `package.json#main` points to generated `main.js`, while `esbuild.config.mjs` bundles `src/main.ts` via string path `path.join(absRoot, 'src/main.ts')`. Declare `"src/main.ts"` in `entry`.
2. **In-memory bundled live-Obsidian probes (`tests/obsidian/probes/*.ts`) & Gherkin steps (`tests/obsidian/steps/*.steps.ts`):** `scripts/obsidian-ctl.mjs` bundles probe files dynamically by name in `esbuild` (`eval-probe`), and `gherkin-bridge.ts` loads step definitions for `.feature` files. Declare `"tests/obsidian/probes/**/*.ts"` and `"tests/obsidian/steps/**/*.ts"` (plus `"tests/obsidian/soak/**/*.ts"` once `Chunk 6.1` lands) in `entry`.
3. **Standalone CLI & dev scripts not wired to a default `npm test` script (`scripts/obsidian-ctl.mjs`):** Invoked ad-hoc or via `ObsidianCtl` helpers—include `"scripts/*.mjs"` in `entry` so every operational script and its companion `.d.mts` declarations are part of the entry frontier.
4. **Hand-authored companion declarations (`scripts/*.d.mts`, `types/globals.d.ts`, and `1.0` `docs/api/rhizome.d.ts`):**
   - `types/globals.d.ts` declares ambient `__DEV__` for `tsconfig.json`.
   - `scripts/*.d.mts` provide TypeScript signatures when Vitest unit tests import `scripts/*.mjs`.
   - `docs/api/rhizome.d.ts` (`Chunk A.1`) is a standalone copyable contract verified by `tests/unit/public-api-dts-parity.test.ts` rather than imported by `src/`. Exclude `docs/api/rhizome.d.ts` from `project` (or mark it as an `entry` once `A.1` lands) so its exported interfaces aren't flagged as unused internal types.
5. **Externalized Obsidian / CodeMirror / Electron host packages (`obsidian`, `@codemirror/*`):** Bundled as `external` in `esbuild.config.mjs` (provided by Obsidian's Electron host at runtime) and therefore kept in `devDependencies` rather than `dependencies`. In normal mode Knip sees their imports in `src/` and `tests/`; avoid `--production --strict` flags that assume npm library publishing.
6. **Barrel files (`src/core/*/index.ts`):** `<350`-LOC splits sometimes re-export public `@core` domain APIs through `src/core/{scanner,search,templates,uncertain,docx}/index.ts` consumed via `@core/templates` etc. If an internal helper is exported _only_ for a sibling module inside `src/core/templates/`, import the sibling file directly and drop it from `index.ts` rather than turning barrel files into kitchen sinks.

### Reference `knip.json` baseline (for `Chunk 5.6r`; append `"tests/obsidian/soak/**/*.ts"` in `Chunk 6.1`)

```json
{
  "$schema": "https://unpkg.com/knip@5/schema.json",
  "entry": [
    "src/main.ts",
    "esbuild.config.mjs",
    "version-bump.mjs",
    "scripts/*.mjs",
    "tests/obsidian/probes/**/*.ts",
    "tests/obsidian/steps/**/*.ts"
  ],
  "project": [
    "src/**/*.ts",
    "tests/**/*.ts",
    "eslint-rules/**/*.ts",
    "scripts/**/*.{mjs,d.mts}",
    "types/**/*.d.ts"
  ],
  "vitest": {
    "config": [
      "vitest.config.ts",
      "vitest.properties.config.ts",
      "vitest.obsidian.config.ts"
    ]
  },
  "ignoreExportsUsedInFile": {
    "interface": true,
    "type": true
  },
  "ignoreDependencies": [
    "jiti"
  ],
  "rules": {
    "files": "error",
    "dependencies": "error",
    "unlisted": "error",
    "binaries": "error",
    "unresolved": "error",
    "exports": "error",
    "types": "error",
    "duplicates": "error",
    "enumMembers": "warn",
    "nsExports": "off",
    "nsTypes": "off"
  }
}
```

_(Why `ignoreExportsUsedInFile: { interface: true, type: true }`? Per `https://knip.dev/guides/handling-issues#types-used-by-other-exports`, TypeScript modules frequently `export interface FooOptions` alongside `export function foo(opts: FooOptions)` in the same file for caller convenience even when current callers rely on type inference. Keeping value `exports: "error"` and unused cross-file `types: "error"` catches genuine dead code without forcing noisy churn on co-located option interfaces.)_

---

## 4. Gradual adoption & ratcheting workflow (`https://knip.dev/guides/adopt-gradually`)

When standing up Knip in `Chunk 5.6r` (or running it after a major refactoring gate):

1. **Install & license-check first:**
   - Install with `^` caret in `devDependencies` (`npm install --save-dev knip`), then run `npm run check:licenses` and `npm run build && npm run audit:bundle` to confirm zero `main.js` reachability.
2. **Stage cleanups one category at a time (never one giant blind diff):**
   - Run `npx knip --files` $\to$ verify every reported file is truly dead (not a missing probe/script entry), delete dead files, and run `npm test`.
   - Run `npx knip --dependencies` $\to$ fix any unlisted transitive imports in `src/` or `tests/` (for example, importing a `@lezer/*` or `@codemirror/*` sub-package not listed in `package.json#devDependencies`).
   - Run `npx knip --exports` $\to$ strip unused `export` modifiers across `src/**` (iterating 2–3 passes, since removing an unused export often reveals a cascading unused helper export in an upstream module, followed by `npm run typecheck` to remove any newly unreferenced local declarations).
3. **Lock into CI & `preversion`:**
   - Wire `"check:knip": "knip --no-progress"` into `package.json#scripts`, `.github/workflows/lint.yml`, `.github/workflows/release.yml`, and `preversion` (or invoke inside `/audit-architecture`).
4. **Legitimate exceptions use `@public` JSDoc, never path-wide `ignore`:**
   - If a contract intentionally exports a symbol for `docs/api/rhizome.d.ts` or `__DEV__` live-Obsidian probes (`devFlushAndSettle`), tag that specific declaration with `/** @public */` (which Knip honors natively) rather than disabling `exports` checks on the whole file.
