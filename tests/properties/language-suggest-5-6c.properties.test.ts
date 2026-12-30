import { Text } from '@codemirror/state';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { resolveLanguageZoneCompletionAt } from '../../src/adapters/rhizome-language-suggest-zone';
import type { ObsidianPropertyType } from '../../src/core/search';
import {
	type CatalogPropertyEntry,
	extractLocalCodeBlockSymbols,
	type LanguageCatalogProvider,
	resolveStaticLanguageCompletions,
} from '../../src/core/templates';
import { assertProperty } from '../support/assertProperty';

const arbPropType = fc.constantFrom<ObsidianPropertyType>(
	'text',
	'number',
	'date',
	'datetime',
	'checkbox',
	'multitext',
);

const arbPropertyKey = fc.oneof(
	fc.stringMatching(/^[A-Za-z_][A-Za-z0-9_-]{0,14}$/),
	fc.constantFrom('and', 'or', 'not', 'known', 'missing', 'where'),
	fc
		.tuple(
			fc.stringMatching(/^[A-Za-z0-9]{1,8}$/),
			fc.constantFrom(' ', ' - ', ':', '>', '|', '(', ')'),
			fc.stringMatching(/^[A-Za-z0-9]{1,8}$/),
		)
		.map(([a, sep, b]) => `${a}${sep}${b}`),
);

function makeStubCatalog(props: readonly CatalogPropertyEntry[]): LanguageCatalogProvider {
	return {
		getVaultProperties: () => props,
		getClassifierContexts: () => ['ctxA', 'ctxB'],
		getPartialPaths: () => [],
		getLayoutPaths: () => [],
		resolveTargetContract: () => ({ status: 'missing' }),
		getExportEntries: () => [],
		getVaultNotePaths: () => [],
		getVaultFolderPrefixes: () => [],
		getPositionMarkers: () => [],
		getSubpathsForReceiver: () => null,
		getVaultTags: () => ['#alpha'],
	};
}

describe('Chunk 5.6c property invariants', () => {
	it('templates/completion-5-6c__property-quoting-and-this-first-order', () => {
		return assertProperty(
			'templates/completion-5-6c__property-quoting-and-this-first-order',
			fc.property(
				fc.uniqueArray(
					fc.record({
						rawKey: arbPropertyKey,
						propertyType: arbPropType,
						onThis: fc.boolean(),
					}),
					{ selector: (r) => r.rawKey.toLowerCase(), minLength: 1, maxLength: 20 },
				),
				(rawItems) => {
					const sorted: CatalogPropertyEntry[] = [...rawItems]
						.map((r) => ({
							rawKey: r.rawKey,
							propertyType: r.propertyType,
							onThis: r.onThis,
						}))
						.sort((a, b) => {
							if (a.onThis !== b.onThis) return a.onThis ? -1 : 1;
							return a.rawKey.localeCompare(b.rawKey);
						});

					const res = resolveStaticLanguageCompletions({
						zone: 'query-body',
						docText: '.',
						cursorOffset: 1,
						folderRole: 'note',
						activeSlice: '.',
						activeSliceFrom: 0,
						catalog: makeStubCatalog(sorted),
					});
					expect(res).not.toBeNull();
					const candidates = res!.candidates;
					expect(candidates).toHaveLength(sorted.length);

					let sawNonThis = false;
					for (let i = 0; i < candidates.length; i++) {
						const c = candidates[i]!;
						const src = sorted.find((s) => s.rawKey === c.label)!;
						if (!src.onThis) sawNonThis = true;
						else expect(sawNonThis).toBe(false);

						if (c.insertText.startsWith('"')) {
							expect(JSON.parse(c.insertText)).toBe(src.rawKey);
						} else {
							expect(c.insertText).toBe(src.rawKey);
							expect(/^[A-Za-z_][A-Za-z0-9_-]*$/.test(c.insertText)).toBe(true);
						}
					}
				},
			),
		);
	});

	it('templates/completion-5-6c__prose-period-non-interference', () => {
		return assertProperty(
			'templates/completion-5-6c__prose-period-non-interference',
			fc.property(
				fc.stringMatching(/^[A-Za-z0-9 ,;!?-]{1,40}$/),
				fc.constantFrom<'prose' | 'comment' | 'single-val' | 'pair-prose' | 'bare-val'>(
					'prose',
					'comment',
					'single-val',
					'pair-prose',
					'bare-val',
				),
				(sentence, mode) => {
					const catalog = makeStubCatalog([
						{ rawKey: 'status', propertyType: 'text', onThis: true },
					]);
					let docStr: string;
					let periodAfterIdx: number;
					if (mode === 'prose') {
						docStr = `${sentence}. Next`;
						periodAfterIdx = sentence.length + 1;
					} else if (mode === 'comment') {
						docStr = `%% ${sentence}. %%`;
						periodAfterIdx = 3 + sentence.length + 1;
					} else if (mode === 'single-val') {
						docStr = `%%.note:: ${sentence}.%%`;
						periodAfterIdx = '%%.note:: '.length + sentence.length + 1;
					} else if (mode === 'pair-prose') {
						docStr = `%%~note::%%${sentence}.%%%%`;
						periodAfterIdx = '%%~note::%%'.length + sentence.length + 1;
					} else {
						docStr = `- note:: ${sentence}.`;
						periodAfterIdx = '- note:: '.length + sentence.length + 1;
					}
					const doc = Text.of(docStr.split('\n'));
					const hit = resolveLanguageZoneCompletionAt(
						doc,
						periodAfterIdx,
						'Notes/Host.md',
						'Rhizome',
						'.obsidian',
						() => false,
						() => catalog,
					);
					expect(hit).toBeNull();
				},
			),
		);
	});

	it('templates/completion-5-6c__local-symbols-cursor-monotonicity', () => {
		const arbIdent = fc.stringMatching(/^[a-z][a-z0-9_]{1,8}$/);
		return assertProperty(
			'templates/completion-5-6c__local-symbols-cursor-monotonicity',
			fc.property(
				fc.uniqueArray(arbIdent, { minLength: 2, maxLength: 6 }),
				fc.constantFrom<'note' | 'templates' | 'partials' | 'layouts'>(
					'note',
					'templates',
					'partials',
					'layouts',
				),
				(idents, folderRole) => {
					const lines = idents.map((id, idx) => `{% assign ${idx} as v_${id} %}`);
					const qBlock =
						folderRole === 'note' || folderRole === 'templates'
							? '{% query q_main %}\n#tag\n{% endquery %}\n'
							: '';
					const splitAt = Math.floor(lines.length / 2);
					const beforePart = `${qBlock}${lines.slice(0, splitAt).join('\n')}\n{{ v_`;
					const full = `${beforePart} }}\n${lines.slice(splitAt).join('\n')}`;
					const symbols = extractLocalCodeBlockSymbols(full, beforePart.length, {
						folderRole,
					});

					const gotRoots = symbols.localVars.map((v) => v.segments[0]);
					for (let i = 0; i < splitAt; i++) {
						expect(gotRoots).toContain(`v_${idents[i]}`);
					}
					for (let i = splitAt; i < idents.length; i++) {
						expect(gotRoots).not.toContain(`v_${idents[i]}`);
					}
					if (folderRole === 'partials' || folderRole === 'layouts') {
						expect(symbols.queryNames).toEqual([]);
					} else {
						expect(symbols.queryNames).toEqual(['q_main']);
					}
				},
			),
		);
	});
});
