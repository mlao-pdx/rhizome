import type { FanSeriesDrop, FanSketchStep } from '@core/uncertain';
import type { PlotTargetOverlay } from './plot-svg-render';
import { escapeUncertainHtml, fmtSvgCoord } from './uncertain-inline-render';

export interface FanPlotInteractivePayload {
	readonly plotLeft: number;
	readonly plotWidth: number;
	readonly steps: ReadonlyArray<{
		readonly xPx: number;
		readonly xLabel: string;
		readonly y5Px: number;
		readonly y50Px: number;
		readonly y95Px: number;
		readonly p5Label: string;
		readonly p50Label: string;
		readonly p95Label: string;
	}>;
}

export interface FanCrossingSummary {
	readonly targetLabel: string;
	readonly fastCrossX: string | null;
	readonly medianCrossX: string | null;
	readonly conservativeCrossX: string | null;
}

export function computeFanTargetCrossings(
	steps: readonly FanSketchStep[],
	targetScalar: number,
	targetLabel: string,
): FanCrossingSummary {
	const rising = steps[steps.length - 1]!.p50 >= steps[0]!.p50;
	let fastCrossX: string | null = null;
	let medianCrossX: string | null = null;
	let conservativeCrossX: string | null = null;

	for (let i = 0; i < steps.length; i++) {
		const st = steps[i]!;
		if (rising) {
			if (fastCrossX === null && st.p95 >= targetScalar) fastCrossX = st.xLabel;
			if (medianCrossX === null && st.p50 >= targetScalar) medianCrossX = st.xLabel;
			if (conservativeCrossX === null && st.p5 >= targetScalar)
				conservativeCrossX = st.xLabel;
		} else {
			if (fastCrossX === null && st.p5 <= targetScalar) fastCrossX = st.xLabel;
			if (medianCrossX === null && st.p50 <= targetScalar) medianCrossX = st.xLabel;
			if (conservativeCrossX === null && st.p95 <= targetScalar)
				conservativeCrossX = st.xLabel;
		}
	}
	return { targetLabel, fastCrossX, medianCrossX, conservativeCrossX };
}

