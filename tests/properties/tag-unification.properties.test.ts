import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { initEngineConfig, type ResolvedEngineConfig } from '../../src/core/search';
import {
	analyzeRhizomeCodeBlock,
	extractPartialOrLayoutParamContract,
	parseRhizomeTemplatePass1Async,
	parseRhizomeTemplatePass1ForAnalysis,
	renderRhizomeTemplate,
	type TemplateFolderConfig,
} from '../../src/core/templates';
import { assertProperty } from '../support/assertProperty';

const FOLDERS: TemplateFolderConfig = { rhizomeFolder: 'Rhizome', configDir: '.obsidian' };
const REF_TIME_MS = Date.UTC(2026, 11, 22, 12, 0, 0);
const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
if (!cfgRes.ok) throw new Error('Failed config init');
const CFG: ResolvedEngineConfig = cfgRes.config;

const SAFE_IDENT_POOL = [
	'alpha',
	'beta',
	'gamma',
	'delta',
	'item',
	'meta',
	'opts',
	'flag',
] as const;
const SUB_SEG_POOL = ['title', 'count', 'mode', 'cost', 'label', 'nested'] as const;

const arbSafeRoot = fc.constantFrom(...SAFE_IDENT_POOL);
const arbSubSeg = fc.constantFrom(...SUB_SEG_POOL);
const arbVarPathSegs = fc
	.tuple(arbSafeRoot, fc.array(arbSubSeg, { minLength: 0, maxLength: 2 }))
	.map(([root, rest]) => [root, ...rest]);

function formatDotPath(segs: readonly string[]): string {
	return segs.join('.');
}

