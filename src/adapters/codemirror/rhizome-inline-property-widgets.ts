import { type EditorView, WidgetType } from '@codemirror/view';
import { setTooltip } from 'obsidian';
import type { ParsedPositionMarker, ParsedRhizomeProperty } from '@core/scanner';

const widgetCleanupMap = new WeakMap<HTMLElement, () => void>();

/**
 * Formats a `.` (`single`) inline property into hover tooltip text (`key > ctx1 > ctx2: value`,
 * rendering empty/null parser values as `null`).
 */
export function formatDotPropertyTooltip(prop: ParsedRhizomeProperty): string {
	const header = prop.entries
		.map((entry) =>
			entry.contexts.length > 0 ? `${entry.key} > ${entry.contexts.join(' > ')}` : entry.key,
		)
		.join(' | ');
	const displayValue = prop.value ?? 'null';
	return `${header}: ${displayValue}`;
}

/**
 * Formats a standalone-line `PositionMarker` (`◊prepend` or `◊append`) into hover tooltip text.
 */
export function formatPositionMarkerTooltip(marker: ParsedPositionMarker): string {
	const directive = `◊${marker.kind}`;
	if (marker.label.length === 0) {
		return directive;
	}
	const trimmed = marker.label.trim();
	if (/^[-–—:]/.test(trimmed)) {
		return `${directive} ${trimmed}`;
	}
	return `${directive} — ${trimmed}`;
}

/**
 * Formats a plain single-line comment payload into hover tooltip text (`'Empty comment'` when
 * empty or whitespace-only).
 */
export function formatPlainCommentTooltip(rawPayload: string): string {
	const collapsed = rawPayload.replace(/[\t\r\n ]+/g, ' ').trim();
	if (collapsed.length === 0) {
		return 'Empty comment';
	}
	return collapsed.length > 240 ? `${collapsed.slice(0, 237)}…` : collapsed;
}

function wireBadgeRevealOnMouseDown(
	dom: HTMLElement,
	view: EditorView,
	fallbackFrom: number,
	spanLength: number,
	revealOffsetFromStart: number,
): void {
	const onMouseDown = (evt: MouseEvent): void => {
		if (evt.button !== 0) {
			return;
		}
		evt.preventDefault();
		evt.stopPropagation();
		let liveFrom = fallbackFrom;
		if (typeof view.posAtDOM === 'function') {
			try {
				liveFrom = view.posAtDOM(dom);
			} catch {
				liveFrom = fallbackFrom;
			}
		}
		const docLen = view.state.doc.length;
		const clampedFrom = Math.max(0, Math.min(docLen, liveFrom));
		const clampedTo = Math.max(clampedFrom, Math.min(docLen, clampedFrom + spanLength));
		const caret = Math.max(
			clampedFrom,
			Math.min(clampedTo, clampedFrom + revealOffsetFromStart),
		);
		view.dispatch({ selection: { anchor: caret } });
		if (typeof view.focus === 'function') {
			view.focus();
		}
	};
	dom.addEventListener('mousedown', onMouseDown);
	widgetCleanupMap.set(dom, () => {
		dom.removeEventListener('mousedown', onMouseDown);
	});
}

function cleanupBadgeDom(dom: HTMLElement): void {
	const cleanup = widgetCleanupMap.get(dom);
	if (cleanup) {
		cleanup();
		widgetCleanupMap.delete(dom);
	}
}

/**
 * Replacement interpunct widget (`·`) for collapsed `.` (`single`) inline properties in Live Preview.
 */
export class InlinePropertyDotWidget extends WidgetType {
	readonly widgetKind = 'dot-prop' as const;
	readonly tooltipText: string;
	readonly spanFrom: number;
	readonly spanTo: number;
	readonly revealOffset: number;

	constructor(options: {
		readonly tooltipText: string;
		readonly spanFrom: number;
		readonly spanTo: number;
		readonly revealOffset: number;
	}) {
		super();
		this.tooltipText = options.tooltipText;
		this.spanFrom = options.spanFrom;
		this.spanTo = options.spanTo;
		this.revealOffset = options.revealOffset;
	}

	override eq(other: InlinePropertyDotWidget): boolean {
		return (
			this.tooltipText === other.tooltipText &&
			this.spanTo - this.spanFrom === other.spanTo - other.spanFrom &&
			this.revealOffset === other.revealOffset
		);
	}

	override toDOM(view: EditorView): HTMLElement {
		const el = createSpan({
			cls: 'cm-rhizome-prop-dot-badge',
			text: '·',
			attr: {
				'aria-label': `Inline property ${this.tooltipText}`,
			},
		});
		setTooltip(el, this.tooltipText, { placement: 'top', delay: 100 });
		wireBadgeRevealOnMouseDown(
			el,
			view,
			this.spanFrom,
			Math.max(0, this.spanTo - this.spanFrom),
			this.revealOffset,
		);
		return el;
	}

	override destroy(dom: HTMLElement): void {
		cleanupBadgeDom(dom);
	}
}

/**
 * Replacement lozenge badge (`◊`) for collapsed `.` and plain-collapsed standalone `PositionMarkers`.
 */
export class PositionMarkerBadgeWidget extends WidgetType {
	readonly widgetKind = 'position-marker' as const;
	readonly kind: 'prepend' | 'append';
	readonly sigil: '.' | null;
	readonly tooltipText: string;
	readonly spanFrom: number;
	readonly spanTo: number;
	readonly revealOffset: number;

