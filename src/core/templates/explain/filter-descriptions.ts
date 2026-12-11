import { describeClassifierPhrase, type ExplainConceptKey, formatInlineCode } from '@core/search';

/**
 * Replaces every balanced `.(...)` contextual property selector in `text` (including nested
 * parenthesized alternations such as `.(Frodo > (Setup | Climax))` and quoted strings) with its
 * plain-language key-before-context description.
 */
export function replaceClassifierTokens(text: string): string {
	let out = '';
	let i = 0;
	while (i < text.length) {
		if (text[i] === '.' && text[i + 1] === '(') {
			let j = i + 2;
			let depth = 1;
			let quote: '"' | "'" | null = null;
			while (j < text.length && depth > 0) {
				const ch = text[j]!;
				if (ch === '\\' && j + 1 < text.length) {
					j += 2;
					continue;
				}
				if (quote !== null) {
					if (ch === quote) quote = null;
				} else if (ch === '"' || ch === "'") {
					quote = ch;
				} else if (ch === '(') {
					depth++;
				} else if (ch === ')') {
					depth--;
				}
				j++;
			}
			if (depth === 0) {
				const inner = text.slice(i + 2, j - 1);
				const phrase = describeClassifierPhrase(inner);
				const hostMatch = /([a-zA-Z_@][a-zA-Z0-9_.-]*)$/.exec(out);
				if (hostMatch?.[1]) {
					const hostIdent = hostMatch[1];
					out = `${out.slice(0, -hostIdent.length)}${phrase} on ${formatInlineCode(hostIdent)}`;
				} else {
					out += phrase;
				}
				i = j;
				continue;
			}
		}
		out += text[i]!;
		i++;
	}
	return out;
}

export function humanizeFilterArgText(rawArg: string, concepts: Set<ExplainConceptKey>): string {
	if (rawArg.includes('.(')) {
		concepts.add('classifier-selectors');
		return replaceClassifierTokens(rawArg);
	}
	return formatInlineCode(rawArg);
}

export interface FilterStageDescriptor {
	readonly title: string;
	readonly detail: string;
	readonly inlineSummary: string;
}

function mk(title: string, detail: string, inlineSummary: string): FilterStageDescriptor {
	return { title, detail, inlineSummary };
}

/**
 * Describes a single Liquid/Rhizome filter stage in plain language (zero `4VL`/`VACUOUS`/`INVALID` jargon)
 * and records any triggered {@link ExplainConceptKey}.
 */
