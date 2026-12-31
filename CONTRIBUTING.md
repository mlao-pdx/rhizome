# Contributing to Rhizome

Thank you for your interest in Rhizome.

## Pull requests are not accepted

Rhizome is a solo-maintained personal project and **does not accept external code or documentation pull requests**. Keeping development single-authored allows its query and template language semantics, architecture, and vault-safety guarantees to stay tightly cohesive.

## Reporting bugs and proposing features

- **Bug reports** (especially with a minimal vault or `rhizome-sample` reproduction, and an optional diagnostic log segment from `<Rhizome folder>/logs/` for indexing or timing issues) are very welcome on [GitHub Issues](https://github.com/mlao-pdx/rhizome/issues). Vault note names, paths, and property values are automatically shape-redacted in 6-column diagnostic logs so `.md` segments can be attached directly without manual column editing (if you have older 7-column logs from `v0.4.0` or earlier containing `‼️Description‼️`, run **Clear logs** before recording).
- **Feature proposals** can also be shared on [GitHub Issues](https://github.com/mlao-pdx/rhizome/issues), with the understanding that Rhizome has an opinionated scope and is maintained without a commitment to implement requested features. Before opening a proposal, review the principles below—in particular _Language over configuration_ and the [Six-Question Test](docs/language-principles.md#the-six-question-test). Proposals outside that charter are closed as `out-of-scope`.

## Issue lifecycle (`main` vs. published releases)

Issues are closed when a fix or accepted feature lands on `main` (tagged with `status: next-release`). Closing an issue means the change is committed and verified in source—it becomes available to install or update in Obsidian once the next SemVer release (`x.y.z`) is cut and published in [Releases](https://github.com/mlao-pdx/rhizome/releases) and [CHANGELOG.md](CHANGELOG.md), at which point `status: next-release` is cleared.

## Exploring Rhizome's principles and codebase

If you are curious about why Rhizome works the way it does or want to inspect the source code:

- **Core design principles:** [docs/principles.md](docs/principles.md)
- **Query and template language principles:** [docs/language-principles.md](docs/language-principles.md)
- **Architecture, module boundaries, and test suites:** [docs/dev/architecture-and-testing.md](docs/dev/architecture-and-testing.md)
- **End-user documentation:** [https://mlao-pdx.github.io/rhizome/](https://mlao-pdx.github.io/rhizome/) (source in [`docs/user/`](docs/user/))
