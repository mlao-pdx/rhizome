import { EditorSelection, EditorState, Text, type TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import {
	collectActiveProseInlineLintDiagnostics,
	didProseLintSuppressionChange,
} from '../../src/adapters/codemirror/rhizome-inline-property-lint';
import { buildRhizomeLintDiagnostics } from '../../src/adapters/codemirror/rhizome-lint';

function emptyAnalysis() {
	return { tokens: [], queries: [], diagnostics: [] };
}

function applyDiagnosticAction(docText: string, diagIdx: number, actionName: string): string {
	const doc = Text.of(docText.split('\n'));
	const diags = buildRhizomeLintDiagnostics(doc, emptyAnalysis);
	const diag = diags[diagIdx];
	expect(diag).toBeDefined();
	const action = diag!.actions?.find((a) => a.name === actionName);
	expect(action).toBeDefined();

	let state = EditorState.create({ doc: docText });
	const view = {
		get state() {
			return state;
		},
		dispatch: (spec: TransactionSpec) => {
			state = state.update(spec).state;
		},
	} as unknown as EditorView;

	action!.apply(view, diag!.from, diag!.to);
	return state.doc.toString();
}

describe('Prose inline @codemirror/lint diagnostics, quick-fixes, & caret-touch suppression', () => {
	it('keeps valid ~ properties (%%%%), - Cost (USD):: 50, %%.Cost (USD):: 50%%, and closed plain block comments completely lint-free', () => {
		const validText = [
			'%%',
			'Intentional closed multi-line comment',
			'%%',
			'',
			'- Cost (USD):: 50',
			'Prose %%.Cost (USD) > Q1:: 50% %% and %%~role::%%Detective%%%%.',
			'  %%! ◊prepend — top %%',
		].join('\n');

		const diags = buildRhizomeLintDiagnostics(Text.of(validText.split('\n')), emptyAnalysis);
		expect(diags).toEqual([]);
	});

	it('emits warning on unclosed plain-line %%, closed-in-table, and mismatched-container comments, and info on unclosed container comments', () => {
		const eofText = ['Intro', '%%', 'Hidden one', 'Hidden two'].join('\n');
		const eofDiags = buildRhizomeLintDiagnostics(Text.of(eofText.split('\n')), emptyAnalysis);
		expect(eofDiags).toHaveLength(1);
		expect(eofDiags[0]?.severity).toBe('warning');
		expect(eofDiags[0]?.message).toContain('hides 3 lines through line 4');
		expect(eofText.slice(eofDiags[0]!.from, eofDiags[0]!.to)).toBe('%%');

		const containerText = ['- %% unclosed list comment', '- still hidden', '', 'Visible'].join(
			'\n',
		);
		const contDiags = buildRhizomeLintDiagnostics(
			Text.of(containerText.split('\n')),
			emptyAnalysis,
		);
		expect(contDiags).toHaveLength(1);
		expect(contDiags[0]?.severity).toBe('info');
		expect(contDiags[0]?.message).toContain('blank line after line 2');

		const tableText = ['%%', 'Before table', '| A | B |', '| - | - |', '| x | %% |'].join('\n');
		const tableDiags = buildRhizomeLintDiagnostics(
			Text.of(tableText.split('\n')),
			emptyAnalysis,
		);
		expect(
			tableDiags.some((d) => d.severity === 'warning' && d.message.includes('table')),
		).toBe(true);

		const mismatchText = ['> %% quote open', 'plain %%'].join('\n');
		const mismatchDiags = buildRhizomeLintDiagnostics(
			Text.of(mismatchText.split('\n')),
			emptyAnalysis,
		);
		expect(
			mismatchDiags.some(
				(d) => d.severity === 'warning' && d.message.includes('different quote'),
			),
		).toBe(true);
	});

	it('provides 1-click Diagnostic.actions for single colon (:), text-after-header (~), closer %%/%%%% hazards, and mistyped PositionMarkers', () => {
		// 1. Single colon -> ::
		expect(applyDiagnosticAction('Lead %%.status: draft%% tail', 0, "Change ':' to '::'")).toBe(
			'Lead %%.status:: draft%% tail',
		);

		// 2. Text after ~ header (standalone and with immediate empty %%%%)
		expect(
			applyDiagnosticAction(
				'Lead %%~status:: draft%% tail',
				0,
				"Move value into '~' content",
			),
		).toBe('Lead %%~status::%%draft%%%% tail');
		expect(
			applyDiagnosticAction(
				'Lead %%~status:: draft%%%%%% tail',
				0,
				"Move value into '~' content",
			),
		).toBe('Lead %%~status::%%draft%%%% tail');

		// Ambiguous A07 (%%~k:: stray%%v%%%%) emits info without a destructive quick-fix
		const ambigDoc = Text.of(['%%~k:: stray%%v%%%%']);
		const ambigDiags = buildRhizomeLintDiagnostics(ambigDoc, emptyAnalysis);
		expect(ambigDiags).toHaveLength(1);
		expect(ambigDiags[0]?.actions).toBeUndefined();

		// 3. Closer % run & \%% escape hazards
		expect(
			applyDiagnosticAction('Rate: %%.progress:: 50%%%', 0, "Insert space before '%%'"),
		).toBe('Rate: %%.progress:: 50% %%');
		expect(applyDiagnosticAction('Dir: %%.root:: C:\\%%', 0, "Insert space before '%%'")).toBe(
			'Dir: %%.root:: C:\\ %%',
		);
		expect(
			applyDiagnosticAction('Rate: %%~progress::%%50%%%%%', 0, "Insert space before '%%'"),
		).toBe('Rate: %%~progress::%%50% %%%%');

		// 4. Mistyped PositionMarkers
		expect(
			applyDiagnosticAction('  %% ◊preprend — entries %%', 0, "Change to '◊prepend'"),
		).toBe('  %% ◊prepend — entries %%');
		expect(applyDiagnosticAction('%%! ◊apend %%', 0, "Change to '◊append'")).toBe(
			'%%! ◊append %%',
		);
	});

	it('reports unclosed, no-closer, bad-closer, invalid-classifier, control-character, and mid-line-position-marker diagnostics cleanly', () => {
		const docText = [
			'Unclosed %%.missing',
			'No colon %%.barekey%%',
			'No closer %%~k::%%val',
			'Bad closer %%~k::%%val %%note%%',
			'Bad paren %%~(unclosed::%%v%%%%',
			'Tab header %%.bad\tkey:: v%%',
			'Heading %% ◊append %%',
		].join('\n');
		const diags = buildRhizomeLintDiagnostics(Text.of(docText.split('\n')), emptyAnalysis);
		expect(diags).toHaveLength(7);
		expect(diags.every((d) => d.severity === 'info')).toBe(true);
		expect(diags[1]?.actions).toBeUndefined();
	});

	it('suppresses diagnostics touched by the caret, triggers needsRefresh when leaving/entering, and honors 001 opt-out', () => {
		const raw = 'First %%.status: draft%% and second %%.other: ok%%.';
		const doc = Text.of([raw]);

		const insideFirst = EditorSelection.create([EditorSelection.cursor(10)]).ranges;
		const outsideAll = EditorSelection.create([EditorSelection.cursor(0)]).ranges;

		const suppressedFirst = collectActiveProseInlineLintDiagnostics(doc, insideFirst);
		expect(suppressedFirst).toHaveLength(1);
		expect(raw.slice(suppressedFirst[0]!.from, suppressedFirst[0]!.to)).toBe('%%.other: ok%%');

		const allShown = collectActiveProseInlineLintDiagnostics(doc, outsideAll);
		expect(allShown).toHaveLength(2);

		expect(didProseLintSuppressionChange(doc, insideFirst, outsideAll)).toBe(true);
		expect(
			didProseLintSuppressionChange(
				doc,
				outsideAll,
				EditorSelection.create([EditorSelection.cursor(2)]).ranges,
			),
		).toBe(false);

		const optOut = [
			'---',
			'◊Rhizome:',
			'  "001": Do not index or query.',
			'---',
			'%%.status: draft%%',
		].join('\n');
		expect(buildRhizomeLintDiagnostics(Text.of(optOut.split('\n')), emptyAnalysis)).toEqual([]);

		// Directly adjacent comments (`%%~role::%%Scout%%%%%%!secret:: 1%%%%%%`) have balanced `%` runs and emit zero INLINE_CLOSER_HAZARD diagnostics
		const adjacentValid =
			'Lead %%~role::%%Scout%%%%%%!secret:: 1%%%%%% and %%.ok:: 2%%%%%%%%%%';
		expect(buildRhizomeLintDiagnostics(Text.of([adjacentValid]), emptyAnalysis)).toEqual([]);
	});
});
