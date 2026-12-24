import { type ExplainConceptKey, formatInlineCode } from '@core/search';
import { type ParsedArgList, RHIZOME_PARSED_ARGS_SYMBOL } from '../rhizome-arg-parser';
import {
	describeFilterStage,
	type FilterStageDescriptor,
	replaceClassifierTokens,
} from './filter-descriptions';
import type { ExplainListItem } from './list-formatter';

const SHAPING_EXTRACTION_FILTERS: ReadonlySet<string> = new Set([
	'content',
	'group',
	'pivot',
	'cumulative',
	'lookup',
	'tree',
	'where',
	'reject',
	'sort',
	'pick',
	'inside',
	'encloses',
	'estimate',
	'choose',
	'drivers',
]);

const PARAMETERIZED_FORMATTER_FILTERS: ReadonlySet<string> = new Set([
	'table',
	'icon',
	'embed',
	'number',
	'duration',
	'list',
	'wikilink',
	'date',
	'plot',
	'dist',
	'cmp',
]);

const FILE_SHORTHAND_RE = /\bfile\.(ext|ctime|mtime)\b/;

interface InspectableFilterToken {
	readonly name?: string;
	readonly args?: ReadonlyArray<unknown>;
	readonly [RHIZOME_PARSED_ARGS_SYMBOL]?: ParsedArgList;
}

interface InspectableFilterEntry {
	readonly name?: string;
	readonly args?: readonly unknown[];
	readonly token?: InspectableFilterToken;
}

interface InspectableValueLike {
	readonly initial?: {
		readonly token?: { getText?: () => string };
		readonly postfix?: readonly { getText?: () => string }[];
		getText?: () => string;
	};
	readonly filters?: readonly InspectableFilterEntry[];
	getText?: () => string;
}

function safeUnknownToString(val: unknown): string {
	if (val === null || val === undefined) return '';
	if (typeof val === 'string') return val;
	if (typeof val === 'number' || typeof val === 'boolean') return String(val);
	return JSON.stringify(val);
}

function formatLegacyFilterArg(arg: unknown): string {
	if (Array.isArray(arg) && arg.length === 2) {
		const [k, v] = arg as [unknown, { getText?: () => string } | undefined];
		const vText =
			v && typeof v === 'object' && typeof v.getText === 'function'
				? v.getText()
				: safeUnknownToString(v);
		return `${safeUnknownToString(k)}: ${vText}`;
	}
	if (
		arg &&
		typeof arg === 'object' &&
		typeof (arg as { getText?: unknown }).getText === 'function'
	) {
		return (arg as { getText: () => string }).getText();
	}
	return safeUnknownToString(arg);
}

function formatParsedFilterArgs(parsed: ParsedArgList): string[] {
	const out: string[] = [];
	for (const p of parsed.positional) {
		const dirPart = p.direction ? ` ${p.direction}` : '';
		const asPart = p.targetPath ? ` as ${p.targetPath.raw}` : '';
		out.push(`${p.rawExpr}${dirPart}${asPart}`);
	}
	for (const n of parsed.named) {
		const asPart = n.targetPath ? ` as ${n.targetPath.raw}` : '';
		out.push(`${n.key}: ${n.rawExpr}${asPart}`);
	}
	return out;
}

export function scanExpressionConcepts(rawText: string, concepts: Set<ExplainConceptKey>): void {
	const trimmed = rawText.trim();
	if (
		/@(?:now|today|yesterday|tomorrow|(?:last|this|next)(?:day|week|month|quarter|year))\b/i.test(
			trimmed,
		) ||
		/\b\d{4}-(?:Q[1-4]|W\d{2}|\d{2}(?:-\d{2})?)\b/.test(trimmed)
	) {
		concepts.add('temporal-intervals');
	}
	if (/@(?:trigger|target|frontmatter|template|active|created)\b/.test(trimmed)) {
		concepts.add('template-modes-virtual-this');
	}
	if (trimmed.includes('.(')) concepts.add('classifier-selectors');
	if (/\bis\s+(?:not\s+)?(?:null|present|missing|valid|invalid)\b/.test(trimmed)) {
		concepts.add('epistemic-4vl');
	}
	if (/(?:^|[^~])~[^~\r\n]+~(?![~])/.test(trimmed)) {
		concepts.add('uncertain-ranges');
	}
	if (/\)\s*(?:==|!=|<=|>=|<|>)\s*[+-]?\d+(?:\.\d+)?%/.test(trimmed)) {
		concepts.add('uncertain-thresholds');
	}
	if (/\bnnOrder\b/.test(trimmed)) {
		concepts.add('tree-order');
	}
	if (
		/\bprose\.(?:words|sentences|paragraphs|sentenceWords|paragraphSentences)\b/.test(trimmed)
	) {
		concepts.add('prose-hierarchy');
	}
	if (/\bmentions\b/.test(trimmed)) {
		concepts.add('unlinked-mentions');
	}
}

