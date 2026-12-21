import { formatInlineCode } from '@core/search';
import { Tag, type Template } from 'liquidjs';
import type { QuerySampleMetrics } from '../query-sampler';
import {
	LONG_FORM_DESKTOP_RENDER_BUDGET,
	LONG_FORM_MOBILE_RENDER_BUDGET,
	MAX_TEMPLATE_OUTPUT_CHARS,
} from '../render-limits';
import { normalizeLookupCacheKey, type ParsedRhizomeTemplate } from '../template-engine';
import type { TemplateRenderResult } from '../types';
import { formatSafeExplainFileLink } from './coercion-diagnostics';
import { escapeExplainProse } from './list-formatter';
import { formatHumanCharSize, type FullScaleSizeEstimate } from './size-badge';

const SUMMARY_NUM_FMT = new Intl.NumberFormat('en-US');

interface DiscoveredTemplateShapes {
	readonly layoutFiles: readonly string[];
	readonly partialFiles: readonly string[];
	readonly shiftsHeadings: boolean;
	readonly emitsCallouts: boolean;
	readonly emitsTables: boolean;
	readonly emitsLists: boolean;
	readonly emitsEmbeds: boolean;
	readonly emitsIcons: boolean;
	readonly emitsContent: boolean;
	readonly emitsPlots: boolean;
	readonly emitsDrivers: boolean;
	readonly stagesMetadata: boolean;
	readonly placesCursor: boolean;
}

function scanTemplateShapes(parsed: ParsedRhizomeTemplate): DiscoveredTemplateShapes {
	const layoutSet = new Set<string>();
	const partialSet = new Set<string>();
	let shiftsHeadings = false;
	let emitsCallouts = false;
	let emitsTables = false;
	let emitsLists = false;
	let emitsEmbeds = false;
	let emitsIcons = false;
	let emitsContent = false;
	let emitsPlots = false;
	let emitsDrivers = false;
	let stagesMetadata = false;
	let placesCursor = false;
	const visitedAstFiles = new Set<string>();

	const inspectFilters = (valLike: unknown): void => {
		if (!valLike || typeof valLike !== 'object') return;
		const filters = (
			valLike as {
				readonly filters?: readonly {
					readonly name?: string;
					readonly token?: { readonly name?: string };
				}[];
			}
		).filters;
		if (!filters) return;
		for (const f of filters) {
			const n = f.name ?? f.token?.name ?? '';
			if (n === 'heading') shiftsHeadings = true;
			else if (n === 'table') emitsTables = true;
			else if (n === 'list') emitsLists = true;
			else if (n === 'embed') emitsEmbeds = true;
			else if (n === 'icon') emitsIcons = true;
			else if (n === 'content') emitsContent = true;
			else if (n === 'plot') emitsPlots = true;
			else if (n === 'drivers') emitsDrivers = true;
		}
	};

	const walk = (nodes: readonly Template[]): void => {
		for (const tpl of nodes) {
			if (!(tpl instanceof Tag)) {
				inspectFilters((tpl as unknown as { readonly value?: unknown }).value);
				continue;
			}
			const name = (tpl as { readonly name?: string }).name ?? '';
			if (name === 'heading') shiftsHeadings = true;
			else if (name === 'callout') emitsCallouts = true;
			else if (name === 'cursor') placesCursor = true;
			else if (name === 'target' || name === 'frontmatter') stagesMetadata = true;
			else if (name === 'layout' || name === 'render') {
				const rawFile = (tpl as unknown as { readonly file?: unknown }).file;
				if (typeof rawFile === 'string') {
					const hit = parsed.env.visitedFiles.get(normalizeLookupCacheKey(name, rawFile));
					if (hit) {
						if (name === 'layout') layoutSet.add(hit.resolvedFile);
						else partialSet.add(hit.resolvedFile);
						if (!visitedAstFiles.has(hit.resolvedFile)) {
							visitedAstFiles.add(hit.resolvedFile);
							walk(hit.templates);
						}
					}
				}
			}
			const anyTag = tpl as unknown as {
				readonly value?: unknown;
				readonly templates?: readonly Template[];
				readonly elseTemplates?: readonly Template[];
				readonly branches?: readonly { readonly templates?: readonly Template[] }[];
			};
			if (anyTag.value) inspectFilters(anyTag.value);
			if (anyTag.templates) walk(anyTag.templates);
			if (anyTag.elseTemplates) walk(anyTag.elseTemplates);
			if (anyTag.branches) {
				for (const b of anyTag.branches) {
					if (b.templates) walk(b.templates);
				}
			}
		}
	};

	if (parsed.templates) walk(parsed.templates);
	return {
		layoutFiles: [...layoutSet],
		partialFiles: [...partialSet],
		shiftsHeadings,
		emitsCallouts,
		emitsTables,
		emitsLists,
		emitsEmbeds,
		emitsIcons,
		emitsContent,
		emitsPlots,
		emitsDrivers,
		stagesMetadata,
		placesCursor,
	};
}

