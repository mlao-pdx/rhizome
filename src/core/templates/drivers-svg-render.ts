import {
	type ComputedDriverEntry,
	type ComputedDriversAnalysis,
	formatObsidianNoteLinkTarget,
} from '@core/uncertain';
import { escapeTableCell } from './table-filter';
import { escapeUncertainHtml, fmtSvgCoord } from './uncertain-inline-render';

export interface FormattedDriverOutcomeLabels {
	readonly lowLabel: string;
	readonly highLabel: string;
	readonly swingLabel: string;
}

export interface DriversRenderSpec {
	readonly customTitle?: string | null;
	readonly subjectTitleText: string;
	readonly subjectTitleHtml: string;
	readonly subjectTitleMarkdown: string;
	readonly baselineLabel: string;
	readonly analysis: ComputedDriversAnalysis;
	readonly formattedOutcomes: readonly FormattedDriverOutcomeLabels[];
}

function clamp01(v: number): number {
	if (!Number.isFinite(v)) return 0.5;
	return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function renderDriverAnchorHtml(docPath: string | null, displayName: string): string {
	const safeName = escapeUncertainHtml(displayName);
	if (docPath && docPath.trim().length > 0) {
		const target = formatObsidianNoteLinkTarget(docPath);
		if (target.length > 0) {
			const safeHref = escapeUncertainHtml(target);
			return `<a class="internal-link rhizome-drivers-link" data-href="${safeHref}" href="${safeHref}">${safeName}</a>`;
		}
	}
	return `<span class="rhizome-drivers-name">${safeName}</span>`;
}

export function renderReactiveDriversCardHtml(spec: DriversRenderSpec): string {
	const { analysis, formattedOutcomes } = spec;
	if (analysis.entries.length === 0) return '';

	const isBool = analysis.isBooleanTarget;
	let axisMin = analysis.minAxisScalar;
	let axisMax = analysis.maxAxisScalar;
	if (!isBool && axisMax - axisMin <= 0) {
		axisMin -= 1;
		axisMax += 1;
	} else if (!isBool) {
		const pad = (axisMax - axisMin) * 0.08;
		axisMin -= pad;
		axisMax += pad;
	}
	const axisSpan = Math.max(1e-12, axisMax - axisMin);
	const xNorm = (v: number): number => clamp01((v - axisMin) / axisSpan);

	const padX = 8;
	const trackW = 264;
	const xAt = (v: number): number => padX + xNorm(v) * trackW;

	const baseX = xAt(analysis.baselineScalar);
	const threshSvg = isBool
		? `<line class="rhizome-drivers-threshold" x1="${fmtSvgCoord(xAt(0.5))}" y1="2" x2="${fmtSvgCoord(xAt(0.5))}" y2="22" stroke="currentColor" stroke-width="1" stroke-dasharray="2 2"/>`
		: '';

	let rowsHtml = '';
	analysis.entries.forEach((entry: ComputedDriverEntry, idx: number) => {
		const fmt = formattedOutcomes[idx]!;
		const sharePct = Math.round(entry.share * 1000) / 10;
		const shareText = `${String(sharePct === 0 ? 0 : sharePct)}%`;

		const lowX = xAt(entry.lowScalar);
		const highX = xAt(entry.highScalar);
		const segLoStart = Math.min(baseX, lowX);
		const segLoW = Math.max(1.5, Math.abs(lowX - baseX));
		const segHiStart = Math.min(baseX, highX);
		const segHiW = Math.max(1.5, Math.abs(highX - baseX));

		const condLowWord = entry.isBooleanDriver ? 'when false' : 'when low';
		const condHighWord = entry.isBooleanDriver ? 'when true' : 'when high';
		const swingSummary = `${condLowWord}: ${fmt.lowLabel} · ${condHighWord}: ${fmt.highLabel}`;

		const barSvg =
			`<svg class="rhizome-drivers-bar" viewBox="0 0 280 24" aria-hidden="true">` +
			`<rect class="rhizome-drivers-track" x="${fmtSvgCoord(padX)}" y="7" width="${fmtSvgCoord(trackW)}" height="10" rx="3"/>` +
			`<rect class="rhizome-drivers-seg-low" x="${fmtSvgCoord(segLoStart)}" y="7" width="${fmtSvgCoord(segLoW)}" height="10" rx="2"/>` +
			`<rect class="rhizome-drivers-seg-high" x="${fmtSvgCoord(segHiStart)}" y="7" width="${fmtSvgCoord(segHiW)}" height="10" rx="2"/>` +
			threshSvg +
			`<line class="rhizome-drivers-baseline" x1="${fmtSvgCoord(baseX)}" y1="3" x2="${fmtSvgCoord(baseX)}" y2="21" stroke="currentColor" stroke-width="1.5"/>` +
			`</svg>`;

		const anchorHtml = renderDriverAnchorHtml(entry.docPath, entry.driver);
		rowsHtml +=
			`<div class="rhizome-drivers-row" data-driver-polarity="${entry.polarity}">` +
			`<div class="rhizome-drivers-meta">${anchorHtml}<span class="rhizome-drivers-share">${escapeUncertainHtml(shareText)}</span></div>` +
			barSvg +
			`<div class="rhizome-drivers-swing">${escapeUncertainHtml(swingSummary)}</div>` +
			`</div>`;
	});

	const kindCls = isBool ? 'rhizome-drivers-decision' : 'rhizome-drivers-tornado';
	const baseSummary = isBool
		? `Baseline: ${spec.baselineLabel} true (50% flip line)`
		: `Baseline median: ${spec.baselineLabel}`;
	const headerText = spec.customTitle
		? escapeUncertainHtml(spec.customTitle)
		: `Drivers for ${spec.subjectTitleHtml}`;
	const aria = escapeUncertainHtml(spec.customTitle ?? `Drivers for ${spec.subjectTitleText}`);

	return (
		`\n<div class="rhizome-drivers ${kindCls}" role="region" aria-label="${aria}">` +
		`<div class="rhizome-drivers-header">` +
		`<span class="rhizome-drivers-title">${headerText}</span>` +
		`<span class="rhizome-drivers-subtitle">${escapeUncertainHtml(baseSummary)}</span>` +
		`</div>` +
		`<div class="rhizome-drivers-rows">${rowsHtml}</div>` +
		`</div>\n`
	);
}

export function renderOneTimeDriversMarkdownTable(spec: DriversRenderSpec): string {
	const { analysis, formattedOutcomes } = spec;
	if (analysis.entries.length === 0) return '';

	const leadTitle = spec.customTitle ?? `Drivers for ${spec.subjectTitleMarkdown}`;
	const lines: string[] = [
		`**${leadTitle.replace(/[\r\n]+/g, ' ').trim()}**`,
		'',
		'| Driver | Share | Correlation | Low Outcome | High Outcome | Swing |',
		'| :--- | ---: | ---: | :--- | :--- | :--- |',
	];

	analysis.entries.forEach((entry: ComputedDriverEntry, idx: number) => {
		const fmt = formattedOutcomes[idx]!;
		const sharePct = `${String(Math.round(entry.share * 1000) / 10)}%`;
		const rhoStr = entry.rho >= 0 ? `+${entry.rho.toFixed(2)}` : entry.rho.toFixed(2);
		const lowTag = entry.isBooleanDriver ? `when false: ${fmt.lowLabel}` : fmt.lowLabel;
		const highTag = entry.isBooleanDriver ? `when true: ${fmt.highLabel}` : fmt.highLabel;
		const cells = [
			escapeTableCell(entry.link),
			escapeTableCell(sharePct),
			escapeTableCell(rhoStr),
			escapeTableCell(lowTag),
			escapeTableCell(highTag),
			escapeTableCell(fmt.swingLabel),
		];
		lines.push(`| ${cells.join(' | ')} |`);
	});

	return `\n${lines.join('\n')}\n`;
}
