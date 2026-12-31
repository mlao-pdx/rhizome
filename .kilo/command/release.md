---
description: Cut a SemVer release — inspect commit history since the last tag, synthesize user-facing release notes for CHANGELOG.md, README.md, and docs/user/ai-guide.md, and run npm run release to create the local release commit and annotated tag without pushing.
---

Cut a local SemVer release (or preview one when `$ARGUMENTS` or the user asks for `--dry-run`; pass `-- --promote-1.0.0` when graduating `0.y.z` to `1.0.0`; pass `--full-bdd` when explicitly requesting the full live-Obsidian BDD suite).

Steps:

1. **Lean pre-flight & commit-range inspection:**
   - Verify the repository is on branch `main` (`git rev-parse --abbrev-ref HEAD`) and `git status --porcelain` is clean (unless the user asked only for a dry-run preview). If uncommitted changes exist, stop and ask the user how to proceed before cutting a release.
   - Refresh and check upstream sync status (`git fetch origin main` when online, then `git rev-list --left-right --count origin/main...HEAD`):
     - If `origin/main` is ahead (`left > 0`), stop and ask the user whether to pull/rebase before cutting the release.
     - If `HEAD` already matches `origin/main` (`0 0`), skip re-running `verify:push`—those commits already cleared `.husky/pre-push` and CI, and the upcoming `chore(release): <nextVersion>` commit will fast-path `.husky/pre-push` on push.
     - If `HEAD` has unpushed local commits (`right > 0`), ask the user via `question` whether to push those local commits to `origin/main` first (so `verify:push` runs once now and the subsequent release push fast-paths) or proceed offline/unpushed (noting that `.husky/pre-push` will run the full `verify:push` suite once when the unpushed commits + release commit are eventually pushed together; do **not** run `verify:push` manually in Step 1 if cutting unpushed, to avoid running it twice).
   - **Live-Obsidian BDD gate (milestone or opt-in only):** Skip `npm run test:obsidian` for routine `0.y.z` releases (feature chunks already lock live BDD in their Done Gates). Run `npm run test:obsidian` (with `timeout: 1200000` after `node scripts/obsidian-ctl.mjs preflight`, and never in parallel with `npm run build`) **only** when `$ARGUMENTS` includes `--full-bdd`, when cutting the `0.9.0` Community Directory submission release, or when promoting to `1.0.0` (`--promote-1.0.0`).
   - Do **not** run `/audit-architecture` or manual code-smell scans inside `/release`—architectural audits belong at scheduled roadmap gates (`5.4r`, `5.6r`, `T.4`, `D.2`, `P.1`, `A.1`) or explicit `/audit-architecture` runs prior to `/release`.
   - Run `npm run release:dry-run` (or `npm run release:dry-run -- --promote-1.0.0` when promoting to `1.0.0`) to inspect the current version, resolved `Base tag`, computed `Next version`, and raw Conventional-Commit breakdown.
   - Inspect commit subjects and bodies across `<base-tag>..HEAD` (`git log <base-tag>..HEAD` when a prior SemVer tag exists, or `git log HEAD` for an initial release) and check closed GitHub issues queued for this release (`gh issue list --state closed --label "status: next-release" --limit 100 --json number,title`) so every user-visible arc, `BREAKING CHANGE:` footer, and `(#<number>)` issue resolution is accounted for. (If any commit subject in `<base-tag>..HEAD` looks corrupted or leaked tool markup, note it briefly, rely on `git show --stat <sha>` to classify its real change accurately in `.release-notes.md`, and do not rewrite pushed history unless the user asks.)

