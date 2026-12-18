import type { EditorView } from '@codemirror/view';

/** Kind of inline property, PositionMarker, or plain-comment decoration active in CM6 state. */
export type BddInlinePropertyDecoKind =
	| 'pair-hidden-delim'
	| 'pair-content'
	| 'pair-empty'
	| 'dot-prop'
	| 'bang-prop'
	| 'bang-marker'
	| 'bare-content'
	| 'bare-empty'
	| 'position-marker'
	| 'plain-comment';

/** Structured snapshot of a single Live Preview inline-property / comment decoration range. */
export interface BddInlinePropertyDecorationInfo {
	readonly kind: BddInlinePropertyDecoKind;
	readonly from: number;
	readonly to: number;
	readonly line: number;
	readonly text: string;
	readonly tooltipText: string | null;
	readonly markerSigil: '.' | null;
}

/** Mounted badge DOM element rendered inside CM6 `.cm-content` in Live Preview. */
export interface BddRenderedInlineBadgeSnapshot {
	readonly kind: 'dot-prop' | 'pair-empty' | 'position-marker' | 'plain-comment';
	readonly text: string;
	readonly ariaLabel: string | null;
}

interface DecoSetLike {
	between(
		from: number,
		to: number,
		cb: (
			from: number,
			to: number,
			val: { spec?: { class?: string; widget?: unknown; rhizomeKind?: string } },
		) => void,
	): void;
}

function norm(value: string | null | undefined): string {
	return (value ?? '').replace(/\s+/g, ' ').trim();
}

function classifyInlinePropertyDeco(spec: {
	class?: string;
	widget?: unknown;
	rhizomeKind?: string;
}): {
	readonly kind: BddInlinePropertyDecoKind;
	readonly tooltipText: string | null;
	readonly markerSigil: '.' | null;
} | null {
	if (spec.class === 'cm-rhizome-prop-pair-content') {
		return { kind: 'pair-content', tooltipText: null, markerSigil: null };
	}
	if (spec.class === 'cm-rhizome-prop-bare-content') {
		return { kind: 'bare-content', tooltipText: null, markerSigil: null };
	}
	if (spec.class === 'cm-rhizome-prop-bare-empty') {
		return { kind: 'bare-empty', tooltipText: null, markerSigil: null };
	}

	const w = spec.widget as
		| {
				expr?: unknown;
				widgetKind?: unknown;
				tooltipText?: unknown;
				sigil?: unknown;
		  }
		| undefined;

	if (!w) {
		if (!spec.class) {
			if (spec.rhizomeKind === 'bang-prop') {
				return { kind: 'bang-prop', tooltipText: null, markerSigil: null };
			}
			if (spec.rhizomeKind === 'bang-marker') {
				return { kind: 'bang-marker', tooltipText: null, markerSigil: null };
			}
			return { kind: 'pair-hidden-delim', tooltipText: null, markerSigil: null };
		}
		return null;
	}

	if (typeof w.expr === 'string') {
		return null;
	}

	const tooltipText = typeof w.tooltipText === 'string' ? w.tooltipText : null;
	if (w.widgetKind === 'position-marker') {
		return {
			kind: 'position-marker',
			tooltipText,
			markerSigil: w.sigil === '.' ? '.' : null,
		};
	}
	if (w.widgetKind === 'pair-empty') {
		return { kind: 'pair-empty', tooltipText, markerSigil: null };
	}
	if (w.widgetKind === 'plain-comment') {
		return { kind: 'plain-comment', tooltipText, markerSigil: null };
	}
	if (w.widgetKind === 'dot-prop') {
		return { kind: 'dot-prop', tooltipText, markerSigil: null };
	}
	return null;
}

/**
 * Extracts active inline-property / comment decorations from `view.state` across all `StateField`s
 * carrying `{ decorations, compositionFrozen }`.
 */
export function extractInlinePropertyDecorations(
	view: EditorView,
): BddInlinePropertyDecorationInfo[] {
	const doc = view.state.doc;
	const stateValues = (view.state as unknown as { values?: readonly unknown[] }).values ?? [];
	const results: BddInlinePropertyDecorationInfo[] = [];

	for (const fieldVal of stateValues) {
		if (!fieldVal || typeof fieldVal !== 'object' || !('compositionFrozen' in fieldVal)) {
			continue;
		}
		const decoSet = (fieldVal as { decorations?: DecoSetLike }).decorations;
		if (!decoSet || typeof decoSet.between !== 'function') {
			continue;
		}
		decoSet.between(0, doc.length, (from, to, deco) => {
			const spec = deco.spec ?? {};
			const classified = classifyInlinePropertyDeco(spec);
			if (!classified) return;
			const line = doc.lineAt(Math.max(0, Math.min(doc.length, from))).number - 1;
			results.push({
				kind: classified.kind,
				from,
				to,
				line,
				text: doc.sliceString(from, to),
				tooltipText: classified.tooltipText,
				markerSigil: classified.markerSigil,
			});
		});
	}

	results.sort((a, b) => a.from - b.from || a.to - b.to);
	return results;
}

/**
 * Collects mounted Rhizome inline-property / marker / plain-comment badge elements inside `root`.
 */
export function extractRenderedInlineBadges(root: HTMLElement): BddRenderedInlineBadgeSnapshot[] {
	const selector = [
		'.cm-rhizome-prop-dot-badge',
		'.cm-rhizome-prop-pair-empty',
		'.cm-rhizome-position-marker-badge',
		'.cm-rhizome-plain-comment-badge',
	].join(', ');
	return Array.from(root.querySelectorAll<HTMLElement>(selector)).map((el) => {
		const kind: BddRenderedInlineBadgeSnapshot['kind'] = el.classList.contains(
			'cm-rhizome-prop-dot-badge',
		)
			? 'dot-prop'
			: el.classList.contains('cm-rhizome-prop-pair-empty')
				? 'pair-empty'
				: el.classList.contains('cm-rhizome-position-marker-badge')
					? 'position-marker'
					: 'plain-comment';
		return {
			kind,
			text: norm(el.textContent),
			ariaLabel: el.getAttribute('aria-label'),
		};
	});
}

/**
 * Reads active Obsidian `.tooltip` popup texts currently attached to `document.body`.
 */
export function readActiveObsidianTooltips(): string[] {
	if (typeof document === 'undefined') return [];
	return Array.from(document.querySelectorAll<HTMLElement>('.tooltip'))
		.map((el) => norm(el.textContent))
		.filter((t) => t.length > 0);
}
