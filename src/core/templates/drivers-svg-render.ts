import {
	type AnyUncertainDrop,
	type ComputedDriverEntry,
	type ComputedDriversAnalysis,
	formatDriverWikiLink,
	formatObsidianNoteLinkTarget,
	readUncertainSubjectMeta,
} from '@core/uncertain';
import type { LiquidFilterThis } from './projection-evaluator';
import { escapeTableCell } from './table-filter';
import { escapeUncertainHtml, fmtSvgCoord } from './uncertain-inline-render';
import { renderUncertainLucideSvg } from './uncertain-lucide-icons';

export interface FormattedDriverOutcomeLabels {
	readonly lowLabel: string;
	readonly highLabel: string;
	readonly swingLabel: string;
	readonly evppiLabel: string | null;
}

export interface DriversVersusRenderInfo {
	readonly versusLabel: string;
	readonly evpiLabel: string;
}

export interface DriversRenderSpec {
	readonly customTitle?: string | null;
	readonly subjectTitleText: string;
	readonly subjectTitleHtml: string;
	readonly subjectTitleMarkdown: string;
	readonly baselineLabel: string;
	readonly isDurationOrTemporal?: boolean;
	readonly clusterCount?: number;
	readonly versusInfo: DriversVersusRenderInfo | null;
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
			return `<a class="internal-link rhizome-drivers-link" data-href="${safeHref}" href="${safeHref}" title="${safeName}">${safeName}</a>`;
		}
	}
	return `<span class="rhizome-drivers-name" title="${safeName}">${safeName}</span>`;
}

export function extractDriversSubjectTitles(
	target: AnyUncertainDrop,
	filterThis: LiquidFilterThis | void,
	hostDocPath: string | null,
): {
	readonly subjectTitleText: string;
	readonly subjectTitleHtml: string;
	readonly subjectTitleMarkdown: string;
} {
	const stamped = readUncertainSubjectMeta(target);
	if (stamped) {
		const doc = stamped.docPath ?? hostDocPath;
		return {
			subjectTitleText: stamped.name,
			subjectTitleHtml: renderDriverAnchorHtml(doc, stamped.name),
			subjectTitleMarkdown: formatDriverWikiLink(doc, stamped.name),
		};
	}

	const tok = (
		filterThis as
			| {
					readonly token?: {
						readonly input?: unknown;
						readonly begin?: unknown;
					};
			  }
			| undefined
	)?.token;
	if (tok && typeof tok.input === 'string' && typeof tok.begin === 'number') {
		const before = tok.input.slice(Math.max(0, tok.begin - 160), tok.begin);
		const lastOpen = Math.max(before.lastIndexOf('{{'), before.lastIndexOf('\u25CA'));
		const rawSegment = (
			lastOpen >= 0 ? before.slice(lastOpen).replace(/^(?:\{\{-?|\u25CA)/, '') : before
		)
			.replace(/\|[ \t]*$/, '')
			.trim();
		const unwrappedExpr = rawSegment.replace(/^\(([\s\S]*)\)$/, '$1').trim();
		if (unwrappedExpr.length > 0 && unwrappedExpr.length <= 80) {
			const identMatch =
				/^([a-zA-Z_][a-zA-Z0-9_]*)(\s*(?:<=|>=|==|!=|<|>|in\b|contains\b|overlaps\b)[\s\S]+)?$/.exec(
					unwrappedExpr,
				);
			if (identMatch) {
				const ident = identMatch[1]!;
				const rest = (identMatch[2] ?? '').replace(/\s+/g, ' ');
				return {
					subjectTitleText: `${ident}${rest}`,
					subjectTitleHtml: `${renderDriverAnchorHtml(hostDocPath, ident)}${escapeUncertainHtml(rest)}`,
					subjectTitleMarkdown: `${formatDriverWikiLink(hostDocPath, ident)}${rest}`,
				};
			}
			return {
				subjectTitleText: unwrappedExpr,
				subjectTitleHtml: `<code>${escapeUncertainHtml(unwrappedExpr)}</code>`,
				subjectTitleMarkdown: `\`${unwrappedExpr.replace(/`/g, '')}\``,
			};
		}
	}

	return {
		subjectTitleText: 'outcome',
		subjectTitleHtml: 'outcome',
		subjectTitleMarkdown: 'outcome',
	};
}

function computeDriversAxisBounds(analysis: ComputedDriversAnalysis): {
	readonly axisMin: number;
	readonly axisMax: number;
} {
	if (analysis.isBooleanTarget) {
		return { axisMin: 0, axisMax: 1 };
	}
	const base = analysis.baselineScalar;
	let maxDev = Math.max(
		Math.abs(analysis.minAxisScalar - base),
		Math.abs(analysis.maxAxisScalar - base),
	);
	if (analysis.versusBaselineScalar !== null && Number.isFinite(analysis.versusBaselineScalar)) {
		const vsDev = Math.abs(analysis.versusBaselineScalar - base);
		if (maxDev === 0 || vsDev <= maxDev * 2) {
			maxDev = Math.max(maxDev, vsDev);
		}
	}
	const radius = maxDev > 0 ? maxDev * 1.08 : 1;
	return { axisMin: base - radius, axisMax: base + radius };
}

