import type { UncertainSeedTuple } from './qmc-shuffle';
import { parseStaticSingleEndpoint } from './static-endpoint-parser';
import { parseStaticUncertainLiteral } from './static-uncertain-parser';
import {
	inflateUncertainSpec,
	UncertainBoolean,
	UncertainDuration,
	UncertainNumber,
	type UncertainTemporalInterval,
} from './uncertain-drops';
import type { UncertainSpec } from './uncertain-spec';
import { splitUncertainInterior } from './uncertain-syntax';

export type UncertainBuilderKind = 'number' | 'percent' | 'duration' | 'date' | 'probability';

export interface UncertainBuilderDraft {
	readonly kind: UncertainBuilderKind;
	readonly minRaw: string;
	readonly lowRaw: string;
	readonly likelyRaw: string;
	readonly highRaw: string;
	readonly maxRaw: string;
}

export type UncertainBuilderEvaluation =
	| {
			readonly ok: true;
			readonly literal: string;
			readonly spec: UncertainSpec;
			readonly summaryText: string;
			readonly previewHtml: string;
	  }
	| {
			readonly ok: false;
			readonly empty: boolean;
			readonly error: string | null;
	  };

export interface ExistingUncertainLiteralSpan {
	readonly from: number;
	readonly to: number;
	readonly literal: string;
	readonly draft: UncertainBuilderDraft;
}

export type BuilderInflatedDrop =
	UncertainNumber | UncertainDuration | UncertainTemporalInterval | UncertainBoolean;

const BUILDER_PREVIEW_SEED: UncertainSeedTuple = Object.freeze({
	kind: 'local',
	ownerName: 'uncertain_builder_preview',
	exprOrdinal: 0,
	hitCount: 0,
});

const PLAIN_NUMERIC_RE = /^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

export function createEmptyUncertainBuilderDraft(
	kind: UncertainBuilderKind = 'number',
): UncertainBuilderDraft {
	return {
		kind,
		minRaw: '',
		lowRaw: '',
		likelyRaw: '',
		highRaw: '',
		maxRaw: '',
	};
}

function normalizeEndpointTokenForKind(raw: string, kind: UncertainBuilderKind): string {
	const trimmed = raw.trim();
	if (trimmed.length === 0) return '';
	if ((kind === 'percent' || kind === 'probability') && PLAIN_NUMERIC_RE.test(trimmed)) {
		return `${trimmed}%`;
	}
	return trimmed;
}

function checkEndpointMatchesKind(
	token: string,
	kind: UncertainBuilderKind,
	timeZone: string,
): string | null {
	const parsed = parseStaticSingleEndpoint(token, timeZone);
	if (parsed === 'RELATIVE') {
		return `Relative date '${token}' cannot be stored directly in a static uncertain range. Enter an ISO date (YYYY-MM-DD).`;
	}
	if (parsed === null) {
		switch (kind) {
			case 'number':
				return `'${token}' is not a valid number (for example: 10, 25.5, or -5).`;
			case 'percent':
			case 'probability':
				return `'${token}' is not a valid percentage (for example: 15% or 75%).`;
			case 'duration':
				return `'${token}' is not a valid duration (attach a unit such as 3d, 2w, or 4h).`;
			case 'date':
				return `'${token}' is not a valid ISO date (use YYYY-MM-DD, such as 2027-03-15).`;
		}
	}
	if (kind === 'number' && parsed.domain !== 'number') {
		return `'${token}' does not match Number — switch the value type or enter plain numbers.`;
	}
	if ((kind === 'percent' || kind === 'probability') && parsed.domain !== 'percent') {
		return `'${token}' does not match Percentage — enter values such as 15% or 75%.`;
	}
	if (kind === 'duration' && parsed.domain !== 'duration') {
		return `'${token}' needs a duration unit (such as d, w, h, or min).`;
	}
	if (kind === 'date' && parsed.domain !== 'date' && parsed.domain !== 'datetime') {
		return `'${token}' is not an ISO date (YYYY-MM-DD).`;
	}
	return null;
}

