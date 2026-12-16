import { describe, expect, it } from 'vitest';
import {
	applyPositionMarkerEditsToExistingNote,
	finalizeCreatedNoteWithPositionMarkers,
	type NormalizedTargetMode,
} from '../../src/core/templates';

const PREPEND_ONLY: NormalizedTargetMode = { kind: 'edit', prepend: true, append: false };
const APPEND_ONLY: NormalizedTargetMode = { kind: 'edit', prepend: false, append: true };
const BOTH_EDITS: NormalizedTargetMode = { kind: 'edit', prepend: true, append: true };

describe('position-marker-editor: creation edge seeding & existing-note splicing', () => {
	it('seeds default plain edge markers on new notes only when matching explicit PositionMarkers are absent outside excluded ranges', () => {
		expect(
			finalizeCreatedNoteWithPositionMarkers('Plain create', { kind: 'create' }, null),
		).toBe('Plain create');
		expect(
			finalizeCreatedNoteWithPositionMarkers('Once create', { kind: 'if_missing' }, null),
		).toBe('Once create');

		// Unscoped and marker-scoped default edge seeding
		expect(finalizeCreatedNoteWithPositionMarkers('Entry 1', PREPEND_ONLY, null)).toBe(
			'%% ◊prepend %%\nEntry 1',
		);
		expect(
			finalizeCreatedNoteWithPositionMarkers('Scene 1', APPEND_ONLY, ['Scenes', 'log']),
		).toBe('Scene 1\n%% ◊append Scenes %%');
		expect(finalizeCreatedNoteWithPositionMarkers('Mid', BOTH_EDITS, ['Log'])).toBe(
			'%% ◊prepend Log %%\nMid\n%% ◊append Log %%',
		);

		// Explicit matching marker inside rendered body prevents duplicate edge marker
		const withExplicitSigilMarker = '## Scenes\n  %%! ◊append scenes %%\nFooter';
		expect(
			finalizeCreatedNoteWithPositionMarkers(withExplicitSigilMarker, APPEND_ONLY, [
				'Scenes',
			]),
		).toBe(withExplicitSigilMarker);

		// Decoy markers inside fenced code, inline code, >=4-space indented code, or block comments do NOT suppress edge seeding!
		const withDecoysOnly = [
			'```markdown',
			'%% ◊append scenes %%',
			'```',
			'Inline `%% ◊append scenes %%` and:',
			'    %% ◊append scenes %%',
			'%%',
			'◊append scenes',
			'%%',
		].join('\n');
		expect(
			finalizeCreatedNoteWithPositionMarkers(withDecoysOnly, APPEND_ONLY, ['scenes']),
		).toBe(`${withDecoysOnly}\n%% ◊append scenes %%`);
	});

	it('preserves 0..3 leading U+0020 spaces, . and ! sigils, and explanations while ignoring excluded ranges, mid-line comments, >=4-space/tab indents, inline properties, and decorative comments', () => {
		const existing = [
			'---',
			'title: Session Log',
			'---',
			'%% ◊ Section Divider %%',
			'%%.note:: ◊append%%',
			'## Heading %% ◊append %%',
			'    %% ◊append %%',
			'\t%% ◊append %%',
			'Inline `%% ◊append %%` span',
			'```md',
			'%% ◊prepend %%',
			'%% ◊append %%',
			'```',
			'%%',
			'◊append',
			'%%',
			'   %%. ◊prepend — newest entries first %%',
			'Existing middle',
			' %%! ◊append %%',
		].join('\n');

		const res = applyPositionMarkerEditsToExistingNote(existing, 'Inserted Entry', BOTH_EDITS);
		expect(res.edits).toHaveLength(2);
		expect(res.markdown).toContain(
			'   %%. ◊prepend — newest entries first %%\nInserted Entry\nExisting middle\nInserted Entry\n %%! ◊append %%',
		);
		// Verify all decoys remained untouched
		expect(res.markdown).toContain('%% ◊ Section Divider %%');
		expect(res.markdown).toContain('%%.note:: ◊append%%');
		expect(res.markdown).toContain('## Heading %% ◊append %%');
		expect(res.markdown).toContain('\n    %% ◊append %%\n');
		expect(res.markdown).toContain('\n\t%% ◊append %%\n');
		expect(res.markdown).toContain('```md\n%% ◊prepend %%\n%% ◊append %%\n```');
	});

	it('isolates marker:-scoped slots case-insensitively and updates multiple matching markers once each', () => {
		const multiSlot = [
			'# Campaign',
			'%%! ◊append Scenes %%',
			'---',
			'%%! ◊append log %%',
			'---',
			'  %%. ◊append SCENES %%',
		].join('\n');

		const afterScenes1 = applyPositionMarkerEditsToExistingNote(
			multiSlot,
			'Scene A',
			APPEND_ONLY,
			['scenes'],
		);
		expect(afterScenes1.edits).toHaveLength(2);
		expect(afterScenes1.markdown).toBe(
			[
				'# Campaign',
				'Scene A',
				'%%! ◊append Scenes %%',
				'---',
				'%%! ◊append log %%',
				'---',
				'Scene A',
				'  %%. ◊append SCENES %%',
			].join('\n'),
		);

		const afterLog1 = applyPositionMarkerEditsToExistingNote(
			afterScenes1.markdown,
			'Log Entry 1',
			APPEND_ONLY,
			['LOG'],
		);
		expect(afterLog1.edits).toHaveLength(1);
		expect(afterLog1.markdown).toBe(
			[
				'# Campaign',
				'Scene A',
				'%%! ◊append Scenes %%',
				'---',
				'Log Entry 1',
				'%%! ◊append log %%',
				'---',
				'Scene A',
				'  %%. ◊append SCENES %%',
			].join('\n'),
		);
	});

	it('falls back cleanly to top-of-body (immediately after YAML frontmatter) and EOF, seeding <primaryLabel> once when marker: is specified', () => {
		// 1. Frontmatter-only without trailing newline + scoped prepend fallback -> seeds %% ◊prepend Notes %%
		const fmNoNl = '---\ntitle: Bare\n---';
		const prep1 = applyPositionMarkerEditsToExistingNote(fmNoNl, 'First', PREPEND_ONLY, [
			'Notes',
		]);
		expect(prep1.markdown).toBe('---\ntitle: Bare\n---\n%% ◊prepend Notes %%\nFirst');

		// Subsequent run hits the seeded %% ◊prepend Notes %% without duplicating the marker!
		const prep2 = applyPositionMarkerEditsToExistingNote(
			prep1.markdown,
			'Second',
			PREPEND_ONLY,
			['notes'],
		);
		expect(prep2.markdown).toBe('---\ntitle: Bare\n---\n%% ◊prepend Notes %%\nSecond\nFirst');

		// 2. Unscoped prepend + append fallback on existing note with frontmatter and body (no trailing newline)
		const withFmAndBody = '---\nstatus: open\n---\nBody line';
		const unscopedBoth = applyPositionMarkerEditsToExistingNote(
			withFmAndBody,
			'Edge',
			BOTH_EDITS,
			null,
		);
		expect(unscopedBoth.markdown).toBe('---\nstatus: open\n---\nEdge\nBody line\nEdge');

		// 3. Simultaneous ["prepend", "append"] fallback on empty note with marker:
		const emptyBoth = applyPositionMarkerEditsToExistingNote('', 'Seed', BOTH_EDITS, ['SlotA']);
		expect(emptyBoth.markdown).toBe('%% ◊prepend SlotA %%\nSeed\nSeed\n%% ◊append SlotA %%');

		// 4. CRLF notes preserve \r\n line endings across matched markers and implicit fallbacks
		const crlfNote = '---\r\ntitle: CRLF\r\n---\r\n%% ◊prepend %%\r\nMiddle\r\n';
		const crlfRes = applyPositionMarkerEditsToExistingNote(crlfNote, 'Added', BOTH_EDITS, null);
		expect(crlfRes.markdown).toBe(
			'---\r\ntitle: CRLF\r\n---\r\n%% ◊prepend %%\r\nAdded\r\nMiddle\r\nAdded',
		);
	});

	it('short-circuits with zero edits, zero seeded markers, and zero added newlines when rendered === ""', () => {
		const samples = [
			'',
			'---\ntitle: Frontmatter Only\n---',
			'---\ntitle: Frontmatter Newline\n---\n',
			'---\r\ntitle: CRLF\r\n---\r\nBody without trailing newline',
			'# Heading\n%% ◊prepend %%\nBody\n%%! ◊append scenes %%',
		];
		for (const doc of samples) {
			for (const mode of [PREPEND_ONLY, APPEND_ONLY, BOTH_EDITS]) {
				for (const markers of [null, ['scenes'], ['Notes', 'Log']]) {
					const res = applyPositionMarkerEditsToExistingNote(doc, '', mode, markers);
					expect(res.markdown).toBe(doc);
					expect(res.edits).toHaveLength(0);
					expect(res.insertedBodySpans).toHaveLength(0);
				}
			}
		}
	});
});
