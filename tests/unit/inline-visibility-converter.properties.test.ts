import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	classify,
	computeVisibilityCycleEdit,
	entriesContainLiteralPipe,
	formatLinearClassifierHeader,
	formatPairClassifierHeader,
	parseInlineDocument,
	splitLinearContextPath,
} from '../../src/core/scanner';
import { assertProperty } from '../support/assertProperty';

const atomPartArb = fc.constantFrom(
	'Cost',
	'(USD)',
	'A | B',
	'x > y',
	'ns:key',
	'Re:',
	'a::b',
	'\\',
	' ',
	'Q1',
);

const atomArb = fc
	.array(atomPartArb, { minLength: 1, maxLength: 3 })
	.map((parts) => parts.join(''))
	.filter((s) => s.length > 0 && !s.includes('%%'));

const valueArb = fc
	.array(fc.constantFrom('42', '50%', 'C:\\', 'draft', ' #tag', ' ', '(note)'), {
		minLength: 0,
		maxLength: 3,
	})
	.map((parts) => parts.join(''))
	.filter((s) => !s.includes('%%'));

function dedupeCaseSensitive(items: readonly string[]): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const item of items) {
		if (!seen.has(item)) {
			seen.add(item);
			out.push(item);
		}
	}
	return out;
}

describe('inline visibility converter property invariants', () => {
	it('round-trips arbitrary keys, contexts, and values across full visibility cycles without losing semantics', async () => {
		await assertProperty(
			'scanner/visibility-cycle__lossless-roundtrip',
			fc.property(
				atomArb,
				fc.array(atomArb, { maxLength: 3 }).map(dedupeCaseSensitive),
				valueArb,
				(key, contexts, rawVal) => {
					const entry = { key, contexts };
					const linearHeader = formatLinearClassifierHeader(entry);
					expect(splitLinearContextPath(linearHeader)).toEqual({
						ok: true,
						entries: [entry],
					});

					if (!entriesContainLiteralPipe([entry])) {
						const pairHeader = formatPairClassifierHeader([entry]);
						expect(classify(pairHeader)).toEqual({
							ok: true,
							entries: [entry],
						});
					}

					const safeInitialContent =
						rawVal.length === 0
							? ''
							: rawVal.endsWith('%') || rawVal.endsWith('\\')
								? ` ${rawVal} `
								: ` ${rawVal}`;
					const initial = `Lead %%.${linearHeader}::${safeInitialContent}%% tail`;
					const initialParsed = parseInlineDocument(initial);
					expect(initialParsed.failures).toEqual([]);
					expect(initialParsed.properties).toHaveLength(1);
					const expectedValue = initialParsed.properties[0]!.value;

					const steps = entriesContainLiteralPipe([entry]) ? 2 : 3;
					let doc = initial;
					let cursor = initialParsed.properties[0]!.range.from + 3;

					for (let i = 0; i < steps; i++) {
						const parsed = parseInlineDocument(doc);
						const edit = computeVisibilityCycleEdit(doc, parsed, cursor, cursor);
						expect(edit).not.toBeNull();
						doc = doc.slice(0, edit!.from) + edit!.insert + doc.slice(edit!.to);
						cursor = edit!.cursorOffset;

						const stepParsed = parseInlineDocument(doc);
						expect(stepParsed.failures).toEqual([]);
						expect(stepParsed.properties).toHaveLength(1);
						expect(stepParsed.properties[0]!.entries).toEqual([entry]);
						expect(stepParsed.properties[0]!.value).toBe(expectedValue);
					}
				},
			),
		);
	});
});
