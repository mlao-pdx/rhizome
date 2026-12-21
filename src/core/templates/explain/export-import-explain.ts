import {
	formatCanonicalExportPath,
	formatInlineCode,
	isStrictExportPathPrefix,
	parseExportPathString,
} from '@core/search';
import { isAnyUncertainDrop } from '@core/uncertain';
import type { Tag } from 'liquidjs';
import { isExportInvalidSentinel, type TemplateImportSnapshot } from '../export-conflict-sentinel';
import { RhizomeExportTag, RhizomeImportTag } from '../export-import-tags';
import { scanExpressionAtImportAndExport } from '../inline-export-guard';
import type { ParsedRhizomeTemplate } from '../template-engine';
import type { TemplateRenderResult, TemplateRuntimeContext } from '../types';
import { explainLiquidPipelineStages } from './expression-explainer';
import type { ExplainListItem } from './list-formatter';
import type { OutlineWalkContext, ScopedWalkState } from './template-steps-walker';

export interface SampleExportOwnerSummary {
	readonly notePath: string;
	readonly line: number;
	readonly canonicalPath: string;
	readonly segments: readonly string[];
}

function formatExplainOwnerLink(owner: SampleExportOwnerSummary): string {
	return `[[${owner.notePath.replace(/\.md$/i, '')}]] (line ${String(owner.line)})`;
}

export function summarizeRuntimeExportValue(val: unknown): string {
	if (val === undefined || val === null) return '`null`';
	if (isExportInvalidSentinel(val)) return `unusable (${val.conflict.issue})`;
	if (typeof val === 'string') {
		const shown = val.length <= 40 ? val : `${val.slice(0, 37)}...`;
		return formatInlineCode(JSON.stringify(shown));
	}
	if (typeof val === 'number' || typeof val === 'boolean') return formatInlineCode(String(val));
	if (isAnyUncertainDrop(val)) return `${formatInlineCode(String(val))} *(uncertain range)*`;
	if (Array.isArray(val)) {
		return val.length === 0
			? '`[]`'
			: `\`[${String(val.length)} ${val.length === 1 ? 'item' : 'items'}]\``;
	}
	if (typeof val === 'object') {
		const proto = Object.getPrototypeOf(val) as object | null;
		if (proto === null) {
			const keys = Object.keys(val);
			return `namespace \`{ ${keys.slice(0, 4).join(', ')}${keys.length > 4 ? ', ...' : ''} }\``;
		}
		const customToStr = (val as { toString?: () => string }).toString;
		if (typeof customToStr === 'function' && customToStr !== Object.prototype.toString) {
			const str = customToStr.call(val);
			if (str && str !== '[object Object]') return formatInlineCode(str);
		}
	}
	return '`object`';
}

export function buildExportOrImportStepItem(
	tpl: Tag,
	headerCode: string,
	ctx: OutlineWalkContext,
	scopeState: ScopedWalkState,
	renderResult: TemplateRenderResult | undefined,
	runtimeContext: TemplateRuntimeContext | undefined,
	exportOwnersByPath: ReadonlyMap<string, SampleExportOwnerSummary> | undefined,
): ExplainListItem | null {
	if (tpl instanceof RhizomeExportTag) {
		ctx.concepts.add('cross-codeblock-exports');
		const exportedMap = renderResult?.ok === true ? renderResult.exportedValues : undefined;
		const parts = tpl.entries.map((entry) => {
			const pipe = explainLiquidPipelineStages(entry.exprToken, entry.rawExpr, ctx.concepts);
			const hasEvaluated =
				exportedMap !== undefined &&
				Object.prototype.hasOwnProperty.call(exportedMap, entry.canonicalPath);
			const valSummary = hasEvaluated
				? ` — preview value: ${summarizeRuntimeExportValue(exportedMap[entry.canonicalPath])}`
				: '';
			return `${formatInlineCode(entry.canonicalPath)} (${pipe.summary}${valSummary})`;
		});
		return {
			lead: `**Export ${parts.join(', ')}**: ${headerCode} *(evaluated locally in \`rhizome-sample\` — switch fence to \`rhizome\` to publish vault-wide)*.`,
		};
	}

	if (tpl instanceof RhizomeImportTag) {
		ctx.concepts.add('cross-codeblock-exports');
		const snap = runtimeContext?.importSnapshot;
		const parts = tpl.entries.map((entry) => {
			if (entry.varSegments[0]) scopeState.callerLocals.add(entry.varSegments[0]);
			const targetName = formatCanonicalExportPath(entry.varSegments);
			const tree =
				snap !== undefined
					? resolveImportStatusSummary(
							entry.segments,
							entry.canonicalPath,
							snap,
							exportOwnersByPath,
						)
					: '';
			return `${formatInlineCode(entry.canonicalPath)} into ${formatInlineCode(targetName)}${tree}`;
		});
		return {
			lead: `**Import ${parts.join('; ')}**: ${headerCode}.`,
		};
	}
	return null;
}

