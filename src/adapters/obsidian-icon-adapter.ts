import { getIcon } from 'obsidian';
import {
	normalizeLucideIconName,
	sanitizeIconSvgMarkup,
	VALID_LUCIDE_SLUG_RE,
} from '@core/templates';
import type { IconPort } from '@ports/icon-port';

const MAX_SVG_CACHE_ENTRIES = 512;

function serializeDetachedSvgElement(svgEl: SVGSVGElement): string {
	const maybeOuter = (svgEl as unknown as { readonly outerHTML?: unknown }).outerHTML;
	if (typeof maybeOuter === 'string') {
		return maybeOuter;
	}
	if (typeof XMLSerializer === 'function') {
		return new XMLSerializer().serializeToString(svgEl);
	}
	return '';
}

/**
 * Obsidian implementation of {@link IconPort} backed by `getIcon()` with bounded `O(1)`
 * memoization of non-`null` single-line `<svg>` strings.
 *
 * @see docs/spec/Icon.md
 * @remarks
 * (perf, 2026-12-10) Memoizes serialized non-`null` SVG strings in a bounded 512-entry LRU map
 * so large `| table` or `| list` renders reuse serialized `<svg>` markup without cloning detached
 * `SVGSVGElement` nodes per row, while never caching `null` across early startup before `layoutReady`.
 */
export class ObsidianIconAdapter implements IconPort {
	private readonly svgCache = new Map<string, string>();

	resolveIconSvg(name: string): string | null {
		const canonical = normalizeLucideIconName(name);
		if (!VALID_LUCIDE_SLUG_RE.test(canonical)) {
			return null;
		}
		const cached = this.svgCache.get(canonical);
		if (cached !== undefined) {
			this.svgCache.delete(canonical);
			this.svgCache.set(canonical, cached);
			return cached;
		}
		if (typeof getIcon !== 'function') {
			return null;
		}
		const svgEl = getIcon(`lucide-${canonical}`) ?? getIcon(canonical);
		if (!svgEl) {
			return null;
		}
		const clean = sanitizeIconSvgMarkup(serializeDetachedSvgElement(svgEl));
		if (clean.length === 0) {
			return null;
		}
		if (this.svgCache.size >= MAX_SVG_CACHE_ENTRIES) {
			const oldestKey = this.svgCache.keys().next().value;
			if (oldestKey !== undefined) {
				this.svgCache.delete(oldestKey);
			}
		}
		this.svgCache.set(canonical, clean);
		return clean;
	}

	clear(): void {
		this.svgCache.clear();
	}
}
