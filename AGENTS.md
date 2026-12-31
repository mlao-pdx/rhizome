# Rhizome — Agent Guide

## Project overview

- An index and template engine for Obsidian.
- Target: Obsidian Community Plugin (TypeScript → bundled JavaScript).
- Entry point: `src/main.ts`, compiled to `main.js`, loaded by Obsidian.

## Design principles

See `docs/principles.md` for the full text. In short: be idiomatic to Obsidian; judge but don't
sentence (inform, don't block, unless validation is the feature); vault is truth; embrace chaos
outside your narrow schema; opt-in before touching; read forgivingly/write critically; never leave
the vault worse than a manual edit would; diagnose root causes to the architectural level before
solutioning rather than stacking edge-case gates or patches; express behavior in the Rhizome
language rather than proliferating settings toggles. Deviations must be well-reasoned.

## Coding conventions

- TypeScript with `"strict": true`.
- Diagnose issues to the architectural root cause before introducing new flags,
  gates, or state-tracking layers.
- Follow selective Contract & Conformance TDD (load the `selective-tdd` skill):
  write failing `*.test.ts` assertions (`RED`) _before_ editing `src/**` for all
  bug fixes, review findings, and promoted counterexamples, and for pure `@core`
  domain logic, `@ports` contracts, `tests/helpers/oracle/` reference evaluators,
  and stateful index/cache adapters—while keeping interactive UI, CodeMirror 6
  decorations/`EditorSuggest`, and live-Obsidian `.feature` BDD test-after, and
  never adding unguarded `*ForTesting` hooks or exporting private module helpers
  solely for micro-tests.
- Keep `main.ts` minimal: only plugin lifecycle (`onload`, `onunload`,
  `addCommand` registration). Delegate feature logic to separate modules
  under `src/`.
- Split large files: if a file exceeds ~200-300 lines, break it into
  smaller, focused modules with a single, well-defined responsibility.
- Bundle everything into `main.js` (no unbundled runtime deps).
- Desktop and mobile plugin (`manifest.json` sets `isDesktopOnly: false`,
  `minAppVersion: "1.15.1"`). Runtime code bundled into `main.js` must not
  depend on Node.js (`node:*`), Electron, or desktop-only Obsidian APIs
  (`FileSystemAdapter`) without a cross-platform path. A Git-backed feature
  set is explicitly out of scope.
- Prefer `async/await` over promise chains; handle errors gracefully.
- Never commit build artifacts: `node_modules/`, `main.js`, and other
  generated output must never be tracked in Git.
- For example file structure and common task code patterns (adding a
  command, persisting settings, registering listeners), and UI copy/UX
  guidelines, load the `obsidian-plugin-patterns` skill.

## Security, privacy, and compliance

Follow Obsidian's Developer Policies and Plugin Guidelines. In particular:

- Default to local/offline operation. Only make network requests when
  essential to the feature.
- No hidden telemetry. Optional analytics or third-party calls require
  explicit opt-in, documented in `README.md` and in settings.
- Never execute remote code, fetch-and-eval scripts, or auto-update plugin
  code outside normal releases.
- Minimize scope: read/write only what's necessary inside the vault. Do not
  access files outside the vault.
- Clearly disclose any external services used, data sent, and risks.
- Do not collect vault contents, filenames, or personal information unless
  absolutely necessary and explicitly consented.
- Avoid deceptive patterns, ads, or spammy notifications.
- Register and clean up all DOM, app, and interval listeners using the
  provided `register*` helpers so the plugin unloads safely.
- **Supply-chain security ([_Less is safer_](https://obsidian.md/blog/less-is-safer/)):**
  - **Minimize dependencies:** Prefer implementing small utilities in-house
    over adding third-party packages. Keep the dependency graph shallow,
    especially for runtime `dependencies` bundled into `main.js`.
  - **Pin exact production versions and commit the lockfile:** Never put
    `save-exact=true` in `.npmrc`. Pin all runtime `dependencies` in
    `package.json` to exact `x.y.z` versions (no `^`, `~`, or range
    specifiers; install/upgrade with `npm install --save-exact <pkg>@<version>`).
    Use `^` carets on `devDependencies` (`~` on `typescript`) so
    `npm audit fix` (without `--force`) can apply non-breaking security
    patches, and keep `@types/node` on `@types/node@^22`. `package-lock.json`
    is committed and authoritative (`npm ci`).
  - **`npm audit` and bundle reachability (`audit:bundle`):** Never run
    `npm audit fix --force`, never delete `package-lock.json` or
    `node_modules/` to clear errors, and never add `overrides` to
    `package.json` without explicit user approval. Always run
    `npm run build && npm run audit:bundle` (which cross-references
    `npm audit --json` against esbuild's `meta.json`) to verify whether an
    advisory actually reaches `main.js` before acting on it.
    `.github/dependabot.yml` disables routine version-bump PRs
    (`open-pull-requests-limit: 0`) and ignores `dependency-type:
'development'`. If `npm run audit:bundle` passes (0 vulnerabilities in
    `main.js` and 0 `critical` dev vulnerabilities) but `npm audit`,
    `git push`, or GitHub's Security tab still reports non-critical
    `development`-scoped Dependabot alerts, do not run `npm audit fix --force`
    or downgrade packages; instead, alert the user to: (1) ensure the
    one-time GitHub repository setting **Settings → Code security →
    Dependabot rules → "Dismiss low impact issues for development-scoped
    dependencies"** is enabled, and/or (2) dismiss existing open
    `development`-scoped non-critical alerts via `gh api` (see
    `.kilo/command/audit-licenses.md`).
  - **Upgrade slowly and deliberately:** Do not rush to newly published
    package versions; allow a buffer window for the ecosystem to surface
    regressions or supply-chain compromises. Treat every upgrade like
    adding a new dependency: review the changelog and sub-dependency diff,
    run `npm run check:licenses`, `npm run audit:bundle`, and the test
    suite, and update `THIRD-PARTY-NOTICES.md` if a production dependency
    changed.

## Performance

- Keep startup light. Defer heavy work until needed.
- Avoid long-running tasks during `onload`; use lazy initialization.
- Batch disk access and avoid excessive vault scans.
- Debounce/throttle expensive operations in response to file system events.

## Agent do/don't

**Do**

- Add commands with stable IDs (don't rename once released).
- Provide defaults and validation in settings. Keep the Diagnostics
  `type: 'page'` sub-page entry bar at the very bottom of the opening
  settings page (the final item in `RhizomeSettingTab.getSettingDefinitions()`);
  insert new settings and groups above it.
- Write idempotent code paths so reload/unload doesn't leak listeners or
  intervals.
- Use `this.register*` helpers for everything that needs cleanup.
- Never change `manifest.json`'s `id` after release; treat it as a stable
  API.
- Pin exact runtime `dependencies` versions in `package.json` (`--save-exact`),
  keep `^` ranges (`~` for `typescript`) on `devDependencies`, and run
  `npm run check:licenses` and `npm run audit:bundle` after adding or
  upgrading any dependency.
- Always pass `timeout: 1200000` (20 minutes) to the `bash` tool whenever
  running the unfiltered `npm run test:obsidian` suite (or any broad multi-feature
  live-Obsidian BDD run). Never run the full ~160+ scenario serial suite under
  the default 2-minute (`120000` ms) timeout, which kills Vitest mid-suite and
  aborts `Test/` teardown; `npm run test:obsidian` wraps Vitest in
  `caffeinate -di` on macOS to prevent display/idle sleep and Electron App Nap
  throttling. During iterative work, filter to the target feature or tag
  (`npm run test:obsidian -- -t "Feature: ..."` or `RHIZOME_BDD_TAGS="@..."`),
  where the default 2-minute timeout is sufficient.

**Don't**

- Introduce network calls without an obvious user-facing reason and
  documentation.
- Ship features that require cloud services without clear disclosure and
  explicit opt-in.
- Store or transmit vault contents unless essential and consented.
- Assign a default hotkey to any command (`Command.hotkeys`). This project
  never ships default hotkeys — binding any key is entirely the user's
  prerogative, configured by them in Obsidian's Hotkeys settings.
- Add third-party packages for trivial utilities that can be written
  in-house, use semver range prefixes (`^`, `~`) on production `dependencies`
  in `package.json`, put `save-exact=true` in `.npmrc`, or upgrade/downgrade
  dependencies opportunistically (including via `npm audit fix --force`)
  without explicit user request and review.

## Git workflow

- Work directly on `main`. Do not create or switch to feature branches.
- All commit messages must follow [Conventional Commits](https://www.conventionalcommits.org/)
  (`type(scope): subject`, e.g. `fix: correct macOS gitignore patterns`). When a
  commit resolves a GitHub issue, prefer `(#<N>)` in the subject and/or `Refs #<N>`
  in the commit body rather than `Fixes #<N>`, so syncing `main` via `/issue-ship`
  links the commit on the issue timeline before posting the structured release-status
  comment, applying `status: next-release`, and closing the ticket.
- Do not commit, push, amend commits, or otherwise alter Git history without
  the user initiating it (such as invoking `/issue-ship` after a manual commit).
  When completed changes form a logical unit of work that feels like a good
  commit point, suggest committing rather than asking for approval and waiting.
- Never use shell commit-message commands or `git commit -m "..."`. Compose
  commit messages through the normal interactive commit flow so they can
  be reviewed before finalizing. Exception: when the user explicitly asks to
  cut a release (or invokes `/release`), follow `.kilo/command/release.md` —
  author `.release-notes.md` and run `npm run release` (which uses `npm version`
  to create the local `chore(release): x.y.z` commit and `<version>` annotated
  tag), and never push to `origin` unless explicitly instructed.

## Where to look next

- Design principles: `docs/principles.md`.
- Language development principles (query and template languages):
  `docs/language-principles.md`.
- Example file structure, common task code snippets, UI copy/UX
  guidelines: `obsidian-plugin-patterns` skill.
- Authoring, editing, or reviewing end-user documentation (`README.md`,
  `docs/user/**`, 3-pillar structure & sizing, anti-jargon rules, and release
  notes): load the `user-documentation` skill.
- Architecture boundaries, Selective Contract & Conformance TDD (`selective-tdd`
  skill), Vitest + `fast-check` testing tiers, and linting:
  `docs/dev/architecture-and-testing.md` and `.kilo/skill/selective-tdd/SKILL.md`.
- Architectural contracts (`IdbConnection`, `VaultPropertyTypeStore`,
  `VaultIndexCoordinator`, `CodeBlockMountController`, `BoundedLruMap`),
  `npm run check:health` module-size/state/CSS ratchets, Knip dead-code
  hygiene (`knip` skill), and stage-boundary smell re-assessments:
  `docs/spec/Architecture and Code Health Specification.md` and
  `.kilo/command/audit-architecture.md`.
- Diagnostic logging contract for routines (`LoggerPort`, mandatory vs
  optional table columns, `meta.source` naming, `‼️...‼️` sensitivity
  markers, and frontmatter-free `<rhizomeFolder>/logs/` segments):
  `src/ports/README.md` and `src/ports/logger-port.ts`.
- Cutting a SemVer release and authoring `CHANGELOG.md` / `README.md`
  release notes: `.kilo/command/release.md`.
- Listing, triaging, implementing, and syncing/closing GitHub issues on
  `main`: `.kilo/command/issues.md`, `.kilo/command/issue-work.md`, and
  `.kilo/command/issue-ship.md`.
- Creating or revising a decision record (rev-tagged IBIS diagrams
  recording a design decision's reasoning and history, with `wins over`
  supersession and `thus` consequence edges): load the
  `spec-decision-records` skill.
