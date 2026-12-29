import {
	computeUncertainKde,
	encodeDropToSketchMeta,
	normalizePlotX,
	UNCERTAIN_SCENARIO_COUNT,
	UncertainBoolean,
	UncertainDuration,
	UncertainNumber,
	UncertainNumericInterval,
	UncertainTemporalInterval,
} from '@core/uncertain';
import { formatClusterSummaryPhrase, formatContinuousScalarAtX } from './uncertain-cluster-format';
import {
	escapeUncertainHtml,
	extractContinuousDropSummary,
	fmtSvgCoord,
} from './uncertain-inline-render';
import {
	renderUncertainLucideInSvgGroup,
	renderUncertainLucideSvg,
} from './uncertain-lucide-icons';

export interface PlotInteractivePayload {
	readonly plotLeft: number;
	readonly plotWidth: number;
	readonly plotTop: number;
	readonly plotBottom: number;
	readonly density: readonly number[];
	readonly cdf: readonly number[];
	readonly xLabels: readonly string[];
	readonly isTemporal?: boolean;
}

export interface PlotTargetOverlay {
	readonly scalar: number;
	readonly label: string;
	readonly serializedLiteral: string;
}

export function renderOneTimeFrozenPlotBlock(
	drop:
		| UncertainNumber
		| UncertainDuration
		| UncertainTemporalInterval
		| UncertainNumericInterval
		| UncertainBoolean,
	target: PlotTargetOverlay | null,
	title: string | null,
	explain = false,
): string {
	const plotArgs: string[] = [];
	if (target !== null) plotArgs.push(`target: ${target.serializedLiteral}`);
	if (title !== null && title.length > 0) plotArgs.push(`title: ${JSON.stringify(title)}`);
	if (explain) plotArgs.push('explain: true');
	const plotCall = plotArgs.length > 0 ? `plot: ${plotArgs.join(', ')}` : 'plot';

	if (drop instanceof UncertainBoolean) {
		const matchPct = Number(((drop.matchCount / UNCERTAIN_SCENARIO_COUNT) * 100).toFixed(2));
		const nonMatch = UNCERTAIN_SCENARIO_COUNT - drop.matchCount;
		const cmpArgs: string[] = [];
		if (!(drop.earlyCount === 0 && drop.bothCount === 0 && drop.lateCount === nonMatch)) {
			const fmt = (c: number) =>
				`${String(Number(((c / UNCERTAIN_SCENARIO_COUNT) * 100).toFixed(2)))}%`;
			if (drop.earlyCount > 0) cmpArgs.push(`early: ${fmt(drop.earlyCount)}`);
			if (drop.lateCount > 0) cmpArgs.push(`late: ${fmt(drop.lateCount)}`);
			if (drop.bothCount > 0) cmpArgs.push(`both: ${fmt(drop.bothCount)}`);
		}
		const cmpStage = cmpArgs.length > 0 ? `cmp: ${cmpArgs.join(', ')}` : 'cmp';
		return `\`\`\`rhizome\n{{ ${String(matchPct)}% | ${cmpStage} | ${plotCall} }}\n\`\`\``;
	}

	const meta = encodeDropToSketchMeta(drop);
	const unitArg = meta.unit ? `, unit: "${meta.unit}"` : '';
	const numPart =
		(drop instanceof UncertainNumber || drop instanceof UncertainNumericInterval) &&
		drop.numberFormat !== null
			? drop.numberFormat.filterSuffix
			: '';
	return `\`\`\`rhizome\n{{ "${meta.base64}" | dist: "${meta.domain}"${unitArg}${numPart} | ${plotCall} }}\n\`\`\``;
}