export function describeInitialExprProse(
	rawInitial: string,
	concepts: Set<ExplainConceptKey>,
): string {
	const trimmed = rawInitial.trim();
	if (!trimmed) return 'the input value';
	scanExpressionConcepts(trimmed, concepts);
	const shorthand = FILE_SHORTHAND_RE.exec(trimmed);
	const aliasNote = shorthand
		? ` (shorthand for \`file.${shorthand[1] === 'ext' ? 'extension' : shorthand[1] === 'ctime' ? 'created' : 'modified'}\`)`
		: '';
	if (trimmed.includes('.(')) {
		const humanized = replaceClassifierTokens(trimmed);
		return `${formatInlineCode(trimmed)} (${humanized})${aliasNote}`;
	}
	return `${formatInlineCode(trimmed)}${aliasNote}`;
}

function extractTopLevelInitialSegment(raw: string): string {
	let parenDepth = 0;
	let bracketDepth = 0;
	let inTilde = false;
	let quote: '"' | "'" | null = null;
	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i]!;
		if (ch === '\\' && i + 1 < raw.length) {
			i++;
			continue;
		}
		if (quote !== null) {
			if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
		} else if (ch === '~' && raw[i + 1] !== '~') {
			inTilde = !inTilde;
		} else if (ch === '(') {
			parenDepth++;
		} else if (ch === ')' && parenDepth > 0) {
			parenDepth--;
		} else if (ch === '[') {
			bracketDepth++;
		} else if (ch === ']' && bracketDepth > 0) {
			bracketDepth--;
		} else if (ch === '|' && !inTilde && parenDepth === 0 && bracketDepth === 0) {
			if (raw[i + 1] === '|') {
				i++;
				continue;
			}
			return raw.slice(0, i).trim();
		}
	}
	return raw.trim();
}
function extractInitialSource(valueLike: InspectableValueLike): string {
	const init = valueLike.initial;
	if (!init) return typeof valueLike.getText === 'function' ? valueLike.getText().trim() : '';
	if (typeof init.getText === 'function') return init.getText().trim();
	if (init.token && typeof init.token.getText === 'function') return init.token.getText().trim();
	const postfix = init.postfix;
	if (postfix && postfix.length > 0) {
		const texts = postfix
			.map((t) => (t && typeof t.getText === 'function' ? t.getText() : ''))
			.filter((s) => s.length > 0);
		if (texts.length > 0) return texts.join(' ');
	}
	return '';
}

/**
 * Describes a single Rhizome filter step in plain English and records any triggered `ExplainConceptKey`.
 */
export function describeLiquidFilterStep(
	name: string,
	rawArgs: readonly string[],
	concepts: Set<ExplainConceptKey>,
): string {
	return describeFilterStage(name, rawArgs, concepts).inlineSummary;
}

export interface ExplainedFilterEntry {
	readonly name: string;
	readonly rawArgs: readonly string[];
	readonly stage: FilterStageDescriptor;
}

export interface ExplainedPipeline {
	readonly initialText: string;
	readonly fullExpr: string;
	readonly sourceCode: string;
	readonly summary: string;
	readonly filters: readonly ExplainedFilterEntry[];
	shouldEmitCodeChunk(context: 'output' | 'assign'): boolean;
	buildStageItems(includeReadStep: boolean, queryNotesHint?: string | null): ExplainListItem[];
}

/**
 * Analyzes a LiquidJS `Value` / `ValueToken` into structured plain-language pipeline stages.
 */