	constructor(options: {
		readonly kind: 'prepend' | 'append';
		readonly sigil: '.' | null;
		readonly tooltipText: string;
		readonly spanFrom: number;
		readonly spanTo: number;
		readonly revealOffset: number;
	}) {
		super();
		this.kind = options.kind;
		this.sigil = options.sigil;
		this.tooltipText = options.tooltipText;
		this.spanFrom = options.spanFrom;
		this.spanTo = options.spanTo;
		this.revealOffset = options.revealOffset;
	}

	override eq(other: PositionMarkerBadgeWidget): boolean {
		return (
			this.kind === other.kind &&
			this.sigil === other.sigil &&
			this.tooltipText === other.tooltipText &&
			this.spanTo - this.spanFrom === other.spanTo - other.spanFrom &&
			this.revealOffset === other.revealOffset
		);
	}

	override toDOM(view: EditorView): HTMLElement {
		const el = createSpan({
			cls: 'cm-rhizome-position-marker-badge',
			text: '◊',
			attr: {
				'aria-label': `Position marker ${this.tooltipText}`,
			},
		});
		setTooltip(el, this.tooltipText, { placement: 'top', delay: 100 });
		wireBadgeRevealOnMouseDown(
			el,
			view,
			this.spanFrom,
			Math.max(0, this.spanTo - this.spanFrom),
			this.revealOffset,
		);
		return el;
	}

	override destroy(dom: HTMLElement): void {
		cleanupBadgeDom(dom);
	}
}

/**
 * Replacement comment badge (`%%`) for collapsed plain single-line comments when
 * `collapsePlainComments` is enabled.
 */
export class PlainCommentBadgeWidget extends WidgetType {
	readonly widgetKind = 'plain-comment' as const;
	readonly tooltipText: string;
	readonly spanFrom: number;
	readonly spanTo: number;
	readonly revealOffset: number;

	constructor(options: {
		readonly tooltipText: string;
		readonly spanFrom: number;
		readonly spanTo: number;
		readonly revealOffset: number;
	}) {
		super();
		this.tooltipText = options.tooltipText;
		this.spanFrom = options.spanFrom;
		this.spanTo = options.spanTo;
		this.revealOffset = options.revealOffset;
	}

	override eq(other: PlainCommentBadgeWidget): boolean {
		return (
			this.tooltipText === other.tooltipText &&
			this.spanTo - this.spanFrom === other.spanTo - other.spanFrom &&
			this.revealOffset === other.revealOffset
		);
	}

	override toDOM(view: EditorView): HTMLElement {
		const el = createSpan({
			cls: 'cm-rhizome-plain-comment-badge',
			text: '%%',
			attr: {
				'aria-label': `Comment: ${this.tooltipText}`,
			},
		});
		setTooltip(el, this.tooltipText, { placement: 'top', delay: 100 });
		wireBadgeRevealOnMouseDown(
			el,
			view,
			this.spanFrom,
			Math.max(0, this.spanTo - this.spanFrom),
			this.revealOffset,
		);
		return el;
	}

	override destroy(dom: HTMLElement): void {
		cleanupBadgeDom(dom);
	}
}

/**
 * Subtle clickable placeholder rendered on `trailerRange` when an untouched `~` (`pair`) inline
 * property has an empty `contentRange` (`%%~key::%%%%%%`), preventing 0-width collapse.
 */
export class EmptyPairValueWidget extends WidgetType {
	readonly widgetKind = 'pair-empty' as const;
	readonly tooltipText: string;
	readonly trailerFrom: number;
	readonly trailerTo: number;

	constructor(options: {
		readonly tooltipText: string;
		readonly trailerFrom: number;
		readonly trailerTo: number;
	}) {
		super();
		this.tooltipText = options.tooltipText;
		this.trailerFrom = options.trailerFrom;
		this.trailerTo = options.trailerTo;
	}

	override eq(other: EmptyPairValueWidget): boolean {
		return (
			this.tooltipText === other.tooltipText &&
			this.trailerTo - this.trailerFrom === other.trailerTo - other.trailerFrom
		);
	}

	override toDOM(view: EditorView): HTMLElement {
		const el = createSpan({
			cls: 'cm-rhizome-prop-pair-empty',
			text: '·',
			attr: {
				'aria-label': `Empty inline property ${this.tooltipText}`,
			},
		});
		setTooltip(el, this.tooltipText, { placement: 'top', delay: 100 });
		const trailerLen = Math.max(0, this.trailerTo - this.trailerFrom);
		const onMouseDown = (evt: MouseEvent): void => {
			if (evt.button !== 0) return;
			evt.preventDefault();
			evt.stopPropagation();
			let livePos = this.trailerFrom;
			if (typeof view.posAtDOM === 'function') {
				try {
					livePos = view.posAtDOM(el);
				} catch {
					livePos = this.trailerFrom;
				}
			}
			const doc = view.state.doc;
			const expected = doc.sliceString(
				Math.max(0, Math.min(doc.length, this.trailerFrom)),
				Math.max(0, Math.min(doc.length, this.trailerTo)),
			);
			if (
				trailerLen > 0 &&
				livePos >= trailerLen &&
				doc.sliceString(livePos - trailerLen, livePos) === expected &&
				doc.sliceString(livePos, Math.min(doc.length, livePos + trailerLen)) !== expected
			) {
				livePos -= trailerLen;
			}
			view.dispatch({ selection: { anchor: Math.max(0, Math.min(doc.length, livePos)) } });
			if (typeof view.focus === 'function') view.focus();
		};
		el.addEventListener('mousedown', onMouseDown);
		widgetCleanupMap.set(el, () => {
			el.removeEventListener('mousedown', onMouseDown);
		});
		return el;
	}

	override destroy(dom: HTMLElement): void {
		cleanupBadgeDom(dom);
	}
}