export function renderReactiveBooleanPlotHtml(
	drop: UncertainBoolean,
	title: string | null,
): string {
	const pct = (c: number) => `${String(Math.round((c / UNCERTAIN_SCENARIO_COUNT) * 1000) / 10)}%`;
	const titleHtml =
		title && title.length > 0
			? `<span class="rhizome-plot-title">${escapeUncertainHtml(title)}</span>`
			: '';
	const summaryHtml = `<span class="rhizome-plot-summary">Yes: ${escapeUncertainHtml(pct(drop.matchCount))} · No: ${escapeUncertainHtml(pct(UNCERTAIN_SCENARIO_COUNT - drop.matchCount))}</span>`;

	const buckets = [
		{ label: 'Meets condition', count: drop.matchCount, cls: 'rhizome-plot-bar-match' },
		{ label: 'Too low / early', count: drop.earlyCount, cls: 'rhizome-plot-bar-tail' },
		{ label: 'Too high / late', count: drop.lateCount, cls: 'rhizome-plot-bar-tail' },
		{ label: 'Spans both sides', count: drop.bothCount, cls: 'rhizome-plot-bar-tail' },
	].filter((b, idx) => idx === 0 || b.count > 0);

	const rowH = 26;
	const svgH = 20 + buckets.length * rowH;
	let rowsSvg = '';
	buckets.forEach((b, idx) => {
		const y = 12 + idx * rowH;
		const w = (b.count / UNCERTAIN_SCENARIO_COUNT) * 330;
		rowsSvg +=
			`<text class="rhizome-plot-axis-label" x="12" y="${fmtSvgCoord(y + 13)}">${escapeUncertainHtml(b.label)}</text>` +
			`<rect class="rhizome-plot-bar-track" x="120" y="${fmtSvgCoord(y + 2)}" width="330" height="14" rx="3"/>` +
			(w > 0
				? `<rect class="${b.cls}" x="120" y="${fmtSvgCoord(y + 2)}" width="${fmtSvgCoord(w)}" height="14" rx="3"/>`
				: '') +
			`<text class="rhizome-plot-axis-label" x="460" y="${fmtSvgCoord(y + 13)}">${escapeUncertainHtml(pct(b.count))}</text>`;
	});

	const aria = escapeUncertainHtml(`${title ? `${title}: ` : ''}${pct(drop.matchCount)} odds`);
	return (
		`\n<div class="rhizome-plot rhizome-plot-boolean">` +
		`<div class="rhizome-plot-header">${titleHtml}${summaryHtml}</div>` +
		`<svg class="rhizome-plot-svg" viewBox="0 0 560 ${fmtSvgCoord(svgH)}" role="img" aria-label="${aria}">${rowsSvg}</svg>` +
		`</div>\n`
	);
}