export function renderReactiveFanPlotHtml(
	fan: FanSeriesDrop,
	target: PlotTargetOverlay | null,
	title: string | null,
): string {
	const steps = fan.sketch.steps;
	const k = steps.length;
	const plotLeft = 64;
	const plotRight = 544;
	const plotWidth = plotRight - plotLeft;
	const plotTop = 18;
	const plotBottom = 148;
	const plotHeight = plotBottom - plotTop;

	let yLow = fan.sketch.yMin;
	let yHigh = fan.sketch.yMax;
	if (target !== null) {
		if (target.scalar < yLow) yLow = target.scalar;
		if (target.scalar > yHigh) yHigh = target.scalar;
	}
	const rawSpan = yHigh - yLow;
	const pad = rawSpan > 0 ? rawSpan * 0.06 : 1;
	const axisMin = rawSpan > 0 ? yLow - pad : yLow - 1;
	const axisMax = rawSpan > 0 ? yHigh + pad : yHigh + 1;
	const axisSpan = Math.max(1e-12, axisMax - axisMin);

	const xAt = (norm: number) => plotLeft + Math.max(0, Math.min(1, norm)) * plotWidth;
	const yAt = (v: number) =>
		plotBottom - Math.max(0, Math.min(1, (v - axisMin) / axisSpan)) * plotHeight;

	const pts90Fwd: string[] = [];
	const pts90Rev: string[] = [];
	const pts50Fwd: string[] = [];
	const pts50Rev: string[] = [];
	const medianPts: string[] = [];
	const interactiveSteps = new Array<{
		readonly xPx: number;
		readonly xLabel: string;
		readonly y5Px: number;
		readonly y50Px: number;
		readonly y95Px: number;
		readonly p5Label: string;
		readonly p50Label: string;
		readonly p95Label: string;
	}>(k);

	for (let i = 0; i < k; i++) {
		const s = steps[i]!;
		const x = xAt(s.xNorm);
		const y5 = yAt(s.p5);
		const y25 = yAt(s.p25);
		const y50 = yAt(s.p50);
		const y75 = yAt(s.p75);
		const y95 = yAt(s.p95);
		pts90Fwd.push(`${fmtSvgCoord(x)},${fmtSvgCoord(y5)}`);
		pts90Rev.push(`${fmtSvgCoord(x)},${fmtSvgCoord(y95)}`);
		pts50Fwd.push(`${fmtSvgCoord(x)},${fmtSvgCoord(y25)}`);
		pts50Rev.push(`${fmtSvgCoord(x)},${fmtSvgCoord(y75)}`);
		medianPts.push(`${fmtSvgCoord(x)},${fmtSvgCoord(y50)}`);
		interactiveSteps[i] = {
			xPx: Math.round(x * 10) / 10,
			xLabel: s.xLabel,
			y5Px: Math.round(y5 * 10) / 10,
			y50Px: Math.round(y50 * 10) / 10,
			y95Px: Math.round(y95 * 10) / 10,
			p5Label: fan.formatScalar(s.p5),
			p50Label: fan.formatScalar(s.p50),
			p95Label: fan.formatScalar(s.p95),
		};
	}
	pts90Rev.reverse();
	pts50Rev.reverse();

	const poly90 = `<polygon class="rhizome-plot-band-90" points="${pts90Fwd.concat(pts90Rev).join(' ')}"/>`;
	const poly50 = `<polygon class="rhizome-plot-band-50" points="${pts50Fwd.concat(pts50Rev).join(' ')}"/>`;
	const medianLine = `<polyline class="rhizome-plot-curve" fill="none" stroke="currentColor" stroke-width="2" points="${medianPts.join(' ')}"/>`;

	const yMid = 0.5 * (yLow + yHigh);
	const yTicksSvg = [yLow, yMid, yHigh]
		.map((tv) => {
			const yy = yAt(tv);
			return (
				`<line class="rhizome-plot-guide" x1="${fmtSvgCoord(plotLeft)}" y1="${fmtSvgCoord(yy)}" x2="${fmtSvgCoord(plotRight)}" y2="${fmtSvgCoord(yy)}" stroke="currentColor" stroke-width="0.6" stroke-dasharray="2 3"/>` +
				`<text class="rhizome-plot-tick" x="${fmtSvgCoord(plotLeft - 6)}" y="${fmtSvgCoord(yy + 3)}" text-anchor="end">${escapeUncertainHtml(fan.formatScalar(tv))}</text>`
			);
		})
		.join('');

	const tickIndices = new Set<number>([0, k - 1]);
	if (k >= 5) tickIndices.add(Math.floor((k - 1) / 2));
	if (k >= 9) {
		tickIndices.add(Math.floor((k - 1) * 0.25));
		tickIndices.add(Math.floor((k - 1) * 0.75));
	}
	const xTicksSvg = [...tickIndices]
		.sort((a, b) => a - b)
		.map((idx) => {
			const s = interactiveSteps[idx]!;
			const anchor = idx === 0 ? 'start' : idx === k - 1 ? 'end' : 'middle';
			return `<text class="rhizome-plot-tick" x="${fmtSvgCoord(s.xPx)}" y="166" text-anchor="${anchor}">${escapeUncertainHtml(s.xLabel)}</text>`;
		})
		.join('');

	let targetSvg = '';
	let targetSummary = '';
	if (target !== null) {
		const ty = yAt(target.scalar);
		const cross = computeFanTargetCrossings(steps, target.scalar, target.label);
		if (cross.medianCrossX !== null) {
			targetSummary = ` · 50/50 crosses ${target.label} by ${cross.medianCrossX}`;
		} else {
			targetSummary = ` · Target: ${target.label}`;
		}
		targetSvg =
			`<line class="rhizome-plot-target-line" x1="${fmtSvgCoord(plotLeft)}" y1="${fmtSvgCoord(ty)}" x2="${fmtSvgCoord(plotRight)}" y2="${fmtSvgCoord(ty)}" stroke="currentColor" stroke-width="1.5" stroke-dasharray="4 3"/>` +
			`<text class="rhizome-plot-target-label" x="${fmtSvgCoord(plotRight - 4)}" y="${fmtSvgCoord(Math.max(12, ty - 4))}" text-anchor="end">Target: ${escapeUncertainHtml(target.label)}</text>`;
	}

	const last = interactiveSteps[k - 1]!;
	const crosshairSvg =
		`<g class="rhizome-plot-crosshair" data-plot-crosshair="true">` +
		`<line class="rhizome-plot-cursor-line" x1="${fmtSvgCoord(last.xPx)}" y1="${fmtSvgCoord(last.y95Px)}" x2="${fmtSvgCoord(last.xPx)}" y2="${fmtSvgCoord(last.y5Px)}" stroke="currentColor" stroke-width="1.2"/>` +
		`<circle class="rhizome-plot-cursor-dot" cx="${fmtSvgCoord(last.xPx)}" cy="${fmtSvgCoord(last.y50Px)}" r="3.5" fill="currentColor"/>` +
		`</g>`;

	const payload: FanPlotInteractivePayload = {
		plotLeft,
		plotWidth,
		steps: interactiveSteps,
	};
	const payloadAttr = escapeUncertainHtml(JSON.stringify(payload));
	const titleHtml =
		title && title.length > 0
			? `<span class="rhizome-plot-title">${escapeUncertainHtml(title)}</span>`
			: '';
	const rangeDisp =
		last.p5Label === last.p95Label ? last.p5Label : `${last.p5Label} .. ${last.p95Label}`;
	const summaryText = `End (${last.xLabel}): ${rangeDisp} · 50/50: ${last.p50Label}${targetSummary}`;
	const aria = escapeUncertainHtml(`${title ? `${title}: ` : ''}${summaryText}`);
	const axisSvg = `<line class="rhizome-plot-axis" x1="${fmtSvgCoord(plotLeft)}" y1="${fmtSvgCoord(plotBottom)}" x2="${fmtSvgCoord(plotRight)}" y2="${fmtSvgCoord(plotBottom)}" stroke="currentColor" stroke-width="1"/>`;

	return (
		`\n<div class="rhizome-plot rhizome-plot-fan" data-rhizome-plot-fan="${payloadAttr}">` +
		`<div class="rhizome-plot-header">${titleHtml}<span class="rhizome-plot-summary">${escapeUncertainHtml(summaryText)}</span></div>` +
		`<svg class="rhizome-plot-svg" viewBox="0 0 560 174" role="img" aria-label="${aria}">` +
		yTicksSvg +
		axisSvg +
		poly90 +
		poly50 +
		medianLine +
		targetSvg +
		xTicksSvg +
		crosshairSvg +
		`</svg>` +
		`<div class="rhizome-plot-readout" data-plot-readout="true" aria-live="polite">Drag or hover across steps to inspect the 90% funnel</div>` +
		`</div>\n`
	);
}

