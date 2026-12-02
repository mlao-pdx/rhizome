import { describe, expect, it } from 'vitest';
import {
	analyzeQueryExplain,
	buildRegex101Url,
	formatDateIntervalWindow,
	formatSourceCaretSnippet,
	initEngineConfig,
	resolvePropertyTypeWithOrigin,
	type EngineConfig,
	type ResolvedEngineConfig,
} from '../../src/core/search';
import {
	buildConceptsReferenceCallout,
	escapeExplainProse,
	prefixCalloutBodyLines,
	wrapCodeFenceLines,
} from '../../src/core/templates';

const REF_TIME_MS = Date.parse('2026-10-22T15:30:00.000Z');
const SPAN = Object.freeze({ startOffset: 0, endOffset: 7, startLine: 1, startColumn: 1 });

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

describe('Query Explain Analysis & Callout Rendering', () => {
	it('resolves property type origins, regex101 links, interval windows, and caret snippets', () => {
		const cfg = makeConfig();
		expect(resolvePropertyTypeWithOrigin('file.modified', cfg.propertyTypes).origin).toBe(
			'virtual',
		);
		expect(resolvePropertyTypeWithOrigin('priority', cfg.propertyTypes).origin).toBe(
			'configured',
		);
		expect(resolvePropertyTypeWithOrigin('unregistered', cfg.propertyTypes).origin).toBe(
			'default',
		);

		expect(buildRegex101Url('^todo$', 'im')).toContain('regex=%5Etodo%24&flags=im');

		const interval = {
			start: Date.parse('2026-10-22T04:00:00.000Z'),
			end: Date.parse('2026-10-23T04:00:00.000Z'),
			grain: 'day' as const,
			raw: '@today',
		};
		const eqWin = formatDateIntervalWindow(interval, '==', 'America/New_York');
		expect(eqWin.inequality).toBe('D.start >= Q.start && D.end <= Q.end');

		expect(formatSourceCaretSnippet('.status == nil', SPAN)).toBe('1 | ‼️.status‼️ == nil');
		expect(escapeExplainProse('![img](https://evil.example)')).toBe(
			'\\![img]\\(https://evil.example)',
		);
		expect(prefixCalloutBodyLines(['line 1', ''])).toEqual(['> line 1', '>']);
		expect(wrapCodeFenceLines('```inner```', 'rhizome')).toHaveLength(3);
	});

	it('renders 4VL epistemic states, .(Classifier) details, correlated blocks, and search(...) concept cards', () => {
		const cfg = makeConfig();
		const query = [
			'not (.due <= @today)',
			'and .(Frodo > (Inciting Incident | Hero Moment)) is not null',
			'and tasks { status == "open" and priority == "high" }',
			'and search("synaptic*", #neuro, near: 6, fuzzy: 1)',
			'and links ->1..2 @query.goals',
		].join(' ');

		const analysis = analyzeQueryExplain(query, cfg, REF_TIME_MS, {
			knownQueryNames: new Set(['goals']),
		});
		expect(analysis.executable).toBe(true);
		expect(analysis.concepts.has('epistemic-4vl')).toBe(true);
		expect(analysis.concepts.has('classifier-selectors')).toBe(true);
		expect(analysis.concepts.has('prose-search')).toBe(true);
		expect(analysis.concepts.has('temporal-intervals')).toBe(true);
		expect(analysis.concepts.has('graph-traversal')).toBe(true);
		expect(analysis.concepts.has('cross-query-waves')).toBe(true);

		const bulletsText = analysis.astBullets.join('\n');
		expect(bulletsText).toContain('4VL `not`');
		expect(bulletsText).toContain('VACUOUS');
		expect(bulletsText).toContain('2 outcome(s)');
		expect(bulletsText).toContain('existential block over `tasks`');
		expect(bulletsText).toContain('near window ≤ 6 tokens');
		expect(bulletsText).toContain('Levenshtein fuzzy ≤ 1');

		const conceptsCallout = buildConceptsReferenceCallout(
			analysis.concepts,
			REF_TIME_MS,
			cfg.timeZone,
		);
		expect(conceptsCallout).toContain('Epistemic 4-Valued Logic');
		expect(conceptsCallout).toContain('Classifier Selectors');
		expect(conceptsCallout).toContain('Positional Block-Aligned Prose Search');
	});
});
