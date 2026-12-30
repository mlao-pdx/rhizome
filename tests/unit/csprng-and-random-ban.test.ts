import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { auditCodeHealth } from '../../scripts/check-code-health.mjs';
import { createBoundedCsprng } from '../../src/core/uncertain';

describe('Web Crypto CSPRNG (@core/uncertain/csprng.ts) & Math.random ban (Spec §4.6.3, Arch §4.1)', () => {
	const tempDirs: string[] = [];

	function makeTempRepo(files: Readonly<Record<string, string>>): string {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rhizome-csprng-health-'));
		tempDirs.push(root);
		for (const [rel, content] of Object.entries(files)) {
			const abs = path.join(root, rel);
			fs.mkdirSync(path.dirname(abs), { recursive: true });
			fs.writeFileSync(abs, content, 'utf8');
		}
		return root;
	}

	afterEach(() => {
		for (const dir of tempDirs.splice(0, tempDirs.length)) {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it('produces deterministic unbiased draws, refills across buffer boundaries, and supports pickIndex / sampleWithReplacement / sampleWithoutReplacement', () => {
		let refillCalls = 0;
		let counter = 1;
		const rng = createBoundedCsprng((buf) => {
			refillCalls++;
			for (let i = 0; i < buf.length; i++) {
				// Deterministic LCG word stream
				counter = (Math.imul(counter, 1664525) + 1013904223) >>> 0;
				buf[i] = counter;
			}
		});

		for (let i = 0; i < 40; i++) {
			const idx = rng.pickIndex(7);
			expect(Number.isInteger(idx)).toBe(true);
			expect(idx).toBeGreaterThanOrEqual(0);
			expect(idx).toBeLessThan(7);
		}
		expect(refillCalls).toBeGreaterThanOrEqual(3);

		const pool = ['alpha', 'beta', 'gamma', 'delta', 'epsilon'];
		const withoutRep = rng.sampleWithoutReplacement(pool, 3);
		expect(withoutRep).toHaveLength(3);
		expect(new Set(withoutRep).size).toBe(3);
		for (const item of withoutRep) {
			expect(pool).toContain(item);
		}

		// Clamps gracefully when count > pool.length without mutating input pool:
		const poolCopy = [...pool];
		const clamped = rng.sampleWithoutReplacement(pool, 99);
		expect(clamped).toHaveLength(pool.length);
		expect([...clamped].sort()).toEqual([...pool].sort());
		expect(pool).toEqual(poolCopy);

		const withRep = rng.sampleWithReplacement(['x', 'y'], 12);
		expect(withRep).toHaveLength(12);
		for (const item of withRep) {
			expect(['x', 'y']).toContain(item);
		}
		expect(rng.sampleWithReplacement([], 5)).toEqual([]);
		expect(rng.sampleWithoutReplacement([], 5)).toEqual([]);
		expect(rng.sampleWithReplacement(['x'], 0)).toEqual([]);
	});

	it('rejects Lemire bias-zone words cleanly so non-power-of-two bounds remain exact', () => {
		// Force bound = 3: TWO_POW_32 % 3 === 1, so threshold = 1.
		// Word 0 produces m = 0 * 3 = 0, l = 0 < 1 (rejected!), next word 0x8000_0000 -> floor(1.5) = 1.
		const scripted = [0, 0x8000_0000];
		let pos = 0;
		const rng = createBoundedCsprng((buf) => {
			for (let i = 0; i < buf.length; i++) {
				buf[i] = scripted[pos] ?? 0xffff_ffff;
				pos++;
			}
		});
		expect(rng.nextBoundedInt(3)).toBe(1);
	});

	it('enforces Math.random ban in check-code-health.mjs and eslint.config.mts across src/**', () => {
		const cleanRepo = makeTempRepo({
			'src/core/clean-rng.ts': 'export const ok = 42;\n',
			'eslint.config.mts': [
				'export default [',
				"  { files: ['src/**/*.ts'], rules: {",
				"    'no-restricted-globals': ['error', { name: 'localStorage' }],",
				"    'no-restricted-properties': ['error', { object: 'window', property: 'localStorage' }, { object: 'globalThis', property: 'localStorage' }, { object: 'Math', property: 'random' }],",
				'  } },',
				"  { files: ['src/core/**/*.ts', 'src/ports/**/*.ts'], rules: {} },",
				'];',
				'',
			].join('\n'),
		});
		expect(
			auditCodeHealth({
				repoRoot: cleanRepo,
				legacyFileCeilings: {},
				structuralExemptions: {},
				moduleStateAllowlist: new Set(),
			}).ok,
		).toBe(true);

		const badRepo = makeTempRepo({
			'src/core/bad-rng.ts': [
				'export const roll = () => Math.random();',
				'// Math.random() in a comment is ignored',
				'export const str = "Math.random() in string is ignored";',
				'',
			].join('\n'),
			'eslint.config.mts': [
				'export default [',
				"  { files: ['src/**/*.ts'], rules: {} },",
				"  { files: ['src/core/**/*.ts', 'src/ports/**/*.ts'], rules: {} },",
				'];',
				'',
			].join('\n'),
		});

		const res = auditCodeHealth({
			repoRoot: badRepo,
			legacyFileCeilings: {},
			structuralExemptions: {},
			moduleStateAllowlist: new Set(),
		});
		expect(res.ok).toBe(false);
		expect(res.violations.some((v) => v.rule === 'insecure-prng' && v.line === 1)).toBe(true);
		expect(
			res.violations.filter(
				(v) => v.file === 'src/core/bad-rng.ts' && v.rule === 'insecure-prng',
			),
		).toHaveLength(1);
		expect(
			res.violations.some(
				(v) => v.file === 'eslint.config.mts' && v.message.includes('Math.random'),
			),
		).toBe(true);
	});
});
