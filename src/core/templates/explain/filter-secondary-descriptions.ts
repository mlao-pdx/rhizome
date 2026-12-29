import type { ExplainConceptKey } from '@core/search';
import type { FilterStageDescriptor } from './filter-descriptions';
import { describeFormattingOrTypographyFilterStage } from './formatting-filter-descriptions';

function mk(title: string, detail: string, inlineSummary: string): FilterStageDescriptor {
	return { title, detail, inlineSummary };
}

export function describeSecondaryFilterStage(
	name: string,
	argsCode: string,
	concepts?: Set<ExplainConceptKey>,
): FilterStageDescriptor {
	if (name === 'plot') {
		concepts?.add('uncertain-ranges');
		return mk(
			'Render forecast chart (`plot`)',
			argsCode
				? `Renders an interactive 90% range and odds chart (${argsCode}).`
				: 'Renders an interactive 90% range and odds chart.',
			argsCode ? `renders forecast chart (${argsCode})` : 'renders forecast chart (`plot`)',
		);
	}
	if (name === 'drivers') {
		concepts?.add('uncertain-ranges');
		concepts?.add('uncertain-drivers');
		const unquotedArgs = argsCode.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""');
		const hasVersus = /(?:^|,)\s*`*\s*versus\s*:/.test(unquotedArgs);
		return mk(
			'Analyze uncertainty drivers (`drivers`)',
			argsCode
				? hasVersus
					? `Ranks which uncertain inputs are worth nailing down first and how far each swings the outcome (${argsCode}).`
					: `Ranks which uncertain inputs sway the outcome most around its 50/50 mark (${argsCode}).`
				: 'Ranks which uncertain inputs sway the outcome most around its 50/50 mark.',
			argsCode
				? `ranks top uncertainty factors (${argsCode})`
				: 'ranks top uncertainty factors (`drivers`)',
		);
	}
	if (name === 'dist') {
		concepts?.add('uncertain-ranges');
		return mk(
			'Hydrate distribution sketch (`dist`)',
			argsCode
				? `Reconstructs an uncertain distribution from a 32-byte Base64 quantile sketch (${argsCode}).`
				: 'Reconstructs an uncertain distribution from a 32-byte Base64 quantile sketch.',
			argsCode
				? `hydrates Base64 distribution sketch (${argsCode})`
				: 'hydrates Base64 distribution sketch (`dist`)',
		);
	}
	if (name === 'fan') {
		concepts?.add('uncertain-ranges');
		return mk(
			'Hydrate trajectory funnel sketch (`fan`)',
			argsCode
				? `Reconstructs a step-by-step 90%/50% trajectory funnel from a Base64 sketch (${argsCode}).`
				: 'Reconstructs a step-by-step 90%/50% trajectory funnel from a Base64 sketch.',
			argsCode
				? `hydrates Base64 funnel sketch (${argsCode})`
				: 'hydrates Base64 funnel sketch (`fan`)',
		);
	}
	if (name === 'spawn') {
		concepts?.add('uncertain-ranges');
		return mk(
			'Clone independent uncertain draws (`spawn`)',
			argsCode
				? `Creates independent uncertain draws (or a flat integer range distribution) across ${argsCode} items.`
				: 'Creates an independent uncertain draw (or a flat integer range distribution).',
			argsCode
				? `spawns independent uncertain draws (${argsCode})`
				: 'spawns independent uncertain draw (`spawn`)',
		);
	}
	if (name === 'draw') {
		return mk(
			'Pick random concrete value (`draw`)',
			argsCode
				? `Picks random concrete value(s) (${argsCode}).`
				: 'Picks a single random concrete value.',
			argsCode ? `draws random value(s) (${argsCode})` : 'draws random value (`draw`)',
		);
	}
	if (name === 'cmp') {
		concepts?.add('uncertain-thresholds');
		return mk(
			'Hydrate uncertain comparison (`cmp`)',
			argsCode
				? `Reconstructs a 4-bucket uncertain comparison result (${argsCode}).`
				: 'Reconstructs a 4-bucket uncertain comparison result.',
			argsCode
				? `hydrates uncertain comparison (${argsCode})`
				: 'hydrates uncertain comparison (`cmp`)',
		);
	}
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
			'segments text into `@language`-aware words (`words`)',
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
	if (name === 'targets' || name === 'lookup' || name === 'tree') {
		concepts?.add('template-graph-joins');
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
	if (concepts) {
		const fmt = describeFormattingOrTypographyFilterStage(name, argsCode, concepts);
		if (fmt) return mk(`Format \`${name}\``, `${fmt.summary}.`, fmt.summary);
	} else {
		const dummy = new Set<ExplainConceptKey>();
		const fmt = describeFormattingOrTypographyFilterStage(name, argsCode, dummy);
		if (fmt) return mk(`Format \`${name}\``, `${fmt.summary}.`, fmt.summary);
	}
	return mk(
		`Apply \`${name}\``,
		argsCode ? `Applies \`${name}\` (${argsCode}).` : `Applies \`${name}\`.`,
		argsCode ? `applies filter \`${name}\` (${argsCode})` : `applies filter \`${name}\``,
	);
}