2. **Author `.release-notes.md` at the repository root:**
   - If a valid `.release-notes.md` already exists on disk from an interrupted attempt for the same `<base-tag>..HEAD` range, inspect and reuse/update it instead of rewriting from scratch.
   - Write `.release-notes.md` (gitignored staging file) following the strict grammar enforced by `scripts/release-notes.mjs`:
     - **Opening summary paragraph (required):** Exactly one concise paragraph of plain Markdown prose (no `#` headings, no bullet/numbered lists, no `>` blockquotes, and no blank-line paragraph splits) summarizing the release's headline capabilities or improvements for Obsidian users (1–3 sentences). This paragraph is stamped both at the top of `CHANGELOG.md`'s `## [<nextVersion>] - YYYY-MM-DD` entry and inside `README.md`'s `<!-- release-summary:start -->` / `<!-- release-summary:end -->` callout.
     - **Categorized sections (0–4 optional `###` headings, in canonical order, omitting empty sections):**
       1. `### Breaking changes`
       2. `### Features`
       3. `### Fixes`
       4. `### Performance improvements`
   - Apply these editorial rules when synthesizing bullets:
     - **Write for Obsidian plugin users, not internal module boundaries:** Describe vault, note, property, query, template, and settings behavior clearly without internal file/port jargon unless directly user-facing. Follow the UX copy rules in the `obsidian-plugin-patterns` skill (sentence case, **bold** for literal UI labels, **Settings → ...** arrow notation).
     - **Coalesce arcs and drop in-window churn:** Merge multi-commit feature/fix arcs into a single clear bullet. Do **not** list an item under `### Breaking changes` if the underlying syntax, setting, or capability was introduced _after_ `Base tag` and never shipped in a prior release.
     - **Filter internal-only commits:** Omit `test:`, `ci:`, `docs(spec):`, refactorings, and dev-tooling chores unless they have user-visible impact (such as production dependency security fixes or minimum Obsidian version changes).
   - Run `npm run release:dry-run` (with `-- --promote-1.0.0` if applicable) to verify `.release-notes.md`, `README.md`'s `<!-- release-summary:* -->` markers, and `docs/user/ai-guide.md`'s `<!-- ai-guide-release:* -->` markers pass validation and inspect the rendered `README.md` callout, `CHANGELOG.md` entry, and `ai-guide.md` version/Duck.ai link preview.
   - If the user requested a dry-run only, show the preview, ask whether to keep or remove `.release-notes.md`, and stop here.

3. **Execute the local release (`npm run release`):**
   - Explain briefly to the user that `npm run release` will run the lean `preversion` release-artifact gate (`build`, `check:licenses`, `audit:bundle`), stamp `package.json`, `manifest.json`, `versions.json`, `CHANGELOG.md`, `README.md`, and `docs/user/ai-guide.md` and validate the stamped docs with `tests/unit/user-docs.test.ts`, create the local `chore(release): <nextVersion>` commit and `<nextVersion>` annotated git tag, and in `postversion` remove `.release-notes.md` while restoring the local `__DEV__` `main.js` bundle (and reloading `obsidian-narradin` when open).
   - Run `npm run release` (or `npm run release -- --promote-1.0.0`).
   - If any gate fails, `runNpmVersionWithRollback` restores all tracked release files (`package.json`, `package-lock.json`, `manifest.json`, `versions.json`, `CHANGELOG.md`, `README.md`, `docs/user/ai-guide.md`) while keeping `.release-notes.md` intact on disk — fix or report the failing check without discarding the authored notes.

4. **Handoff (never push automatically):**
   - Do **not** run `git push` unless the user explicitly instructs you to push.
   - Summarize the completed local release: the bumped `<nextVersion>`, the updated `README.md` release-summary callout, the stamped `docs/user/ai-guide.md` release block, and the new `CHANGELOG.md` entry.
   - Remind the user to:
     1. Click **Sync Changes** in VS Code (which pushes the tag automatically via `.vscode/settings.json`'s `git.followTagsWhenSync: true`, fast-pathing `.husky/pre-push` when `HEAD~1` was already pushed to `origin/main`) or run `git push origin main --follow-tags`.
     2. Review and publish the `--draft` GitHub Release once `.github/workflows/release.yml` finishes building, testing, and attesting `main.js`, `manifest.json`, and `styles.css` — publishing the release automatically triggers `.github/workflows/docs.yml` to build Zensical from `refs/tags/<nextVersion>` and deploy `https://mlao-pdx.github.io/rhizome/`.
     3. If any closed issues carried the `status: next-release` label in Step 1, clear that label once the GitHub Release is published (`gh issue edit <N> --remove-label "status: next-release"`, optionally commenting `Shipped in v<nextVersion>.`).