export function describeFilterStage(
	name: string,
	rawArgs: readonly string[],
	concepts: Set<ExplainConceptKey>,
): FilterStageDescriptor {
	const argsCode = rawArgs.length > 0 ? rawArgs.map((a) => formatInlineCode(a)).join(', ') : '';
	const humanArgs =
		rawArgs.length > 0 ? rawArgs.map((a) => humanizeFilterArgText(a, concepts)).join(', ') : '';

	switch (name) {
		case 'pick':
			return mk(
				'Select columns (`pick`)',
				humanArgs
					? `Builds projected rows from ${humanArgs} (blank when a property is missing).`
					: 'Builds projected rows from the selected fields (`pick`).',
				argsCode ? `selects fields (${argsCode})` : 'selects fields (`pick`)',
			);
		case 'sort':
			return mk(
				'Sort items (`sort`)',
				humanArgs
					? `Orders items by ${humanArgs} using natural locale- and type-aware order (items missing a sort property sort last).`
					: 'Orders items in natural locale- and type-aware order.',
				argsCode ? `sorts items by ${argsCode}` : 'sorts items (`sort`)',
			);
		case 'group':
			return mk(
				'Group buckets (`group`)',
				argsCode
					? `Groups items (${argsCode}) bottom-up into \`{ name, items, size }\` buckets (attaching any rollup metrics).`
					: 'Groups items into `{ name, items, size }` buckets.',
				argsCode
					? `groups items (${argsCode}) into \`{ name, items, size }\` buckets`
					: 'groups items (`group`)',
			);
		case 'pivot':
			return mk(
				'Cross-tabulate (`pivot`)',
				argsCode
					? `Cross-tabulates rows × columns (${argsCode}) into flat \`Record[]\` matrix rows.`
					: 'Cross-tabulates items into flat matrix rows (`pivot`).',
				argsCode
					? `cross-tabulates rows × columns (${argsCode})`
					: 'cross-tabulates items (`pivot`)',
			);
		case 'where':
			if (rawArgs.length >= 1) concepts.add('epistemic-4vl');
			return mk(
				'Keep matching items (`where`)',
				humanArgs
					? `Keeps items matching ${humanArgs} (skipping items where a referenced property is missing or unusable).`
					: 'Keeps truthy items (`where`).',
				argsCode
					? `keeps items matching ${argsCode} (skipping missing or unusable values)`
					: 'keeps truthy items (`where`)',
			);
		case 'reject':
			if (rawArgs.length >= 1) concepts.add('epistemic-4vl');
			return mk(
				'Exclude matching items (`reject`)',
				humanArgs
					? `Keeps items that do not match ${humanArgs}, including items where the property is missing or unusable.`
					: 'Excludes truthy items (`reject`).',
				argsCode
					? `keeps items not matching ${argsCode} (including missing or unusable values)`
					: 'excludes truthy items (`reject`)',
			);
		case 'has':
			if (rawArgs.length >= 1) concepts.add('epistemic-4vl');
			return mk(
				'Test collection (`has`)',
				humanArgs
					? `Checks whether at least one item matches ${humanArgs}.`
					: 'Checks whether the collection has truthy items (`has`).',
				argsCode
					? `checks whether any item matches ${argsCode}`
					: 'checks item presence (`has`)',
			);
		case 'map':
			return mk(
				'Project values (`map`)',
				humanArgs ? `Evaluates ${humanArgs} for each item.` : 'Maps each item (`map`).',
				argsCode ? `evaluates ${argsCode} for each item` : 'maps items (`map`)',
			);
		case 'flatten':
			return mk(
				'Flatten nested arrays (`flatten`)',
				argsCode
					? `Unwraps nested arrays (${argsCode} level(s)).`
					: 'Unwraps nested arrays by `1` level.',
				argsCode
					? `flattens nested arrays (${argsCode} level(s))`
					: 'flattens nested arrays by 1 level (`flatten`)',
			);
		case 'unique':
			return mk(
				'Deduplicate items (`unique`)',
				humanArgs
					? `Removes duplicate items by ${humanArgs}.`
					: 'Removes duplicate items (`unique`).',
				argsCode ? `deduplicates items by ${argsCode}` : 'deduplicates items (`unique`)',
			);
		case 'sum':
			return mk(
				'Sum values (`sum`)',
				humanArgs
					? `Sums ${humanArgs} across items (skipping missing or unusable values).`
					: 'Sums numeric or duration values across items.',
				argsCode ? `sums ${argsCode} values` : 'sums values (`sum`)',
			);
		case 'avg':
			return mk(
				'Average values (`avg`)',
				humanArgs
					? `Averages ${humanArgs} across items (skipping missing or unusable values).`
					: 'Computes the average across items (`avg`).',
				argsCode ? `averages ${argsCode} values` : 'averages values (`avg`)',
			);
		case 'min':
			return mk(
				'Find minimum (`min`)',
				humanArgs
					? `Finds the minimum ${humanArgs} value across items.`
					: 'Finds the minimum value (`min`).',
				argsCode ? `finds minimum ${argsCode} value` : 'finds minimum (`min`)',
			);
		case 'max':
			return mk(
				'Find maximum (`max`)',
				humanArgs
					? `Finds the maximum ${humanArgs} value across items.`
					: 'Finds the maximum value (`max`).',
				argsCode ? `finds maximum ${argsCode} value` : 'finds maximum (`max`)',
			);
		case 'cumulative':
			return mk(
				'Attach running totals (`cumulative`)',
				argsCode
					? `Enriches each item with running step metrics (${argsCode}).`
					: 'Attaches running step metrics (`cumulative`).',
				argsCode
					? `attaches running step metrics (${argsCode})`
					: 'attaches running step metrics (`cumulative`)',
			);
		case 'window':
			return mk(
				'Pin sequence neighbors (`window`)',
				'Pins `@prev` and `@next` neighbor references on each item without changing the array.',
				'pins `@prev` and `@next` sequence neighbors (`window`)',
			);
		case 'table':
			return mk(
				'Format Markdown table (`table`)',
				argsCode
					? `Emits a Markdown table (${argsCode}).`
					: 'Emits a Markdown table from the input rows.',
				argsCode
					? `renders a Markdown table (${argsCode})`
					: 'renders a Markdown table (`table`)',
			);
		case 'list':
			return mk(
				'Format Markdown list (`list`)',
				argsCode
					? `Emits a Markdown list (${argsCode}), preserving native \`- [ ]\` checkboxes on task items.`
					: 'Emits a Markdown list (preserving native `- [ ]` checkboxes on task items).',
				argsCode
					? `renders a Markdown list (${argsCode})`
					: 'renders a Markdown list (`list`)',
			);
		case 'heading':
			concepts.add('relative-headings');
			return mk(
				'Format relative heading (`heading`)',
				argsCode
					? `Renders Markdown heading(s) (${argsCode}) relative to the active heading depth.`
					: 'Renders Markdown heading(s) at the active heading depth.',
				argsCode
					? `renders relative Markdown heading(s) (${argsCode})`
					: 'renders relative Markdown heading(s) (`heading`)',
			);
		case 'targets':
		case 'lookup':
		case 'tree':
			concepts.add('template-graph-joins');
			return describeGraphJoinFilter(name, argsCode);
		case 'date':
		case 'duration':
			concepts.add('temporal-intervals');
			return name === 'date'
				? mk(
						'Format date/time (`date`)',
						argsCode
							? `Formats temporal value (${argsCode}) in \`@tz\`.`
							: 'Formats temporal value in `@tz`.',
						argsCode ? `formats date/time (${argsCode})` : 'formats date/time (`date`)',
					)
				: mk(
						'Format duration (`duration`)',
						argsCode
							? `Formats duration span (${argsCode}) using \`@language\` units.`
							: 'Formats duration span using `@language` units.',
						argsCode
							? `formats duration span (${argsCode})`
							: 'formats duration span (`duration`)',
					);
		case 'content':
			return mk(
				'Read note content (`content`)',
				`Reads Markdown note content without YAML frontmatter${argsCode ? ` (${argsCode})` : ''}, inlining \`.md\` transclusions up to depth \`5\`, evaluating embedded \`◊ ...\` inline spans against each source note, handling nested \`rhizome\` fences safely, and collapsing 3+ blank lines.`,
				argsCode
					? `extracts or enriches Markdown note content (${argsCode})`
					: 'extracts Markdown note content (`content`)',
			);
		default:
			return describeSecondaryFilterStage(name, argsCode);
	}
}

