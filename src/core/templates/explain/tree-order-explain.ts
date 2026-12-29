import { formatInlineCode, type ExplainConceptKey } from '@core/search';
import type { RenderTelemetryCollector } from '../render-limits';
import { formatSafeExplainAliasedLink } from './coercion-diagnostics';
import { escapeExplainProse, type ExplainListItem } from './list-formatter';

export const TREE_ORDER_INACTIVE_HEADER_WARNING = 'custom note order inactive';

export const TREE_ORDER_INACTIVE_CHECK_ITEM: ExplainListItem = Object.freeze({
	lead: '**Custom Note Order Inactive (`file.nnOrder`)**: The Notebook Navigator plugin is not enabled, so `file.nnOrder` evaluates to `null` on every note.',
	blocks: Object.freeze([
		Object.freeze({
			kind: 'paragraph' as const,
			text: '**Fix**: Enable **Notebook Navigator** in **Settings → Community plugins** so `file.nnOrder` numbers notes (`1` to `N`) in your custom folder and note order.',
		}),
	]),
});

export const TREE_ORDER_CONCEPT_CARD = Object.freeze({
	title: 'Custom Note Order (`file.nnOrder`)',
	bodyLines: Object.freeze([
		'',
		'`file.nnOrder` numbers searchable Markdown notes from `1` to `N` in Notebook Navigator tree order across your vault:',
		'',
		"- **Folder & note order**: Walks folders top-to-bottom in custom child-folder order, hoisting each folder's Folder Note to `#1` when enabled and sorting notes inside each folder using its active Notebook Navigator sort setting (`sort_index`, title, filename, date, or custom property).",
		'- **Manuscript assembly & neighbors**: Pipe `{{ query.scenes | sort: file.nnOrder | content }}` to compile scenes in outline order, or filter neighbors with `file.nnOrder < this.file.nnOrder`.',
		'- **When `file.nnOrder` is `null`**: Evaluates to `null` when **Notebook Navigator** is disabled, on notes inside excluded or template folders, and on unsaved new-note previews before disk creation.',
	]),
});

export function appendInactiveTreeOrderNotice(
	usesTreeOrder: boolean,
	isTreeOrderActive: boolean | undefined,
	warningTitlePhrases: string[],
	checkItems: ExplainListItem[],
): void {
	if (!usesTreeOrder || isTreeOrderActive !== false) return;
	warningTitlePhrases.push(TREE_ORDER_INACTIVE_HEADER_WARNING);
	checkItems.push(TREE_ORDER_INACTIVE_CHECK_ITEM);
}

export function appendColdStartAndCutoffChecks(
	telemetry: RenderTelemetryCollector | undefined,
	cutoffExceededNames: readonly string[],
	warningTitlePhrases: string[],
	checkItems: ExplainListItem[],
	concepts: Set<ExplainConceptKey>,
): void {
	if (telemetry && telemetry.estimateColdStarts.length > 0) {
		const cs = telemetry.estimateColdStarts[0]!;
		warningTitlePhrases.push('estimate cold start (< 3 items)');
		checkItems.push({
			lead: `**Cold-Start Estimate (${formatInlineCode(cs.label)})**: Found only \`${String(cs.count)}\` usable historical ${cs.count === 1 ? 'value' : 'values'} (\`n < 3\`), so \`| estimate\` returned \`null\`.`,
			blocks: [
				{
					kind: 'paragraph',
					text: '**Tip**: Chain `| default: ~low, likely, high~` right after `| estimate` so an explicit range fills in automatically until at least `3` historical items exist.',
				},
			],
		});
		concepts.add('uncertain-estimate');
	}
	if (telemetry && telemetry.splitClustersByKey.size > 0) {
		const splits = [...telemetry.splitClustersByKey.values()];
		warningTitlePhrases.push(
			`${String(splits.length)} split-${splits.length === 1 ? 'cluster outcome' : 'cluster outcomes'}`,
		);
		for (const sp of splits) {
			const k = sp.clusters.length;
			const parts = sp.clusters.map(
				(c) => `**\`${escapeExplainProse(c.centerLabel)}\`** (\`${String(c.sharePct)}%\`)`,
			);
			const joined =
				parts.length === 2
					? `${parts[0]!} and ${parts[1]!}`
					: `${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]!}`;
			const safeSubject = formatSafeExplainAliasedLink(sp.docPath, sp.subjectName);
			checkItems.push({
				lead: `**Split into ${String(k)} clusters (${safeSubject})**: Cases group near ${joined}, with almost nothing near the \`50/50\` mark (\`${escapeExplainProse(sp.middleLabel)}\`).`,
				blocks: [
					{
						kind: 'paragraph',
						text: `**Tip**: Pipe ${formatInlineCode(`${sp.subjectName} | drivers`)} to see which yes/no factor causes the split, or check a target directly such as ${formatInlineCode(`${sp.subjectName} >= ...`)}.`,
					},
				],
			});
		}
		concepts.add('uncertain-ranges');
		concepts.add('uncertain-drivers');
	}
	if (telemetry && telemetry.drawClampNotices.length > 0) {
		const dc = telemetry.drawClampNotices[0]!;
		warningTitlePhrases.push('draw count exceeded available items');
		checkItems.push({
			lead: `**Draw Count Clamped (\`| draw: ${String(dc.requested)}, replace: false\`)**: Requested \`${String(dc.requested)}\` unique picks, which exceeded the \`${String(dc.available)}\` available ${dc.available === 1 ? 'item' : 'items'}; \`| draw\` returned all \`${String(dc.available)}\` items in random order.`,
			blocks: [
				{
					kind: 'paragraph',
					text: '**Tip**: Lower the count or omit `replace: false` when repeated picks are acceptable.',
				},
			],
		});
	}
	if (telemetry && telemetry.targetPathSkipNotices.length > 0) {
		const ts = telemetry.targetPathSkipNotices[0]!;
		warningTitlePhrases.push('skipped dynamic target path write');
		checkItems.push({
			lead: `**Dynamic Target Path Skipped (\`as ${ts.path}\`)**: ${ts.reason}`,
			blocks: [{ kind: 'paragraph', text: `**Tip**: ${ts.hint}` }],
		});
	}
	if (cutoffExceededNames.length > 0) {
		warningTitlePhrases.push(
			`${cutoffExceededNames.length} ${cutoffExceededNames.length === 1 ? 'query exceeds' : 'queries exceed'} production cutoff`,
		);
		const qNames = cutoffExceededNames.map((n) => formatInlineCode(n)).join(', ');
		checkItems.push({
			lead: `**Production Cutoff**: ${cutoffExceededNames.length === 1 ? 'Query' : 'Queries'} ${qNames} matched more notes than the active \`cutoff:\` limit; full renders (\`rhizome\`, \`newNote\`, \`atCursor\`) truncate results at that limit.`,
			blocks: [
				{
					kind: 'paragraph',
					text: '**Fix**: Narrow the query or raise `cutoff: <N>` on the `{% query %}` tag if full renders need more notes.',
				},
			],
		});
	}
}
