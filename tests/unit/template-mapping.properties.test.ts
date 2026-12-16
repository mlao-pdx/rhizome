import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	compareFolderPathsNaturally,
	normalizeTemplateMappings,
	resolveMappedTemplateForFolder,
} from '../../src/core/templates';
import { assertProperty } from '../support/assertProperty';

const segArb = fc.constantFrom(
	'Archive',
	'archive',
	'Inbox',
	'Projects',
	'projects',
	'Sprint 1',
	'Sprint 2',
	'Sprint 10',
	'Sprint 20',
	'Q1',
	'Q4',
);

const folderPathArb = fc
	.array(segArb, { minLength: 1, maxLength: 4 })
	.map((segs) => segs.join('/'));

describe('template-mapping property invariants', () => {
	it('compareFolderPathsNaturally forms a strict total order and orders every ancestor before its descendants', async () => {
		await assertProperty(
			'templates/template-mapping__natural-sort-strict-total-order',
			fc.property(folderPathArb, folderPathArb, folderPathArb, segArb, (a, b, c, child) => {
				expect(compareFolderPathsNaturally(a, a)).toBe(0);

				const ab = Math.sign(compareFolderPathsNaturally(a, b));
				const ba = Math.sign(compareFolderPathsNaturally(b, a));
				expect(ab + ba).toBe(0);
				if (a !== b) {
					expect(ab).not.toBe(0);
				}

				const bc = Math.sign(compareFolderPathsNaturally(b, c));
				if (ab < 0 && bc < 0) {
					expect(Math.sign(compareFolderPathsNaturally(a, c))).toBe(-1);
				}

				expect(Math.sign(compareFolderPathsNaturally(a, `${a}/${child}`))).toBe(-1);
			}),
			{ numRuns: 300 },
		);
	});

	it('resolveMappedTemplateForFolder always picks the deepest mapped ancestor case-insensitively while rejecting root and rhizomeFolder', async () => {
		const cfg = { rhizomeFolder: '◊Rhizome', configDir: '.obsidian' };
		await assertProperty(
			'templates/template-mapping__longest-prefix-specificity-and-root-immunity',
			fc.property(
				fc.array(segArb, { minLength: 2, maxLength: 4 }),
				fc.boolean(),
				(segments, reverseOrder) => {
					const ancestor = segments.slice(0, 1).join('/');
					const deeper = segments.slice(0, 2).join('/');
					const leaf = segments.join('/');
					const raw = [
						{ folder: ancestor, template: 'ParentTpl' },
						{ folder: deeper, template: 'ChildTpl' },
						{ folder: '◊Rhizome/sub', template: 'HiddenTpl' },
					];
					if (reverseOrder) raw.reverse();
					const normalized = normalizeTemplateMappings(raw, [], cfg);

					expect(resolveMappedTemplateForFolder('', normalized, cfg)).toBeNull();
					expect(resolveMappedTemplateForFolder('/', normalized, cfg)).toBeNull();
					expect(
						resolveMappedTemplateForFolder('◊rhizome/sub/leaf', normalized, cfg),
					).toBeNull();

					const resolved = resolveMappedTemplateForFolder(
						leaf.toUpperCase(),
						normalized,
						cfg,
					);
					expect(resolved?.template).toBe('ChildTpl');
				},
			),
			{ numRuns: 200 },
		);
	});
});
