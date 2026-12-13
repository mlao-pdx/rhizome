import * as fc from 'fast-check';
import {
	initEngineConfig,
	normalizeObsidianMetadata,
	type NormalizedDocument,
} from '../../src/core/search';
import {
	PROMPT_FIELD_TYPES,
	TemporalDrop,
	UNSAFE_PROTOTYPE_KEYS,
	type PromptFieldType,
	type TouchedInputSource,
} from '../../src/core/templates';

const DEFAULT_CFG_RES = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
if (!DEFAULT_CFG_RES.ok) {
	throw new Error('Expected default engine config to resolve');
}
export const TEST_ENGINE_CONFIG = DEFAULT_CFG_RES.config;
export const TEST_REF_MS = Date.UTC(2026, 11, 12, 14, 30, 0);

export function makeTestNote(
	pathStr: string,
	frontmatter: Record<string, unknown> = {},
): NormalizedDocument {
	const parts = pathStr.split('/');
	const name = parts[parts.length - 1] ?? 'Note.md';
	const basename = name.endsWith('.md') ? name.slice(0, -3) : name;
	const parentPath = parts.length > 1 ? parts.slice(0, -1).join('/') : '/';
	return normalizeObsidianMetadata(
		{
			path: pathStr,
			name,
			basename,
			extension: 'md',
			parent: { path: parentPath },
			stat: { ctime: TEST_REF_MS, mtime: TEST_REF_MS, size: 128 },
		},
		{ frontmatter },
		TEST_ENGINE_CONFIG,
	);
}

export const inputSegmentArb: fc.Arbitrary<string> = fc
	.oneof(
		fc.constantFrom('a', 'b', 'c', 'title', 'meta', 'author', 'due-date', 'step_1'),
		fc.constantFrom('a.b', 'x|y', '1:z', 'due date', '0', 'priorValues'),
		fc.string({ minLength: 1, maxLength: 12 }),
	)
	.filter((s) => s.length > 0 && !UNSAFE_PROTOTYPE_KEYS.has(s));

export const inputPathSegmentsArb: fc.Arbitrary<readonly string[]> = fc.array(inputSegmentArb, {
	minLength: 1,
	maxLength: 4,
});

export const promptFieldTypeArb: fc.Arbitrary<PromptFieldType> = fc.constantFrom(
	...PROMPT_FIELD_TYPES,
);

export const isoDateStringArb: fc.Arbitrary<string> = fc
	.tuple(
		fc.integer({ min: 1990, max: 2050 }),
		fc.integer({ min: 1, max: 12 }),
		fc.integer({ min: 1, max: 28 }),
	)
	.map(
		([y, m, d]) =>
			`${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
	);

export const isoDateTimeStringArb: fc.Arbitrary<string> = fc
	.tuple(
		isoDateStringArb,
		fc.integer({ min: 0, max: 23 }),
		fc.integer({ min: 0, max: 59 }),
		fc.option(fc.integer({ min: 0, max: 59 }), { nil: null }),
	)
	.map(([date, hh, mm, ss]) => {
		const hm = `${date}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
		return ss !== null ? `${hm}:${String(ss).padStart(2, '0')}` : hm;
	});

export const temporalDropArb: fc.Arbitrary<TemporalDrop> = fc
	.tuple(
		fc.integer({ min: 0, max: 2_000 }),
		fc.constantFrom<'day' | 'minute' | 'second'>('day', 'minute', 'second'),
	)
	.map(([dayOffset, grain]) => {
		const start = Date.UTC(2025, 0, 1, 9, 15, 30) + dayOffset * 86_400_000;
		const end =
			grain === 'day'
				? start + 86_400_000
				: grain === 'minute'
					? start + 60_000
					: start + 1_000;
		return new TemporalDrop({
			start,
			end,
			grain,
			isRange: false,
			timeZone: 'UTC',
			referenceTimeMs: TEST_REF_MS,
			raw: '2025-01-01',
		});
	});

export const noteCandidateArb: fc.Arbitrary<NormalizedDocument> = fc
	.constantFrom('Characters/Ada.md', 'Characters/Babbage.md', 'Notes/Plan.md', 'Area/Sprint.md')
	.map((p) => makeTestNote(p, { role: 'lead' }));

export const inputWriteOperationArb: fc.Arbitrary<{
	readonly segments: readonly string[];
	readonly rawValue: unknown;
	readonly source: TouchedInputSource;
}> = fc.oneof(
	fc.record({
		segments: inputPathSegmentsArb,
		rawValue: fc.oneof(
			fc.constant(''),
			fc.constant(0),
			fc.constant(-0),
			fc.constant(false),
			fc.constant(true),
			fc.constant(null),
			fc.string({ maxLength: 24 }),
			fc.double({ min: -1e5, max: 1e5, noNaN: true, noDefaultInfinity: true }),
			isoDateStringArb,
			isoDateTimeStringArb,
		),
		source: promptFieldTypeArb.map((fieldType): TouchedInputSource => ({
			kind: 'prompt',
			fieldType,
		})),
	}),
	fc.record({
		segments: inputPathSegmentsArb,
		rawValue: fc.oneof(
			fc.constant('alpha'),
			fc.constant(''),
			fc.constant(0),
			fc.constant(false),
			temporalDropArb,
			noteCandidateArb,
		),
		source: fc.constant<TouchedInputSource>({ kind: 'suggest', multiple: false }),
	}),
	fc.record({
		segments: inputPathSegmentsArb,
		rawValue: fc.array(fc.oneof(fc.string({ maxLength: 10 }), noteCandidateArb), {
			maxLength: 3,
		}),
		source: fc.constant<TouchedInputSource>({ kind: 'suggest', multiple: true }),
	}),
);

export const arbitraryCoercionCandidateArb: fc.Arbitrary<unknown> = fc.oneof(
	fc.constant(null),
	fc.constant(undefined),
	fc.constant(''),
	fc.constant('true'),
	fc.constant('FALSE'),
	fc.constant('42.5'),
	fc.constant('-0'),
	fc.constant('line one\r\nline two\nline three'),
	fc.string({ maxLength: 25 }),
	fc.boolean(),
	fc.double({ min: -1e4, max: 1e4, noNaN: true, noDefaultInfinity: true }),
	fc.constant(NaN),
	isoDateStringArb,
	isoDateTimeStringArb,
	temporalDropArb,
	noteCandidateArb,
	fc.array(fc.string({ maxLength: 8 }), { maxLength: 3 }),
);
