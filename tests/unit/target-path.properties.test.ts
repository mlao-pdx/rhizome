import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	normalizeAndValidateTargetPath,
	TaggedTemplateDiagnosticError,
	TargetPathClaimRegistry,
} from '../../src/core/templates';
import { assertProperty } from '../support/assertProperty';

const ILLEGAL_CHAR_RE = /[\\:*?"<>|]/;

function hasAnyControlChar(s: string): boolean {
	for (let i = 0; i < s.length; i++) {
		const code = s.charCodeAt(i);
		if (code <= 0x1f || code === 0x7f) return true;
	}
	return false;
}

const safeSegmentArb = fc
	.tuple(
		fc.constantFrom('a', 'b', 'c', 'N', 'P', '2', '9', 'Note', 'Area', 'Sprint'),
		fc.stringMatching(/^[a-zA-Z0-9 _-]{0,10}$/),
		fc.constantFrom('a', 'b', '1', '2', 'x', 'z'),
	)
	.map(([head, mid, tail]) => `${head}${mid}${tail}`.trim());

const safeTargetPathArb = fc
	.tuple(
		fc.boolean(),
		fc.array(safeSegmentArb, { minLength: 1, maxLength: 4 }),
		fc.constantFrom('', '.md', '.MD'),
	)
	.map(([leadingSlash, segs, ext]) => `${leadingSlash ? '/' : ''}${segs.join('/')}${ext}`);

describe('target-path property invariants', () => {
	it('no traversal, leading slash, dot-segment, control/illegal char, configDir, or ◊Rhizome/logs path ever survives normalizeAndValidateTargetPath', async () => {
		const adversarialArb = fc.oneof(
			fc.string({ maxLength: 60 }),
			safeTargetPathArb,
			fc.tuple(safeSegmentArb, safeSegmentArb).map(([a, b]) => `${a}/../${b}`),
			fc.tuple(safeSegmentArb, safeSegmentArb).map(([a, b]) => `mock-config/${a}/${b}`),
			fc.tuple(safeSegmentArb, safeSegmentArb).map(([a, b]) => `.dotdir/${a}/${b}`),
			fc.tuple(safeSegmentArb).map(([a]) => `◊Rhizome/logs/${a}`),
			fc
				.tuple(
					safeSegmentArb,
					fc.constantFrom('\\', ':', '*', '?', '"', '<', '>', '|', '\n', '\0'),
				)
				.map(([a, bad]) => `Notes/${a}${bad}x`),
		);

		await assertProperty(
			'templates/target-path__safety-invariants',
			fc.property(adversarialArb, (candidate) => {
				const res = normalizeAndValidateTargetPath(candidate, { configDir: 'mock-config' });
				if (!res.ok) {
					expect(res.diagnostic.code).toBe('INVALID_TARGET_PATH');
					return;
				}
				const p = res.path;
				expect(p.length).toBeGreaterThan(3);
				expect(p.startsWith('/')).toBe(false);
				expect(p.endsWith('.md')).toBe(true);
				expect(p.includes('//')).toBe(false);
				expect(ILLEGAL_CHAR_RE.test(p)).toBe(false);
				expect(hasAnyControlChar(p)).toBe(false);
				const lower = p.toLowerCase();
				expect(lower.startsWith('mock-config/')).toBe(false);
				expect(lower.startsWith('◊rhizome/logs/')).toBe(false);
				for (const seg of p.split('/')) {
					expect(seg.length).toBeGreaterThan(0);
					expect(seg === '.' || seg === '..').toBe(false);
					expect(seg.startsWith('.')).toBe(false);
				}
			}),
			{ numRuns: 300 },
		);
	});

	it('TargetPathClaimRegistry guarantees pairwise case-insensitive uniqueness across K blocks and existing vault paths, plus intra-block idempotence', async () => {
		const existingArb = fc.array(
			safeTargetPathArb.map((raw) => {
				const v = normalizeAndValidateTargetPath(raw);
				return v.ok ? v.path : 'Existing.md';
			}),
			{ maxLength: 8 },
		);

		const blockHistoryArb = fc.array(
			fc.array(
				safeTargetPathArb.map((raw) => {
					const v = normalizeAndValidateTargetPath(raw);
					return v.ok ? v.path : 'Note.md';
				}),
				{ minLength: 1, maxLength: 4 },
			),
			{ minLength: 1, maxLength: 6 },
		);

		await assertProperty(
			'templates/target-path__collision-disjointness-and-idempotence',
			fc.property(existingArb, blockHistoryArb, (existingPaths, blocksHistory) => {
				const registry = new TargetPathClaimRegistry(existingPaths);
				const existingLower = new Set(existingPaths.map((p) => p.toLowerCase()));
				const finalClaims: string[] = [];

				for (let blockIdx = 0; blockIdx < blocksHistory.length; blockIdx++) {
					const calls = blocksHistory[blockIdx]!;
					let current = '';
					for (const requested of calls) {
						current = registry.claim(blockIdx, requested);
						// Re-claiming the resolved path within the same block is idempotent
						expect(registry.claim(blockIdx, current)).toBe(current);
					}
					finalClaims.push(current);
				}

				const seenFinalLower = new Set<string>();
				for (const claimed of finalClaims) {
					const lower = claimed.toLowerCase();
					expect(existingLower.has(lower)).toBe(false);
					expect(seenFinalLower.has(lower)).toBe(false);
					seenFinalLower.add(lower);
				}
			}),
			{ numRuns: 250 },
		);
	});

	it('guarantees intra-pass file/folder prefix conflict symmetry across create, if_missing, and occupyExact modes plus release restoration', async () => {
		const trickySegArb = fc.constantFrom(
			'Alpha',
			'alpha',
			'Note.md',
			'note.md',
			'Sub',
			'sub',
			'Leaf',
		);
		const opArb = fc.record({
			blockIdx: fc.integer({ min: 0, max: 4 }),
			mode: fc.constantFrom<'create' | 'if_missing' | 'occupy' | 'release'>(
				'create',
				'if_missing',
				'occupy',
				'release',
			),
			rawPath: fc
				.array(trickySegArb, { minLength: 1, maxLength: 3 })
				.map((segs) => segs.join('/')),
		});

		await assertProperty(
			'templates/target-path__file-folder-prefix-symmetry-and-release',
			fc.property(fc.array(opArb, { minLength: 1, maxLength: 18 }), (ops) => {
				const registry = new TargetPathClaimRegistry();
				const activeBlocks = new Set<number>();

				for (const op of ops) {
					if (op.mode === 'release') {
						registry.release(op.blockIdx);
						activeBlocks.delete(op.blockIdx);
						continue;
					}
					const validated = normalizeAndValidateTargetPath(op.rawPath);
					if (!validated.ok) continue;
					try {
						if (op.mode === 'create') {
							registry.claim(op.blockIdx, validated.path);
							activeBlocks.add(op.blockIdx);
						} else if (op.mode === 'if_missing') {
							const res = registry.claimIfMissing(op.blockIdx, validated.path);
							if (res.claimed) activeBlocks.add(op.blockIdx);
							else activeBlocks.delete(op.blockIdx);
						} else {
							registry.occupyExact(op.blockIdx, validated.path);
							activeBlocks.add(op.blockIdx);
						}
					} catch (err: unknown) {
						expect(err).toBeInstanceOf(TaggedTemplateDiagnosticError);
						expect((err as TaggedTemplateDiagnosticError).templateDiagnostic.code).toBe(
							'INVALID_TARGET_PATH',
						);
						activeBlocks.delete(op.blockIdx);
						expect(registry.getClaim(op.blockIdx)).toBeUndefined();
					}
				}

				// Invariant: among all surviving active claims, NO block's file path ever equals
				// another block's ancestor directory prefix case-insensitively!
				const claims: Array<{ blockIdx: number; path: string; lower: string }> = [];
				for (const idx of activeBlocks) {
					const p = registry.getClaim(idx);
					if (p !== undefined) {
						claims.push({ blockIdx: idx, path: p, lower: p.toLowerCase() });
					}
				}
				for (const a of claims) {
					const segs = a.path.split('/');
					let prefix = '';
					for (let i = 0; i < segs.length - 1; i++) {
						prefix = i === 0 ? segs[i]! : `${prefix}/${segs[i]!}`;
						const prefixLower = prefix.toLowerCase();
						for (const b of claims) {
							if (b.blockIdx === a.blockIdx) continue;
							expect(b.lower).not.toBe(prefixLower);
						}
					}
				}

				// Release restoration: releasing every active block leaves a fresh block completely unobstructed
				for (const idx of activeBlocks) {
					registry.release(idx);
				}
				expect(registry.claimIfMissing(99, 'Note.md')).toEqual({
					claimed: true,
					path: 'Note.md',
				});
			}),
			{ numRuns: 250 },
		);
	});
});