export function explainLiquidPipelineStages(
	valueObj: unknown,
	rawFallbackText: string,
	concepts: Set<ExplainConceptKey>,
): ExplainedPipeline {
	const makeSimple = (txt: string): ExplainedPipeline => {
		const initDesc = describeInitialExprProse(txt, concepts);
		return {
			initialText: txt,
			fullExpr: txt,
			sourceCode: formatInlineCode(txt),
			summary: `reads ${initDesc}`,
			filters: [],
			shouldEmitCodeChunk: () => false,
			buildStageItems: () => [{ lead: `**Read input**: Evaluates ${initDesc}.` }],
		};
	};

	if (!valueObj || typeof valueObj !== 'object') {
		return makeSimple(rawFallbackText.trim());
	}
	const v = valueObj as InspectableValueLike;
	if (typeof v.getText === 'function' && !('filters' in v)) {
		return makeSimple(v.getText().trim() || rawFallbackText.trim());
	}

	const rawInitialSlice = extractTopLevelInitialSegment(rawFallbackText);
	const initialText = rawInitialSlice || extractInitialSource(v) || '';
	const initProse = describeInitialExprProse(initialText, concepts);

	const rawFilters: readonly InspectableFilterEntry[] = Array.isArray(v.filters) ? v.filters : [];
	const filters: ExplainedFilterEntry[] = [];
	const reconstructedFilterParts: string[] = [];

	for (const f of rawFilters) {
		const fName = f.name ?? f.token?.name ?? '';
		if (!fName) continue;
		const parsedFromTok = f.token?.[RHIZOME_PARSED_ARGS_SYMBOL];
		const rawArgs = parsedFromTok
			? formatParsedFilterArgs(parsedFromTok)
			: Array.isArray(f.args)
				? f.args.map(formatLegacyFilterArg)
				: Array.isArray(f.token?.args)
					? f.token.args.map(formatLegacyFilterArg)
					: [];
		for (const a of rawArgs) scanExpressionConcepts(a, concepts);
		const stage = describeFilterStage(fName, rawArgs, concepts);
		filters.push({ name: fName, rawArgs, stage });
		reconstructedFilterParts.push(
			rawArgs.length > 0 ? `${fName}: ${rawArgs.join(', ')}` : fName,
		);
	}

	const fullExpr =
		rawFallbackText.trim().length > 0
			? rawFallbackText.trim()
			: reconstructedFilterParts.length > 0
				? `${initialText} | ${reconstructedFilterParts.join(' | ')}`
				: initialText;

	const summary =
		filters.length === 0
			? `reads ${initProse}`
			: `reads ${initProse} → ${filters.map((f) => f.stage.inlineSummary).join(' → ')}`;

	return {
		initialText,
		fullExpr,
		sourceCode: formatInlineCode(fullExpr),
		summary,
		filters,
		shouldEmitCodeChunk(context: 'output' | 'assign'): boolean {
			if (context === 'assign') return filters.length >= 1;
			if (filters.length >= 2) return true;
			if (filters.length === 1) {
				const f = filters[0]!;
				if (SHAPING_EXTRACTION_FILTERS.has(f.name)) return true;
				if (PARAMETERIZED_FORMATTER_FILTERS.has(f.name) && f.rawArgs.length > 0)
					return true;
			}
			return false;
		},
		buildStageItems(
			includeReadStep: boolean,
			queryNotesHint?: string | null,
		): ExplainListItem[] {
			const items: ExplainListItem[] = [];
			if (includeReadStep && initialText.length > 0) {
				items.push({
					lead: `**Read input**: Starts from ${initProse}${queryNotesHint ? ` (${queryNotesHint})` : ''}.`,
				});
			}
			for (const f of filters)
				items.push({ lead: `**${f.stage.title}**: ${f.stage.detail}` });
			return items;
		},
	};
}

export function explainLiquidValue(
	valueObj: unknown,
	rawFallbackText: string,
	concepts: Set<ExplainConceptKey>,
): { readonly sourceCode: string; readonly summary: string } {
	const p = explainLiquidPipelineStages(valueObj, rawFallbackText, concepts);
	return { sourceCode: p.sourceCode, summary: p.summary };
}
