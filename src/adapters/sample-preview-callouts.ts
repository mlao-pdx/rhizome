import {
	checkFilterOutputSize,
	escapeExplainProse,
	formatSafeExplainFileLink,
	formatTemplateDiagnosticsMarkdown,
	isQueryDiagnosticCode,
	type ParsedRhizomeTemplate,
	prefixCalloutBodyLines,
	type QuerySampleMetrics,
	resolveFileLineOffset,
	type TemplateDiagnostic,
	type TemplateRenderResult,
	wrapCodeFenceLines,
} from '@core/templates';
import { stringifyYaml } from 'obsidian';

const SAMPLE_NUM_FMT = new Intl.NumberFormat('en-US');

/**
 * Synthesizes the simulated YAML frontmatter callout for `newNote` workbench previews while
 * enforcing the `3.25 MiB` DOM output ceiling across staged YAML + body.
 */
export function synthesizeSimulatedFrontmatterMarkdown(
	source: string,
	parsed: ParsedRhizomeTemplate,
	renderResult: TemplateRenderResult,
	isTemplatePreview: boolean,
): {
	readonly effectiveResult: TemplateRenderResult;
	readonly frontmatterCalloutMarkdown: string;
	readonly stagedYamlChars: number;
} {
	if (
		!isTemplatePreview ||
		!renderResult.ok ||
		!renderResult.hasFrontmatterMutations ||
		!renderResult.frontmatter
	) {
		return {
			effectiveResult: renderResult,
			frontmatterCalloutMarkdown: '',
			stagedYamlChars: 0,
		};
	}

	let yamlRaw = '';
	let rawYamlBlock = '';
	try {
		yamlRaw = stringifyYaml(renderResult.frontmatter).trimEnd();
		rawYamlBlock = `---\n${yamlRaw}\n---\n`;
		checkFilterOutputSize(rawYamlBlock.length + renderResult.markdown.length);
	} catch (err: unknown) {
		const msg = err instanceof Error ? err.message : String(err);
		const hint =
			typeof (err as { hint?: unknown }).hint === 'string'
				? String((err as { hint: string }).hint)
				: null;
		const diag: TemplateDiagnostic = Object.freeze({
			code: 'TEMPLATE_RENDER_ERROR',
			severity: 'error',
			issue: msg,
			hint,
			span: null,
			file: null,
		});
		const failedDiags = Object.freeze([diag]);
		return {
			effectiveResult: Object.freeze({
				ok: false,
				markdown: formatTemplateDiagnosticsMarkdown(
					source,
					failedDiags,
					parsed.env.fileSources,
					parsed.env.fileLineOffsets,
				),
				queries: renderResult.queries,
				diagnostics: failedDiags,
			}),
			frontmatterCalloutMarkdown: '',
			stagedYamlChars: rawYamlBlock.length,
		};
	}

	const calloutLines = [
		'> [!info]- Simulated Frontmatter (YAML)',
		...prefixCalloutBodyLines(wrapCodeFenceLines(yamlRaw, 'yaml', '')),
	];
	return {
		effectiveResult: renderResult,
		frontmatterCalloutMarkdown: calloutLines.join('\n'),
		stagedYamlChars: rawYamlBlock.length,
	};
}

/**
 * Builds the expanded `[!danger]+ Sample preview unavailable` callout rendered inside
 * `.rhizome-sample-preview-body` whenever Pass 1 or Pass 2 fails in `rhizome-sample`.
 */
export function buildSamplePreviewFailureCallout(
	diagnostics: readonly TemplateDiagnostic[],
	fileLineOffsets?: ReadonlyMap<string, number>,
): string {
	const firstDiag =
		diagnostics.find((d) => !isQueryDiagnosticCode(d.code) && d.severity === 'error') ??
		diagnostics[0];

	const bodyLines: string[] = [''];
	if (firstDiag) {
		const lineOffset = resolveFileLineOffset(firstDiag.file, fileLineOffsets);
		const fileLoc = firstDiag.file ? ` in ${formatSafeExplainFileLink(firstDiag.file)}` : '';
		const spanLoc = firstDiag.span
			? ` (line ${firstDiag.span.startLine + lineOffset}, column ${firstDiag.span.startColumn})`
			: '';
		bodyLines.push(
			`- **Error (\`${firstDiag.code}\`)**${fileLoc}${spanLoc}: ${escapeExplainProse(firstDiag.issue)}`,
		);
		if (firstDiag.hint !== null) {
			bodyLines.push(`- **Fix**: ${escapeExplainProse(firstDiag.hint)}`);
		}
	} else {
		bodyLines.push('- A template error prevented the sample preview from rendering.');
	}
	bodyLines.push(
		'',
		'See **Template Walkthrough** below for the full step-by-step error context.',
	);

	return ['> [!danger]+ Sample preview unavailable', ...prefixCalloutBodyLines(bodyLines)].join(
		'\n',
	);
}