function formatDropSummaryText(
	drop: BuilderInflatedDrop,
	spec: UncertainSpec,
	lowDisplay: string,
	highDisplay: string,
): string {
	if (drop instanceof UncertainBoolean) {
		const pct = Math.round(drop.match * 1000) / 10;
		return `Yes in ${String(pct)}% of cases · No in ${String(Math.round((100 - pct) * 10) / 10)}%`;
	}
	const hasClippedBounds =
		(spec.hasMinWall && spec.min > spec.low) || (spec.hasMaxWall && spec.max < spec.high);
	if (drop instanceof UncertainNumber) {
		const p5 = hasClippedBounds ? drop.formatScalarValue(drop.p5) : lowDisplay;
		const p50 = drop.formatScalarValue(drop.p50);
		const p95 = hasClippedBounds ? drop.formatScalarValue(drop.p95) : highDisplay;
		return `90% range: ${p5} to ${p95} · 50/50: ${p50}`;
	}
	if (drop instanceof UncertainDuration) {
		const p5 = hasClippedBounds ? drop.p5.toString() : lowDisplay;
		const p95 = hasClippedBounds ? drop.p95.toString() : highDisplay;
		return `90% range: ${p5} to ${p95} · 50/50: ${drop.p50.toString()}`;
	}
	const p5 = hasClippedBounds ? drop.p5.toString() : lowDisplay;
	const p95 = hasClippedBounds ? drop.p95.toString() : highDisplay;
	return `90% range: ${p5} to ${p95} · 50/50: ${drop.p50.toString()}`;
}

export function evaluateUncertainBuilderDraft(
	draft: UncertainBuilderDraft,
	options?: {
		readonly timeZone?: string;
		readonly renderPreviewHtml?: (drop: BuilderInflatedDrop) => string;
	},
): UncertainBuilderEvaluation {
	const timeZone = options?.timeZone ?? 'UTC';

	if (draft.kind === 'probability') {
		const probToken = normalizeEndpointTokenForKind(draft.lowRaw, 'probability');
		if (probToken.length === 0) {
			return { ok: false, empty: true, error: null };
		}
		const kindErr = checkEndpointMatchesKind(probToken, 'probability', timeZone);
		if (kindErr !== null) {
			return { ok: false, empty: false, error: kindErr };
		}
		const literal = `~${probToken}~`;
		const parsed = parseStaticUncertainLiteral(literal, { timeZone });
		if (!parsed.ok) {
			return { ok: false, empty: false, error: parsed.message };
		}
		const drop = inflateUncertainSpec(parsed.spec, BUILDER_PREVIEW_SEED, { timeZone });
		return {
			ok: true,
			literal,
			spec: parsed.spec,
			summaryText: formatDropSummaryText(drop, parsed.spec, probToken, probToken),
			previewHtml: options?.renderPreviewHtml ? options.renderPreviewHtml(drop) : '',
		};
	}

	const minTok = normalizeEndpointTokenForKind(draft.minRaw, draft.kind);
	const lowTok = normalizeEndpointTokenForKind(draft.lowRaw, draft.kind);
	const likelyTok = normalizeEndpointTokenForKind(draft.likelyRaw, draft.kind);
	const highTok = normalizeEndpointTokenForKind(draft.highRaw, draft.kind);
	const maxTok = normalizeEndpointTokenForKind(draft.maxRaw, draft.kind);

	const allBlank =
		minTok.length === 0 &&
		lowTok.length === 0 &&
		likelyTok.length === 0 &&
		highTok.length === 0 &&
		maxTok.length === 0;
	if (allBlank) {
		return { ok: false, empty: true, error: null };
	}
	if (lowTok.length === 0 || highTok.length === 0) {
		return {
			ok: false,
			empty: true,
			error:
				lowTok.length === 0 && highTok.length === 0
					? 'Enter both Low and High estimates for your 90% range.'
					: lowTok.length === 0
						? 'Enter a Low estimate (1-in-20 chance below).'
						: 'Enter a High estimate (1-in-20 chance above).',
		};
	}

	for (const tok of [minTok, lowTok, likelyTok, highTok, maxTok]) {
		if (tok.length === 0) continue;
		const kindErr = checkEndpointMatchesKind(tok, draft.kind, timeZone);
		if (kindErr !== null) {
			return { ok: false, empty: false, error: kindErr };
		}
	}

	const minPrefix = minTok.length > 0 ? `${minTok}|` : '';
	const maxSuffix = maxTok.length > 0 ? `|${maxTok}` : '';
	const core =
		likelyTok.length > 0 ? `${lowTok}, ${likelyTok}, ${highTok}` : `${lowTok}, ${highTok}`;
	const literal = `~${minPrefix}${core}${maxSuffix}~`;
	const parsed = parseStaticUncertainLiteral(literal, { timeZone });
	if (!parsed.ok) {
		return { ok: false, empty: false, error: parsed.message };
	}

	const drop = inflateUncertainSpec(parsed.spec, BUILDER_PREVIEW_SEED, { timeZone });
	return {
		ok: true,
		literal,
		spec: parsed.spec,
		summaryText: formatDropSummaryText(drop, parsed.spec, lowTok, highTok),
		previewHtml: options?.renderPreviewHtml ? options.renderPreviewHtml(drop) : '',
	};
}