export function renderReactiveDriversCardHtml(spec: DriversRenderSpec): string {
	const { analysis, formattedOutcomes, versusInfo } = spec;
	if (analysis.entries.length === 0) return '';

	const isBool = analysis.isBooleanTarget;
	const { axisMin, axisMax } = computeDriversAxisBounds(analysis);
	const axisSpan = Math.max(1e-12, axisMax - axisMin);
	const xNorm = (v: number): number => clamp01((v - axisMin) / axisSpan);

	const padX = 8;
	const trackW = 264;
	const xAt = (v: number): number => padX + xNorm(v) * trackW;

	const baseX = xAt(analysis.baselineScalar);
	const versusLineScalar =
		!isBool &&
		analysis.versusBaselineScalar !== null &&
		analysis.versusBaselineScalar >= axisMin &&
		analysis.versusBaselineScalar <= axisMax
			? analysis.versusBaselineScalar
			: null;
	const threshSvg = isBool
		? `<line class="rhizome-drivers-threshold" x1="${fmtSvgCoord(xAt(0.5))}" y1="2" x2="${fmtSvgCoord(xAt(0.5))}" y2="22" stroke="currentColor" stroke-width="1" stroke-dasharray="2 2"/>`
		: versusLineScalar !== null
			? `<line class="rhizome-drivers-threshold" x1="${fmtSvgCoord(xAt(versusLineScalar))}" y1="2" x2="${fmtSvgCoord(xAt(versusLineScalar))}" y2="22" stroke="currentColor" stroke-width="1" stroke-dasharray="2 2"/>`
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

		const isHighOnLeft =
			entry.highScalar < entry.lowScalar ||
			(entry.highScalar === entry.lowScalar && entry.polarity === 'negative');
		const lowIconHtml = renderUncertainLucideSvg(
			entry.isBooleanDriver ? 'x' : 'arrow-down',
			'rhizome-drivers-swing-icon',
			11,
		);
		const highIconHtml = renderUncertainLucideSvg(
			entry.isBooleanDriver ? 'check' : 'arrow-up',
			'rhizome-drivers-swing-icon',
			11,
		);
		const lowPartHtml = `<span class="rhizome-drivers-swing-end">${lowIconHtml}<span>${escapeUncertainHtml(fmt.lowLabel)}</span></span>`;
		const highPartHtml = `<span class="rhizome-drivers-swing-end">${highIconHtml}<span>${escapeUncertainHtml(fmt.highLabel)}</span></span>`;
		const lowTipPart = entry.isBooleanDriver
			? `When false: ${fmt.lowLabel}`
			: `When low: ${fmt.lowLabel}`;
		const highTipPart = entry.isBooleanDriver
			? `When true: ${fmt.highLabel}`
			: `When high: ${fmt.highLabel}`;
		const swingDisplayHtml = isHighOnLeft
			? `${highPartHtml}<span class="rhizome-drivers-swing-sep"> \u00b7 </span>${lowPartHtml}`
			: `${lowPartHtml}<span class="rhizome-drivers-swing-sep"> \u00b7 </span>${highPartHtml}`;
		const swingTooltip = isHighOnLeft
			? `${highTipPart} \u00b7 ${lowTipPart}`
			: `${lowTipPart} \u00b7 ${highTipPart}`;
		const safeSwingTooltip = escapeUncertainHtml(swingTooltip);

		const barSvg =
			`<svg class="rhizome-drivers-bar" viewBox="0 0 280 24" aria-hidden="true">` +
			`<rect class="rhizome-drivers-track" x="${fmtSvgCoord(padX)}" y="7" width="${fmtSvgCoord(trackW)}" height="10" rx="3"/>` +
			`<rect class="rhizome-drivers-seg-low" x="${fmtSvgCoord(segLoStart)}" y="7" width="${fmtSvgCoord(segLoW)}" height="10" rx="2"/>` +
			`<rect class="rhizome-drivers-seg-high" x="${fmtSvgCoord(segHiStart)}" y="7" width="${fmtSvgCoord(segHiW)}" height="10" rx="2"/>` +
			threshSvg +
			`<line class="rhizome-drivers-baseline" x1="${fmtSvgCoord(baseX)}" y1="3" x2="${fmtSvgCoord(baseX)}" y2="21" stroke="currentColor" stroke-width="1.5"/>` +
			`</svg>`;

		const anchorHtml = renderDriverAnchorHtml(entry.docPath, entry.driver);
		let badgeHtml: string;
		if (versusInfo !== null) {
			const evppiLabel = fmt.evppiLabel ?? '0';
			const isPositive = (entry.evppiScalar ?? 0) > 0;
			const badgeCls = isPositive
				? 'rhizome-drivers-evppi'
				: 'rhizome-drivers-evppi rhizome-drivers-evppi-zero';
			const badgeTitle = isPositive
				? `Worth up to ${evppiLabel} to nail down first (${shareText} of uncertainty)`
				: `0 \u2014 won't change which option wins on its own (${shareText} of uncertainty)`;
			badgeHtml = `<span class="${badgeCls}" title="${escapeUncertainHtml(badgeTitle)}">${escapeUncertainHtml(evppiLabel)}</span>`;
		} else {
			badgeHtml = `<span class="rhizome-drivers-share" title="${escapeUncertainHtml(`${shareText} of total uncertainty comes from this factor`)}">${escapeUncertainHtml(shareText)}</span>`;
		}

		rowsHtml +=
			`<div class="rhizome-drivers-row" data-driver-polarity="${entry.polarity}">` +
			`<div class="rhizome-drivers-meta">${anchorHtml}${badgeHtml}</div>` +
			barSvg +
			`<div class="rhizome-drivers-swing" title="${safeSwingTooltip}" aria-label="${safeSwingTooltip}">${swingDisplayHtml}</div>` +
			`</div>`;
	});

	const kindCls = isBool ? 'rhizome-drivers-decision' : 'rhizome-drivers-tornado';
	const evpiPhrase = spec.isDurationOrTemporal
		? `Max time saved by knowing ahead: ${versusInfo?.evpiLabel ?? ''}`
		: `Max value of knowing ahead: ${versusInfo?.evpiLabel ?? ''}`;
	const clusterSuffix =
		!isBool && (spec.clusterCount ?? 1) >= 2
			? ` (splits into ${String(spec.clusterCount)} clusters)`
			: '';
	const baseSummary =
		versusInfo !== null
			? `50/50: ${spec.baselineLabel} vs. ${versusInfo.versusLabel} \u00b7 ${evpiPhrase}`
			: isBool
				? `Overall odds: ${spec.baselineLabel} \u00b7 Dashed line = 50/50 tipping point`
				: `50/50: ${spec.baselineLabel}${clusterSuffix}`;
	const headerText = spec.customTitle
		? escapeUncertainHtml(spec.customTitle)
		: `What sways ${spec.subjectTitleHtml} most`;
	const aria = escapeUncertainHtml(
		spec.customTitle ?? `What sways ${spec.subjectTitleText} most`,
	);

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
	const { analysis, formattedOutcomes, versusInfo } = spec;
	if (analysis.entries.length === 0) return '';

	const cleanTitle = (
		typeof spec.customTitle === 'string'
			? spec.customTitle.replace(/[\\`*_[\]()!<>]/g, '\\$&')
			: `What sways ${spec.subjectTitleMarkdown} most`
	)
		.replace(/[\r\n]+/g, ' ')
		.trim();
	const evpiPhrase = spec.isDurationOrTemporal
		? `Max time saved by knowing ahead: ${versusInfo?.evpiLabel ?? ''}`
		: `Max value of knowing ahead: ${versusInfo?.evpiLabel ?? ''}`;
	const leadLine =
		versusInfo !== null
			? `**${cleanTitle}** _(vs. ${versusInfo.versusLabel} \u00b7 ${evpiPhrase})_`
			: `**${cleanTitle}**`;
	const headerRow =
		versusInfo !== null
			? '| Factor | Value of Knowing | Share | Direction | If Low | If High | Swing |'
			: '| Factor | Share | Direction | If Low | If High | Swing |';
	const sepRow =
		versusInfo !== null
			? '| :--- | ---: | ---: | ---: | :--- | :--- | :--- |'
			: '| :--- | ---: | ---: | :--- | :--- | :--- |';
	const lines: string[] = [leadLine, '', headerRow, sepRow];

	analysis.entries.forEach((entry: ComputedDriverEntry, idx: number) => {
		const fmt = formattedOutcomes[idx]!;
		const sharePct = `${String(Math.round(entry.share * 1000) / 10)}%`;
		const rhoStr = entry.rho >= 0 ? `+${entry.rho.toFixed(2)}` : entry.rho.toFixed(2);
		const lowTag = entry.isBooleanDriver ? `when false: ${fmt.lowLabel}` : fmt.lowLabel;
		const highTag = entry.isBooleanDriver ? `when true: ${fmt.highLabel}` : fmt.highLabel;
		const cells =
			versusInfo !== null
				? [
						escapeTableCell(entry.link),
						escapeTableCell(fmt.evppiLabel ?? '0'),
						escapeTableCell(sharePct),
						escapeTableCell(rhoStr),
						escapeTableCell(lowTag),
						escapeTableCell(highTag),
						escapeTableCell(fmt.swingLabel),
					]
				: [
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