/**
 * Builds the `Sample preview` body Markdown per `Extended Explain Plan.md` §5, checking
 * `effectiveResult.markdown` independently of `frontmatterCalloutMarkdown` so `0`-character
 * (`Empty sample output`) and whitespace-only (`Blank sample output (whitespace only)`) bodies
 * always surface an expanded `[!danger]+` callout.
 */
export function composeSamplePreviewMarkdown(
	effectiveResult: TemplateRenderResult,
	frontmatterCalloutMarkdown: string,
	fileLineOffsets?: ReadonlyMap<string, number>,
	uncertainSkewBannerMarkdown = '',
): string {
	if (!effectiveResult.ok) {
		return buildSamplePreviewFailureCallout(effectiveResult.diagnostics, fileLineOffsets);
	}

	let bodyPart: string;
	if (effectiveResult.markdown.length === 0) {
		bodyPart = [
			'> [!danger]+ Empty sample output',
			...prefixCalloutBodyLines([
				'',
				'This template emitted `0` characters for the sampled notes. Open **Template Walkthrough** and any **Query** callouts below to check whether `0` notes matched, a filter removed every item, or a conditional branch was skipped.',
			]),
		].join('\n');
	} else if (effectiveResult.markdown.trim().length === 0) {
		const charCount = SAMPLE_NUM_FMT.format(effectiveResult.markdown.length);
		const lineCount = SAMPLE_NUM_FMT.format(
			effectiveResult.markdown.split(/\r\n|\r|\n/).length,
		);
		bodyPart = [
			'> [!danger]+ Blank sample output (whitespace only)',
			...prefixCalloutBodyLines([
				'',
				`This template emitted \`${charCount}\` ${effectiveResult.markdown.length === 1 ? 'character' : 'characters'} across \`${lineCount}\` ${effectiveResult.markdown.split(/\r\n|\r|\n/).length === 1 ? 'line' : 'lines'} containing only spaces, tabs, or line breaks. Blank output usually comes from unstripped newlines around \`{% assign %}\`, \`{% if %}\`, or \`{% for %}\` tags without \`{%- ... -%}\` whitespace trim markers.`,
			]),
		].join('\n');
	} else {
		bodyPart = effectiveResult.markdown;
	}

	return [uncertainSkewBannerMarkdown, frontmatterCalloutMarkdown, bodyPart]
		.filter((s) => s.length > 0)
		.join('\n\n');
}

export interface SampleHeaderSummaryParams {
	readonly pass1Failed: boolean;
	readonly pass2Failed: boolean;
	readonly templateErrorCount: number;
	readonly totalQueries: number;
	readonly isTemplatePreview: boolean;
	readonly metricsByName: ReadonlyMap<string, QuerySampleMetrics>;
	readonly failedQueryCount: number;
}

/**
 * Computes the plain-language header summary line next to `Sample preview` (`notes`, never `records`).
 */
export function formatSampleHeaderSummary(params: SampleHeaderSummaryParams): string {
	const {
		pass1Failed,
		pass2Failed,
		templateErrorCount,
		totalQueries,
		isTemplatePreview,
		metricsByName,
		failedQueryCount,
	} = params;

	const parts: string[] = [];
	if (isTemplatePreview) parts.push('simulated new note');

	if (pass1Failed) {
		const c = Math.max(1, templateErrorCount);
		parts.push(`${c} template syntax ${c === 1 ? 'error' : 'errors'}`);
		return parts.join(' · ');
	}
	if (pass2Failed) {
		const c = Math.max(1, templateErrorCount);
		parts.push(`${c} template runtime ${c === 1 ? 'error' : 'errors'}`);
		return parts.join(' · ');
	}
	if (totalQueries === 0) {
		parts.push('0 queries');
		return parts.join(' · ');
	}

	parts.push(`${totalQueries} ${totalQueries === 1 ? 'query' : 'queries'}`);
	let totalMatched = 0;
	let totalSampled = 0;
	let anyDownsampled = false;
	for (const m of metricsByName.values()) {
		totalMatched += m.matchedCount;
		totalSampled += m.sampledCount;
		if (m.downsampled || m.cutoffBound) anyDownsampled = true;
	}
	if (metricsByName.size > 0) {
		if (anyDownsampled) {
			parts.push(
				`sampled ${SAMPLE_NUM_FMT.format(totalSampled)} of ${SAMPLE_NUM_FMT.format(totalMatched)} notes`,
			);
		} else {
			parts.push(
				`all ${SAMPLE_NUM_FMT.format(totalMatched)} ${totalMatched === 1 ? 'note' : 'notes'}`,
			);
		}
	}
	if (failedQueryCount > 0) {
		parts.push(`${failedQueryCount} query ${failedQueryCount === 1 ? 'error' : 'errors'}`);
	}
	return parts.join(' · ');
}
