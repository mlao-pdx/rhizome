import { describe, expect, it } from 'vitest';
import {
	analyzeQueryExplain,
	buildRegex101Url,
	describeClassifierPhrase,
	EXPLAIN_CONCEPT_ORDER,
	formatDateIntervalWindow,
	formatPropertyTypeOriginPhrase,
	formatSourceCaretSnippet,
	initEngineConfig,
	resolvePropertyTypeWithOrigin,
	type EngineConfig,
	type ResolvedEngineConfig,
} from '../../src/core/search';
import {
	buildConceptsReferenceCallout,
	buildQueryExplainCallouts,
	escapeExplainProse,
	formatExplainList,
	formatLineNumberedCodeFence,
	prefixCalloutBodyLines,
	wrapCodeFenceLines,
} from '../../src/core/templates';

const REF_TIME_MS = Date.parse('2026-10-22T15:30:00.000Z');
const SPAN = Object.freeze({ startOffset: 0, endOffset: 7, startLine: 1, startColumn: 1 });
const FORBIDDEN_JARGON_RE =
	/4VL|2VL|Open-World|Closed-World|\bVACUOUS\b|\bINVALID\b|FALSE dominates|TRUE dominates|\(@\+\d+\)|\[\^\d+\]/;

function makeConfig(overrides?: Partial<EngineConfig>): ResolvedEngineConfig {
	const res = initEngineConfig({
		timeZone: 'America/New_York',
		propertyTypes: {
			priority: 'number',
			due: 'date',
			updated: 'datetime',
			done: 'checkbox',
			status: 'text',
			reviewers: 'multitext',
		},
		...overrides,
	});
	if (!res.ok) throw new Error('Expected valid config');
	return res.config;
}

