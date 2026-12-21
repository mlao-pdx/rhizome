import {
	type AnyUncertainDrop,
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
import { CUSTOM_REACTIVE_OUTPUT_SYMBOL } from './types';

export { CUSTOM_REACTIVE_OUTPUT_SYMBOL };

/**
 * Escapes `&`, `<`, `>`, `"`, and `'` on dynamic strings interpolated into SVG or HTML markup,
 * and replaces raw line breaks / pipes when `inlineSafe` is `true` so inline spans remain
 * single-line and `|`-free inside GFM tables.
 */
export function escapeUncertainHtml(raw: string, inlineSafe = false): string {
	let s = raw;
	if (inlineSafe) {
		s = s.replace(/[\r\n]+/g, ' ').replace(/\|/g, '&#124;');
	}
	return s
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

/**
 * Formats a finite coordinate/dimension for SVG geometry attributes (`d`, `x`, `y`, `width`, `height`).
 */
export function fmtSvgCoord(val: number): string {
	if (!Number.isFinite(val)) return '0';
	const rounded = Math.round(val * 100) / 100;
	return String(rounded === 0 ? 0 : rounded);
}

function formatCompactNum(val: number, isPercent: boolean): string {
	if (isPercent) {
		const pct = Number((val * 100).toPrecision(4));
		return `${String(pct === 0 ? 0 : pct)}%`;
	}
	const rounded = Math.abs(val) >= 100 ? Math.round(val * 10) / 10 : Number(val.toPrecision(4));
	return String(rounded === 0 ? 0 : rounded);
}

export interface ContinuousDropSummary {
	readonly samples: Float64Array;
	readonly p5Label: string;
	readonly p50Label: string;
	readonly p95Label: string;
}

export function extractContinuousDropSummary(
	drop:
		UncertainNumber | UncertainDuration | UncertainTemporalInterval | UncertainNumericInterval,
): ContinuousDropSummary {
	if (drop instanceof UncertainNumber) {
		return {
			samples: drop.samples,
			p5Label: formatCompactNum(drop.p5, drop.isPercent),
			p50Label: formatCompactNum(drop.p50, drop.isPercent),
			p95Label: formatCompactNum(drop.p95, drop.isPercent),
		};
	}
	if (drop instanceof UncertainDuration) {
		return {
			samples: drop.samples,
			p5Label: drop.p5.toString(),
			p50Label: drop.p50.toString(),
			p95Label: drop.p95.toString(),
		};
	}
	if (drop instanceof UncertainTemporalInterval) {
		return {
			samples: drop.startMs,
			p5Label: drop.p5.toString(),
			p50Label: drop.p50.toString(),
			p95Label: drop.p95.toString(),
		};
	}
	const mid = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		mid[i] = (drop.lowSamples[i]! + drop.highSamples[i]!) / 2;
	}
	const midDrop = new UncertainNumber(mid, { isPercent: drop.isPercent });
	return {
		samples: mid,
		p5Label: formatCompactNum(drop.start.p5, drop.isPercent),
		p50Label: formatCompactNum(midDrop.p50, drop.isPercent),
		p95Label: formatCompactNum(drop.end.p95, drop.isPercent),
	};
}

/**
 * Renders a single-line, `\n`-free, `|`-free `.rhizome-dist` inline badge + `70×14px` sparkline SVG.
 */
export function renderReactiveDistSpan(
	drop:
		UncertainNumber | UncertainDuration | UncertainTemporalInterval | UncertainNumericInterval,
): string {
	const { samples, p5Label, p50Label, p95Label } = extractContinuousDropSummary(drop);
	const kde = computeUncertainKde(samples, 32);

	const padX = 2.5;
	const plotW = 65;
	const topY = 2;
	const baseY = 12.5;
	const plotH = baseY - topY;
	const bins = kde.density.length;

	const xAt = (norm: number): number => padX + norm * plotW;
	const yAt = (dens: number): number => baseY - dens * plotH;

	let curvePath = '';
	let bandPath = '';
	const p5Norm = normalizePlotX(kde.p5, kde.xMin, kde.xMax);
	const p95Norm = normalizePlotX(kde.p95, kde.xMin, kde.xMax);
	const p50X = xAt(normalizePlotX(kde.p50, kde.xMin, kde.xMax));

	const hasContinuous = kde.density.some((d) => d > 0);
	if (hasContinuous && bins >= 2) {
		const pts: string[] = [];
		const bandPts: string[] = [];
		let firstBandX: number | null = null;
		let lastBandX: number | null = null;

		for (let b = 0; b < bins; b++) {
			const norm = b / (bins - 1);
			const x = xAt(norm);
			const y = yAt(kde.density[b]!);
			pts.push(`${b === 0 ? 'M' : 'L'}${fmtSvgCoord(x)} ${fmtSvgCoord(y)}`);
			if (norm >= p5Norm - 1e-6 && norm <= p95Norm + 1e-6) {
				if (firstBandX === null) firstBandX = x;
				lastBandX = x;
				bandPts.push(`L${fmtSvgCoord(x)} ${fmtSvgCoord(y)}`);
			}
		}
		curvePath = `<path class="rhizome-sparkline-curve" d="${pts.join(' ')}" fill="none" stroke="currentColor" stroke-width="1.25"/>`;
		if (firstBandX !== null && lastBandX !== null && bandPts.length >= 2) {
			bandPath = `<path class="rhizome-sparkline-band" d="M${fmtSvgCoord(firstBandX)} ${fmtSvgCoord(baseY)} ${bandPts.join(' ')} L${fmtSvgCoord(lastBandX)} ${fmtSvgCoord(baseY)} Z"/>`;
		}
	}

	let spikesSvg = '';
	for (const sp of kde.spikes) {
		const sx = xAt(sp.xNorm);
		const stemH = Math.max(3, Math.min(plotH, sp.share * plotH * 1.4 + 2.5));
		const sy = baseY - stemH;
		spikesSvg +=
			`<line class="rhizome-sparkline-spike" x1="${fmtSvgCoord(sx)}" y1="${fmtSvgCoord(baseY)}" x2="${fmtSvgCoord(sx)}" y2="${fmtSvgCoord(sy)}" stroke="currentColor" stroke-width="1.3"/>` +
			`<circle class="rhizome-sparkline-spike-dot" cx="${fmtSvgCoord(sx)}" cy="${fmtSvgCoord(sy)}" r="1.4" fill="currentColor"/>`;
	}

	const baseLine = `<line class="rhizome-sparkline-axis" x1="${fmtSvgCoord(padX)}" y1="${fmtSvgCoord(baseY)}" x2="${fmtSvgCoord(padX + plotW)}" y2="${fmtSvgCoord(baseY)}" stroke="currentColor" stroke-width="0.75"/>`;
	const medLine = `<line class="rhizome-sparkline-median" x1="${fmtSvgCoord(p50X)}" y1="${fmtSvgCoord(topY)}" x2="${fmtSvgCoord(p50X)}" y2="${fmtSvgCoord(baseY)}" stroke="currentColor" stroke-width="1.2"/>`;

	const aria = escapeUncertainHtml(`${p5Label} to ${p95Label} (median ${p50Label})`, true);
	const rangeHtml =
		p5Label === p95Label
			? escapeUncertainHtml(p5Label, true)
			: `${escapeUncertainHtml(p5Label, true)} .. ${escapeUncertainHtml(p95Label, true)}`;

	return (
		`<span class="rhizome-dist" role="img" aria-label="${aria}">` +
		`<span class="rhizome-dist-range">${rangeHtml}</span>` +
		`<svg class="rhizome-sparkline" width="70" height="14" viewBox="0 0 70 14" aria-hidden="true">` +
		baseLine +
		bandPath +
		curvePath +
		medLine +
		spikesSvg +
		`</svg></span>`
	);
}

/**
 * Renders a self-contained one-time `◊ "<44-char-base64>" | dist` inline code span.
 */
export function renderOneTimeDistCodeSpan(
	drop:
		UncertainNumber | UncertainDuration | UncertainTemporalInterval | UncertainNumericInterval,
): string {
	const meta = encodeDropToSketchMeta(drop);
	const unitPart = meta.unit ? `, unit: "${meta.unit}"` : '';
	return `\`\u25CA "${meta.base64}" | dist: "${meta.domain}"${unitPart}\``;
}

function fmtExactScenarioPct(count: number): string {
	const pct = Number(((count / UNCERTAIN_SCENARIO_COUNT) * 100).toFixed(2));
	return `${String(pct === 0 ? 0 : pct)}%`;
}

/**
 * Renders a single-line, `\n`-free, `|`-free `.rhizome-cmp` monotone check/`×` + 4-bucket micro-bar.
 */
export function renderReactiveCmpSpan(drop: UncertainBoolean): string {
	const isPass = drop.collapseTo4VL() === 'TRUE';
	const displayPct = Math.round(drop.match * 1000) / 10;
	const pctText = `${String(displayPct === 0 ? 0 : displayPct)}%`;
	const ariaMark = isPass ? '\u2713\uFE0E' : '\u2715\uFE0E';
	const aria = escapeUncertainHtml(`${pctText} true ${ariaMark}`, true);
	const stateCls = isPass ? 'rhizome-cmp-pass' : 'rhizome-cmp-fail';

	const iconInner = isPass
		? '<polyline points="20 6 9 17 4 12"/>'
		: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>';
	const iconSvg = `<svg class="rhizome-cmp-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${iconInner}</svg>`;

	const barW = 50;
	const segments: ReadonlyArray<{ readonly cls: string; readonly count: number }> = [
		{ cls: 'rhizome-microbar-match', count: drop.matchCount },
		{ cls: 'rhizome-microbar-early', count: drop.earlyCount },
		{ cls: 'rhizome-microbar-late', count: drop.lateCount },
		{ cls: 'rhizome-microbar-both', count: drop.bothCount },
	];
	let curX = 0;
	let rects = '';
	let seenCount = 0;
	for (const seg of segments) {
		if (seg.count <= 0) continue;
		seenCount += seg.count;
		const nextX =
			seenCount >= UNCERTAIN_SCENARIO_COUNT
				? barW
				: (seenCount / UNCERTAIN_SCENARIO_COUNT) * barW;
		const w = Math.max(0, nextX - curX);
		if (w > 0) {
			rects += `<rect class="${seg.cls}" x="${fmtSvgCoord(curX)}" y="2" width="${fmtSvgCoord(w)}" height="8"/>`;
			curX = nextX;
		}
	}
	const barSvg = `<svg class="rhizome-microbar" width="50" height="12" viewBox="0 0 50 12" aria-hidden="true">${rects}</svg>`;

	return (
		`<span class="rhizome-cmp ${stateCls}" role="img" aria-label="${aria}">` +
		`<span class="rhizome-cmp-pct">${escapeUncertainHtml(pctText, true)}</span>` +
		iconSvg +
		barSvg +
		`</span>`
	);
}

/**
 * Renders a self-contained one-time `◊ <match>% | cmp` inline code span.
 */
export function renderOneTimeCmpCodeSpan(drop: UncertainBoolean): string {
	const matchStr = fmtExactScenarioPct(drop.matchCount);
	const nonMatch = UNCERTAIN_SCENARIO_COUNT - drop.matchCount;
	const kwargs: string[] = [];
	const defaultLateOnly =
		drop.earlyCount === 0 && drop.bothCount === 0 && drop.lateCount === nonMatch;
	if (!defaultLateOnly) {
		if (drop.earlyCount > 0) kwargs.push(`early: ${fmtExactScenarioPct(drop.earlyCount)}`);
		if (drop.lateCount > 0) kwargs.push(`late: ${fmtExactScenarioPct(drop.lateCount)}`);
		if (drop.bothCount > 0) kwargs.push(`both: ${fmtExactScenarioPct(drop.bothCount)}`);
	}
	if (drop.matchCount === UNCERTAIN_SCENARIO_COUNT >>> 1 && drop.tieBreakStrict) {
		kwargs.push('strict: true');
	}
	return kwargs.length === 0
		? `\`\u25CA ${matchStr} | cmp\``
		: `\`\u25CA ${matchStr} | cmp: ${kwargs.join(', ')}\``;
}

/**
 * Formats any Uncertain Drop according to `isReactive` (reactive SVG badge when `true`;
 * self-contained `◊` hydration code span when `false`).
 */
export function renderUncertainDropForOutput(drop: AnyUncertainDrop, isReactive: boolean): string {
	if (drop instanceof UncertainBoolean) {
		return isReactive ? renderReactiveCmpSpan(drop) : renderOneTimeCmpCodeSpan(drop);
	}
	return isReactive ? renderReactiveDistSpan(drop) : renderOneTimeDistCodeSpan(drop);
}

for (const Proto of [
	UncertainNumber.prototype,
	UncertainDuration.prototype,
	UncertainTemporalInterval.prototype,
	UncertainNumericInterval.prototype,
	UncertainBoolean.prototype,
]) {
	Object.defineProperty(Proto, CUSTOM_REACTIVE_OUTPUT_SYMBOL, {
		value: function (this: AnyUncertainDrop, isReactive: boolean): string {
			return renderUncertainDropForOutput(this, isReactive);
		},
		enumerable: false,
		configurable: true,
	});
}
