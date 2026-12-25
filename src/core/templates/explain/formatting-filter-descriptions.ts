import type { ExplainConceptKey } from '@core/search';

export interface FormattingStageSummary {
	readonly summary: string;
}

export function describeFormattingOrTypographyFilterStage(
	name: string,
	argsCode: string,
	concepts: Set<ExplainConceptKey>,
): FormattingStageSummary | null {
	switch (name) {
		case 'highlight':
			concepts.add('manuscript-typography');
			return {
				summary: argsCode
					? `wraps non-empty text in native \`==...==\` highlight marks (${argsCode})`
					: 'wraps non-empty text in native `==...==` highlight marks',
			};
		case 'emphasis':
		case 'italic':
			return {
				summary: 'wraps non-empty text in `*...*` italic delimiters (`""` when empty)',
			};
		case 'strong':
		case 'bold':
			return {
				summary: 'wraps non-empty text in `**...**` bold delimiters (`""` when empty)',
			};
		case 'strike':
			return {
				summary:
					'wraps non-empty text in `~~...~~` strikethrough delimiters (`""` when empty)',
			};
		case 'smallcaps':
			concepts.add('manuscript-typography');
			return {
				summary:
					'renders `120%` `all-small-caps` `.rhizome-smallcaps` spans in live views (or canonical `` `◊ "..." | smallcaps` `` code spans in one-time output)',
			};
		case 'nowrap':
			concepts.add('manuscript-typography');
			return {
				summary:
					'replaces spaces outside HTML tags with non-breaking spaces (`\\u00A0`) so phrases stay on one line',
			};
		case 'banner':
			concepts.add('manuscript-typography');
			return {
				summary:
					'joins non-empty lines with `<br>` inside a centered `.rhizome-banner` / `<center>` header block',
			};
		case 'typography':
			concepts.add('manuscript-typography');
			return {
				summary: argsCode
					? `polishes prose with scanner-masked CMoS typography (${argsCode}, overriding \`rhizome.typography.*\`)`
					: 'polishes prose with scanner-masked CMoS typography (`rhizome.typography.*` house style + CMoS defaults: smart quotes, `′`/`″` primes, `. . .` ellipses, `—`/`–` dashes, `* * *` scene breaks, and `\\u00A0` glue)',
			};
		default:
			return null;
	}
}

export const MANUSCRIPT_TYPOGRAPHY_CONCEPT_CARD = Object.freeze({
	title: 'CMoS Typography & Formatting (`| typography`, `| highlight`, `| smallcaps`, `| banner`)',
	bodyLines: Object.freeze([
		'',
		'- **Null-safe inline marks**: `| highlight` (`color: "red"`..`"purple"` using native `==🔴...==`..`==🟣...==` circles with zero HTML), `| emphasis` / `| italic`, `| strong` / `| bold`, `| strike`, and `| nowrap` return `""` silently on missing or blank values so projected columns never leave stray `****` or `====` delimiters.',
		'- **Mode-aware small caps & centered banners**: `| smallcaps` renders `120%` `all-small-caps` `.rhizome-smallcaps` spans in live views and clean `` `◊ "<text>" | smallcaps` `` code spans on disk (`{{ "BCE" | lower | smallcaps }}`), preserving exact `| words` and `prose.words` counts. `| banner` centers multi-line titles while skipping `null`/blank array lines.',
		'- **Scanner-masked manuscript polish (`| typography`)**: Applies CMoS smart quotes, `6′2″` primes, worldbuilding `’Alia` apostrophes, `.\\u00A0.\\u00A0.` ellipses, `—`/`⸺`/`⸻`/`–` dashes, WYSIWYG `nbsp` glue (`[true, "Ser ", " II", " of "]`), and `* * *` scene breaks strictly outside code, math, HTML attributes, URLs, and `[[Target|` paths—inheriting vault-wide defaults from `{% export ... as rhizome.typography.<key> %}`.',
	]),
});
