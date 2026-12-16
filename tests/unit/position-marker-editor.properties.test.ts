import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseInlineDocument } from '../../src/core/scanner';
import {
	applyPositionMarkerEditsToExistingNote,
	type NormalizedTargetMode,
} from '../../src/core/templates';
import { assertProperty } from '../support/assertProperty';

const safeProseArb = fc.stringMatching(/^[A-Za-z0-9 ,._:-]{1,24}$/).map((s) => s.trim() || 'Entry');
const labelArb = fc.constantFrom('scenes', 'log', 'combat', 'Notes', 'Summary');
const indentArb = fc.constantFrom('', ' ', '  ', '   ');
const sigilArb = fc.constantFrom('', '.', '!');
const modeArb: fc.Arbitrary<NormalizedTargetMode> = fc.constantFrom(
	{ kind: 'edit', prepend: true, append: false },
	{ kind: 'edit', prepend: false, append: true },
	{ kind: 'edit', prepend: true, append: true },
);

describe('position-marker-editor property invariants', () => {
	it('never mutates decoy ◊prepend / ◊append comments inside fenced code, inline code, >=4-space/tab indents, mid-line prose, or multi-line block comments', async () => {
		const decoyBlockArb = fc
			.tuple(labelArb, safeProseArb)
			.map(([lbl, text]) =>
				[
					'```markdown',
					`%% ◊prepend ${lbl} %%`,
					`%%! ◊append ${lbl} %%`,
					'```',
					`Inline \`%% ◊append ${lbl} %%\` decoy`,
					`    %% ◊prepend ${lbl} %%`,
					`\t%% ◊append ${lbl} %%`,
					`${text} %% ◊append ${lbl} %%`,
					'%%',
					`◊append ${lbl}`,
					`◊prepend ${lbl}`,
					'%%',
				].join('\n'),
			);

		await assertProperty(
			'templates/position-marker__excluded-range-immunity',
			fc.property(
				decoyBlockArb,
				safeProseArb,
				modeArb,
				fc.option(labelArb, { nil: null }),
				(decoyDoc, rendered, mode, maybeLabel) => {
					const markers = maybeLabel !== null ? [maybeLabel] : null;
					const res = applyPositionMarkerEditsToExistingNote(
						decoyDoc,
						rendered,
						mode,
						markers,
					);
					// The entire decoy block must still appear contiguously and verbatim inside the output!
					expect(res.markdown).toContain(decoyDoc);
				},
			),
			{ numRuns: 200 },
		);
	});

	it('preserves exact raw marker lines, isolates distinct marker: slots, and never duplicates seeded <primaryLabel> markers across K repeated runs', async () => {
		const runSpecArb = fc.tuple(
			indentArb,
			sigilArb,
			indentArb,
			sigilArb,
			fc.array(safeProseArb, { minLength: 1, maxLength: 5 }),
			fc.boolean(),
		);

		await assertProperty(
			'templates/position-marker__slot-isolation-and-idempotent-retention',
			fc.property(
				runSpecArb,
				([indentA, sigilA, indentB, sigilB, entries, seedInitiallyAbsent]) => {
					const markerLineA = `${indentA}%%${sigilA} ◊append Scenes %%`;
					const markerLineB = `${indentB}%%${sigilB} ◊append Log %%`;
					const sentinelBetween = '=== UNTOUCHED LOG SECTION ===';

					let doc = seedInitiallyAbsent
						? `# Doc\n${sentinelBetween}\n${markerLineB}`
						: `# Doc\n${markerLineA}\n${sentinelBetween}\n${markerLineB}`;

					for (const entry of entries) {
						doc = applyPositionMarkerEditsToExistingNote(
							doc,
							entry,
							{ kind: 'edit', prepend: false, append: true },
							['Scenes'],
						).markdown;
					}

					// Slot B and its sentinel remain completely untouched (at the end when Scenes started above it, or intact in-place when Scenes fell back to EOF)
					if (!seedInitiallyAbsent) {
						expect(doc.endsWith(`${sentinelBetween}\n${markerLineB}`)).toBe(true);
					} else {
						expect(doc).toContain(`${sentinelBetween}\n${markerLineB}\n`);
					}

					// Count standalone `scenes` markers in the final document: must be EXACTLY 1!
					const parsed = parseInlineDocument(doc);
					const scenesMarkers = parsed.positionMarkers.filter(
						(m) => m.kind === 'append' && m.label.toLowerCase() === 'scenes',
					);
					expect(scenesMarkers).toHaveLength(1);

					if (!seedInitiallyAbsent) {
						const preservedLine = doc.slice(
							scenesMarkers[0]!.lineRange.from,
							scenesMarkers[0]!.lineRange.to,
						);
						expect(preservedLine).toBe(markerLineA);
					} else {
						const seededLine = doc.slice(
							scenesMarkers[0]!.lineRange.from,
							scenesMarkers[0]!.lineRange.to,
						);
						expect(seededLine).toBe('%% ◊append Scenes %%');
					}
				},
			),
			{ numRuns: 200 },
		);
	});

	it('preserves exact byte identity with zero edits and zero inserted spans whenever rendered === ""', async () => {
		const anyDocArb = fc.oneof(
			fc.constant(''),
			fc.constant('---\ntitle: Bare\n---'),
			fc.constant('---\r\ntitle: CRLF\r\n---\r\nBody'),
			fc
				.tuple(indentArb, sigilArb, labelArb, safeProseArb, fc.boolean())
				.map(([ind, sig, lbl, body, crlf]) => {
					const nl = crlf ? '\r\n' : '\n';
					return `---${nl}status: open${nl}---${nl}${ind}%%${sig} ◊prepend ${lbl} %%${nl}${body}${nl}${ind}%%${sig} ◊append ${lbl} %%`;
				}),
		);

		await assertProperty(
			'templates/position-marker__empty-rendered-byte-identity',
			fc.property(
				anyDocArb,
				modeArb,
				fc.option(fc.array(labelArb, { minLength: 1, maxLength: 3 }), { nil: null }),
				(doc, mode, markers) => {
					const res = applyPositionMarkerEditsToExistingNote(doc, '', mode, markers);
					expect(res.markdown).toBe(doc);
					expect(res.edits).toHaveLength(0);
					expect(res.insertedBodySpans).toHaveLength(0);
				},
			),
			{ numRuns: 200 },
		);
	});
});