describe('Query Explain Analysis, Plain-Language Phrasing & Nested Concepts', () => {
	it('resolves all 4 property type origins (virtual, configured, frontmatter, default), classifier key-before-context phrasing, and 10+ list indentation', () => {
		const cfg = makeConfig();
		const fmTypes = { custom_fm: 'number' as const };
		const virt = resolvePropertyTypeWithOrigin('file.modified', cfg.propertyTypes, fmTypes);
		const conf = resolvePropertyTypeWithOrigin('priority', cfg.propertyTypes, fmTypes);
		const fm = resolvePropertyTypeWithOrigin('custom_fm', cfg.propertyTypes, fmTypes);
		const def = resolvePropertyTypeWithOrigin('unregistered', cfg.propertyTypes, fmTypes);

		expect(virt.origin).toBe('virtual');
		expect(conf.origin).toBe('configured');
		expect(fm.origin).toBe('frontmatter');
		expect(def.origin).toBe('default');
		expect(formatPropertyTypeOriginPhrase(conf)).toBe('configured as `number` in Obsidian');
		expect(formatPropertyTypeOriginPhrase(fm)).toBe('type `number` from frontmatter');
		expect(formatPropertyTypeOriginPhrase(def, 'number')).toBe(
			'assessed automatically per value as `number`',
		);

		// Classifier Algebra.md §5: first segment before `>` is key, subsequent segments are ordered contexts
		expect(describeClassifierPhrase('Frodo > Climax')).toBe(
			'the `.Frodo` property under context `Climax`',
		);
		expect(describeClassifierPhrase('* > Climax')).toBe(
			'any property recorded under context `Climax`',
		);
		expect(describeClassifierPhrase('Frodo > Act 3 > Climax')).toBe(
			'the `.Frodo` property under contexts `Act 3` → `Climax` (in order)',
		);

		expect(buildRegex101Url('^todo$', 'im')).toContain('regex=%5Etodo%24&flags=im');
		const eqWin = formatDateIntervalWindow(
			{
				start: Date.parse('2026-10-22T04:00:00.000Z'),
				end: Date.parse('2026-10-23T04:00:00.000Z'),
				grain: 'day',
				raw: '@today',
			},
			'==',
			'America/New_York',
		);
		expect(eqWin.inequality).toBe('D.start === Q.start && D.end === Q.end');

		const inWin = formatDateIntervalWindow(
			{
				start: Date.parse('2026-10-22T04:00:00.000Z'),
				end: Date.parse('2026-10-23T04:00:00.000Z'),
				grain: 'day',
				raw: '@today',
			},
			'in',
			'America/New_York',
		);
		expect(inWin.inequality).toBe('D.start >= Q.start && D.end <= Q.end');

		expect(formatSourceCaretSnippet('.status == nil', SPAN)).toBe('1 | ‼️.status‼️ == nil');
		expect(escapeExplainProse('![img](https://evil.example)')).toBe(
			'\\![img]\\(https://evil.example)',
		);
		expect(prefixCalloutBodyLines(['line 1', ''])).toEqual(['> line 1', '>']);
		expect(wrapCodeFenceLines('```inner```', 'rhizome')).toHaveLength(3);

		// 10+ items align child blocks at 4 spaces (`10. `) vs 3 spaces (`1. `)
		const tenItems = Array.from({ length: 10 }, (_, idx) => ({
			lead: `Step ${idx + 1}`,
			...(idx === 0 || idx === 9
				? {
						blocks: [
							{ kind: 'code' as const, snippet: 'x = 1', language: 'liquid' },
							{ kind: 'paragraph' as const, text: '**Fix**: Update value.' },
						],
					}
				: {}),
		}));
		const renderedTen = formatExplainList(tenItems, true, '');
		expect(renderedTen).toContain('1. Step 1');
		expect(renderedTen).toContain('   ```liquid');
		expect(renderedTen).toContain('   **Fix**: Update value.');
		expect(renderedTen).toContain('10. Step 10');
		expect(renderedTen).toContain('    ```liquid');
		expect(renderedTen).toContain('    **Fix**: Update value.');

		// 10-line query code right-aligns 1-digit line numbers
		const tenLineFence = formatLineNumberedCodeFence(
			Array.from({ length: 10 }, (_, i) => `#t${i + 1}`).join('\n'),
			'rhizome-query',
			'',
		);
		expect(tenLineFence[1]).toBe(' 1 | #t1');
		expect(tenLineFence[10]).toBe('10 | #t10');
	});

	it('renders plain-language How Notes Match steps, search(...) filler-word slots, pre-folded windows, and nested > > [!info]- Concepts Reference cards with zero jargon', () => {
		const cfg = makeConfig();
		const query = [
			'not (.due <= @today)',
			'and .(Frodo > Climax) >= 4',
			'and .custom_fm >= 10',
			'and tasks { status == "open" and priority == "high" }',
			'and search("the art of the deal", near: 8)',
			'and search("synaptic*", #neuro, near: 6, fuzzy: true)',
			'and @today == .due',
			'and links ->1..2 query.goals',
		].join('\n');

		const analysis = analyzeQueryExplain(query, cfg, REF_TIME_MS, {
			knownQueryNames: new Set(['goals']),
			frontmatterTypes: { custom_fm: 'number' },
		});
		expect(analysis.executable).toBe(true);
		expect(analysis.concepts.has('epistemic-4vl')).toBe(true);
		expect(analysis.concepts.has('classifier-selectors')).toBe(true);
		expect(analysis.concepts.has('prose-search')).toBe(true);
		expect(analysis.concepts.has('temporal-intervals')).toBe(true);
		expect(analysis.concepts.has('graph-traversal')).toBe(true);
		expect(analysis.concepts.has('cross-query-waves')).toBe(true);

		const bulletsText = analysis.astBullets.join('\n');
		expect(bulletsText).not.toMatch(FORBIDDEN_JARGON_RE);
		expect(bulletsText).toContain('**Must not match (`not`)**');
		expect(bulletsText).toContain('the `.Frodo` property under context `Climax`');
		expect(bulletsText).toContain('(assessed automatically per value as `number`)');
		expect(bulletsText).toContain('(type `number` from frontmatter)');
		expect(bulletsText).toContain('Matches when at least `1` item in `tasks` satisfies:');
		expect(bulletsText).toContain(
			'Matches `1` ignored filler-word slot (`"the"`), followed by whole word `"art"`, followed `3` words later (after `2` ignored filler-word slots for `"of the"`) by whole word `"deal"`',
		);
		expect(bulletsText).toContain('within a `6`-word span; `fuzzy: true` typo tolerance');
		expect(bulletsText).toContain('**Window containment `@today == .due`**');
		expect(bulletsText).toContain('in `1` to `2` steps (along cycle-free links)');

		const calloutsRes = buildQueryExplainCallouts({
			queries: [
				{
					name: 'goals',
					query: '#goal',
					cutoff: 5_000,
					explicitCutoff: false,
					headerSpan: SPAN,
					bodySpan: SPAN,
					fullSpan: SPAN,
					file: null,
				},
				{
					name: 'scenes',
					query: `\n${query}\n`,
					cutoff: 5_000,
					explicitCutoff: false,
					headerSpan: SPAN,
					bodySpan: SPAN,
					fullSpan: SPAN,
					file: null,
				},
			],
			resolvedConfig: cfg,
			referenceTimeMs: REF_TIME_MS,
			isNewNoteMode: false,
			metricsByName: new Map([
				[
					'goals',
					{
						matchedCount: 4,
						sampledCount: 4,
						baseStrideCount: 4,
						referentialTopUpCount: 0,
						downsampled: false,
						effectiveCutoff: 5_000,
						cutoffBound: false,
						exceedsProductionCutoff: false,
					},
				],
				[
					'scenes',
					{
						matchedCount: 540,
						sampledCount: 100,
						baseStrideCount: 75,
						referentialTopUpCount: 25,
						downsampled: true,
						effectiveCutoff: 5_000,
						cutoffBound: false,
						exceedsProductionCutoff: false,
					},
				],
			]),
			frontmatterTypes: { custom_fm: 'number' },
		});

		const qCallout = calloutsRes.callouts[1]!;
		expect(qCallout).toContain(
			'> [!warning]- Query `scenes` — sampled 100 of 540 notes · 1 query warning',
		);
		expect(qCallout).toContain('> - **Defined**: Line 1 of this codeblock');
		expect(qCallout).toContain(
			'> - **Timing**: Runs before the template (after `query.goals`)',
		);
		expect(qCallout).toContain(
			'> - **Results**: Matched `540` notes · Sampled `100` notes (`75` evenly spaced notes + `25` linked notes; limit: `5,000` default)',
		);
		expect(qCallout).toContain(
			'> - **Date & Time Reference**: `2026-10-22 11:30:00` in `America/New_York`',
		);
		expect(qCallout).toContain('> **Query Code**');
		expect(qCallout).toContain('> 1 | not (.due <= @today)');
		expect(qCallout).toContain('> **How Notes Match**');
		expect(qCallout).toContain('> **Things to Check**');
		expect(qCallout).not.toMatch(FORBIDDEN_JARGON_RE);

		const allConcepts = new Set(EXPLAIN_CONCEPT_ORDER);
		const conceptsCallout = buildConceptsReferenceCallout(
			allConcepts,
			REF_TIME_MS,
			cfg.timeZone,
		);
		expect(conceptsCallout).toContain(
			`> [!abstract]- Concepts Reference (${String(EXPLAIN_CONCEPT_ORDER.length)} topics)`,
		);
		expect(conceptsCallout).toContain('> > [!info]- Missing, Empty & Unusable Property Values');
		expect(conceptsCallout).toContain(
			'> > [!info]- Contextual Properties (`.(Key > Context)`)',
		);
		expect(conceptsCallout).toContain('> > [!info]- Whole-Word Block Search (`search(...)`)');
		expect(conceptsCallout).toContain('> > [!info]- Date & Time Windows');
		expect(conceptsCallout).toContain('> > [!info]- Property Types & Value Assessment');
		expect(conceptsCallout).not.toMatch(FORBIDDEN_JARGON_RE);
		// Sibling nested cards must be separated by a single outer `>` line (never `> >\n> > [!info]-`)
		expect(conceptsCallout).not.toContain('> >\n> > [!info]-');
		expect(conceptsCallout).toContain('>\n> > [!info]- Contextual Properties');
	});
});
