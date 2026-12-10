import { type ExplainConceptKey, formatInlineCode } from '@core/search';
import { type ParsedArgList, RHIZOME_PARSED_ARGS_SYMBOL } from '../rhizome-arg-parser';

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

function scanInitialTextConcepts(rawInitial: string, concepts: Set<ExplainConceptKey>): void {
	const trimmed = rawInitial.trim();
	if (
		/@(?:now|today|yesterday|tomorrow|(?:last|this|next)(?:day|week|month|quarter|year))\b/i.test(
			trimmed,
		) ||
		/\b\d{4}-\d{2}(?:-\d{2})?\b/.test(trimmed)
	) {
		concepts.add('temporal-intervals');
	}
	if (/@(?:trigger|target|frontmatter|template)\b/.test(trimmed)) {
		concepts.add('template-modes-virtual-this');
	}
	if (trimmed.includes('.(')) {
		concepts.add('classifier-selectors');
	}
	if (/\bis\s+(?:not\s+)?(?:null|present|missing|valid|invalid)\b/.test(trimmed)) {
		concepts.add('epistemic-4vl');
	}
}

/**
 * Describes a single Rhizome filter step in plain English and records any triggered `ExplainConceptKey`.
 */
export function describeLiquidFilterStep(
	name: string,
	rawArgs: readonly string[],
	concepts: Set<ExplainConceptKey>,
): string {
	const argsCode = rawArgs.length > 0 ? rawArgs.map((a) => formatInlineCode(a)).join(', ') : '';

	switch (name) {
		case 'pick':
			return argsCode ? `projects fields (${argsCode})` : 'projects selected fields (`pick`)';
		case 'sort':
			return argsCode
				? `sorts records by ${argsCode} (natural locale- and type-aware)`
				: 'sorts items (`sort`)';
		case 'group':
			return argsCode
				? `groups records (${argsCode}) into \`{ name, items, size }\` buckets`
				: 'groups records (`group`)';
		case 'where':
			if (rawArgs.length === 1) concepts.add('epistemic-4vl');
			if (rawArgs.some((a) => a.includes('.('))) concepts.add('classifier-selectors');
			return argsCode
				? `keeps items matching ${argsCode} (4VL \`TRUE\`)`
				: 'filters truthy items (`where`)';
		case 'reject':
			if (rawArgs.length === 1) concepts.add('epistemic-4vl');
			if (rawArgs.some((a) => a.includes('.('))) concepts.add('classifier-selectors');
			return argsCode
				? `excludes items matching ${argsCode} (retains 4VL \`FALSE\`, \`VACUOUS\`, and \`INVALID\`)`
				: 'excludes truthy items (`reject`)';
		case 'has':
			if (rawArgs.length === 1) concepts.add('epistemic-4vl');
			if (rawArgs.some((a) => a.includes('.('))) concepts.add('classifier-selectors');
			return argsCode
				? `tests whether any item matches ${argsCode}`
				: 'tests item presence (`has`)';
		case 'map':
			if (rawArgs.some((a) => a.includes('.('))) concepts.add('classifier-selectors');
			return argsCode ? `evaluates ${argsCode} for each item` : 'maps expression (`map`)';
		case 'flatten':
			return argsCode
				? `flattens nested arrays (${argsCode} level(s))`
				: 'flattens nested arrays by 1 level (`flatten`)';
		case 'unique':
			return argsCode ? `deduplicates items by ${argsCode}` : 'deduplicates items (`unique`)';
		case 'sum':
			return argsCode ? `sums ${argsCode} values` : 'sums values (`sum`)';
		case 'avg':
			return argsCode ? `averages ${argsCode} values` : 'computes arithmetic mean (`avg`)';
		case 'min':
			return argsCode ? `finds minimum ${argsCode} value` : 'finds minimum value (`min`)';
		case 'max':
			return argsCode ? `finds maximum ${argsCode} value` : 'finds maximum value (`max`)';
		case 'cumulative':
			return argsCode
				? `attaches running step metrics (${argsCode})`
				: 'attaches running step metrics (`cumulative`)';
		case 'table':
			return argsCode
				? `renders a Markdown table (${argsCode})`
				: 'renders a Markdown table (`table`)';
		case 'list':
			return argsCode
				? `renders a Markdown list (${argsCode})`
				: 'renders a Markdown list (`list`)';
		case 'heading':
			concepts.add('relative-headings');
			return argsCode
				? `renders relative Markdown heading(s) (${argsCode})`
				: 'renders relative Markdown heading(s) at the active heading level (`heading`)';
		case 'sentence':
			return argsCode
				? `joins items into a natural-language sentence (connector ${argsCode})`
				: 'joins items into a natural-language sentence (`sentence`)';
		case 'targets':
			concepts.add('template-graph-joins');
			return argsCode
				? `extracts deduplicated link target paths (${argsCode})`
				: 'extracts deduplicated resolved link paths (`targets`)';
		case 'lookup':
			concepts.add('template-graph-joins');
			return argsCode
				? `joins keys against collection (${argsCode})`
				: 'joins keys against a note collection (`lookup`)';
		case 'tree':
			concepts.add('template-graph-joins');
			return argsCode
				? `builds cycle-safe hierarchy tree (${argsCode})`
				: 'builds cycle-safe hierarchy tree (`tree`)';
		case 'date':
			concepts.add('temporal-intervals');
			return argsCode
				? `formats temporal value (${argsCode})`
				: 'formats temporal value (`date`)';
		case 'duration':
			concepts.add('temporal-intervals');
			return argsCode
				? `formats duration span (${argsCode})`
				: 'formats duration span (`duration`)';
		case 'size':
			return 'counts length (`size`)';
		case 'first':
			return 'takes first element (`first`)';
		case 'last':
			return 'takes last element (`last`)';
		case 'reverse':
			return 'reverses element order (`reverse`)';
		case 'join':
			return argsCode ? `joins elements with ${argsCode}` : 'joins elements (`join`)';
		case 'split':
			return argsCode ? `splits string on ${argsCode}` : 'splits string (`split`)';
		case 'slice':
			return argsCode ? `slices range (${argsCode})` : 'slices value (`slice`)';
		case 'default':
			return argsCode
				? `falls back to ${argsCode} when empty/null`
				: 'applies fallback (`default`)';
		case 'append':
			return argsCode ? `appends ${argsCode}` : 'appends text (`append`)';
		case 'prepend':
			return argsCode ? `prepends ${argsCode}` : 'prepends text (`prepend`)';
		case 'upper':
			return 'converts to uppercase (`upper`)';
		case 'lower':
			return 'converts to lowercase (`lower`)';
		case 'capitalize':
			return 'capitalizes first character (`capitalize`)';
		case 'trim':
			return argsCode ? `trims whitespace (${argsCode})` : 'trims outer whitespace (`trim`)';
		case 'squish':
			return 'collapses whitespace runs (`squish`)';
		case 'replace':
			return argsCode ? `replaces ${argsCode}` : 'replaces substring (`replace`)';
		case 'remove':
			return argsCode ? `removes ${argsCode}` : 'removes substring (`remove`)';
		case 'truncate':
			return argsCode ? `truncates text (${argsCode})` : 'truncates text (`truncate`)';
		case 'slug':
			return 'formats Unicode lowercase slug (`slug`)';
		case 'uri':
			return argsCode
				? `applies RFC 3986 / Markdown-safe URI encoding (${argsCode})`
				: 'URI-encodes string (`uri`)';
		case 'path':
			return 'extracts file path (`path`)';
		case 'parent':
			return 'extracts parent folder path (`parent`)';
		case 'basename':
			return 'extracts leaf filename without extension (`basename`)';
		case 'wikilink':
			return argsCode
				? `constructs Obsidian wikilink (${argsCode})`
				: 'constructs Obsidian wikilink (`wikilink`)';
		case 'embed':
			return argsCode
				? `constructs Obsidian embed (${argsCode})`
				: 'constructs Obsidian embed (`embed`)';
		case 'icon':
			return argsCode
				? `renders theme-aware Lucide icon (${argsCode})`
				: 'renders theme-aware Lucide icon (`icon`)';
		case 'content':
			return argsCode
				? `extracts or enriches Markdown note content (${argsCode})`
				: 'extracts Markdown note content (`content`)';
		case 'pivot':
			return argsCode
				? `cross-tabulates rows × columns (${argsCode})`
				: 'cross-tabulates collection (`pivot`)';
		case 'window':
			return 'pins `@prev` and `@next` sequence neighbors (`window`)';
		case 'number':
			return argsCode
				? `formats localized number (${argsCode})`
				: 'formats `@language`-localized number (`number`)';
		case 'paragraphs':
			return 'splits text into paragraphs (`paragraphs`)';
		case 'sentences':
			return 'segments text into `@language`-aware sentences (`sentences`)';
		case 'words':
			return 'segments text into `@language`-aware word tokens (`words`)';
		case 'inside':
			return argsCode
				? `filters or binds items spatially inside ${argsCode}`
				: 'filters items by spatial containment (`inside`)';
		case 'encloses':
			return argsCode
				? `filters or attaches items spatially enclosed by container (${argsCode})`
				: 'filters containers by spatial containment (`encloses`)';
		case 'round':
			return argsCode
				? `rounds to ${argsCode} decimal(s)`
				: 'rounds to nearest integer (`round`)';
		case 'floor':
			return 'floors toward negative infinity (`floor`)';
		case 'ceil':
			return 'ceils toward positive infinity (`ceil`)';
		case 'abs':
			return 'computes absolute value (`abs`)';
		case 'clamp':
			return argsCode ? `clamps number (${argsCode})` : 'clamps number (`clamp`)';
		case 'json':
			return 'serializes to JSON (`json`)';
		default:
			return argsCode
				? `applies filter \`${name}\` (${argsCode})`
				: `applies filter \`${name}\``;
	}
}

