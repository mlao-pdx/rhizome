import {
	buildDurationSpanFromScalar,
	type ComputedDriverEntry,
	type ComputedDriversAnalysis,
	formatUncertainCompactNumber,
	snapTemporalInstantToInterval,
	type UncertainLeafSource,
} from '@core/uncertain';
import { DurationDrop } from './duration-drop';
import { TemporalDrop } from './temporal-drop';

export {
	buildFanPlotExplainCalloutMarkdown,
	buildPlotExplainCalloutMarkdown,
} from './uncertain-plot-explain-callout';

/**
 * Strips line breaks/control chars and escapes Markdown/HTML metacharacters so untrusted vault
 * or expression strings can never break out of `> [!info]-` callouts or inject images/HTML.
 */
export function sanitizeCalloutInlineProse(raw: string): string {
	let single = '';
	for (let i = 0; i < raw.length; i++) {
		const c = raw.charCodeAt(i);
		single += c <= 0x1f || c === 0x7f ? ' ' : raw[i]!;
	}
	return single
		.trim()
		.replace(/[\\`*_[\]()!<>|&]/g, (ch) =>
			ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '&' ? '&amp;' : `\\${ch}`,
		);
}

function formatSafeInlineCode(raw: string): string {
	let single = '';
	for (let i = 0; i < raw.length; i++) {
		const c = raw.charCodeAt(i);
		single += c <= 0x1f || c === 0x7f ? ' ' : raw[i]!;
	}
	const clean = single.trim().replace(/`/g, "'").replace(/</g, '&lt;').replace(/>/g, '&gt;');
	return `\`${clean.length > 0 ? clean : 'value'}\``;
}

function formatLeafDriverScalar(
	leaf: UncertainLeafSource,
	scalar: number,
	timeZone: string,
	referenceTimeMs: number,
	language: string,
): { readonly text: string; readonly usedUnitlessNoun: boolean } {
	const specDom = leaf.spec?.domain;
	const dom =
		leaf.domainKind ??
		(specDom === 'number'
			? leaf.spec?.isPercent
				? 'percent'
				: 'number'
			: (specDom ?? 'number'));

	if (dom === 'percent') {
		if (leaf.numberFormat) {
			return {
				text: sanitizeCalloutInlineProse(
					leaf.numberFormat.format(scalar === 0 ? 0 : scalar),
				),
				usedUnitlessNoun: false,
			};
		}
		return { text: formatUncertainCompactNumber(scalar, true, null), usedUnitlessNoun: false };
	}
	if (dom === 'duration') {
		const grain =
			(leaf.durationDisplayGrain as 'day' | 'ms' | undefined) ??
			leaf.durationGrain ??
			leaf.spec?.durationGrain ??
			'day';
		const sp = buildDurationSpanFromScalar(scalar, grain);
		return {
			text: sanitizeCalloutInlineProse(new DurationDrop(sp, language).toString()),
			usedUnitlessNoun: false,
		};
	}
	if (dom === 'temporal') {
		const tGrain = leaf.spec?.temporalGrain ?? 'day';
		const iv = snapTemporalInstantToInterval(Math.round(scalar), tGrain, timeZone);
		return {
			text: sanitizeCalloutInlineProse(
				TemporalDrop.fromDateInterval(iv, timeZone, referenceTimeMs).toString(),
			),
			usedUnitlessNoun: false,
		};
	}
	if (leaf.numberFormat) {
		return {
			text: sanitizeCalloutInlineProse(leaf.numberFormat.format(scalar === 0 ? 0 : scalar)),
			usedUnitlessNoun: false,
		};
	}
	const numStr = formatUncertainCompactNumber(scalar, false, leaf.isIntegerQuantum ? 0 : null);
	const absVal = Math.abs(Number(numStr.replace(/,/g, '')));
	const noun = absVal === 1 ? 'unit' : 'units';
	return { text: `${numStr} ${noun}`, usedUnitlessNoun: true };
}

function formatUnitlessAwareTargetLabel(
	rawLabel: string,
	isPlainUnitlessOutcome: boolean,
): { readonly text: string; readonly usedUnitlessNoun: boolean } {
	const safe = sanitizeCalloutInlineProse(rawLabel);
	if (!isPlainUnitlessOutcome) return { text: safe, usedUnitlessNoun: false };
	const absVal = Math.abs(Number(rawLabel.replace(/,/g, '')));
	const noun = absVal === 1 ? 'unit' : 'units';
	return { text: `${safe} ${noun}`, usedUnitlessNoun: true };
}

export function buildDriversExplainCalloutMarkdown(params: {
	readonly subjectName: string;
	readonly isPlainUnitlessTarget: boolean;
	readonly analysis: ComputedDriversAnalysis;
	readonly formattedOutcomes: ReadonlyArray<{
		readonly lowLabel: string;
		readonly highLabel: string;
		readonly swingLabel: string;
		readonly evppiLabel: string | null;
	}>;
	readonly versusInfo: {
		readonly versusLabel: string;
		readonly evpiLabel: string;
	} | null;
	readonly timeZone: string;
	readonly referenceTimeMs: number;
	readonly language: string;
}): string {
	const { analysis, formattedOutcomes, isPlainUnitlessTarget } = params;
	const safeSubject = formatSafeInlineCode(params.subjectName);
	const lines: string[] = ['> [!info]- How to read these drivers'];
	let sawUnitlessNumber = false;
	let sawNegativePolarity = false;
	const hasPositiveEvpi = params.versusInfo !== null && (analysis.evpiScalar ?? 0) > 0;

	const entries: readonly ComputedDriverEntry[] = analysis.entries;
	for (let i = 0; i < entries.length; i++) {
		const entry = entries[i]!;
		const fmt = formattedOutcomes[i]!;
		const sharePct = Math.round(entry.share * 1000) / 10;
		const safeBase = formatSafeInlineCode(entry.baseDriverName);
		const safeLink = entry.link.replace(/[\r\n]+/g, ' ');
		const lowOut = formatUnitlessAwareTargetLabel(fmt.lowLabel, isPlainUnitlessTarget);
		const highOut = formatUnitlessAwareTargetLabel(fmt.highLabel, isPlainUnitlessTarget);
		if (lowOut.usedUnitlessNoun || highOut.usedUnitlessNoun) sawUnitlessNumber = true;

		let evppiTail = '';
		if (hasPositiveEvpi) {
			if ((entry.evppiScalar ?? 0) > 0 && fmt.evppiLabel) {
				const evFmt = formatUnitlessAwareTargetLabel(fmt.evppiLabel, isPlainUnitlessTarget);
				if (evFmt.usedUnitlessNoun) sawUnitlessNumber = true;
				evppiTail = ` Narrowing this factor before choosing is worth up to **${evFmt.text}** on average.`;
			} else {
				evppiTail =
					' Knowing this factor on its own offers **no gain** without resolving other factors too.';
			}
		}

		if (entry.isBooleanDriver) {
			lines.push(
				`> - **${safeLink}** (${String(sharePct)}% of total spread): When ${safeBase} is \`false\`, ${safeSubject} averages **${lowOut.text}**; when switched to \`true\`, ${safeSubject} moves to **${highOut.text}**.${evppiTail}`,
			);
		} else {
			const dLo = formatLeafDriverScalar(
				entry.leafSource,
				entry.driverLowScalar,
				params.timeZone,
				params.referenceTimeMs,
				params.language,
			);
			const dHi = formatLeafDriverScalar(
				entry.leafSource,
				entry.driverHighScalar,
				params.timeZone,
				params.referenceTimeMs,
				params.language,
			);
			if (dLo.usedUnitlessNoun || dHi.usedUnitlessNoun) sawUnitlessNumber = true;
			const groupNote =
				entry.items > 1
					? ` Combined across **${String(entry.items)} independent items**, individual highs and lows partially cancel out.`
					: '';
			lines.push(
				`> - **${safeLink}** (${String(sharePct)}% of total spread): When a typical ${safeBase} is near the low end (**${dLo.text}**), ${safeSubject} averages **${lowOut.text}**; increased to **${dHi.text}**, ${safeSubject} moves to **${highOut.text}**.${groupNote}${evppiTail}`,
			);
		}
		if (entry.polarity === 'negative') sawNegativePolarity = true;
	}

	if (sawNegativePolarity) {
		lines.push(
			'> - **Opposite-direction bars**: On factors where higher input lowers the result, the high-input segment sits to the left of the 50/50 center line and the low-input segment sits to the right.',
		);
	}

	if (params.versusInfo !== null && analysis.evpiScalar !== null) {
		const safeVersus = sanitizeCalloutInlineProse(params.versusInfo.versusLabel);
		const evpiFormatted = formatUnitlessAwareTargetLabel(
			params.versusInfo.evpiLabel,
			isPlainUnitlessTarget,
		);
		if (evpiFormatted.usedUnitlessNoun) sawUnitlessNumber = true;
		const defaultChoice = analysis.defaultPickPrimary ? safeSubject : `**${safeVersus}**`;
		const flipPct = Math.round((analysis.flipScenarioShare ?? 0) * 1000) / 10;

		lines.push(
			analysis.evpiScalar <= 0
				? `> - **Choice vs. ${safeVersus}**: ${defaultChoice} wins across the modeled cases (**no gain** from resolving remaining uncertainty before choosing).`
				: `> - **Choice vs. ${safeVersus}**: Without extra research, ${defaultChoice} comes out ahead on average, though the other option wins in **${String(flipPct)}%** of cases (resolving every unknown before choosing is worth up to **${evpiFormatted.text}**).`,
		);
	}

	if (sawUnitlessNumber) {
		lines.push(
			'> - **Tip**: Attach `| number: 0, currency: "USD"` (or duration units such as days or hours) so amounts read with real units instead of generic `units`.',
		);
	}

	return lines.join('\n');
}
