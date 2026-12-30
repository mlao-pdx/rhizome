import { describe, expect, it } from 'vitest';
import {
	ALL_QUERY_COMPARISON_OPERATORS,
	FILE_SCALAR_FIELD_TYPES,
	getSearchCompletionSchema,
	isQueryComparisonOperator,
	OBJECT_COLLECTION_SCHEMAS,
	PROSE_FIELD_TYPES,
} from '../../src/core/search';
import {
	createQueryTagEnvironment,
	createRhizomeLiquidInstance,
	getCompletionRegistry,
	isBareRelativeTemporalAtom,
	NEW_NOTE_DEFAULT_FOLDER_RUNGS,
	RhizomeLoopDrop,
} from '../../src/core/templates';

describe('CompletionRegistry 1:1 @core parity', () => {
	it('maintains 1:1 parity with active Liquid tags and excludes all retired tags', () => {
		const env = createQueryTagEnvironment();
		const liquid = createRhizomeLiquidInstance(env, '');
		const registeredLiquidTags = Object.keys(liquid.tags as unknown as Record<string, unknown>)
			.filter((name) => name !== 'inline-comment' && name !== '#')
			.sort();

		const reg = getCompletionRegistry();
		const completionTags = Object.keys(reg.tags).sort();

		expect(completionTags).toEqual(registeredLiquidTags);
		expect(completionTags).toContain('mock');
		expect(completionTags).toContain('query');
		expect(completionTags).toContain('export');
		expect(completionTags).toContain('import');
		expect(completionTags).toContain('rhizome');

		const retired = [
			'liquid',
			'include',
			'unless',
			'endunless',
			'case',
			'when',
			'endcase',
			'comment',
			'endcomment',
			'tablerow',
			'cycle',
			'increment',
			'decrement',
		];
		for (const tag of retired) {
			expect(reg.retiredTags).toContain(tag);
			expect(reg.tags[tag]).toBeUndefined();
			expect(reg.continuationTags.some((c) => c.name === tag)).toBe(false);
		}
	});

	it('maintains 1:1 parity with active Liquid filters, sync/block/export flags, and Post-Core deferrals', () => {
		const env = createQueryTagEnvironment();
		const liquid = createRhizomeLiquidInstance(env, '');
		const registeredLiquidFilters = Object.keys(
			liquid.filters as unknown as Record<string, unknown>,
		).sort();

		const reg = getCompletionRegistry();
		const completionFilters = Object.keys(reg.filters).sort();

		expect(completionFilters).toEqual(registeredLiquidFilters);

		// Chunk 5.5h filters must be present
		expect(reg.filters.spawn).toBeDefined();
		expect(reg.filters.draw).toBeDefined();
		expect(reg.filters.fan).toBeDefined();

		// Surface and purity flags
		expect(reg.filters.content?.isAsync).toBe(true);
		for (const [name, meta] of Object.entries(reg.filters)) {
			if (name !== 'content') {
				expect(meta.isAsync, `Filter '${name}' should not be marked async`).toBe(false);
			}
		}
		expect(reg.filters.banner?.isBlockLevel).toBe(true);
		expect(reg.filters.plot?.isBlockLevel).toBe(true);
		expect(reg.filters.spawn?.isBlockLevel).toBe(false);
		expect(reg.filters.draw?.isBlockLevel).toBe(false);
		expect(reg.filters.typography?.isBlockLevel).toBe(false);

		expect(reg.filters.draw?.disallowedInExport).toBe(true);
		expect(reg.filters.spawn?.disallowedInExport).toBe(false);

		// Post-Core filters deferred until Chunks P.1 and T.3
		expect(reg.postCoreDeferredFilters).toEqual(['visualize', 'dependencies', 'tasks']);
		for (const deferred of reg.postCoreDeferredFilters) {
			expect(reg.filters[deferred]).toBeUndefined();
		}

		// Retired filters excluded
		for (const retired of [
			'agg',
			'merge',
			'prune',
			'locations',
			'find',
			'compact',
			'percent',
			'int',
			'body',
			'strikethrough',
		]) {
			expect(reg.filters[retired]).toBeUndefined();
			expect(reg.retiredFilters).toContain(retired);
		}
	});

	it('maintains 1:1 parity with relational & side-placed nullable ? operators and epistemic checks', () => {
		const schema = getSearchCompletionSchema();
		expect(schema.relationalOperators.length).toBe(38);
		expect([...schema.relationalOperators].sort()).toEqual(
			[...ALL_QUERY_COMPARISON_OPERATORS].sort(),
		);
		expect(new Set(schema.relationalOperators).size).toBe(38);
		for (const op of schema.relationalOperators) {
			expect(isQueryComparisonOperator(op), `Expected valid operator: ${op}`).toBe(true);
		}
		expect(schema.relationalOperators).toContain('?matches');
		expect(schema.relationalOperators).not.toContain('matches?' as never);
		expect(schema.relationalOperators).not.toContain('?matches?' as never);
		expect(schema.keywordOperators).toEqual(['in', 'contains', 'overlaps', 'matches']);
		expect(schema.epistemicChecks).toEqual(['is', 'is not']);
		expect(schema.epistemicStatuses).toEqual([
			'null',
			'present',
			'missing',
			'valid',
			'invalid',
		]);
		expect(schema.durationUnits).toEqual(['d', 'w', 'mo', 'q', 'y', 'h', 'min', 's', 'ms']);
	});

	it('maintains 1:1 parity with file.*, prose.*, and OBJECT_COLLECTION_SCHEMAS (including mentions.path)', () => {
		const schema = getSearchCompletionSchema();

		expect(Object.keys(schema.fileFields).sort()).toEqual(
			Object.keys(FILE_SCALAR_FIELD_TYPES).sort(),
		);
		expect(schema.fileFields.nnOrder.propertyType).toBe('number');

		expect(Object.keys(schema.proseFields).sort()).toEqual(
			Object.keys(PROSE_FIELD_TYPES).sort(),
		);
		expect(schema.templateOnlyProseFields.paragraphSentences.subfields).toEqual([
			'words',
			'sentences',
			'sentenceWords',
		]);

		expect(Object.keys(schema.objectCollections).sort()).toEqual(
			Object.keys(OBJECT_COLLECTION_SCHEMAS).sort(),
		);
		for (const [colName, colSchema] of Object.entries(OBJECT_COLLECTION_SCHEMAS)) {
			const regCol =
				schema.objectCollections[colName as keyof typeof schema.objectCollections];
			expect(Object.keys(regCol).sort()).toEqual(Object.keys(colSchema).sort());
		}
		expect(Object.keys(schema.objectCollections.mentions)).toEqual(['path']);
		expect(Object.keys(schema.objectCollections.tasks)).toHaveLength(20);
	});

	it('maintains 1:1 parity with the 19 @ temporal anchors, @* runtime globals, and Drop/runtime subfields', () => {
		const reg = getCompletionRegistry();
		expect(reg.search.temporalAnchors).toHaveLength(19);
		expect(new Set(reg.search.temporalAnchors).size).toBe(19);
		for (const anchor of reg.search.temporalAnchors) {
			expect(anchor.startsWith('@')).toBe(true);
			expect(
				isBareRelativeTemporalAtom(anchor.slice(1)),
				`Invalid temporal anchor: ${anchor}`,
			).toBe(true);
		}

		// @template.folders.* ladder rungs
		expect(reg.templateFolderRungs).toEqual([...NEW_NOTE_DEFAULT_FOLDER_RUNGS, 'default']);
		expect(reg.templateSubfields).toContain('folders');
		expect(reg.templateSubfields).toContain('prose');
		expect(reg.templateSubfields).toContain('mentions');

		// @loop.* parity with RhizomeLoopDrop
		const sampleLoop = new RhizomeLoopDrop(3, 'items', 'item');
		for (const key of reg.loopSubfields) {
			expect(
				key in sampleLoop ||
					typeof (sampleLoop as unknown as Record<string, unknown>)[key] === 'function',
				`Expected RhizomeLoopDrop to expose '${key}'`,
			).toBe(true);
		}
		expect(reg.loopSubfields).toEqual(
			expect.arrayContaining([
				'index',
				'index0',
				'rindex',
				'rindex0',
				'first',
				'last',
				'length',
				'prev',
				'next',
				'parentloop',
			]),
		);

		// @platform.* flags
		expect(reg.platformSubfields).toEqual(
			expect.arrayContaining([
				'isDesktop',
				'isMobile',
				'isMacOS',
				'isWin',
				'isLinux',
				'isIosApp',
				'isAndroidApp',
				'isPhone',
				'isTablet',
				'isSafari',
			]),
		);

		// Uncertain & shaping Drop subfields
		expect(reg.dropSubfields.uncertainAndInterval).toEqual(
			expect.arrayContaining([
				'mean',
				'p5',
				'p10',
				'p25',
				'p50',
				'p75',
				'p80',
				'p90',
				'p95',
				'low',
				'high',
				'spread',
				'min',
				'max',
				'start',
				'end',
				'duration',
				'width',
				'true',
				'match',
				'false',
				'early',
				'late',
				'both',
			]),
		);
		expect(reg.dropSubfields.groupByBucket).toEqual(['name', 'items', 'size', 'groups']);
		expect(reg.dropSubfields.treeNode).toEqual(['item', 'children', 'depth', 'size']);
		expect(reg.dropSubfields.driverRow).toEqual(
			expect.arrayContaining([
				'driver',
				'link',
				'share',
				'rho',
				'lowOutcome',
				'highOutcome',
				'swing',
				'polarity',
				'items',
			]),
		);
	});
});