function resolveImportStatusSummary(
	segments: readonly string[],
	canonicalPath: string,
	snap: TemplateImportSnapshot,
	ownersByPath: ReadonlyMap<string, SampleExportOwnerSummary> | undefined,
): string {
	for (let k = 1; k <= segments.length; k++) {
		const hit = snap.conflicts.get(formatCanonicalExportPath(segments.slice(0, k)));
		if (hit) return ` — currently unusable (${hit.issue})`;
	}
	const exactLeaf = snap.leaves.get(canonicalPath);
	if (exactLeaf) {
		const owner = ownersByPath?.get(canonicalPath);
		const fromPart = owner ? ` from ${formatExplainOwnerLink(owner)}` : '';
		return ` — resolves to ${summarizeRuntimeExportValue(exactLeaf.value)}${fromPart}`;
	}
	// Check namespace subtree
	const matchingSubOwners: SampleExportOwnerSummary[] = [];
	if (ownersByPath) {
		for (const owner of ownersByPath.values()) {
			if (isStrictExportPathPrefix(segments, owner.segments)) matchingSubOwners.push(owner);
		}
	}
	if (matchingSubOwners.length > 0) {
		return ` — imports namespace subtree (\`${String(matchingSubOwners.length)}\` exported ${matchingSubOwners.length === 1 ? 'key' : 'keys'})`;
	}
	return ` — currently \`null\` (no \`rhizome\` codeblock exports ${formatInlineCode(canonicalPath)})`;
}

/**
 * Collects non-blocking `Template Walkthrough -> Things to Check` items for unresolved imports,
 * conflicted imports not yet surfaced via scalar unwrap, and pre-switch `rhizome-sample` clashes.
 */
export function collectSampleExportImportCheckItems(params: {
	readonly source: string;
	readonly parsed: ParsedRhizomeTemplate;
	readonly renderResult: TemplateRenderResult;
	readonly runtimeContext: TemplateRuntimeContext | undefined;
	readonly exportOwnersByPath: ReadonlyMap<string, SampleExportOwnerSummary> | undefined;
	readonly sourcePath: string | undefined;
	readonly concepts: Set<import('@core/search').ExplainConceptKey>;
}): {
	readonly items: readonly ExplainListItem[];
	readonly phraseCount: number;
} {
	const {
		source,
		parsed,
		renderResult,
		runtimeContext,
		exportOwnersByPath,
		sourcePath,
		concepts,
	} = params;
	const snap = runtimeContext?.importSnapshot;
	const items: ExplainListItem[] = [];
	const unresolvedSet = new Set<string>(renderResult.unresolvedImportPaths ?? []);

	if (source.includes('@import')) {
		concepts.add('cross-codeblock-exports');
		const scanned = scanExpressionAtImportAndExport(source);
		for (const imp of scanned.imports) {
			const cPath = formatCanonicalExportPath(imp.segments);
			if (!snap) continue;
			const hasExact = snap.leaves.has(cPath) || snap.conflicts.has(cPath);
			const hasPrefixConflict = imp.segments.some((_, i) =>
				snap.conflicts.has(formatCanonicalExportPath(imp.segments.slice(0, i + 1))),
			);
			const hasDescendant = [...snap.leaves.values()].some((e) =>
				isStrictExportPathPrefix(imp.segments, e.segments),
			);
			if (!hasExact && !hasPrefixConflict && !hasDescendant) {
				unresolvedSet.add(cPath);
			}
		}
	}

	if (snap) {
		for (const missingPath of unresolvedSet) {
			concepts.add('cross-codeblock-exports');
			items.push({
				lead: `**Unresolved Import (${formatInlineCode(missingPath)})**: No \`rhizome\` codeblock in the vault currently exports ${formatInlineCode(missingPath)}, so it evaluates to \`null\` (skipped by strict comparisons unless \`?\` is attached).`,
				blocks: [
					{
						kind: 'paragraph',
						text: `**Fix**: Add \`{% export <value> as ${missingPath} %}\` to a \`rhizome\` codeblock, or chain \`| default: ...\` for a fallback value.`,
					},
				],
			});
		}
	}

	// Pre-switch clash preview: warn if a `rhizome-sample` `{% export %}` already has an owner in another note
	if (exportOwnersByPath && parsed.templates) {
		for (const tpl of parsed.templates) {
			if (!(tpl instanceof RhizomeExportTag)) continue;
			for (const entry of tpl.entries) {
				if (!entry.pathValidation.ok) continue;
				const existing = exportOwnersByPath.get(entry.canonicalPath);
				if (existing && existing.notePath !== sourcePath) {
					items.push({
						lead: `**Existing Vault Owner (${formatInlineCode(entry.canonicalPath)})**: ${formatExplainOwnerLink(existing)} already exports ${formatInlineCode(entry.canonicalPath)}; switching this fence to \`rhizome\` will trigger a multi-owner clash.`,
						blocks: [
							{
								kind: 'paragraph',
								text: '**Fix**: Rename one export path so each exported value has a single owner across the vault.',
							},
						],
					});
				}
				for (const owner of exportOwnersByPath.values()) {
					if (owner.notePath === sourcePath) continue;
					const parsedSegs = parseExportPathString(entry.canonicalPath) ?? entry.segments;
					if (
						isStrictExportPathPrefix(parsedSegs, owner.segments) ||
						isStrictExportPathPrefix(owner.segments, parsedSegs)
					) {
						items.push({
							lead: `**Scalar/Namespace Prefix Clash (${formatInlineCode(entry.canonicalPath)})**: Collides with ${formatInlineCode(owner.canonicalPath)} in ${formatExplainOwnerLink(owner)}.`,
							blocks: [
								{
									kind: 'paragraph',
									text: '**Fix**: Rename one path so a scalar export is never a prefix of a namespace export.',
								},
							],
						});
						break;
					}
				}
			}
		}
	}

	return { items, phraseCount: items.length };
}
