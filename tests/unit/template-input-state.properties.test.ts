import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { assessIsoTemporalString } from '../../src/core/search';
import {
	encodeInputPathKey,
	isStrictPathPrefix,
	normalizeSubmittedPromptScalar,
	pauseRenderLimit,
	TemplateInputState,
	type MutableRenderTimeLimiter,
	type PromptFieldType,
} from '../../src/core/templates';
import { assertProperty } from '../support/assertProperty';
import {
	arbitraryCoercionCandidateArb,
	inputPathSegmentsArb,
	inputWriteOperationArb,
	promptFieldTypeArb,
} from './template-input-state.arbitraries';

function assertValidPromptScalarDomain(val: unknown, type: PromptFieldType): void {
	switch (type) {
		case 'text':
			expect(typeof val).toBe('string');
			expect(val as string).not.toMatch(/[\r\n]/);
			return;
		case 'multiline':
			expect(typeof val).toBe('string');
			return;
		case 'checkbox':
			expect(typeof val).toBe('boolean');
			return;
		case 'number':
			if (val !== null) {
				expect(typeof val).toBe('number');
				expect(Number.isFinite(val)).toBe(true);
				expect(Object.is(val, -0)).toBe(false);
			}
			return;
		case 'date':
			if (val !== null) {
				expect(typeof val).toBe('string');
				expect(assessIsoTemporalString(val as string, 'UTC')).toBe('date');
			}
			return;
		case 'datetime':
			if (val !== null) {
				expect(typeof val).toBe('string');
				expect(assessIsoTemporalString(val as string, 'UTC')).toBe('datetime');
			}
			return;
	}
}

