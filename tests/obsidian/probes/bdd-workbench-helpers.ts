import {
	clickQuarantineRetryInLeaf,
	inspectQuarantineControls,
	purgeSeededSentinels,
	seedQuarantinedCodeBlockSentinel,
} from './bdd-sentinel-helpers';

export {
	clickQuarantineRetryInLeaf,
	inspectQuarantineControls,
	purgeSeededSentinels,
	seedQuarantinedCodeBlockSentinel,
};

/** Structured snapshot of a single callout inside a `rhizome-sample` workbench. */
export interface BddExplainCalloutSnapshot {
	readonly type: string;
	readonly title: string;
	readonly collapsed: boolean;
	readonly text: string;
	readonly nestedCallouts: readonly BddExplainCalloutSnapshot[];
}

/** Structured snapshot of a rendered `rhizome-sample` two-region workbench. */
export interface RenderedWorkbenchSnapshot {
	readonly text: string;
	readonly badge: string | null;
	readonly headerSummary: string | null;
	readonly targetPathPill: string | null;
	readonly tabModePill: string | null;
	readonly fromPathPill: string | null;
	readonly previewBodyText: string;
	readonly previewCallouts: readonly BddExplainCalloutSnapshot[];
	readonly previewItems: readonly string[];
	readonly previewHeadings: ReadonlyArray<{ readonly level: number; readonly text: string }>;
	readonly explainCallouts: readonly BddExplainCalloutSnapshot[];
	readonly hasErrorCallout: boolean;
	readonly hasQuarantineCallout: boolean;
	readonly hasRetryButton: boolean;
}

function normalizeText(value: string | null | undefined): string {
	return (value ?? '').replace(/\s+/g, ' ').trim();
}

function extractCalloutSnapshot(calloutEl: HTMLElement): BddExplainCalloutSnapshot {
	const titleInner = Array.from(calloutEl.children).find((c) =>
		c.classList.contains('callout-title'),
	);
	const titleText = normalizeText(
		titleInner?.querySelector('.callout-title-inner')?.textContent ?? titleInner?.textContent,
	);
	const contentEl = Array.from(calloutEl.children).find(
		(c): c is HTMLElement =>
			c instanceof HTMLElement && c.classList.contains('callout-content'),
	);
	const nestedCallouts: BddExplainCalloutSnapshot[] = contentEl
		? Array.from(contentEl.children)
				.filter(
					(c): c is HTMLElement =>
						c instanceof HTMLElement && c.classList.contains('callout'),
				)
				.map(extractCalloutSnapshot)
		: [];
	return {
		type: calloutEl.getAttribute('data-callout') ?? '',
		title: titleText,
		collapsed: calloutEl.classList.contains('is-collapsed'),
		text: normalizeText(calloutEl.textContent),
		nestedCallouts,
	};
}

function extractDirectCallouts(parentEl: HTMLElement | null): BddExplainCalloutSnapshot[] {
	if (!parentEl) return [];
	return Array.from(parentEl.children)
		.filter(
			(child): child is HTMLElement =>
				child instanceof HTMLElement && child.classList.contains('callout'),
		)
		.map(extractCalloutSnapshot);
}

/** Extracts structured preview/pill/explain-callout fields from `.block-language-rhizome-sample`. */
export function extractWorkbenchSnapshot(el: HTMLElement): RenderedWorkbenchSnapshot {
	const badgeEl = el.querySelector<HTMLElement>('.rhizome-sample-badge');
	const summaryEl = el.querySelector<HTMLElement>('.rhizome-sample-summary');
	const targetPillEl = el.querySelector<HTMLElement>(
		'.rhizome-sample-target-bar .rhizome-sample-pill:not(.rhizome-sample-pill-muted):not(.rhizome-sample-from-pill)',
	);
	const tabModePillEl = el.querySelector<HTMLElement>(
		'.rhizome-sample-target-bar .rhizome-sample-pill.rhizome-sample-pill-muted',
	);
	const fromPillEl = el.querySelector<HTMLElement>(
		'.rhizome-sample-target-bar .rhizome-sample-from-pill',
	);
	const previewBodyEl = el.querySelector<HTMLElement>('.rhizome-sample-preview-body');
	const explainStackEl = el.querySelector<HTMLElement>('.rhizome-sample-explain-stack');

	const previewCallouts = extractDirectCallouts(previewBodyEl);
	const explainCallouts = extractDirectCallouts(explainStackEl);
	const quarantine = inspectQuarantineControls(el);
	const hasErrorCallout =
		el.querySelector('.callout[data-callout="danger"], .callout[data-callout="warning"]') !==
		null;

	return {
		text: normalizeText(el.textContent),
		badge: badgeEl ? normalizeText(badgeEl.textContent) : null,
		headerSummary: summaryEl ? normalizeText(summaryEl.textContent) : null,
		targetPathPill: targetPillEl ? normalizeText(targetPillEl.textContent) : null,
		tabModePill: tabModePillEl ? normalizeText(tabModePillEl.textContent) : null,
		fromPathPill: fromPillEl ? normalizeText(fromPillEl.textContent) : null,
		previewBodyText: previewBodyEl ? normalizeText(previewBodyEl.textContent) : '',
		previewCallouts,
		previewItems: previewBodyEl
			? Array.from(previewBodyEl.querySelectorAll<HTMLElement>('li')).map((li) =>
					normalizeText(li.textContent),
				)
			: [],
		previewHeadings: previewBodyEl
			? Array.from(previewBodyEl.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')).map(
					(h) => ({
						level: Number(h.tagName.slice(1)),
						text: normalizeText(h.textContent),
					}),
				)
			: [],
		explainCallouts,
		hasErrorCallout,
		hasQuarantineCallout: quarantine.hasQuarantineCallout,
		hasRetryButton: quarantine.hasRetryButton,
	};
}