function extractInitialSource(valueLike: InspectableValueLike): string {
	const init = valueLike.initial;
	if (!init) {
		return typeof valueLike.getText === 'function' ? valueLike.getText().trim() : '';
	}
	if (typeof init.getText === 'function') {
		return init.getText().trim();
	}
	if (init.token && typeof init.token.getText === 'function') {
		return init.token.getText().trim();
	}
	if (init.postfix && Array.isArray(init.postfix) && init.postfix.length > 0) {
		const postfixList = init.postfix as readonly { getText?: () => string }[];
		const texts = postfixList
			.map((t) => (t && typeof t.getText === 'function' ? t.getText() : ''))
			.filter((s) => s.length > 0);
		if (texts.length > 0) {
			return texts.join(' ');
		}
	}
	return '';
}

/**
 * Explains a LiquidJS `Value` or `ValueToken` pipeline as concise plain-English steps and
 * populates `concepts` with any Rhizome language features referenced in the pipeline.
 */
export function explainLiquidValue(
	valueObj: unknown,
	rawFallbackText: string,
	concepts: Set<ExplainConceptKey>,
): { readonly sourceCode: string; readonly summary: string } {
	if (!valueObj || typeof valueObj !== 'object') {
		const trimmed = rawFallbackText.trim();
		scanInitialTextConcepts(trimmed, concepts);
		return {
			sourceCode: formatInlineCode(trimmed),
			summary: `evaluates ${formatInlineCode(trimmed)}`,
		};
	}

	const v = valueObj as InspectableValueLike;
	if (typeof v.getText === 'function' && !('filters' in v)) {
		const txt = v.getText().trim() || rawFallbackText.trim();
		scanInitialTextConcepts(txt, concepts);
		return {
			sourceCode: formatInlineCode(txt),
			summary: `evaluates ${formatInlineCode(txt)}`,
		};
	}

	const rawInitialSlice = rawFallbackText.split('|')[0]?.trim() ?? '';
	const initialText = rawInitialSlice || extractInitialSource(v) || '';
	scanInitialTextConcepts(initialText, concepts);

	const filters: readonly InspectableFilterEntry[] = Array.isArray(v.filters)
		? (v.filters as readonly InspectableFilterEntry[])
		: [];
	const filterSteps: string[] = [];
	const reconstructedFilterParts: string[] = [];

	for (const f of filters) {
		const fName = f.name ?? f.token?.name ?? '';
		if (!fName) continue;
		const parsedFromTok = f.token?.[RHIZOME_PARSED_ARGS_SYMBOL];
		const rawArgsList = parsedFromTok
			? formatParsedFilterArgs(parsedFromTok)
			: Array.isArray(f.args)
				? (f.args as readonly unknown[]).map(formatLegacyFilterArg)
				: Array.isArray(f.token?.args)
					? (f.token.args as readonly unknown[]).map(formatLegacyFilterArg)
					: [];
		filterSteps.push(describeLiquidFilterStep(fName, rawArgsList, concepts));
		reconstructedFilterParts.push(
			rawArgsList.length > 0 ? `${fName}: ${rawArgsList.join(', ')}` : fName,
		);
	}

	const fullExpr =
		rawFallbackText.trim().length > 0
			? rawFallbackText.trim()
			: reconstructedFilterParts.length > 0
				? `${initialText} | ${reconstructedFilterParts.join(' | ')}`
				: initialText;

	const initDisplay = initialText.length > 0 ? formatInlineCode(initialText) : 'input';
	const summary =
		filterSteps.length === 0
			? `reads ${initDisplay}`
			: `reads ${initDisplay} → ${filterSteps.join(' → ')}`;

	return {
		sourceCode: formatInlineCode(fullExpr),
		summary,
	};
}