export function describeProductionRenderBudget(maxOutputChars: number): string {
	if (maxOutputChars === MAX_TEMPLATE_OUTPUT_CHARS) {
		return `interactive render budget (\`${formatHumanCharSize(maxOutputChars)}\` / \`3.25 MiB\`)`;
	}
	if (maxOutputChars === LONG_FORM_DESKTOP_RENDER_BUDGET.maxOutputChars) {
		return `desktop new-note render budget (\`${formatHumanCharSize(maxOutputChars)}\` / \`16.00 MiB\`)`;
	}
	if (maxOutputChars === LONG_FORM_MOBILE_RENDER_BUDGET.maxOutputChars) {
		return `mobile new-note render budget (\`${formatHumanCharSize(maxOutputChars)}\` / \`8.00 MiB\`)`;
	}
	return `active render budget (\`${formatHumanCharSize(maxOutputChars)}\`)`;
}

export interface BuildTemplateSummaryParams {
	readonly parsed: ParsedRhizomeTemplate;
	readonly renderResult: TemplateRenderResult;
	readonly isNewNoteMode: boolean;
	readonly initialHeadingLevel: number;
	readonly pinnedFromPath: string | null;
	readonly pinnedFromMissing: boolean;
	readonly metricsByName: ReadonlyMap<string, QuerySampleMetrics>;
	readonly lazyQueryNames: ReadonlySet<string>;
	readonly totalSampleChars: number;
	readonly sizeEstimate: FullScaleSizeEstimate;
	readonly productionMaxOutputChars: number;
	readonly totalWarningCount: number;
}

/**
 * Synthesizes the deterministic 3-sentence `**Summary**` paragraph for `Template Walkthrough`.
 */
