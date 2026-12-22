import { describe, expect, it } from 'vitest';
import {
	compileQuery,
	initEngineConfig,
	normalizeObsidianMetadata,
	type ResolvedEngineConfig,
} from '../../src/core/search';

const REF_MS = Date.parse('2026-10-22T15:30:00.000Z');

function makeConfig(): ResolvedEngineConfig {
	const res = initEngineConfig({
		timeZone: 'America/New_York',
		propertyTypes: {
			score: 'number',
			rating: 'number',
			due: 'date',
			meeting: 'datetime',
			done: 'checkbox',
			status: 'text',
			tags_custom: 'multitext',
		},
	});
	if (!res.ok) throw new Error('Config failed');
	return res.config;
}

describe('Liquid-Harmonized Query Compiler, Validator & Linter', () => {
	const config = makeConfig();

	it('lowers == null and == "" on text to epistemic null while rejecting == "" on non-text properties', () => {
		for (const q of [
			'.status == null',
			'.status != null',
			'.status == ""',
			'.status != ""',
			'.score == null',
			'.due != null',
			'.done == null',
		]) {
			const r = compileQuery(q, config, REF_MS);
			expect(r.executable, q).toBe(true);
		}

		for (const badEmpty of ['.score == ""', '.due == ""', '.meeting != ""', '.done == ""']) {
			const r = compileQuery(badEmpty, config, REF_MS);
			expect(r.executable, badEmpty).toBe(false);
			expect(r.diagnostics.map((d) => d.code)).toContain('ERROR_TYPE_MISMATCH');
		}
	});

	it('validates matches /regex/imsu and rejects conflicting types on value-compared .(a | b) alternates', () => {
		expect(compileQuery('.status matches /^done$/i', config, REF_MS).executable).toBe(true);
		expect(compileQuery('.status matches /^done$/g', config, REF_MS).executable).toBe(false);
		expect(compileQuery('.score matches /^10$/', config, REF_MS).executable).toBe(false);
		expect(compileQuery('.status == /^done$/', config, REF_MS).executable).toBe(false);

		// Compatible numeric alternates `. (score | rating) >= 4` succeed
		expect(compileQuery('.(score | rating) >= 4', config, REF_MS).executable).toBe(true);

		// Incompatible `number` vs `date` alternates fail on value comparison, but succeed on `is present`!
		const conflict = compileQuery('.(score | due) >= 4', config, REF_MS);
		expect(conflict.executable).toBe(false);
		expect(conflict.diagnostics.map((d) => d.code)).toContain('ERROR_TYPE_MISMATCH');

		expect(compileQuery('.(score | due) is present', config, REF_MS).executable).toBe(true);
		expect(compileQuery('.(score | due)', config, REF_MS).executable).toBe(true);
	});

	it('validates 20-field tasks subfields, duration arithmetic, boolean cancelled/blocked, and priority enum ordering in Pass 1', () => {
		for (const validTaskQuery of [
			'tasks { not done and not cancelled and blocked }',
			'tasks.cancelled == true',
			'tasks.blocked == false',
			'tasks { planned overlaps @thisweek and started is null }',
			'tasks { ended > due and modified is null }',
			'tasks.duration >= 3d',
			'tasks { duration / 1d > 3 }',
			'tasks { effort >= 2d or effort > 3 }',
			'tasks.recurrence contains "week"',
			'tasks { priority >= "high" }',
			'tasks.priority < "normal"',
			'tasks.priority == "bogus-allowed-on-eq"',
		]) {
			const res = compileQuery(validTaskQuery, config, REF_MS);
			expect(res.executable, validTaskQuery).toBe(true);
		}

		for (const invalidPriorityOrdering of [
			'tasks.priority >= "urgent"',
			'tasks { priority < "critical" }',
			'"urgent" <= tasks.priority',
		]) {
			const bad = compileQuery(invalidPriorityOrdering, config, REF_MS);
			expect(bad.executable, invalidPriorityOrdering).toBe(false);
			expect(bad.diagnostics.map((d) => d.code)).toContain('ERROR_TYPE_MISMATCH');
		}
	});

	it('validates this.(Classifier) and query.<name> references and emits linter warnings/hints', () => {
		const hostDoc = normalizeObsidianMetadata(
			{
				path: 'Host.md',
				basename: 'Host',
				stat: { ctime: REF_MS, mtime: REF_MS, size: 100 },
			},
			{
				frontmatter: {
					'score > target': 10,
					'status > work': 'NotANumber',
				},
			},
			config,
		);

		const okThis = compileQuery('.score >= this.(score > target)', config, REF_MS, hostDoc);
		expect(okThis.executable).toBe(true);
		expect(okThis.diagnostics).toEqual([]);

		const warnMissing = compileQuery(
			'.score == this.(score > missing)',
			config,
			REF_MS,
			hostDoc,
		);
		expect(warnMissing.executable).toBe(true);
		expect(warnMissing.diagnostics.map((d) => d.code)).toContain('WARN_MISSING_THIS_VALUE');

		const warnMismatch = compileQuery(
			'.score == this.(status > work)',
			config,
			REF_MS,
			hostDoc,
		);
		expect(warnMismatch.executable).toBe(true);
		expect(warnMismatch.diagnostics.map((d) => d.code)).toContain('WARN_THIS_TYPE_MISMATCH');

		const unkQuery = compileQuery(
			'links -> query.missing',
			config,
			REF_MS,
			null,
			new Set(['known']),
		);
		expect(unkQuery.executable).toBe(false);
		expect(unkQuery.diagnostics.map((d) => d.code)).toContain('ERROR_UNKNOWN_QUERY_REF');

		// Linter diagnostics
		const contradiction = compileQuery(
			'file.extension == "md" and file.extension == "txt"',
			config,
			REF_MS,
		);
		expect(contradiction.executable).toBe(true);
		expect(contradiction.diagnostics.map((d) => d.code)).toContain(
			'WARN_SINGLE_VALUE_CONTRADICTION',
		);

		const ambig = compileQuery('#a and #b or #c', config, REF_MS);
		expect(ambig.executable).toBe(true);
		expect(ambig.diagnostics.map((d) => d.code)).toContain('HINT_AMBIGUOUS_PRECEDENCE');

		const neqHint = compileQuery('.status != "done"', config, REF_MS);
		expect(neqHint.executable).toBe(true);
		expect(neqHint.diagnostics.map((d) => d.code)).toContain('HINT_PROP_NEQ_EXISTENCE');
	});

	it('type-checks Date - Date, duration algebra, and 9-unit shifts in Pass 1 while rejecting invalid dimensional mixes', () => {
		for (const q of [
			'.score * 2 > 10',
			'(.score / .rating) * 100 >= 80',
			'.due <= @today + 3w',
			'.due == @today - 2d + 1w',
			'.meeting >= @now - 30m',
			'.meeting <= @now + 500ms',
			'.due == 2026 - 1y',
			'.due - .meeting > 7d',
			'@today - .due > 7d',
			'.unassigned_due - @today > 7d',
			'.unassigned_due - .unassigned_start >= 1mo',
			'file.modified - file.created > 7d',
			'(.due - .meeting) / 1d >= 7',
			'(this.properties.storyDate - .born) / 1y >= 25',
			'3w * 2 == 6w',
			'2 * 3w == 6w',
			'6w / 2 == 3w',
		]) {
			const res = compileQuery(q, config, REF_MS);
			expect(res.executable, `${q}: ${JSON.stringify(res.diagnostics)}`).toBe(true);
		}

		// Invalid dimensional mixes fail Pass 1 with ERROR_INVALID_OPERATOR_FOR_TYPE
		for (const badDim of [
			'3w * 2d == 6w',
			'10 / 2d == 5',
			'7d % 2 == 1d',
			'10 % 2d == 0',
			'7d - @today == .due',
			'7d + 3 == 10d',
			'@today == 3w',
			'.status == 3w',
			'.done == 3w',
			'.status contains 3w',
			'3w matches /3/',
		]) {
			const res = compileQuery(badDim, config, REF_MS);
			expect(res.executable, badDim).toBe(false);
			expect(
				res.diagnostics.map((d) => d.code),
				badDim,
			).toContain('ERROR_INVALID_OPERATOR_FOR_TYPE');
		}

		// Unitless shift on temporal expression fails Pass 1 with unit hint
		const unitlessShift = compileQuery('@today + 7 == .due', config, REF_MS);
		expect(unitlessShift.executable).toBe(false);
		expect(unitlessShift.diagnostics[0]?.code).toBe('ERROR_INVALID_OPERATOR_FOR_TYPE');
		expect(unitlessShift.diagnostics[0]?.hint).toContain('7d');

		// Standalone duration comparison against static number fails Pass 1
		const rawDurCmp = compileQuery('.score == 3w', config, REF_MS);
		expect(rawDurCmp.executable).toBe(false);
		expect(rawDurCmp.diagnostics[0]?.code).toBe('ERROR_INVALID_OPERATOR_FOR_TYPE');
	});
});
