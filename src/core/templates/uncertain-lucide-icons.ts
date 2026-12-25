/**
 * Canonical 24×24 Lucide stroke paths (`stroke="currentColor"`, `fill="none"`, `stroke-width="2"`,
 * `stroke-linecap="round"`, `stroke-linejoin="round"`) shared across all reactive Uncertainty UI
 * surfaces so icons render pixel-identically across macOS, Windows, iOS, Android, and `.docx`
 * export with zero `obsidian` DOM dependencies in `@core`.
 */
export type UncertainLucideIconName =
	'check' | 'x' | 'arrow-up' | 'arrow-down' | 'chevron-left' | 'chevron-right' | 'split';

const LUCIDE_INNER_MARKUP: Readonly<Record<UncertainLucideIconName, string>> = Object.freeze({
	check: '<polyline points="20 6 9 17 4 12"/>',
	x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
	'arrow-up': '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
	'arrow-down': '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
	'chevron-left': '<path d="m15 18-6-6 6-6"/>',
	'chevron-right': '<path d="m9 18 6-6-6-6"/>',
	split: '<path d="M16 3h5v5"/><path d="M8 3H3v5"/><path d="M12 22v-8.3a4 4 0 0 0-1.172-2.872L3 3"/><path d="m15 9 6-6"/>',
});

/**
 * Renders a single-line, `\n`-free, `|`-free inline `<svg>` icon using canonical `24×24` Lucide strokes.
 */
export function renderUncertainLucideSvg(
	name: UncertainLucideIconName,
	cls = 'rhizome-uncertain-glyph',
	sizePx = 12,
): string {
	const inner = LUCIDE_INNER_MARKUP[name];
	return `<svg class="${cls}" data-lucide-icon="${name}" width="${String(sizePx)}" height="${String(sizePx)}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
}

/**
 * Renders a positioned `24×24` Lucide icon group inside a parent `<svg>` coordinate space.
 */
export function renderUncertainLucideInSvgGroup(
	name: UncertainLucideIconName,
	cls: string,
	centerX: number,
	centerY: number,
	sizePx = 11,
): string {
	const scale = Math.round((sizePx / 24) * 1000) / 1000;
	const tx = Math.round((centerX - sizePx * 0.5) * 100) / 100;
	const ty = Math.round((centerY - sizePx * 0.5) * 100) / 100;
	return `<g class="${cls}" data-lucide-icon="${name}" transform="translate(${String(tx)} ${String(ty)}) scale(${String(scale)})" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${LUCIDE_INNER_MARKUP[name]}</g>`;
}