export function buildTemplateSummaryParagraph(params: BuildTemplateSummaryParams): string {
	const {
		parsed,
		renderResult,
		isNewNoteMode,
		initialHeadingLevel,
		pinnedFromPath,
		pinnedFromMissing,
		metricsByName,
		lazyQueryNames,
		totalSampleChars,
		sizeEstimate,
		productionMaxOutputChars,
		totalWarningCount,
	} = params;

	const headingPhrase =
		initialHeadingLevel === 0
			? 'at the document root (`H0`)'
			: `starting under an \`H${initialHeadingLevel}\` heading`;

	let sentence1: string;
	if (isNewNoteMode) {
		if (renderResult.ok) {
			const tpDisplay = formatInlineCode(renderResult.targetPath ?? '');
			const tabMode = formatInlineCode(renderResult.tabMode ?? 'background');
			const fmKeys = renderResult.frontmatter ? Object.keys(renderResult.frontmatter) : [];
			const fmSummary =
				renderResult.hasFrontmatterMutations && fmKeys.length > 0
					? `staged YAML keys: ${fmKeys.map((k) => formatInlineCode(k)).join(', ')}`
					: 'no staged frontmatter keys';
			sentence1 = `Runs as a simulated new-note preview (\`@trigger == "newNote"\`, ${headingPhrase}), targeting ${tpDisplay} (\`tabMode\`: ${tabMode}; ${fmSummary}) with zero files written to disk during preview.`;
		} else {
			sentence1 = `Runs as a simulated new-note preview (\`@trigger == "newNote"\`, ${headingPhrase}) with zero files written to disk during preview.`;
		}
	} else {
		const pinnedClause =
			pinnedFromPath !== null && pinnedFromPath.length > 0
				? pinnedFromMissing
					? `, pinning \`this\` to missing note ${formatInlineCode(pinnedFromPath)} via \`from "${escapeExplainProse(pinnedFromPath)}"\` (\`this.file == null\`)`
					: `, pinning \`this\` to ${formatSafeExplainFileLink(pinnedFromPath)} via \`from "${escapeExplainProse(pinnedFromPath)}"\``
				: '';
		sentence1 = `Runs as a live codeblock inside the current note ${headingPhrase}${pinnedClause}.`;
	}

	const queries = parsed.env.queries;
	const actions: string[] = [];
	if (queries.length === 0) {
		actions.push('Runs `0` queries');
	} else if (queries.length === 1) {
		const q = queries[0]!;
		const m = metricsByName.get(q.name);
		const lazyNote = lazyQueryNames.has(q.name) ? 'inline `this` ' : '';
		if (m) {
			const mFmt = SUMMARY_NUM_FMT.format(m.matchedCount);
			const sFmt = SUMMARY_NUM_FMT.format(m.sampledCount);
			const detail = m.downsampled
				? `sampling \`${sFmt}\` of \`${mFmt}\` matching notes`
				: m.cutoffBound
					? `capped at \`${sFmt}\` of \`${mFmt}\` matching notes`
					: `matching \`${mFmt}\` ${m.matchedCount === 1 ? 'note' : 'notes'}`;
			actions.push(`Runs \`1\` ${lazyNote}query (${formatInlineCode(q.name)}, ${detail})`);
		} else {
			actions.push(`Declares \`1\` ${lazyNote}query (${formatInlineCode(q.name)})`);
		}
	} else {
		let totalMatched = 0;
		let totalSampled = 0;
		let anyDownsampled = false;
		let cutoffExceeded = 0;
		for (const m of metricsByName.values()) {
			totalMatched += m.matchedCount;
			totalSampled += m.sampledCount;
			if (m.downsampled || m.cutoffBound) anyDownsampled = true;
			if (m.exceedsProductionCutoff) cutoffExceeded++;
		}
		const notesPart = anyDownsampled
			? `sampling \`${SUMMARY_NUM_FMT.format(totalSampled)}\` of \`${SUMMARY_NUM_FMT.format(totalMatched)}\` total matching notes`
			: `matching \`${SUMMARY_NUM_FMT.format(totalMatched)}\` total notes`;
		const extras: string[] = [notesPart];
		if (lazyQueryNames.size > 0)
			extras.push(
				`\`${lazyQueryNames.size}\` inline \`this\` ${lazyQueryNames.size === 1 ? 'query' : 'queries'}`,
			);
		if (cutoffExceeded > 0)
			extras.push(`\`${cutoffExceeded}\` exceeding production \`cutoff\``);
		actions.push(`Runs \`${queries.length}\` queries (${extras.join('; ')})`);
	}

	const shapes = scanTemplateShapes(parsed);
	if (shapes.layoutFiles.length > 0) {
		actions.push(
			`wraps output in layout ${shapes.layoutFiles.map(formatSafeExplainFileLink).join(', ')}`,
		);
	}
	if (shapes.shiftsHeadings) actions.push('shifts relative headings');
	if (shapes.emitsTables) actions.push('renders a Markdown table');
	if (shapes.emitsLists) actions.push('renders Markdown lists');
	if (shapes.emitsCallouts) actions.push('emits Obsidian callout blocks');
	if (shapes.emitsEmbeds) actions.push('embeds linked vault items');
	if (shapes.emitsIcons) actions.push('renders theme-aware icons via `| icon`');
	if (shapes.emitsContent) actions.push('extracts note content via `| content`');
	if (shapes.emitsPlots) actions.push('renders probability charts via `| plot`');
	if (shapes.emitsDrivers) actions.push('analyzes sensitivity drivers via `| drivers`');
	if (shapes.placesCursor) actions.push('marks editor cursor/selection via `{% cursor %}`');
	if (shapes.partialFiles.length > 0) {
		actions.push(
			shapes.partialFiles.length === 1
				? `calls isolated partial ${formatSafeExplainFileLink(shapes.partialFiles[0]!)}`
				: `calls \`${shapes.partialFiles.length}\` isolated partials`,
		);
	}
	if (actions.length === 1) {
		actions.push(
			shapes.stagesMetadata
				? 'stages target/frontmatter metadata'
				: 'emits rendered Markdown',
		);
	}
	const sentence2 = `${actions.join(', ')}.`;

	const budgetDesc = describeProductionRenderBudget(productionMaxOutputChars);
	let sentence3: string;
	if (!renderResult.ok) {
		sentence3 = `Rendering halted before completion (active limit: ${budgetDesc}); see **Things to Check** above for the exact error and fix.`;
	} else if (sizeEstimate.hasDownsampledQueries || sizeEstimate.estimatedUncappedChars !== null) {
		const estLabel = formatHumanCharSize(sizeEstimate.estimatedFullChars);
		const uncappedPart =
			sizeEstimate.estimatedUncappedChars !== null &&
			sizeEstimate.estimatedUncappedChars !== sizeEstimate.estimatedFullChars
				? `, \`~${formatHumanCharSize(sizeEstimate.estimatedUncappedChars)}\` uncapped`
				: '';
		const status = sizeEstimate.exceedsHardCap
			? `likely exceeding the ${budgetDesc}`
			: sizeEstimate.exceedsWarningThreshold
				? `approaching the ${budgetDesc}`
				: `well within the ${budgetDesc}`;
		sentence3 = `Emitted \`${formatHumanCharSize(totalSampleChars)}\` in this sample (\`~${estLabel}\` estimated at full scale${uncappedPart}, ${status}) with \`${totalWarningCount}\` ${totalWarningCount === 1 ? 'warning' : 'warnings'}.`;
	} else {
		sentence3 = `Emitted \`${formatHumanCharSize(totalSampleChars)}\` (within the ${budgetDesc}) with \`${totalWarningCount}\` ${totalWarningCount === 1 ? 'warning' : 'warnings'}.`;
	}

	return `${sentence1} ${sentence2} ${sentence3}`;
}