export function renderOneTimeFrozenFanBlock(
	fan: FanSeriesDrop,
	target: PlotTargetOverlay | null,
	title: string | null,
	explain: boolean,
): string {
	const dom = fan.sketch.domain;
	const fanDom =
		dom === 'temporal' ? (fan.sketch.temporalGrain === 'day' ? 'date' : 'datetime') : dom;
	const defaultUnit = fan.sketch.durationGrain === 'day' ? 'd' : 'min';
	const unitArg =
		dom === 'duration' && fan.durationUnit !== defaultUnit
			? `, unit: "${fan.durationUnit}"`
			: '';
	const numPart = fan.numberFormat !== null ? fan.numberFormat.filterSuffix : '';
	const plotArgs: string[] = [];
	if (target !== null) plotArgs.push(`target: ${target.serializedLiteral}`);
	if (title !== null && title.length > 0) plotArgs.push(`title: ${JSON.stringify(title)}`);
	if (explain) plotArgs.push('explain: true');
	const plotCall = plotArgs.length > 0 ? `plot: ${plotArgs.join(', ')}` : 'plot';
	return `\`\`\`rhizome\n{{ "${fan.base64}" | fan: "${fanDom}"${unitArg}${numPart} | ${plotCall} }}\n\`\`\``;
}
