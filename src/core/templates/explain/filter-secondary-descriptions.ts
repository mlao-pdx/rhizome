import type { FilterStageDescriptor } from './filter-descriptions';

function mk(title: string, detail: string, inlineSummary: string): FilterStageDescriptor {
	return { title, detail, inlineSummary };
}

export function describeSecondaryFilterStage(
	name: string,
	argsCode: string,
): FilterStageDescriptor {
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
	return mk(
		`Apply \`${name}\``,
		argsCode ? `Applies \`${name}\` (${argsCode}).` : `Applies \`${name}\`.`,
		argsCode ? `applies filter \`${name}\` (${argsCode})` : `applies filter \`${name}\``,
	);
}
