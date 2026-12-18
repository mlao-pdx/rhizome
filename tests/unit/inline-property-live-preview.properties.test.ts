import { EditorState } from '@codemirror/state';
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import {
	createInlinePropertyLivePreviewExtension,
	getInlinePropertyLivePreviewDecorations,
} from '../../src/adapters/codemirror/rhizome-inline-property-live-preview';
import { editorLivePreviewField } from '../support/mock-obsidian-app';

const FRAGMENTS = [
	'prose ',
	'%%.status:: draft%% ',
	'%%.role > sub:: lead%% ',
	'%%!hidden:: val%% ',
	'%%~author::%%Le Guin%%%% ',
	'%%~empty::%%%%%% ',
	'%% plain comment %% ',
	'%%%% ',
	'%%.bad: single%% ',
	'%% ◊preprend %% ',
	'$x + %%.math:: 1%%$ ',
	'<!-- %%.html:: 1%% --> ',
	'\n- Bare:: value\n',
	'\n- BareEmpty::   \n',
	'\n%%. ◊prepend — top %%\n',
	'\n%% ◊append — bottom %%\n',
	'\n%%! ◊append — bang %%\n',
	'\n%%\nmulti-line\n%%\n',
	'\n```md\n%%.code:: 1%%\n```\n',
] as const;

describe('Inline property Live Preview decoration invariants (fast-check)', () => {
	it('emits strictly positive-width, pairwise-disjoint, sorted decoration ranges under arbitrary documents, selections, and plain-comment settings', () => {
		fc.assert(
			fc.property(
				fc.array(fc.constantFrom(...FRAGMENTS), { minLength: 1, maxLength: 10 }),
				fc.nat({ max: 500 }),
				fc.nat({ max: 500 }),
				fc.boolean(),
				(parts, rawAnchor, rawHead, collapsePlain) => {
					const doc = parts.join('');
					const anchor = doc.length === 0 ? 0 : rawAnchor % (doc.length + 1);
					const head = doc.length === 0 ? 0 : rawHead % (doc.length + 1);
					const state = EditorState.create({
						doc,
						selection: { anchor, head },
						extensions: [
							editorLivePreviewField.init(() => true),
							createInlinePropertyLivePreviewExtension({
								getCollapsePlainComments: () => collapsePlain,
							}),
						],
					});

					const set = getInlinePropertyLivePreviewDecorations(state);
					const ranges: Array<{ from: number; to: number }> = [];
					set.between(0, state.doc.length, (from, to) => {
						expect(from).toBeGreaterThanOrEqual(0);
						expect(to).toBeLessThanOrEqual(state.doc.length);
						expect(to).toBeGreaterThan(from);
						ranges.push({ from, to });
					});

					for (let i = 1; i < ranges.length; i++) {
						const prev = ranges[i - 1]!;
						const curr = ranges[i]!;
						expect(curr.from).toBeGreaterThanOrEqual(prev.to);
					}
				},
			),
			{ numRuns: 200 },
		);
	});
});
