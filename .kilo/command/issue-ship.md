---
description: Sync committed changes on main with origin (pull --rebase + push), post the commit reference and next-release note on the GitHub issue, label it status: next-release, and close the ticket.
---

Sync your local commit(s) on `main` with `origin` and close the resolved GitHub issue (`$ARGUMENTS` may pass an issue number like `13` or `#13`, `--dry-run`, or be empty to resolve from `.kilo/active-issue.json` / `HEAD`).

Steps:

1. **Pre-flight & target-issue resolution:**
   - Verify the repository is on branch `main` (`git rev-parse --abbrev-ref HEAD`) and `git status --porcelain` is completely clean. If uncommitted or untracked changes exist (outside gitignored files), stop immediately and remind the user to finish committing before running `/issue-ship`.
   - Resolve the target issue number `<N>` in priority order:
     1. Explicit number in `$ARGUMENTS` (`13` or `#13`).
     2. `.kilo/active-issue.json` (`number` field), if that file exists.
     3. Issue reference (`Refs #<N>`, `Fixes #<N>`, `Closes #<N>`, or `(#<N>)`) parsed from unpushed commits (`git log @{u}..HEAD --pretty=%B`, falling back to `git log -1 --pretty=%B`).
     4. If still unknown or multiple issues are referenced, ask the user via `question`.
   - Inspect `gh issue view <N> --json number,title,state,labels,url` and read the current published SemVer release from `manifest.json` (`version`, e.g. `0.4.0`).
   - Inspect the local commit(s) to ship (`git log @{u}..HEAD --oneline` after fetching, or `git log -1 --oneline` if already pushed). Confirm at least one relevant commit exists for `#<N>`; if `HEAD` has no commit beyond `origin/main` and does not reference `#<N>`, stop and ask via `question` before closing the ticket.

2. **Git sync (`fetch` + `pull --rebase` + `push` on `main`):**
   - If `--dry-run` was requested in `$ARGUMENTS`, skip network mutations, preview the sync plan and exact closing comment, and stop here.
   - Explain briefly that you are syncing `main` with `origin` (`git fetch origin main`, `git pull --rebase origin main` when remote has new commits, and `git push origin main` without `--follow-tags`, which triggers `.husky/pre-push` -> `npm run verify:push`).
   - Run `git fetch origin main`.
   - Check `git rev-list --left-right --count origin/main...HEAD`:
     - If `origin/main` is ahead (`left > 0`), run `git pull --rebase origin main`. If a rebase conflict occurs, abort cleanly (`git rebase --abort`), report the conflicting files, and stop without touching the GitHub issue.
     - Capture the final post-rebase commit SHA(s) (`git rev-parse HEAD` for the 40-char SHA and `git log origin/main..HEAD --format="%H %s"` when multiple commits apply to `#<N>`).
     - If `HEAD` is ahead of `origin/main` (`right > 0`), run `git push origin main` (never pass `--follow-tags` here—shipping an issue is not cutting a release).

3. **Label, comment with commit provenance + next-release expectations, and close `#<N>`:**
   - Re-check `gh issue view <N> --json state,labels` after the push (in case a `Fixes #<N>` keyword in the commit message already auto-closed it on push).
   - Update labels on `#<N>`:
     `gh issue edit <N> --add-label "status: next-release" --remove-label "status: in-progress,status: needs-triage,status: needs-repro,status: accepted"`
   - Compose a concise, user-facing closing comment in plain Obsidian language (no internal TypeScript class/port jargon per the `user-documentation` skill):
     - Cite the exact 40-character commit SHA(s) on `main` (GitHub automatically renders bare 40-char SHAs as clickable commit links).
     - Summarize in 1–2 sentences what was fixed or added from the user's perspective.
     - Explicitly state that closing the issue means the change is verified on `main`, **not** yet live in the currently published Obsidian release (`v<manifest.version>`), and will be included in the next Rhizome release (announced in [Releases](https://github.com/mlao-pdx/rhizome/releases) and `CHANGELOG.md`).
   - Post the comment via stdin with a single-quoted heredoc (`<<'EOF'`) so backticks, `$()`, and quotes in Markdown are never shell-expanded, then close `#<N>` if it is still `OPEN`:
     ```sh
     gh issue comment <N> --body-file - <<'EOF'
     Resolved on `main` in <40-char-sha>.

     <1–2 sentence plain-language summary of the fix or enhancement.>

     **Release status:** This change is committed to `main` and will ship in the **next Rhizome release** (after `v<manifest.version>`). Watch [Releases](https://github.com/mlao-pdx/rhizome/releases) or `CHANGELOG.md` for when the update goes live in Obsidian.
     EOF
     ```
   - If `#<N>` is still `OPEN`, run `gh issue close <N> --reason completed` (never pass free-form Markdown via double-quoted `--comment "..."` or `--body "..."`).

4. **Clean up local breadcrumb:**
   - Delete `.kilo/active-issue.json` if it exists and matches `#<N>`.
   - Report the synced `HEAD` short SHA, updated labels (`status: next-release`), and the closed GitHub issue URL.
