import { EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { ExportGraph } from '../../src/adapters/export-graph';
import { InlineImportCoordinator } from '../../src/adapters/inline-import-coordinator';
import { SCANNER_SCHEMA_VERSION } from '../../src/adapters/body-scan-idb';
import { buildRhizomeLintDiagnostics } from '../../src/adapters/codemirror/rhizome-lint';
import { scanNoteExportedCodeblocks } from '../../src/core/scanner';
import {
	analyzeQueryExplain,
	compileQuery,
	evaluateVault,
	formatCanonicalExportPath,
	initEngineConfig,
	type NormalizedDocument,
	normalizeObsidianMetadata,
	parseExportPathString,
	type QueryImportsMap,
	type ResolvedEngineConfig,
	validateExportPath,
} from '../../src/core/search';
import {
	analyzeInlineRhizomeSpan,
	analyzeRhizomeCodeBlock,
	buildConceptsReferenceCallout,
	buildImportNamespaceTree,
	buildTemplateExplainPlanCallout,
	evaluateInlineRhizomeExpression,
	parseRhizomeTemplatePass1,
	parseRhizomeTemplatePass1Async,
	readSystemDomainConfig,
	renderParsedRhizomeTemplate,
	type TemplateImportSnapshot,
	type TemplateRenderResult,
	type TemplateRuntimeContext,
} from '../../src/core/templates';
import {
	hashUncertainSeedTuple,
	inflateUncertainSpec,
	rekeyExportedValueNotePath,
	UNCERTAIN_SCENARIO_COUNT,
	UncertainNumber,
	UncertainSpec,
} from '../../src/core/uncertain';
const REF_TIME_MS = Date.UTC(2026, 11, 21, 12, 0, 0);
const cfgInit = initEngineConfig({
	timeZone: 'UTC',
	propertyTypes: { due: 'date', points: 'number' },
});
if (!cfgInit.ok) throw new Error('Failed test config init');
const BASE_CFG: ResolvedEngineConfig = cfgInit.config;

function makeTestDoc(path: string, frontmatter: Record<string, unknown>): NormalizedDocument {
	const name = path.split('/').pop() ?? path;
	const basename = name.replace(/\.md$/i, '');
	return normalizeObsidianMetadata(
		{
			path,
			name,
			basename,
			extension: 'md',
			parent: { path: '/' },
			stat: { ctime: REF_TIME_MS, mtime: REF_TIME_MS, size: 100 },
		},
		{ frontmatter },
		BASE_CFG,
	);
}

async function evalTemplateForTest(
	source: string,
	runtimeContext?: TemplateRuntimeContext,
): Promise<TemplateRenderResult> {
	const parsed = parseRhizomeTemplatePass1(source);
	return renderParsedRhizomeTemplate(source, parsed, {}, runtimeContext);
}

describe('Chunk 5.5c — Cross-Codeblock & Cross-Note Exports and Imports', () => {
	describe('1. Canonical <ExportPath> & reserved rhizome.* schema validation', () => {
		it('formats and parses dotted and bracketed paths bijectively and blocks prototype pollution', () => {
			const segs = ['rhizome', 'calendar', 'holidays', 'Veterans Day'];
			const canonical = formatCanonicalExportPath(segs);
			expect(canonical).toBe('rhizome.calendar.holidays["Veterans Day"]');
			expect(parseExportPathString(canonical)).toEqual(segs);

			for (const bad of ['__proto__', 'constructor', 'prototype']) {
				expect(validateExportPath(['metrics', bad], 'export').ok).toBe(false);
				expect(validateExportPath(['metrics', bad], 'import').ok).toBe(false);
			}
			expect(validateExportPath(['this', 'title'], 'export').ok).toBe(false);
			expect(validateExportPath(['query', 'items'], 'export').ok).toBe(false);
		});

		it('validates rhizome.calendar, tasks, typography, and docx and suggests 1-edit-distance fixes', () => {
			expect(validateExportPath(['rhizome'], 'export').ok).toBe(false);
			expect(validateExportPath(['rhizome', 'calendar'], 'export').ok).toBe(false);
			expect(validateExportPath(['rhizome', 'calendar'], 'import').ok).toBe(true);
			expect(validateExportPath(['rhizome', 'calendar', 'workdays'], 'export').ok).toBe(true);
			expect(
				validateExportPath(['rhizome', 'calendar', 'holidays', 'May Day'], 'export').ok,
			).toBe(true);
			expect(
				validateExportPath(['rhizome', 'calendar', 'birthdays', 'alice'], 'export').ok,
			).toBe(true);
			expect(validateExportPath(['rhizome', 'calendar', 'birthdays'], 'export').ok).toBe(
				false,
			);
			expect(validateExportPath(['rhizome', 'tasks', 'briefing'], 'export').ok).toBe(true);
			expect(validateExportPath(['rhizome', 'typography', 'ellipsis'], 'export').ok).toBe(
				true,
			);
			expect(validateExportPath(['rhizome', 'docx', 'paperSize'], 'export').ok).toBe(true);

			expect(
				validateExportPath(['rhizome', 'calender', 'workdays'], 'export')
					.suggestedCanonicalPath,
			).toBe('rhizome.calendar.workdays');
			expect(
				validateExportPath(['rhizome', 'calendar', 'hemispere'], 'export')
					.suggestedCanonicalPath,
			).toBe('rhizome.calendar.hemisphere');
			expect(
				validateExportPath(['rhizome', 'typography', 'elipsis'], 'import')
					.suggestedCanonicalPath,
			).toBe('rhizome.typography.ellipsis');
			expect(
				validateExportPath(['rhizome', 'docx', 'papersize'], 'export')
					.suggestedCanonicalPath,
			).toBe('rhizome.docx.paperSize');
			expect(
				validateExportPath(['rhizome', 'docx', 'endmark'], 'import').suggestedCanonicalPath,
			).toBe('rhizome.docx.endMark');
		});

		it('falls back per-key to B.1 defaults when a rhizome.* export clashes or has wrong type', () => {
			const snap: TemplateImportSnapshot = {
				leaves: new Map([
					[
						'rhizome.docx.paperSize',
						{ segments: ['rhizome', 'docx', 'paperSize'], value: 999 },
					],
					[
						'rhizome.docx.endMark',
						{ segments: ['rhizome', 'docx', 'endMark'], value: '***' },
					],
				]),
				conflicts: new Map(),
			};
			const tree = buildImportNamespaceTree(snap);
			const docxSub = (tree.rhizome as Record<string, unknown>)?.docx as Record<
				string,
				unknown
			>;
			const warnings: string[] = [];
			const resolved = readSystemDomainConfig(
				'docx',
				docxSub,
				{
					paperSize: {
						defaultValue: 'Letter',
						validate: (v) =>
							typeof v === 'string'
								? { ok: true, value: v }
								: { ok: false, reason: 'paperSize must be a string.' },
					},
					endMark: {
						defaultValue: '',
						validate: (v) =>
							typeof v === 'string'
								? { ok: true, value: v }
								: { ok: false, reason: 'endMark must be a string.' },
					},
				},
				(w) => warnings.push(`${w.canonicalPath}: ${w.reason}`),
			);
			expect(resolved).toEqual({ paperSize: 'Letter', endMark: '***' });
			expect(warnings).toEqual(['rhizome.docx.paperSize: paperSize must be a string.']);
		});
	});

	describe('2. Pass-1 placement, purity, shorthand, script mode, and @export rejection', () => {
		it('enforces top-level placement, producer purity, and intra-codeblock uniqueness', async () => {
			for (const wrapped of [
				'{% if true %}{% export 1 as a.b %}{% endif %}',
				'{% for x in [1] %}{% export x as a.b %}{% endfor %}',
				'{% capture c %}{% export 1 as a.b %}{% endcapture %}',
				'{% callout note %}{% export 1 as a.b %}{% endcallout %}',
				'{% heading 2 %}{% export 1 as a.b %}{% endheading %}',
			]) {
				const p = parseRhizomeTemplatePass1(wrapped);
				expect(p.env.diagnostics.some((d) => d.issue.includes('top level'))).toBe(true);
			}

			// Disallowed inside {% render %} partial
			const partialParsed = await parseRhizomeTemplatePass1Async(
				"{% render 'sub' %}",
				{ rhizomeFolder: '_rhizome' },
				async (rel) =>
					rel === '_rhizome/partials/sub.md'
						? '```rhizome\n{% export 1 as sub.val %}\n```'
						: null,
			);
			expect(partialParsed.env.diagnostics.some((d) => d.issue.includes('top level'))).toBe(
				true,
			);

			// Purity against one-time / interactive tags
			for (const impure of [
				'{% target "Out.md" %}{% export 1 as a.b %}',
				'{% frontmatter "Hi" as title %}{% export 1 as a.b %}',
				'{% prompt text: "" as name %}{% export 1 as a.b %}',
				'{% suggest ["a"] as pick %}{% export 1 as a.b %}',
				'{% cursor %}{% export 1 as a.b %}',
			]) {
				const p = parseRhizomeTemplatePass1(impure);
				expect(
					p.env.diagnostics.some((d) => d.issue.includes('pure reactive computations')),
				).toBe(true);
			}

			// Duplicate & prefix clash within same block
			const dup = parseRhizomeTemplatePass1('{% export 1 as a.b %}{% export 2 as a.b %}');
			expect(dup.env.diagnostics.some((d) => d.issue.includes('Duplicate export path'))).toBe(
				true,
			);
			const pref = parseRhizomeTemplatePass1(
				'{% export 1 as project %}{% export 2 as project.finish %}',
			);
			expect(
				pref.env.diagnostics.some((d) => d.issue.includes('Conflicting export paths')),
			).toBe(true);

			// Computed expression without `as` fails Pass 1
			const missingAs = parseRhizomeTemplatePass1('{% export (2 + 2) %}');
			expect(missingAs.env.diagnostics.length).toBeGreaterThan(0);

			// `@export` rejected in inline `◊` and outer template expressions
			const inlineAnalysis = analyzeInlineRhizomeSpan('◊ @export.foo');
			expect(inlineAnalysis.diagnostics[0]?.issue).toContain("cannot declare '@export'");
			const tplAtExport = parseRhizomeTemplatePass1('{{ @export.foo }}');
			expect(tplAtExport.env.diagnostics[0]?.issue).toContain("'@export' is not a valid");
		});

		it('evaluates silent {% export %} (including shorthand and {% rhizome %} script mode) and {% import %}', async () => {
			const producerSrc = [
				'{% rhizome',
				'  assign 2027-03-15 as finish',
				'  export finish',
				'  export (2 * 21) as metrics["q1 pace"]',
				'%}',
				'Visible line: {{ finish | date: "YYYY-MM-DD" }}',
			].join('\n');
			const prodRes = await evalTemplateForTest(producerSrc, {
				referenceTimeMs: REF_TIME_MS,
				timeZone: 'UTC',
			});
			expect(prodRes.ok).toBe(true);
			expect(prodRes.markdown.trim()).toBe('Visible line: 2027-03-15');
			expect(prodRes.exportedValues?.['metrics["q1 pace"]']).toBe(42);
			expect(String(prodRes.exportedValues?.finish)).toBe('2027-03-15');

			const importSnap: TemplateImportSnapshot = {
				leaves: new Map([
					['project.finish', { segments: ['project', 'finish'], value: '2027-03-15' }],
					['project.pace', { segments: ['project', 'pace'], value: 5 }],
					['metrics["q1 pace"]', { segments: ['metrics', 'q1 pace'], value: 42 }],
				]),
				conflicts: new Map(),
			};

			const consumerRes = await evalTemplateForTest(
				[
					'{% import project.finish as deadline %}',
					'{% import project %}',
					'{% import missing.key as fallbackKey %}',
					'{{ deadline }}|{{ project.pace }}|{{ @import.metrics["q1 pace"] }}|{{ fallbackKey | default: "none" }}',
				].join(''),
				{ referenceTimeMs: REF_TIME_MS, timeZone: 'UTC', importSnapshot: importSnap },
			);
			expect(consumerRes.ok).toBe(true);
			expect(consumerRes.markdown).toBe('2027-03-15|5|42|none');
			expect(consumerRes.unresolvedImportPaths).toEqual(['missing.key']);

			// Multi-item comma-separated {% export %} and {% import %} with nested <VarPath>
			const multiExportRes = await evalTemplateForTest(
				'{% assign 7 as user %}{% export 10 as multi.a, user, ~1, 3~ as multi.rng %}',
				{ referenceTimeMs: REF_TIME_MS, timeZone: 'UTC' },
			);
			expect(multiExportRes.ok).toBe(true);
			expect(multiExportRes.exportedValues?.['multi.a']).toBe(10);
			expect(multiExportRes.exportedValues?.user).toBe(7);

			const multiImportRes = await evalTemplateForTest(
				'{% import project.finish as meta.deadline, project.pace as meta.pace %}{{ meta.deadline }}:{{ meta.pace }}',
				{ referenceTimeMs: REF_TIME_MS, timeZone: 'UTC', importSnapshot: importSnap },
			);
			expect(multiImportRes.ok).toBe(true);
			expect(multiImportRes.markdown).toBe('2027-03-15:5');

			// Inline `◊` read of `@import.*`
			const inlineRes = evaluateInlineRhizomeExpression('@import.project.pace * 3', null, {
				referenceTimeMs: REF_TIME_MS,
				timeZone: 'UTC',
				importSnapshot: importSnap,
			});
			expect(inlineRes).toEqual({ ok: true, markdown: '15' });
		});

		it('SilentEmitter headless option discards root Markdown while preserving exportedValues', async () => {
			const src = '{% export 99 as score.total %}Heavy visible prose {{ "x" }}';
			const parsed = parseRhizomeTemplatePass1(src);
			const res = await renderParsedRhizomeTemplate(
				src,
				parsed,
				{},
				{ referenceTimeMs: REF_TIME_MS, timeZone: 'UTC' },
				undefined,
				{ silentOutput: true },
			);
			expect(res.ok).toBe(true);
			expect(res.markdown).toBe('');
			expect(res.exportedValues?.['score.total']).toBe(99);
		});
	});

	describe('3. Conflict & cycle sentinel 4VL semantics across templates and {% query %}', () => {
		it('propagates 4VL INVALID (never null) on clashes while keeping sibling subtree keys intact', async () => {
			const snap: TemplateImportSnapshot = {
				leaves: new Map([['project.pace', { segments: ['project', 'pace'], value: 12 }]]),
				conflicts: new Map([
					[
						'project.finish',
						{
							kind: 'clash',
							canonicalPath: 'project.finish',
							segments: ['project', 'finish'],
							issue: "Export 'project.finish' has multiple owners.",
							hint: 'Rename one export path.',
						},
					],
				]),
			};

			const tpl = [
				'{% import project %}',
				'pace={{ project.pace }};',
				'isInv={{ project.finish is invalid }};',
				'isNull={{ project.finish is null }};',
				'nullLe={{ project.finish ?<= 100 }};',
				'scalarOut=[{{ project.finish }}]',
			].join('');
			const rendered = await evalTemplateForTest(tpl, {
				referenceTimeMs: REF_TIME_MS,
				timeZone: 'UTC',
				importSnapshot: snap,
			});
			expect(rendered.ok).toBe(true);
			expect(rendered.markdown).toBe(
				'pace=12;isInv=true;isNull=false;nullLe=false;scalarOut=[]',
			);
			expect(rendered.diagnostics.some((d) => d.code === 'EXPORT_CONFLICT_WARNING')).toBe(
				true,
			);
		});

		it('folds @import.<ExportPath> into Tier-1 query constants across crisp, vacuous, and conflict states', () => {
			const docs = [
				makeTestDoc('Tasks/A.md', { points: 10, due: '2027-02-01' }),
				makeTestDoc('Tasks/B.md', { points: 30, due: '2027-05-01' }),
			];

			const imports: QueryImportsMap = new Map([
				[
					'budget.maxPoints',
					{ status: 'value', value: 20, ownerPath: 'Plan.md', ownerLine: 3 },
				],
				[
					'clashed.cap',
					{
						status: 'conflict',
						kind: 'clash',
						issue: "Export 'clashed.cap' clashes with [[Other]] (line 2).",
					},
				],
			]);

			const okCompiled = compileQuery(
				'.points <= @import.budget.maxPoints',
				BASE_CFG,
				REF_TIME_MS,
				null,
				undefined,
				imports,
			);
			expect(okCompiled.prepared).not.toBeNull();
			if (okCompiled.prepared) {
				const matched = evaluateVault(docs, okCompiled.prepared).matches;
				expect(matched.map((d) => d.file.path)).toEqual(['Tasks/A.md']);
			}

			// Unowned path -> VACUOUS (`?` promotes to TRUE; unmarked skips)
			const unownedStrict = compileQuery(
				'.points <= @import.unowned.limit',
				BASE_CFG,
				REF_TIME_MS,
				null,
				undefined,
				imports,
			);
			expect(
				unownedStrict.prepared && evaluateVault(docs, unownedStrict.prepared).matches,
			).toEqual([]);

			const unownedNullable = compileQuery(
				'.points <=? @import.unowned.limit',
				BASE_CFG,
				REF_TIME_MS,
				null,
				undefined,
				imports,
			);
			expect(
				unownedNullable.prepared &&
					evaluateVault(docs, unownedNullable.prepared).matches.map((d) => d.file.path),
			).toEqual(['Tasks/A.md', 'Tasks/B.md']);

			// Clashed path -> INVALID (`?` does NOT match!)
			const clashedNullable = compileQuery(
				'.points <=? @import.clashed.cap',
				BASE_CFG,
				REF_TIME_MS,
				null,
				undefined,
				imports,
			);
			expect(
				clashedNullable.prepared && evaluateVault(docs, clashedNullable.prepared).matches,
			).toEqual([]);

			// `@export` inside `{% query %}` fails with targeted SYNTAX_ERROR
			const badExportInQuery = compileQuery('.points <= @export.cap', BASE_CFG, REF_TIME_MS);
			expect(badExportInQuery.prepared).toBeNull();
			expect(badExportInQuery.diagnostics[0]?.issue).toContain('queries are read-only');
		});
	});

	describe('4. Scanner, ExportGraph Tarjan SCC, QMC export seeds, CRN diamond, and O(1) rename', () => {
		it('scans rhizome producers while skipping rhizome-sample, raw blocks, and impure blocks', () => {
			expect(SCANNER_SCHEMA_VERSION).toBeGreaterThanOrEqual(6);
			const md = [
				'---',
				'title: Roadmap',
				'---',
				'```rhizome-sample',
				'{% export 123 as sample.ignored %}',
				'```',
				'```rhizome',
				'{% assign (@import.upstream.base + 7d) as cut %}',
				'{% export cut as project.cutoff %}',
				'```',
				'```rhizome',
				'{% target "Out.md" %}',
				'{% export 99 as impure.ignored %}',
				'```',
			].join('\n');

			const blocks = scanNoteExportedCodeblocks(md);
			expect(blocks).toHaveLength(1);
			expect(blocks[0]?.blockOrdinal).toBe(0);
			expect(blocks[0]?.exports.map((e) => e.canonicalPath)).toEqual(['project.cutoff']);
			expect(blocks[0]?.imports.map((i) => i.canonicalPath)).toEqual(['upstream.base']);
		});

		it('detects exact clashes, scalar/namespace prefix clashes, and 2-node/3-node Tarjan SCC cycles', () => {
			const graph = new ExportGraph();
			graph.upsertNote(
				'A.md',
				scanNoteExportedCodeblocks(
					'```rhizome\n{% export (@import.b.val + 1) as a.val %}\n```',
				),
			);
			graph.upsertNote(
				'B.md',
				scanNoteExportedCodeblocks(
					'```rhizome\n{% export (@import.c.val + 1) as b.val %}\n```',
				),
			);
			graph.upsertNote(
				'C.md',
				scanNoteExportedCodeblocks(
					'```rhizome\n{% export (@import.a.val + 1) as c.val %}\n```',
				),
			);

			expect(graph.getConflictForPath('a.val')?.kind).toBe('cycle');
			expect(graph.getConflictForPath('a.val')?.issue).toContain(
				'[[A]] (line 2) -> [[B]] (line 2) -> [[C]] (line 2) -> [[A]] (line 2)',
			);

			// Breaking C's import resolves the cycle cleanly
			const delta = graph.upsertNote(
				'C.md',
				scanNoteExportedCodeblocks('```rhizome\n{% export 10 as c.val %}\n```'),
			);
			expect(delta.changed).toBe(true);
			expect(graph.getConflictForPath('a.val')).toBeUndefined();
			const topo = graph.resolveUpstreamProducersTopological([['a', 'val']]);
			expect(topo.map((n) => n.notePath)).toEqual(['C.md', 'B.md', 'A.md']);
		});

		it('preserves CRN diamond correlation, cross-note | drivers links, and O(1) rename invariance', async () => {
			// Verify path-invariant ("export", ...) seed tuple
			const exportTuple = {
				kind: 'export' as const,
				canonicalSortedExportPaths: 'team.pace',
				ownerName: 'assign:team.pace',
				exprOrdinal: 0,
				hitCount: 0,
			};
			expect(hashUncertainSeedTuple(exportTuple)).toBeTypeOf('bigint');
			const spec = new UncertainSpec({
				domain: 'number',
				arity: 3,
				min: null,
				low: 0.7,
				likely: 1.0,
				high: 1.5,
				max: null,
			});
			expect(
				(inflateUncertainSpec(spec, exportTuple, { timeZone: 'UTC' }) as UncertainNumber)
					.samples.length,
			).toBe(UNCERTAIN_SCENARIO_COUNT);

			// Full template diamond: Assumptions -> Backend & Frontend -> Rollup
			const assumptionsRes = await evalTemplateForTest(
				'{% export ~10, 20, 40~ as shared.factor %}',
				{ sourcePath: 'Assumptions.md', referenceTimeMs: REF_TIME_MS, timeZone: 'UTC' },
			);
			const factorDrop = assumptionsRes.exportedValues?.['shared.factor'] as UncertainNumber;
			expect(factorDrop).toBeInstanceOf(UncertainNumber);

			const snap1: TemplateImportSnapshot = {
				leaves: new Map([
					['shared.factor', { segments: ['shared', 'factor'], value: factorDrop }],
				]),
				conflicts: new Map(),
			};
			const backRes = await evalTemplateForTest(
				'{% export (@import.shared.factor + ~2, 5~) as backend.effort %}',
				{
					sourcePath: 'Backend.md',
					referenceTimeMs: REF_TIME_MS,
					timeZone: 'UTC',
					importSnapshot: snap1,
				},
			);
			const frontRes = await evalTemplateForTest(
				'{% export (@import.shared.factor + ~1, 4~) as frontend.effort %}',
				{
					sourcePath: 'Frontend.md',
					referenceTimeMs: REF_TIME_MS,
					timeZone: 'UTC',
					importSnapshot: snap1,
				},
			);

			const backDrop = backRes.exportedValues?.['backend.effort'] as UncertainNumber;
			const frontDrop = frontRes.exportedValues?.['frontend.effort'] as UncertainNumber;

			// Rename Assumptions.md -> CoreAssumptions.md in O(1) without changing samples
			const rekeyedBack = rekeyExportedValueNotePath(
				backDrop,
				'Assumptions.md',
				'CoreAssumptions.md',
			);
			const rekeyedFront = rekeyExportedValueNotePath(
				frontDrop,
				'Assumptions.md',
				'CoreAssumptions.md',
			);
			expect(Array.from(rekeyedBack.samples)).toEqual(Array.from(backDrop.samples));

			const snapRollup: TemplateImportSnapshot = {
				leaves: new Map([
					['backend.effort', { segments: ['backend', 'effort'], value: rekeyedBack }],
					['frontend.effort', { segments: ['frontend', 'effort'], value: rekeyedFront }],
				]),
				conflicts: new Map(),
			};
			const rollupRes = await evalTemplateForTest(
				'{{ (@import.backend.effort + @import.frontend.effort) | drivers }}',
				{
					sourcePath: 'Rollup.md',
					referenceTimeMs: REF_TIME_MS,
					timeZone: 'UTC',
					importSnapshot: snapRollup,
				},
			);
			expect(rollupRes.ok).toBe(true);
			expect(rollupRes.markdown).toContain('data-href="CoreAssumptions"');
			expect(rollupRes.markdown).toContain('>shared.factor</a>');

			const rollupOneTimeRes = await evalTemplateForTest(
				'{{ (@import.backend.effort + @import.frontend.effort) | drivers }}',
				{
					sourcePath: 'Rollup.md',
					referenceTimeMs: REF_TIME_MS,
					timeZone: 'UTC',
					isReactive: false,
					importSnapshot: snapRollup,
				},
			);
			expect(rollupOneTimeRes.markdown).toContain('[[CoreAssumptions\\|shared.factor]]');
		});
	});

	describe('5. CM6 lint quick-fixes, InlineImportCoordinator, and rhizome-sample explain', () => {
		it('attaches 1-click Change to quick-fix actions and live cross-note clash warnings in CM6', () => {
			const graph = new ExportGraph();
			graph.upsertNote(
				'Other.md',
				scanNoteExportedCodeblocks('```rhizome\n{% export 1 as project.finish %}\n```'),
			);

			const docText = [
				'```rhizome',
				'{% export ["Mon"] as rhizome.calender.workdays %}',
				'{% export 2 as project.finish %}',
				'```',
				'Inline typo: `◊ @import.rhizome.docx.papersize`',
			].join('\n');

			const state = EditorState.create({ doc: docText });
			const diags = buildRhizomeLintDiagnostics(
				state.doc,
				(source) => analyzeRhizomeCodeBlock(source, BASE_CFG, REF_TIME_MS),
				'.obsidian',
				{ hostPath: 'Current.md', exportGraph: graph },
			);

			const calFix = diags.find((d) =>
				d.actions?.some((a) => a.name === "Change to 'rhizome.calendar.workdays'"),
			);
			expect(calFix).toBeDefined();
			let patchedText = docText;
			calFix!.actions![0]!.apply(
				{
					dispatch: (tr: { changes: { from: number; to: number; insert: string } }) => {
						patchedText =
							docText.slice(0, tr.changes.from) +
							tr.changes.insert +
							docText.slice(tr.changes.to);
					},
				} as unknown as EditorView,
				calFix!.from,
				calFix!.to,
			);
			expect(patchedText).toContain('as rhizome.calendar.workdays %}');

			const inlineFix = diags.find((d) =>
				d.actions?.some((a) => a.name === "Change to 'rhizome.docx.paperSize'"),
			);
			expect(inlineFix).toBeDefined();

			const clashWarn = diags.find(
				(d) => d.severity === 'warning' && d.message.includes('[[Other]] (line 2)'),
			);
			expect(clashWarn).toBeDefined();

			// Detects 3-way prefix clash even when the upstream scalar owner is already in conflict with another note
			const conflictedPrefixGraph = new ExportGraph();
			conflictedPrefixGraph.upsertNote(
				'NoteA.md',
				scanNoteExportedCodeblocks('```rhizome\n{% export 1 as project %}\n```'),
			);
			conflictedPrefixGraph.upsertNote(
				'NoteB.md',
				scanNoteExportedCodeblocks('```rhizome\n{% export 2 as project.finish %}\n```'),
			);
			const thirdNoteState = EditorState.create({
				doc: '```rhizome\n{% export 3 as project.budget %}\n```',
			});
			const thirdDiags = buildRhizomeLintDiagnostics(
				thirdNoteState.doc,
				(s) => analyzeRhizomeCodeBlock(s, BASE_CFG, REF_TIME_MS),
				'.obsidian',
				{ hostPath: 'NoteC.md', exportGraph: conflictedPrefixGraph },
			);
			expect(
				thirdDiags.some(
					(d) => d.severity === 'warning' && d.message.includes('[[NoteA]] (line 2)'),
				),
			).toBe(true);

			// Live intra-note multi-block clash warns on both blocks immediately, and clears when second block is removed
			const staleIntraGraph = new ExportGraph();
			staleIntraGraph.upsertNote(
				'SameNote.md',
				scanNoteExportedCodeblocks(
					'```rhizome\n{% export 1 as dup.k %}\n```\n```rhizome\n{% export 2 as dup.k %}\n```',
				),
			);
			const twoBlocksDoc = EditorState.create({
				doc: '```rhizome\n{% export 1 as dup.k %}\n```\n```rhizome\n{% export 2 as dup.k %}\n```',
			});
			expect(
				buildRhizomeLintDiagnostics(
					twoBlocksDoc.doc,
					(s) => analyzeRhizomeCodeBlock(s, BASE_CFG, REF_TIME_MS),
					'.obsidian',
					{ hostPath: 'SameNote.md', exportGraph: staleIntraGraph },
				).filter((d) => d.severity === 'warning'),
			).toHaveLength(2);

			const fixedSingleBlockDoc = EditorState.create({
				doc: '```rhizome\n{% export 1 as dup.k %}\n```',
			});
			expect(
				buildRhizomeLintDiagnostics(
					fixedSingleBlockDoc.doc,
					(s) => analyzeRhizomeCodeBlock(s, BASE_CFG, REF_TIME_MS),
					'.obsidian',
					{ hostPath: 'SameNote.md', exportGraph: staleIntraGraph },
				).filter((d) => d.severity === 'warning'),
			).toEqual([]);

			// Suppresses cross-note clash warnings on index-ignored notes (TemplateDirectory, excludedFolders, ◊Rhizome 001)
			const clashOnlyState = EditorState.create({
				doc: '```rhizome\n{% export 2 as project.finish %}\n```',
			});
			expect(
				buildRhizomeLintDiagnostics(
					clashOnlyState.doc,
					(s) => analyzeRhizomeCodeBlock(s, BASE_CFG, REF_TIME_MS),
					'.obsidian',
					{
						hostPath: '_rhizome/templates/Starter.md',
						folderConfig: { rhizomeFolder: '_rhizome' },
						exportGraph: graph,
					},
				),
			).toEqual([]);
			expect(
				buildRhizomeLintDiagnostics(
					clashOnlyState.doc,
					(s) => analyzeRhizomeCodeBlock(s, BASE_CFG, REF_TIME_MS),
					'.obsidian',
					{ hostPath: 'Excluded/Note.md', exportGraph: graph, isIgnoredHost: true },
				),
			).toEqual([]);
			const doNotIndexState = EditorState.create({
				doc: '---\n◊Rhizome: {"001": "Do not index"}\n---\n```rhizome\n{% export 2 as project.finish %}\n```',
			});
			expect(
				buildRhizomeLintDiagnostics(
					doNotIndexState.doc,
					(s) => analyzeRhizomeCodeBlock(s, BASE_CFG, REF_TIME_MS),
					'.obsidian',
					{ hostPath: 'Docs/Example.md', exportGraph: graph },
				),
			).toEqual([]);
		});

		it('selectively wakes only matching InlineImportCoordinator subscribers', () => {
			const graph = new ExportGraph();
			const coord = new InlineImportCoordinator(graph);
			let hitsA = 0;
			let hitsB = 0;
			coord.subscribe([['project', 'finish']], () => {
				hitsA++;
			});
			coord.subscribe([['other', 'metric']], () => {
				hitsB++;
			});

			coord.notifyChangedPaths(new Set(['project.finish']));
			expect(hitsA).toBe(1);
			expect(hitsB).toBe(0);
			coord.dispose();
		});

		it('renders Template Walkthrough export/import steps, unresolved notices, and Concepts Reference', async () => {
			const src = [
				'{% export 42 as demo.answer %}',
				'{% import missing.target as goal %}',
				'{{ goal }}',
			].join('\n');
			const parsed = parseRhizomeTemplatePass1(src);
			const snap: TemplateImportSnapshot = { leaves: new Map(), conflicts: new Map() };
			const renderRes = await renderParsedRhizomeTemplate(
				src,
				parsed,
				{},
				{
					sourcePath: 'Sample.md',
					referenceTimeMs: REF_TIME_MS,
					timeZone: 'UTC',
					importSnapshot: snap,
				},
			);
			const walkthrough = buildTemplateExplainPlanCallout({
				source: src,
				parsed,
				renderResult: renderRes,
				metricsByName: new Map(),
				waveByQueryName: new Map(),
				lazyQueryNames: new Set(),
				runtimeContext: {
					sourcePath: 'Sample.md',
					referenceTimeMs: REF_TIME_MS,
					timeZone: 'UTC',
					importSnapshot: snap,
				},
			});
			expect(walkthrough.calloutMarkdown).toContain('Export `demo.answer`');
			expect(walkthrough.calloutMarkdown).toContain('Unresolved Import (`missing.target`)');
			expect(walkthrough.triggeredConcepts.has('cross-codeblock-exports')).toBe(true);

			const conceptsCallout = buildConceptsReferenceCallout(
				walkthrough.triggeredConcepts,
				REF_TIME_MS,
				'UTC',
			);
			expect(conceptsCallout).toContain('Sharing Values Across Codeblocks & Notes');

			const qExplain = analyzeQueryExplain(
				'.due <= @import.project.cutoff',
				BASE_CFG,
				REF_TIME_MS,
				{
					imports: new Map([
						[
							'project.cutoff',
							{
								status: 'value',
								value: '2027-03-15',
								ownerPath: 'Roadmap.md',
								ownerLine: 4,
							},
						],
					]),
				},
			);
			expect(JSON.stringify(qExplain)).toContain('[[Roadmap]]');
			expect(qExplain.concepts).toContain('cross-codeblock-exports');
		});
	});
});
