/**
 * Resolved vault target returned by {@link ContentPort.resolveMarkdownLink}.
 */
export interface ResolvedVaultLinkTarget {
	/** Normalized vault-relative file path (for example, `"Chapters/Scene 01.md"` or `"Assets/Map.png"`). */
	readonly path: string;
	/** True when the resolved file exists in the vault as a non-Markdown asset (`.png`, `.pdf`, `.canvas`, etc.). */
	readonly isNonMarkdownAsset?: boolean | undefined;
}

/**
 * Asynchronous note-content and link-resolution contract for `| content` in `src/core/templates/`.
 *
 * @see docs/spec/One-time Templates.md
 * @remarks
 * (design, 2026-12-10) Keeps `src/core` completely free of `obsidian` runtime imports and
 * filesystem adapters. Adapters enforce vault path boundaries (rejecting empty paths, `.`, `..`,
 * `configDir`, non-`.md` reads, and `DO_NOT_INDEX_OR_QUERY` notes) while resolving Obsidian
 * shortest-path wikilinks and per-source `this` metadata snapshots for embedded inline `◊` spans.
 */
export interface ContentPort {
	/**
	 * Reads raw UTF-8 Markdown text for a vault-relative `.md` path, returning `null` when the
	 * file is missing, outside allowed vault bounds, inside `<rhizomeFolder>/logs/`, not a `.md`
	 * note, or opted out via `RhizomeDoNotIndex: true`.
	 */
	readNoteContent(vaultPath: string): Promise<string | null> | string | null;

	/**
	 * Resolves an Obsidian wikilink or Markdown link target (`rawLinkpath`, stripped of `#heading`
	 * / `#^block` subpath and `|alias`) relative to `fromSourcePath`, returning `{ path }` when
	 * resolved on disk (`isNonMarkdownAsset: true` for non-`.md` files) or `null` when unresolved.
	 */
	resolveMarkdownLink(
		rawLinkpath: string,
		fromSourcePath: string,
	): ResolvedVaultLinkTarget | null;

	/**
	 * Resolves the Stage-1 `VaultQueryMatch` metadata snapshot for `vaultPath` so embedded
	 * synchronous inline `◊ ...` expressions inside `| content` evaluate against their own
	 * source note as `this`. Returns `null` when unavailable.
	 */
	resolveNoteHostMatch?(vaultPath: string): Promise<object | null> | object | null;
}