describe('Chunk 5.5d1 — Tag Unification, {% mock %}, & Call-Site Contract Properties', () => {
	it('standalone {% mock %} matches {% assign %} byte-for-byte (including | drivers) and acts as an exact 0-op under caller {% render %} / {% layout %}', async () => {
		await assertProperty(
			'tag-unification/assign-mock__standalone-equivalence-and-caller-zero-op',
			fc.asyncProperty(
				arbVarPathSegs,
				fc.integer({ min: 1, max: 40 }),
				fc.integer({ min: 41, max: 99 }),
				fc.boolean(),
				async (segs, lo, hi, useLayout) => {
					const dotPath = formatDotPath(segs);
					const exprText = `~${lo}, ${hi}~`;
					const assignSrc = `{% assign ${exprText} as ${dotPath} %}{{ ${dotPath} | round }}|{{ (${dotPath} + ~1, 3~) | drivers }}`;
					const mockSrc = `{% mock ${exprText} as ${dotPath} %}{{ ${dotPath} | round }}|{{ (${dotPath} + ~1, 3~) | drivers }}`;
					const folderKind = useLayout ? 'layouts' : 'partials';
					const targetPath = `Rhizome/${folderKind}/unit.md`;

					const [assignRes, mockRes] = await Promise.all([
						renderRhizomeTemplate(assignSrc, {
							folders: FOLDERS,
							runtimeContext: { sourcePath: targetPath, isReactive: true },
							runQueries: async () => ({}),
						}),
						renderRhizomeTemplate(mockSrc, {
							folders: FOLDERS,
							runtimeContext: { sourcePath: targetPath, isReactive: true },
							runQueries: async () => ({}),
						}),
					]);
					expect(assignRes.ok).toBe(true);
					expect(mockRes.ok).toBe(true);
					expect(mockRes.markdown).toBe(assignRes.markdown);
					expect(mockRes.markdown).toContain(dotPath);

					// Now compare caller render of a partial/layout WITH `{% mock %}` vs WITH `{% mock %}` stripped:
					const bodyWithoutMock = useLayout
						? `[{{ ${dotPath} | default: "NONE" }}]{% block %}{% endblock %}`
						: `[{{ ${dotPath} | default: "NONE" }}]`;
					const bodyWithMock = `{% mock ${exprText} as ${dotPath} %}${bodyWithoutMock}`;
					const callerSrc = useLayout
						? '{% layout "unit" %}Inner'
						: '{% render "unit" %}';

					const [withMockCaller, strippedCaller] = await Promise.all([
						renderRhizomeTemplate(callerSrc, {
							folders: FOLDERS,
							readTemplateFile: async (p) =>
								p === targetPath ? `\`\`\`rhizome\n${bodyWithMock}\n\`\`\`` : null,
							runtimeContext: { sourcePath: 'Notes/Caller.md', isReactive: true },
							runQueries: async () => ({}),
						}),
						renderRhizomeTemplate(callerSrc, {
							folders: FOLDERS,
							readTemplateFile: async (p) =>
								p === targetPath
									? `\`\`\`rhizome\n${bodyWithoutMock}\n\`\`\``
									: null,
							runtimeContext: { sourcePath: 'Notes/Caller.md', isReactive: true },
							runQueries: async () => ({}),
						}),
					]);
					expect(withMockCaller.ok).toBe(true);
					expect(strippedCaller.ok).toBe(true);
					expect(withMockCaller.markdown).toBe(strippedCaller.markdown);
				},
			),
			{ numRuns: 50 },
		);
	});

	it('rejects intra-tag duplicate and prefix-colliding <VarPath>s in Pass 1 while sequential tags overwrite cleanly and preserve sibling keys', async () => {
		await assertProperty(
			'tag-unification/var-path__intra-tag-collision-vs-sequential-overwrite',
			fc.asyncProperty(
				arbSafeRoot,
				arbSubSeg,
				fc.constantFrom('assign', 'mock', 'render', 'layout'),
				fc.boolean(),
				async (root, childSeg, tagKind, swapOrder) => {
					const containerPath = root;
					const nestedPath = `${root}.${childSeg}`;
					const [p1, p2] = swapOrder
						? [nestedPath, containerPath]
						: [containerPath, nestedPath];

					const buildTag = (lhsPath: string, rhsPath: string): string => {
						switch (tagKind) {
							case 'assign':
								return `{% assign 1 as ${lhsPath}, 2 as ${rhsPath} %}`;
							case 'mock':
								return `{% mock 1 as ${lhsPath}, 2 as ${rhsPath} %}`;
							case 'render':
								return `{% render "card", 1 as ${lhsPath}, 2 as ${rhsPath} %}`;
							case 'layout':
								return `{% layout "shell", 1 as ${lhsPath}, 2 as ${rhsPath} %}`;
						}
					};

					const files: Record<string, string> = {
						'Rhizome/partials/card.md': '```rhizome\nok\n```',
						'Rhizome/layouts/shell.md': '```rhizome\n{% block %}{% endblock %}\n```',
					};
					const sourcePath =
						tagKind === 'mock' ? 'Rhizome/partials/host.md' : 'Notes/Host.md';

					for (const colliding of [
						buildTag(containerPath, containerPath),
						buildTag(p1, p2),
					]) {
						const parsed = await parseRhizomeTemplatePass1Async(
							colliding,
							FOLDERS,
							async (p) => files[p] ?? null,
							{ sourcePath, folderConfig: FOLDERS },
						);
						expect(
							parsed.env.diagnostics.some((d) => d.code === 'TEMPLATE_SYNTAX_ERROR'),
						).toBe(true);
					}

					// Sequential assign/mock overwrites cleanly while preserving sibling keys
					if (tagKind === 'assign' || tagKind === 'mock') {
						const siblingSeg = childSeg === 'title' ? 'count' : 'title';
						const seqSrc = [
							`{% ${tagKind} "First" as ${root}.${childSeg}, "Keep" as ${root}.${siblingSeg} %}`,
							`{% ${tagKind} "Second" as ${root}.${childSeg} %}`,
							`{{ ${root}.${childSeg} }}:{{ ${root}.${siblingSeg} }}`,
						].join('');
						const seqRes = await renderRhizomeTemplate(seqSrc, {
							folders: FOLDERS,
							runtimeContext: { sourcePath, isReactive: true },
							runQueries: async () => ({}),
						});
						expect(seqRes.ok).toBe(true);
						expect(seqRes.markdown).toBe('Second:Keep');
					}
				},
			),
			{ numRuns: 60 },
		);
	});

	it('fires missing-param error iff an unguarded partial read is omitted, and fires UNEXPECTED_RENDER_PARAM_WARNING iff a passed <VarPath> overlaps neither usedPaths nor mockedPaths', async () => {
		await assertProperty(
			'tag-unification/call-site-lints__render-required-vs-optional-and-unexpected-param',
			fc.property(
				fc.boolean(), // guardRead
				fc.boolean(), // passUsedParam
				fc.boolean(), // passMockOnlyParam
				fc.boolean(), // passUnknownParam
				fc.boolean(), // isLayout
				(guardRead, passUsedParam, passMockOnlyParam, passUnknownParam, isLayout) => {
					const readExpr = guardRead ? '{{ reqVar | default: "fb" }}' : '{{ reqVar }}';
					const targetBody = isLayout
						? `{% mock "m" as mockOnly %}${readExpr}{% block %}{% endblock %}`
						: `{% mock "m" as mockOnly %}${readExpr}`;
					const resolvedFile = isLayout
						? 'Rhizome/layouts/t.md'
						: 'Rhizome/partials/t.md';
					const parsedTarget = parseRhizomeTemplatePass1ForAnalysis(targetBody, {
						sourcePath: resolvedFile,
						folderConfig: FOLDERS,
					});
					const contract = extractPartialOrLayoutParamContract(
						isLayout ? 'layout' : 'partial',
						resolvedFile,
						parsedTarget.templates ?? [],
					);

					const args: string[] = [];
					if (passUsedParam) args.push('"v1" as reqVar');
					if (passMockOnlyParam) args.push('"v2" as mockOnly');
					if (passUnknownParam) args.push('"v3" as extraUnknown');
					const tagKw = isLayout ? 'layout' : 'render';
					const callerSrc =
						args.length > 0
							? `{% ${tagKw} "t", ${args.join(', ')} %}`
							: `{% ${tagKw} "t" %}`;

					const analysis = analyzeRhizomeCodeBlock(callerSrc, CFG, REF_TIME_MS, null, {
						sourcePath: 'Notes/Caller.md',
						folderConfig: FOLDERS,
						resolveTargetContract: () => ({ status: 'found', contract }),
					});

					const expectMissingErr = !isLayout && !guardRead && !passUsedParam;
					const hasMissingErr = analysis.diagnostics.some(
						(d) => d.code === 'TEMPLATE_SYNTAX_ERROR',
					);
					expect(hasMissingErr).toBe(expectMissingErr);

					const hasUnexpectedWarn = analysis.diagnostics.some(
						(d) => d.code === 'UNEXPECTED_RENDER_PARAM_WARNING',
					);
					expect(hasUnexpectedWarn).toBe(passUnknownParam);
				},
			),
			{ numRuns: 64 },
		);
	});

	it('rejects {% query %} inside any partial or layout path at Pass 1 with 0 extracted queries', async () => {
		await assertProperty(
			'tag-unification/query-boundary__rejected-in-any-partial-or-layout',
			fc.asyncProperty(
				fc.constantFrom('partials', 'layouts'),
				fc.array(arbSubSeg, { minLength: 1, maxLength: 3 }),
				arbSafeRoot,
				fc.boolean(),
				async (folderKind, subSegments, queryName, scriptStyle) => {
					const relSubPath = subSegments.join('/');
					const targetPath = `Rhizome/${folderKind}/${relSubPath}.md`;
					const body = scriptStyle
						? `{% rhizome\n  query ${queryName}\n    #tag\n  endquery\n%}`
						: `{% query ${queryName} %}#tag{% endquery %}`;

					const standalone = await parseRhizomeTemplatePass1Async(
						body,
						FOLDERS,
						undefined,
						{ sourcePath: targetPath, folderConfig: FOLDERS },
					);
					expect(standalone.env.queries).toHaveLength(0);
					expect(
						standalone.env.diagnostics.some((d) => d.code === 'TEMPLATE_SYNTAX_ERROR'),
					).toBe(true);

					const callerTag =
						folderKind === 'layouts'
							? `{% layout "${relSubPath}" %}Body`
							: `{% render "${relSubPath}" %}`;
					const viaCaller = await parseRhizomeTemplatePass1Async(
						callerTag,
						FOLDERS,
						async (p) => (p === targetPath ? `\`\`\`rhizome\n${body}\n\`\`\`` : null),
						{ sourcePath: 'Notes/Root.md', folderConfig: FOLDERS },
					);
					expect(viaCaller.env.queries).toHaveLength(0);
					expect(
						viaCaller.env.diagnostics.some(
							(d) => d.code === 'TEMPLATE_SYNTAX_ERROR' && d.file === targetPath,
						),
					).toBe(true);
				},
			),
			{ numRuns: 50 },
		);
	});
});
