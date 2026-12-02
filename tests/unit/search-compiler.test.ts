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

	it('validates @this.(Classifier) and @query.<name> references and emits linter warnings/hints', () => {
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

		const okThis = compileQuery('.score >= @this.(score > target)', config, REF_MS, hostDoc);
		expect(okThis.executable).toBe(true);
		expect(okThis.diagnostics).toEqual([]);

		const warnMissing = compileQuery(
			'.score == @this.(score > missing)',
			config,
			REF_MS,
			hostDoc,
		);
		expect(warnMissing.executable).toBe(true);
		expect(warnMissing.diagnostics.map((d) => d.code)).toContain('WARN_MISSING_THIS_VALUE');

		const warnMismatch = compileQuery(
			'.score == @this.(status > work)',
			config,
			REF_MS,
			hostDoc,
		);
		expect(warnMismatch.executable).toBe(true);
		expect(warnMismatch.diagnostics.map((d) => d.code)).toContain('WARN_THIS_TYPE_MISMATCH');

		const unkQuery = compileQuery(
			'links -> @query.missing',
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
});