function describeGraphJoinFilter(
	name: 'targets' | 'lookup' | 'tree',
	argsCode: string,
): FilterStageDescriptor {
	if (name === 'targets') {
		return mk(
			'Extract link targets (`targets`)',
			argsCode
				? `Extracts deduplicated resolved link paths (${argsCode}).`
				: 'Extracts deduplicated resolved link paths.',
			argsCode ? `extracts link paths (${argsCode})` : 'extracts link paths (`targets`)',
		);
	}
	if (name === 'lookup') {
		return mk(
			'Join linked notes (`lookup`)',
			argsCode
				? `Joins keys against note collection (${argsCode}) while preserving input order.`
				: 'Joins keys against a note collection (`lookup`).',
			argsCode ? `joins keys against collection (${argsCode})` : 'joins notes (`lookup`)',
		);
	}
	return mk(
		'Build hierarchy (`tree`)',
		argsCode
			? `Assembles a cycle-safe parent/child hierarchy tree (${argsCode}).`
			: 'Assembles a cycle-safe parent/child hierarchy tree.',
		argsCode ? `builds hierarchy tree (${argsCode})` : 'builds hierarchy tree (`tree`)',
	);
}

function describeSecondaryFilterStage(name: string, argsCode: string): FilterStageDescriptor {
	const simpleMap: Readonly<Record<string, readonly [string, string, string]>> = {
		number: [
			'Format number (`number`)',
			argsCode
				? `Formats number using \`@language\` locale rules (${argsCode}).`
				: 'Formats number using `@language` locale rules.',
			argsCode
				? `formats localized number (${argsCode})`
				: 'formats localized number (`number`)',
		],
		embed: [
			'Build Obsidian embed (`embed`)',
			argsCode
				? `Constructs Obsidian \`![[...]]\` transclusion (${argsCode}).`
				: 'Constructs Obsidian `![[...]]` transclusion.',
			argsCode
				? `constructs Obsidian embed (${argsCode})`
				: 'constructs Obsidian embed (`embed`)',
		],
		wikilink: [
			'Build Obsidian wikilink (`wikilink`)',
			argsCode
				? `Constructs Obsidian \`[[...]]\` wikilink (${argsCode}).`
				: 'Constructs Obsidian `[[...]]` wikilink.',
			argsCode
				? `constructs Obsidian wikilink (${argsCode})`
				: 'constructs Obsidian wikilink (`wikilink`)',
		],
		icon: [
			'Render Lucide icon (`icon`)',
			argsCode
				? `Renders a theme-aware Lucide icon (${argsCode}).`
				: 'Renders a theme-aware Lucide icon.',
			argsCode
				? `renders theme-aware Lucide icon (${argsCode})`
				: 'renders theme-aware Lucide icon (`icon`)',
		],
		size: ['Count length (`size`)', 'Counts items or characters.', 'counts length (`size`)'],
		first: [
			'Take first item (`first`)',
			'Selects the first item.',
			'takes first element (`first`)',
		],
		last: ['Take last item (`last`)', 'Selects the last item.', 'takes last element (`last`)'],
		slice: [
			'Slice range (`slice`)',
			argsCode ? `Keeps items in slice (${argsCode}).` : 'Slices a sub-range.',
			argsCode ? `slices range (${argsCode})` : 'slices value (`slice`)',
		],
		default: [
			'Fallback value (`default`)',
			argsCode ? `Falls back to ${argsCode} when null or empty.` : 'Applies fallback value.',
			argsCode ? `falls back to ${argsCode} when empty/null` : 'applies fallback (`default`)',
		],
		paragraphs: [
			'Split paragraphs (`paragraphs`)',
			'Splits text into paragraph blocks.',
			'splits text into paragraphs (`paragraphs`)',
		],
		sentences: [
			'Segment sentences (`sentences`)',
			'Segments text into `@language`-aware sentences.',
			'segments text into `@language`-aware sentences (`sentences`)',
		],
		words: [
			'Segment words (`words`)',
			'Segments text into `@language`-aware words.',
			'segments text into `@language`-aware word tokens (`words`)',
		],
		inside: [
			'Filter spatial containment (`inside`)',
			argsCode
				? `Keeps or binds items spatially inside ${argsCode}.`
				: 'Filters items by spatial containment.',
			argsCode
				? `filters items spatially inside ${argsCode}`
				: 'filters by containment (`inside`)',
		],
		encloses: [
			'Filter enclosing containers (`encloses`)',
			argsCode
				? `Keeps or attaches items enclosed by container (${argsCode}).`
				: 'Filters enclosing containers.',
			argsCode
				? `filters containers enclosing (${argsCode})`
				: 'filters containers (`encloses`)',
		],
		json: [
			'Serialize JSON (`json`)',
			'Serializes standard fields to JSON.',
			'serializes to JSON (`json`)',
		],
	};
	const hit = simpleMap[name];
	if (hit) return mk(hit[0], hit[1], hit[2]);
	return mk(
		`Apply \`${name}\``,
		argsCode ? `Applies \`${name}\` (${argsCode}).` : `Applies \`${name}\`.`,
		argsCode ? `applies filter \`${name}\` (${argsCode})` : `applies filter \`${name}\``,
	);
}
