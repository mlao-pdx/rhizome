---
name: obsidian-cli
description: Interact with Obsidian vaults using the Obsidian CLI to read, create, search, and manage notes, tasks, properties, and more. Also supports plugin and theme development with commands to reload plugins, run JavaScript, capture errors, take screenshots, and inspect the DOM. Use when the user asks to interact with their Obsidian vault, manage notes, search vault content, perform vault operations from the command line, or develop and debug Obsidian plugins and themes.
---

# Obsidian CLI

Use `node scripts/obsidian-ctl.mjs` (or `obsidian vault=obsidian-narradin ...` for ad-hoc read-only inspection) to interact with the running development Obsidian instance (`obsidian-narradin`). Requires Obsidian desktop to be open with `obsidian-narradin` loaded.

## Rhizome controller chokepoint (`scripts/obsidian-ctl.mjs`)

In this repository, **always route automated CLI calls and live probes through `node scripts/obsidian-ctl.mjs`**:

- Pins `vault=obsidian-narradin` centrally regardless of which Obsidian window was focused last.
- Spawns `obsidian` strictly via `child_process.execFile('obsidian', ['vault=obsidian-narradin', ...args])` (never a shell string), preventing zsh/sh metacharacter expansion on Liquified syntax (`{{`, `|`, `%%`, `\#`, quotes, and newlines).
- Bundles typed probes (`tests/obsidian/probes/*.ts`) in memory via `esbuild` and transmits code + JSON inputs as Base64 inside `obsidian eval`, returning structured `{ ok: true, data } | { ok: false, error }` JSON envelopes.

```bash
# Build a dev bundle (__DEV__ = true), reload Rhizome, and check dev:errors
node scripts/obsidian-ctl.mjs reload --build-dev

# Reload current main.js and verify zero dev:errors
node scripts/obsidian-ctl.mjs reload

# Deterministically drain waitForVaultReady(), debounce timers, IDB writes, and renders
node scripts/obsidian-ctl.mjs settle

# Run a typed probe under tests/obsidian/probes/*.ts
node scripts/obsidian-ctl.mjs probe plugin-status
node scripts/obsidian-ctl.mjs probe test-sandbox-roundtrip
node scripts/obsidian-ctl.mjs probe test-sandbox-roundtrip --input '{"path":"Test/custom.md"}'

# Forward read-only/dev Obsidian CLI commands with vault=obsidian-narradin pinned
node scripts/obsidian-ctl.mjs dev:errors
node scripts/obsidian-ctl.mjs dev:screenshot path=screenshot.png
node scripts/obsidian-ctl.mjs dev:dom selector=".workspace-leaf" text
node scripts/obsidian-ctl.mjs dev:css selector=".workspace-leaf" prop=background-color
node scripts/obsidian-ctl.mjs debug:on
node scripts/obsidian-ctl.mjs dev:console level=error
node scripts/obsidian-ctl.mjs dev:mobile on
```

## Vault boundaries & Idiomatic Mutation Ladder

The development vault `obsidian-narradin` is partitioned into two required top-level roles (end-user documentation in `docs/user/` builds statically in CI via Zensical rather than syncing a `Documentation/` folder):

1. **`Rhizome/`** (or `◊Rhizome/`) — Author's plugin root (`/templates`, `/partials`, `/layouts`, `/logs`). Do not mutate directly in automated tests; point `rhizomeFolder` at `"Test/_rhizome"` instead.
2. **`Test/`** — Mutable sandbox for automated probes, BDD scenarios, and soak branches. Every mutating test probe must validate target paths with `assertTestMutationPath(...)` from `tests/obsidian/probes/probe-harness.ts` and clean up via `app.fileManager.trashFile(...)`.

When mutating state inside `obsidian-narradin`, step down the **Idiomatic Mutation Ladder** from the highest applicable rung:

1. **Rung 1 — Interactive UI & Editor:** Window-scoped Electron CDP (`webContents.debugger` key/mouse/scroll events without stealing OS focus), `MarkdownView.editor` (`replaceRange`, `setSelection`, `setSelections`), and `node scripts/obsidian-ctl.mjs command id=<command-id>`.
2. **Rung 2 — Semantic Obsidian Managers:** `app.fileManager.processFrontMatter()`, `app.fileManager.renameFile()`, `app.fileManager.trashFile()`, `plugin.settingTab.setControlValue(key, value)`, and `workspace.getLeaf(...).openFile(...)`.
3. **Rung 3 — Atomic Vault Persistence:** `app.vault.create()` / `app.vault.process()` for initial Markdown fixture seeding or external-edit simulation; `app.vault.createBinary()` / `app.vault.modifyBinary()` strictly for binary assets (`.svg`, `.png`, `.gif`).

**Forbidden mutation patterns:**

- **Never** use `obsidian create content=...` — Obsidian CLI's `\n` / `\t` escape parser mangles literal backslashes (`\#`, `\::`, `\|`).
- **Never** write, edit, or delete files inside the vault from the host via `node:fs` — direct filesystem writes bypass `FileManager` and race `MetadataCache`.
- **Never** poll with arbitrary `sleep()` before asserting DOM or cache state — run `node scripts/obsidian-ctl.mjs settle` (`await plugin.devFlushAndSettle()`).

## General Obsidian CLI syntax reference

Run `node scripts/obsidian-ctl.mjs help` (or `obsidian help`) to inspect all available CLI commands. Full docs: https://help.obsidian.md/cli

- **Parameters** take `key=value` (e.g. `path="Test/My Note.md"`, `selector=".callout"`).
- **Flags** are bare switches with no `=` (e.g. `silent`, `text`, `total`).
- **File targeting:** `path=<vault-relative-path>` targets an exact path from the vault root; `file=<name>` resolves wikilink-style.

```bash
obsidian vault=obsidian-narradin read path="◊Rhizome/templates/Daily.md"
obsidian vault=obsidian-narradin search query="search term" limit=10
obsidian vault=obsidian-narradin tags sort=count counts
obsidian vault=obsidian-narradin backlinks path="Note.md"
```

## Plugin develop/test cycle

After changing plugin source code:

1. **Reload** (building a dev bundle first if watch mode is not running) and **check `dev:errors`**:
   ```bash
   node scripts/obsidian-ctl.mjs reload --build-dev
   ```
2. **Settle** pending vault readiness, reactive query/reset timers, IndexedDB flushes, and codeblock/inline render cycles:
   ```bash
   node scripts/obsidian-ctl.mjs settle
   ```
3. **Verify visually or via DOM/CSS/probes**:
   ```bash
   node scripts/obsidian-ctl.mjs dev:screenshot path=screenshot.png
   node scripts/obsidian-ctl.mjs dev:dom selector=".workspace-leaf" text
   node scripts/obsidian-ctl.mjs dev:css selector=".workspace-leaf" prop=background-color
   ```
4. **Check console output** (requires `debug:on` once per session before `dev:console` captures output):
   ```bash
   node scripts/obsidian-ctl.mjs debug:on
   node scripts/obsidian-ctl.mjs dev:console level=error
   ```