export function renderReactiveContinuousPlotHtml(
	drop:
		UncertainNumber | UncertainDuration | UncertainTemporalInterval | UncertainNumericInterval,
	target: PlotTargetOverlay | null,
	title: string | null,
): string {
	const { samples, p5Label, p50Label, p95Label } = extractContinuousDropSummary(drop);
	const kde = computeUncertainKde(samples, 64);
	const isTemporal = drop instanceof UncertainTemporalInterval;

	const plotLeft = 28;
	const plotRight = 532;
	const plotWidth = plotRight - plotLeft;
	const plotTop = 22;
	const plotBottom = 142;
	const plotH = plotBottom - plotTop;
	const bins = kde.density.length;

	const xAt = (norm: number): number => plotLeft + norm * plotWidth;
	const yAt = (dens: number): number => plotBottom - dens * plotH;

	const p5Norm = normalizePlotX(kde.p5, kde.xMin, kde.xMax);
	const p25Norm = normalizePlotX(kde.p25, kde.xMin, kde.xMax);
	const p50Norm = normalizePlotX(kde.p50, kde.xMin, kde.xMax);
	const p75Norm = normalizePlotX(kde.p75, kde.xMin, kde.xMax);
	const p95Norm = normalizePlotX(kde.p95, kde.xMin, kde.xMax);

	const buildBandPath = (loN: number, hiN: number, cls: string): string => {
		const pts: string[] = [];
		let firstX: number | null = null;
		let lastX: number | null = null;
		for (let b = 0; b < bins; b++) {
			const norm = b / (bins - 1);
			if (norm >= loN - 1e-6 && norm <= hiN + 1e-6) {
				const x = xAt(norm);
				const y = yAt(kde.density[b]!);
				if (firstX === null) firstX = x;
				lastX = x;
				pts.push(`L${fmtSvgCoord(x)} ${fmtSvgCoord(y)}`);
			}
		}
		if (firstX === null || lastX === null || pts.length < 2) return '';
		return `<path class="${cls}" d="M${fmtSvgCoord(firstX)} ${fmtSvgCoord(plotBottom)} ${pts.join(' ')} L${fmtSvgCoord(lastX)} ${fmtSvgCoord(plotBottom)} Z"/>`;
	};

	const hasContinuous = kde.density.some((d) => d > 0);
	let bandsAndCurve = '';
	if (hasContinuous) {
		if (target !== null) {
			const tNorm = normalizePlotX(target.scalar, kde.xMin, kde.xMax);
			bandsAndCurve += buildBandPath(0, tNorm, 'rhizome-plot-zone-accept');
			bandsAndCurve += buildBandPath(tNorm, 1, 'rhizome-plot-zone-tail');
		} else {
			bandsAndCurve += buildBandPath(p5Norm, p95Norm, 'rhizome-plot-band-90');
			bandsAndCurve += buildBandPath(p25Norm, p75Norm, 'rhizome-plot-band-50');
		}
		const curvePts: string[] = [];
		for (let b = 0; b < bins; b++) {
			const norm = b / (bins - 1);
			curvePts.push(
				`${b === 0 ? 'M' : 'L'}${fmtSvgCoord(xAt(norm))} ${fmtSvgCoord(yAt(kde.density[b]!))}`,
			);
		}
		bandsAndCurve += `<path class="rhizome-plot-curve" d="${curvePts.join(' ')}" fill="none" stroke="currentColor" stroke-width="2"/>`;
	}

	const guide = (norm: number, label: string, sub: string, isMedian: boolean): string => {
		const gx = xAt(norm);
		const cls = isMedian
			? kde.hollowMiddle
				? 'rhizome-plot-guide-median is-hollow'
				: 'rhizome-plot-guide-median'
			: 'rhizome-plot-guide-tail';
		const dash = isMedian
			? kde.hollowMiddle
				? ' stroke-dasharray="2 3"'
				: ''
			: ' stroke-dasharray="3 3"';
		const anchor = norm < 0.14 ? 'start' : norm > 0.86 ? 'end' : 'middle';
		return (
			`<line class="${cls}" x1="${fmtSvgCoord(gx)}" y1="${fmtSvgCoord(plotTop)}" x2="${fmtSvgCoord(gx)}" y2="${fmtSvgCoord(plotBottom)}" stroke="currentColor" stroke-width="${isMedian ? '1.5' : '1'}"${dash}/>` +
			`<text class="rhizome-plot-axis-label" x="${fmtSvgCoord(gx)}" y="158" text-anchor="${anchor}">${escapeUncertainHtml(sub)}: ${escapeUncertainHtml(label)}</text>`
		);
	};

	let guidesSvg =
		guide(p5Norm, p5Label, 'Low', false) +
		guide(p50Norm, p50Label, '50/50', true) +
		guide(p95Norm, p95Label, 'High', false);

	if (kde.clippedLeft) {
		guidesSvg += renderUncertainLucideInSvgGroup(
			'chevron-left',
			'rhizome-plot-clip-glyph',
			plotLeft - 10,
			plotBottom - 8,
			11,
		);
	}
	if (kde.clippedRight) {
		guidesSvg += renderUncertainLucideInSvgGroup(
			'chevron-right',
			'rhizome-plot-clip-glyph',
			plotRight + 10,
			plotBottom - 8,
			11,
		);
	}

	let spikesSvg = '';
	for (const sp of kde.spikes) {
		const sx = xAt(sp.xNorm);
		const sh = Math.max(14, Math.min(plotH, sp.share * plotH * 1.15 + 10));
		const sy = plotBottom - sh;
		spikesSvg +=
			`<line class="rhizome-plot-spike" x1="${fmtSvgCoord(sx)}" y1="${fmtSvgCoord(plotBottom)}" x2="${fmtSvgCoord(sx)}" y2="${fmtSvgCoord(sy)}" stroke="currentColor" stroke-width="2"/>` +
			`<circle class="rhizome-plot-spike-dot" cx="${fmtSvgCoord(sx)}" cy="${fmtSvgCoord(sy)}" r="3" fill="currentColor"/>`;
	}

	let targetSvg = '';
	let targetSummary = '';
	if (target !== null) {
		let leCount = 0;
		for (let i = 0; i < samples.length; i++) {
			if (samples[i]! <= target.scalar) leCount++;
		}
		const lePct = Math.round((leCount / Math.max(1, samples.length)) * 1000) / 10;
		const tx = xAt(normalizePlotX(target.scalar, kde.xMin, kde.xMax));
		const anchor = tx > plotRight - 110 ? 'end' : 'start';
		const dx = anchor === 'end' ? -5 : 5;
		const relPhrase = isTemporal
			? `${String(lePct)}% on or before ${target.label}`
			: `${String(lePct)}% at or under ${target.label}`;
		targetSvg =
			`<line class="rhizome-plot-target-line" x1="${fmtSvgCoord(tx)}" y1="${fmtSvgCoord(plotTop - 6)}" x2="${fmtSvgCoord(tx)}" y2="${fmtSvgCoord(plotBottom)}" stroke="currentColor" stroke-width="1.6"/>` +
			`<text class="rhizome-plot-target-label" x="${fmtSvgCoord(tx + dx)}" y="${fmtSvgCoord(plotTop - 2)}" text-anchor="${anchor}">${escapeUncertainHtml(relPhrase)}</text>`;
		targetSummary = ` · ${relPhrase}`;
	}

	const axisSvg = `<line class="rhizome-plot-axis" x1="${fmtSvgCoord(plotLeft)}" y1="${fmtSvgCoord(plotBottom)}" x2="${fmtSvgCoord(plotRight)}" y2="${fmtSvgCoord(plotBottom)}" stroke="currentColor" stroke-width="1"/>`;
	const crosshairSvg =
		`<g class="rhizome-plot-crosshair" data-plot-crosshair="true">` +
		`<line class="rhizome-plot-cursor-line" x1="${fmtSvgCoord(xAt(p50Norm))}" y1="${fmtSvgCoord(plotTop)}" x2="${fmtSvgCoord(xAt(p50Norm))}" y2="${fmtSvgCoord(plotBottom)}" stroke="currentColor" stroke-width="1"/>` +
		`<circle class="rhizome-plot-cursor-dot" cx="${fmtSvgCoord(xAt(p50Norm))}" cy="${fmtSvgCoord(yAt(kde.density[bins >>> 1] ?? 0))}" r="3.5" fill="currentColor"/>` +
		`</g>`;

	const xLabels: string[] = new Array<string>(bins);
	const densityRounded: number[] = new Array<number>(bins);
	const cdfRounded: number[] = new Array<number>(bins);
	for (let b = 0; b < bins; b++) {
		const norm = b / (bins - 1);
		const xv = kde.xMin + norm * (kde.xMax - kde.xMin);
		xLabels[b] = formatContinuousScalarAtX(drop, xv);
		densityRounded[b] = Math.round(kde.density[b]! * 1000) / 1000;
		cdfRounded[b] = Math.round(kde.cdf[b]! * 1000) / 1000;
	}

	const payload: PlotInteractivePayload = {
		plotLeft,
		plotWidth,
		plotTop,
		plotBottom,
		density: densityRounded,
		cdf: cdfRounded,
		xLabels,
		isTemporal,
	};
	const payloadAttr = escapeUncertainHtml(JSON.stringify(payload));

	const titleHtml =
		title && title.length > 0
			? `<span class="rhizome-plot-title">${escapeUncertainHtml(title)}</span>`
			: '';
	const clusterText =
		kde.clusters.length >= 2 ? formatClusterSummaryPhrase(drop, kde.clusters) : null;
	const clusterBadge = clusterText
		? `<span class="rhizome-plot-cluster-badge">${renderUncertainLucideSvg('split', 'rhizome-plot-cluster-icon', 11)}<span>${escapeUncertainHtml(clusterText)}</span></span>`
		: '';
	const clipBadge =
		kde.clippedLeft || kde.clippedRight
			? `<span class="rhizome-plot-clip-badge">${kde.clippedLeft ? renderUncertainLucideSvg('chevron-left', 'rhizome-plot-clip-icon', 11) : ''}<span>Zoomed to middle 98%</span>${kde.clippedRight ? renderUncertainLucideSvg('chevron-right', 'rhizome-plot-clip-icon', 11) : ''}</span>`
			: '';
	const rangeDisplay = p5Label === p95Label ? p5Label : `${p5Label} .. ${p95Label}`;
	const summaryText = `90% range: ${rangeDisplay} · 50/50: ${p50Label}${targetSummary}`;
	const ariaText = clusterText ? `${summaryText} · ${clusterText}` : summaryText;
	const aria = escapeUncertainHtml(`${title ? `${title}: ` : ''}${ariaText}`);

	return (
		`\n<div class="rhizome-plot" data-rhizome-plot="${payloadAttr}">` +
		`<div class="rhizome-plot-header">${titleHtml}<span class="rhizome-plot-summary">${escapeUncertainHtml(summaryText)}</span>${clusterBadge}${clipBadge}</div>` +
		`<svg class="rhizome-plot-svg" viewBox="0 0 560 174" role="img" aria-label="${aria}">` +
		axisSvg +
		bandsAndCurve +
		guidesSvg +
		spikesSvg +
		targetSvg +
		crosshairSvg +
		`</svg>` +
		`<div class="rhizome-plot-readout" data-plot-readout="true" aria-live="polite">Drag or hover across chart to check odds at any point</div>` +
		`</div>\n`
	);
}
