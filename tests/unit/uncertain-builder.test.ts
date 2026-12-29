import { describe, expect, it } from 'vitest';
import {
	type BuilderInflatedDrop,
	createEmptyUncertainBuilderDraft,
	evaluateUncertainBuilderDraft,
	findUncertainLiteralSpanAtOffset,
	formatUncertainInsertionForContext,
	parseUncertainLiteralToBuilderDraft,
} from '@core/uncertain';
import { renderUncertainDropForOutput } from '@core/templates';

let previewCalls = 0;
const renderPreview = (drop: BuilderInflatedDrop): string => {
	previewCalls++;
	return renderUncertainDropForOutput(drop, true);
};

describe('Uncertain Builder Core (@core/uncertain)', () => {
	it('creates an empty un-anchored draft with blank Likely and blank Hard limits', () => {
		const draft = createEmptyUncertainBuilderDraft('number');
		expect(draft).toEqual({
			kind: 'number',
			minRaw: '',
			lowRaw: '',
			likelyRaw: '',
			highRaw: '',
			maxRaw: '',
		});

		const emptyEval = evaluateUncertainBuilderDraft(draft, {
			renderPreviewHtml: renderPreview,
		});
		expect(emptyEval.ok).toBe(false);
		if (!emptyEval.ok) {
			expect(emptyEval.empty).toBe(true);
			expect(emptyEval.error).toBeNull();
		}
	});

	it('evaluates 2-point symmetric pert90, 3-point skewed pert90, hard walls, percentages, durations, dates, and probabilities', () => {
		previewCalls = 0;
		// 2-point number (blank likely -> ~10, 30~)
		const twoPt = evaluateUncertainBuilderDraft(
			{
				kind: 'number',
				minRaw: '',
				lowRaw: '10',
				likelyRaw: '   ',
				highRaw: '30',
				maxRaw: '',
			},
			{ renderPreviewHtml: renderPreview },
		);
		expect(previewCalls).toBe(1);
		expect(twoPt.ok).toBe(true);
		if (twoPt.ok) {
			expect(twoPt.literal).toBe('~10, 30~');
			expect(twoPt.spec.arity).toBe(2);
			expect(twoPt.spec.v).toBe(3);
			expect(twoPt.spec.w).toBe(3);
			expect(twoPt.summaryText).toContain('90% range: 10 to 30');
			expect(twoPt.summaryText).toContain('50/50: 20');
			expect(twoPt.previewHtml).toContain('rhizome-dist');
			expect(twoPt.previewHtml).toContain('rhizome-sparkline');
		}

		// 3-point skewed duration with lower hard limit 0d
		const durThreePt = evaluateUncertainBuilderDraft(
			{
				kind: 'duration',
				minRaw: '0d',
				lowRaw: '2d',
				likelyRaw: '4d',
				highRaw: '12d',
				maxRaw: '',
			},
			{ renderPreviewHtml: renderPreview },
		);
		expect(durThreePt.ok).toBe(true);
		if (durThreePt.ok) {
			expect(durThreePt.literal).toBe('~0d|2d, 4d, 12d~');
			expect(durThreePt.spec.domain).toBe('duration');
			expect(durThreePt.spec.arity).toBe(3);
			expect(durThreePt.previewHtml).toContain('rhizome-dist');
		}

		// Percent auto-attaches % when user enters bare numbers in percent mode, or keeps explicit %
		const pctRes = evaluateUncertainBuilderDraft(
			{
				kind: 'percent',
				minRaw: '0',
				lowRaw: '15',
				likelyRaw: '',
				highRaw: '45%',
				maxRaw: '100',
			},
			{ renderPreviewHtml: renderPreview },
		);
		expect(pctRes.ok).toBe(true);
		if (pctRes.ok) {
			expect(pctRes.literal).toBe('~0%|15%, 45%|100%~');
			expect(pctRes.spec.isPercent).toBe(true);
		}

		// ISO date range
		const dateRes = evaluateUncertainBuilderDraft(
			{
				kind: 'date',
				minRaw: '',
				lowRaw: '2027-03-01',
				likelyRaw: '2027-03-08',
				highRaw: '2027-03-25',
				maxRaw: '',
			},
			{ timeZone: 'UTC', renderPreviewHtml: renderPreview },
		);
		expect(dateRes.ok).toBe(true);
		if (dateRes.ok) {
			expect(dateRes.literal).toBe('~2027-03-01, 2027-03-08, 2027-03-25~');
			expect(dateRes.spec.domain).toBe('date');
		}

		// Yes/No event probability (~75%~)
		const probRes = evaluateUncertainBuilderDraft(
			{
				kind: 'probability',
				minRaw: '',
				lowRaw: '75',
				likelyRaw: '',
				highRaw: '',
				maxRaw: '',
			},
			{ renderPreviewHtml: renderPreview },
		);
		expect(probRes.ok).toBe(true);
		if (probRes.ok) {
			expect(probRes.literal).toBe('~75%~');
			expect(probRes.spec.domain).toBe('boolean');
			expect(probRes.previewHtml).toContain('rhizome-cmp');
		}
	});

	it('surfaces clear plain-language validation errors on ordering or domain violations', () => {
		const inverted = evaluateUncertainBuilderDraft({
			kind: 'number',
			minRaw: '',
			lowRaw: '30',
			likelyRaw: '',
			highRaw: '10',
			maxRaw: '',
		});
		expect(inverted.ok).toBe(false);
		if (!inverted.ok) {
			expect(inverted.empty).toBe(false);
			expect(inverted.error).toBeTruthy();
		}

		const badPeak = evaluateUncertainBuilderDraft({
			kind: 'number',
			minRaw: '',
			lowRaw: '10',
			likelyRaw: '40',
			highRaw: '30',
			maxRaw: '',
		});
		expect(badPeak.ok).toBe(false);
		if (!badPeak.ok) {
			expect(badPeak.error).toBeTruthy();
		}

		const badMin = evaluateUncertainBuilderDraft({
			kind: 'number',
			minRaw: '15',
			lowRaw: '10',
			likelyRaw: '',
			highRaw: '30',
			maxRaw: '',
		});
		expect(badMin.ok).toBe(false);

		const outOfRangeProb = evaluateUncertainBuilderDraft({
			kind: 'probability',
			minRaw: '',
			lowRaw: '120',
			likelyRaw: '',
			highRaw: '',
			maxRaw: '',
		});
		expect(outOfRangeProb.ok).toBe(false);
	});

	it('round-trips existing ~...~ literals back into UncertainBuilderDraft and locates spans under cursor', () => {
		expect(parseUncertainLiteralToBuilderDraft('~0|10, 18, 45|100~')).toEqual({
			kind: 'number',
			minRaw: '0',
			lowRaw: '10',
			likelyRaw: '18',
			highRaw: '45',
			maxRaw: '100',
		});

		expect(parseUncertainLiteralToBuilderDraft('~5%, 20%|100%~')).toEqual({
			kind: 'percent',
			minRaw: '',
			lowRaw: '5%',
			likelyRaw: '',
			highRaw: '20%',
			maxRaw: '100%',
		});

		expect(parseUncertainLiteralToBuilderDraft('~3d, 10d~')).toEqual({
			kind: 'duration',
			minRaw: '',
			lowRaw: '3d',
			likelyRaw: '',
			highRaw: '10d',
			maxRaw: '',
		});

		expect(parseUncertainLiteralToBuilderDraft('~2027-01-01, 2027-02-01~')).toEqual({
			kind: 'date',
			minRaw: '',
			lowRaw: '2027-01-01',
			likelyRaw: '',
			highRaw: '2027-02-01',
			maxRaw: '',
		});

		expect(parseUncertainLiteralToBuilderDraft('~80%~')).toEqual({
			kind: 'probability',
			minRaw: '',
			lowRaw: '80%',
			likelyRaw: '',
			highRaw: '',
			maxRaw: '',
		});

		// Rejects CommonMark ~~strikethrough~~ and invalid ~approx~
		expect(parseUncertainLiteralToBuilderDraft('~~10, 20~~')).toBeNull();
		expect(parseUncertainLiteralToBuilderDraft('~not-a-range~')).toBeNull();

		// Locates span on line at cursor offset, ignoring ~~strikethrough~~
		const line = ' strike ~~old~~ and %%.effort:: ~2d, 5d, 12d~%% done';
		const tildeStart = line.indexOf('~2d');
		const tildeEnd = line.indexOf('12d~') + 4;
		const found = findUncertainLiteralSpanAtOffset(line, tildeStart + 4);
		expect(found).not.toBeNull();
		expect(found?.from).toBe(tildeStart);
		expect(found?.to).toBe(tildeEnd);
		expect(found?.draft.kind).toBe('duration');
		expect(found?.draft.likelyRaw).toBe('5d');

		// Table row unescaping (`~0\|10, 30~` inside a GFM table cell `◊` span)
		const tableLine = '| Item | `◊ ~0\\|10, 30~` |';
		const tablePos = tableLine.indexOf('10');
		const tableFound = findUncertainLiteralSpanAtOffset(tableLine, tablePos, true);
		expect(tableFound).not.toBeNull();
		expect(tableFound?.draft.minRaw).toBe('0');
		expect(tableFound?.draft.lowRaw).toBe('10');
		expect(tableFound?.draft.highRaw).toBe('30');

		// Stray earlier tilde (`~5`) on the same line must NOT consume the opening tilde of a valid literal (`~2d, 8d~`)
		const strayLine = 'Approx ~5 items, %%.effort:: ~2d, 8d~%% total';
		const validPos = strayLine.indexOf('8d');
		const afterStray = findUncertainLiteralSpanAtOffset(strayLine, validPos);
		expect(afterStray).not.toBeNull();
		expect(afterStray?.literal).toBe('~2d, 8d~');
		expect(afterStray?.from).toBe(strayLine.indexOf('~2d'));
	});

	it('formats insertions with context-aware ◊ wrapping and GFM table pipe escaping', () => {
		expect(
			formatUncertainInsertionForContext('~0|10, 30~', {
				wrapInLozenge: false,
				isTableRow: false,
			}),
		).toBe('~0|10, 30~');

		expect(
			formatUncertainInsertionForContext('~0|10, 30~', {
				wrapInLozenge: false,
				isTableRow: true,
			}),
		).toBe('~0\\|10, 30~');

		expect(
			formatUncertainInsertionForContext('~0|10, 30~', {
				wrapInLozenge: true,
				isTableRow: false,
			}),
		).toBe('`\u25CA ~0|10, 30~`');

		expect(
			formatUncertainInsertionForContext('~0|10, 30~', {
				wrapInLozenge: true,
				isTableRow: true,
			}),
		).toBe('`\u25CA ~0\\|10, 30~`');
	});
});