export function parseUncertainLiteralToBuilderDraft(
	rawLiteral: string,
	timeZone = 'UTC',
): UncertainBuilderDraft | null {
	const trimmed = rawLiteral.trim();
	const parsed = parseStaticUncertainLiteral(trimmed, { timeZone });
	if (!parsed.ok) return null;

	const split = splitUncertainInterior(trimmed.slice(1, -1));
	if (!split.ok) return null;
	const { structure } = split;

	if (structure.arity === 1) {
		return {
			kind: 'probability',
			minRaw: '',
			lowRaw: structure.lowRaw,
			likelyRaw: '',
			highRaw: '',
			maxRaw: '',
		};
	}

	let kind: UncertainBuilderKind = 'number';
	if (parsed.spec.domain === 'duration') {
		kind = 'duration';
	} else if (parsed.spec.domain === 'date' || parsed.spec.domain === 'datetime') {
		kind = 'date';
	} else if (parsed.spec.isPercent) {
		kind = 'percent';
	}

	return {
		kind,
		minRaw: structure.minRaw ?? '',
		lowRaw: structure.lowRaw,
		likelyRaw: structure.likelyRaw ?? '',
		highRaw: structure.highRaw ?? '',
		maxRaw: structure.maxRaw ?? '',
	};
}

export function findUncertainLiteralSpanAtOffset(
	lineText: string,
	lineOffset: number,
	unescapeTablePipes = false,
	timeZone = 'UTC',
): ExistingUncertainLiteralSpan | null {
	const clamped = Math.max(0, Math.min(lineText.length, lineOffset));
	let i = 0;
	while (i < lineText.length) {
		if (lineText[i] !== '~') {
			i++;
			continue;
		}
		if (lineText[i + 1] === '~') {
			while (i < lineText.length && lineText[i] === '~') i++;
			continue;
		}
		let closeIdx = i + 1;
		while (closeIdx < lineText.length && lineText[closeIdx] !== '~') {
			closeIdx++;
		}
		if (closeIdx >= lineText.length) break;
		if (lineText[closeIdx + 1] === '~') {
			i = closeIdx;
			while (i < lineText.length && lineText[i] === '~') i++;
			continue;
		}

		const spanFrom = i;
		const spanTo = closeIdx + 1;
		const rawSlice = lineText.slice(spanFrom, spanTo);
		const normalizedSlice = unescapeTablePipes ? rawSlice.replace(/\\\|/g, '|') : rawSlice;
		const draft = parseUncertainLiteralToBuilderDraft(normalizedSlice, timeZone);
		if (draft === null) {
			i = spanFrom + 1;
			continue;
		}
		if (clamped >= spanFrom && clamped <= spanTo) {
			return {
				from: spanFrom,
				to: spanTo,
				literal: normalizedSlice,
				draft,
			};
		}
		i = spanTo;
	}
	return null;
}

export function formatUncertainInsertionForContext(
	literal: string,
	options: {
		readonly wrapInLozenge: boolean;
		readonly isTableRow: boolean;
	},
): string {
	const pipeSafe = options.isTableRow ? literal.replace(/\|/g, '\\|') : literal;
	return options.wrapInLozenge ? `\`\u25CA ${pipeSafe}\`` : pipeSafe;
}