describe('TemplateInputState & render-limit pause property invariants', () => {
	it('templates/input-state__touched-vs-value-orthogonality: vacuous values ("", 0, false, null, []) stay touched, unwritten paths stay untouched, and snapshots stay frozen', async () => {
		await assertProperty(
			'templates/input-state__touched-vs-value-orthogonality',
			fc.property(
				fc.array(inputWriteOperationArb, { minLength: 1, maxLength: 16 }),
				fc.array(inputPathSegmentsArb, { minLength: 1, maxLength: 8 }),
				(ops, probePaths) => {
					const state = new TemplateInputState();
					const rootHolder = Object.create(null) as Record<string, unknown>;
					state.subscribeRootRecord(rootHolder);

					// Reference model of active touched paths
					const expectedTouched = new Map<string, readonly string[]>();

					for (const op of ops) {
						for (const [k, existingSegs] of expectedTouched) {
							if (
								isStrictPathPrefix(existingSegs, op.segments) ||
								isStrictPathPrefix(op.segments, existingSegs)
							) {
								expectedTouched.delete(k);
							}
						}
						expectedTouched.set(encodeInputPathKey(op.segments), op.segments);
						state.writeTouchedPath(op.segments, op.rawValue, op.source, 'UTC');

						// Subscribed rootRecord always mirrors latest frozen snapshot
						expect(rootHolder['@input']).toBe(state.snapshot);
						expect(Object.isFrozen(state.snapshot)).toBe(true);
						expect(Reflect.getPrototypeOf(state.snapshot)).toBeNull();
					}

					// Every surviving expected path is touched (even if its value is null, "", 0, false, or [])
					for (const segs of expectedTouched.values()) {
						expect(state.isTouched(segs)).toBe(true);
					}

					// Any probe path not in expectedTouched MUST be untouched
					for (const probe of probePaths) {
						const key = encodeInputPathKey(probe);
						expect(state.isTouched(probe)).toBe(expectedTouched.has(key));
					}
				},
			),
			{ numRuns: 250 },
		);
	});

	it('templates/input-state__subtree-overwrite-invalidation: writing at P clears strict ancestors & descendants, preserves disjoint siblings, and never collides on literal dots', async () => {
		await assertProperty(
			'templates/input-state__subtree-overwrite-invalidation',
			fc.property(
				fc.array(inputWriteOperationArb, { minLength: 2, maxLength: 18 }),
				inputPathSegmentsArb,
				fc.string({ maxLength: 16 }),
				(history, finalSegments, finalStr) => {
					const state = new TemplateInputState();
					for (const op of history) {
						state.writeTouchedPath(op.segments, op.rawValue, op.source, 'UTC');
					}

					// Snapshot disjoint touched entries & their values BEFORE writing at `finalSegments`
					const disjointBefore = state
						.getTouchedEntries()
						.filter(
							(e) =>
								encodeInputPathKey(e.segments) !==
									encodeInputPathKey(finalSegments) &&
								!isStrictPathPrefix(e.segments, finalSegments) &&
								!isStrictPathPrefix(finalSegments, e.segments),
						)
						.map((e) => ({
							segments: e.segments,
							source: e.source,
							value: state.readPath(e.segments),
						}));

					state.writeTouchedPath(
						finalSegments,
						finalStr,
						{ kind: 'prompt', fieldType: 'multiline' },
						'UTC',
					);

					// 1. `finalSegments` is touched with last-executed-wins value
					expect(state.isTouched(finalSegments)).toBe(true);
					expect(state.readPath(finalSegments)).toBe(finalStr);

					// 2. Zero strict ancestors or strict descendants of `finalSegments` remain touched
					for (const entry of state.getTouchedEntries()) {
						expect(isStrictPathPrefix(entry.segments, finalSegments)).toBe(false);
						expect(isStrictPathPrefix(finalSegments, entry.segments)).toBe(false);
					}

					// 3. Every disjoint sibling/cousin leaf path and its exact stored reference survived intact
					for (const prev of disjointBefore) {
						expect(state.isTouched(prev.segments)).toBe(true);
						expect(state.getTouchedEntry(prev.segments)?.source).toEqual(prev.source);
						expect(Object.is(state.readPath(prev.segments), prev.value)).toBe(true);
					}

					// 4. Literal dot vs nested path non-collision check
					const dotCheck = new TemplateInputState();
					dotCheck.writeTouchedPath(['a', 'b.c'], 'dotted', {
						kind: 'prompt',
						fieldType: 'text',
					});
					dotCheck.writeTouchedPath(['a', 'b', 'c'], 'nested', {
						kind: 'prompt',
						fieldType: 'text',
					});
					expect(dotCheck.isTouched(['a', 'b.c'])).toBe(true);
					expect(dotCheck.isTouched(['a', 'b', 'c'])).toBe(true);
					expect(dotCheck.readPath(['a', 'b.c'])).toBe('dotted');
					expect(dotCheck.readPath(['a', 'b', 'c'])).toBe('nested');
				},
			),
			{ numRuns: 250 },
		);
	});

	it('templates/input-state__prompt-skip-and-coercion-matrix: 6x6 skip matrix holds iff same-type or text->multiline, and coerced defaults/submissions stay within scalar domain', async () => {
		await assertProperty(
			'templates/input-state__prompt-skip-and-coercion-matrix',
			fc.property(
				promptFieldTypeArb,
				promptFieldTypeArb,
				arbitraryCoercionCandidateArb,
				arbitraryCoercionCandidateArb,
				(existingType, requestedType, initialRaw, fallbackRaw) => {
					const state = new TemplateInputState();
					const segs = ['field'];
					state.writeTouchedPath(
						segs,
						initialRaw,
						{ kind: 'prompt', fieldType: existingType },
						'UTC',
					);

					// Stored value conforms to `existingType` scalar domain
					assertValidPromptScalarDomain(state.readPath(segs), existingType);

					// Skip iff exact match or asymmetric `text -> multiline`
					const expectedSkip =
						existingType === requestedType ||
						(existingType === 'text' && requestedType === 'multiline');
					expect(state.shouldSkipPromptField(segs, requestedType)).toBe(expectedSkip);

					// Suggest-touched path NEVER skips a prompt
					const suggestState = new TemplateInputState();
					suggestState.writeTouchedPath(segs, initialRaw, {
						kind: 'suggest',
						multiple: false,
					});
					expect(suggestState.shouldSkipPromptField(segs, requestedType)).toBe(false);

					// Pre-filled default & submitted normalization both stay strictly in `requestedType`'s scalar domain
					const prefilled = state.resolvePromptFieldDefault(
						segs,
						requestedType,
						fallbackRaw,
						'UTC',
					);
					assertValidPromptScalarDomain(prefilled, requestedType);

					const submitted = normalizeSubmittedPromptScalar(
						initialRaw,
						requestedType,
						'UTC',
					);
					assertValidPromptScalarDomain(submitted, requestedType);
				},
			),
			{ numRuns: 300 },
		);
	});

	it('templates/input-state__render-limit-modal-pause-accounting: timeout triggers iff cumulative CPU > budgetMs regardless of arbitrary modal pause durations', async () => {
		const stepArb = fc.record({
			cpuMs: fc.integer({ min: 0, max: 1_500 }),
			modalPauseMs: fc.integer({ min: 0, max: 60_000 }),
			nestedPauseMs: fc.integer({ min: 0, max: 20_000 }),
		});

		await assertProperty(
			'templates/input-state__render-limit-modal-pause-accounting',
			fc.property(
				fc.integer({ min: 500, max: 5_000 }),
				fc.array(stepArb, { minLength: 1, maxLength: 8 }),
				(budgetMs, steps) => {
					let fakeNow = 10_000;
					const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);
					try {
						const limiter: MutableRenderTimeLimiter = {
							limit: fakeNow + budgetMs,
							check(now = performance.now()) {
								if (now > this.limit!) {
									throw new Error('template render limit exceeded');
								}
							},
						};

						let cumulativeCpuMs = 0;
						let timedOut = false;

						for (const step of steps) {
							fakeNow += step.cpuMs;
							cumulativeCpuMs += step.cpuMs;

							try {
								const resumeOuter = pauseRenderLimit(limiter);
								try {
									fakeNow += step.modalPauseMs;
									if (step.nestedPauseMs > 0) {
										const resumeInner = pauseRenderLimit(limiter);
										try {
											fakeNow += step.nestedPauseMs;
										} finally {
											resumeInner();
											resumeInner();
										}
									}
								} finally {
									resumeOuter();
									resumeOuter();
								}
								limiter.check!(fakeNow);
							} catch {
								timedOut = true;
								break;
							}
						}

						expect(timedOut).toBe(cumulativeCpuMs > budgetMs);
					} finally {
						nowSpy.mockRestore();
					}
				},
			),
			{ numRuns: 250 },
		);
	});
});
