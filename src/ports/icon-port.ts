/**
 * Synchronous icon-resolution contract for `| icon` in `src/core/templates/`.
 *
 * @see docs/spec/Icon.md
 * @remarks
 * (design, 2026-12-10) Keeps `src/core` completely free of `obsidian` runtime imports,
 * browser DOM globals, and bundled static icon catalogs (`0` icon-catalog bytes in `main.js`).
 * Adapters resolve canonical Lucide icon identifiers (without a `"lucide-"` prefix) against
 * Obsidian's built-in `getIcon()` registry and return single-line, pipe-free `<svg>...</svg>`
 * markup, or `null` when the icon identifier is unrecognized.
 */
export interface IconPort {
	/**
	 * Resolves a normalized Lucide icon name (for example, `"alert-triangle"` or `"star"`)
	 * to single-line `<svg>...</svg>` markup without `\r`, `\n`, or `|` characters, or
	 * returns `null` when no matching icon exists.
	 */
	resolveIconSvg(name: string): string | null;
}
