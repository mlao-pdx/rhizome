import * as fc from 'fast-check';
import { Context } from 'liquidjs';
import { describe, expect, it } from 'vitest';
import {
	isTreeNode,
	listFilter,
	lookupFilter,
	MAX_TREE_DEPTH,
	parseArgListFromString,
	targetsFilter,
	type TreeNode,
	treeFilter,
} from '../../src/core/templates';
import { assertProperty } from '../support/assertProperty';

function countDescendants(node: TreeNode): number {
	let total = 0;
	for (const child of node.children) {
		total += 1 + countDescendants(child);
	}
	return total;
}

function collectVisitedIds(nodes: readonly TreeNode[], out = new Set<string>()): Set<string> {
	for (const node of nodes) {
		const rec = node.item as { id: string };
		out.add(rec.id);
		collectVisitedIds(node.children, out);
	}
	return out;
}

function assertAcyclicAndDepthInvariants(
	nodes: readonly TreeNode[],
	expectedDepth: number,
	ancestors = new Set<string>(),
): void {
	for (const node of nodes) {
		expect(isTreeNode(node)).toBe(true);
		expect(node.depth).toBe(expectedDepth);
		expect(node.depth).toBeLessThanOrEqual(MAX_TREE_DEPTH);
		expect(node.size).toBe(countDescendants(node));

		const id = (node.item as { id: string }).id;
		expect(ancestors.has(id)).toBe(false);
		ancestors.add(id);
		assertAcyclicAndDepthInvariants(node.children, expectedDepth + 1, ancestors);
		ancestors.delete(id);
	}
}

const treeParentsIdArgs = parseArgListFromString('parents, id: id');
const listTitleArgs = parseArgListFromString('title');
const lookupUpTargetsArgs = parseArgListFromString('foreign, (links | targets: "up")');
const lookupTargetArgs = parseArgListFromString('foreign, target');
const upEvalArgs = {
	positional: ['up'],
	named: new Map<string, unknown>(),
	duplicateNamedKeys: [],
};

describe('Template graph filters property invariants', () => {
	it('treeFilter terminates acyclically, preserves exact descendant sizes, visits every item when roots is omitted, and renders cleanly via listFilter', async () => {
		const graphItemsArb = fc
			.integer({ min: 0, max: 10 })
			.chain((n) =>
				fc.array(
					fc.subarray(
						Array.from({ length: n }, (_, k) => `node_${k}`),
						{ maxLength: Math.min(2, n) },
					),
					{ minLength: n, maxLength: n },
				),
			)
			.map((parentsPerNode) =>
				parentsPerNode.map((parents, idx) => ({
					id: `node_${idx}`,
					title: `Item ${idx}`,
					parents,
				})),
			);

		await assertProperty(
			'templates/graph-filters__tree-acyclic-completeness-and-list-rendering',
			fc.property(graphItemsArb, (items) => {
				const snapshotBefore = JSON.stringify(items);
				const roots = treeFilter(items, treeParentsIdArgs);

				expect(JSON.stringify(items)).toBe(snapshotBefore);
				assertAcyclicAndDepthInvariants(roots, 0);

				const visited = collectVisitedIds(roots);
				expect(visited.size).toBe(items.length);

				const md = listFilter(roots, listTitleArgs);
				if (items.length === 0) {
					expect(md).toBe('');
				} else {
					const checkVisibleUpToHorizon = (nodes: readonly TreeNode[]): void => {
						for (const n of nodes) {
							if (n.depth <= 6) {
								expect(md).toContain((n.item as { title: string }).title);
							}
							checkVisibleUpToHorizon(n.children);
						}
					};
					checkVisibleUpToHorizon(roots);
				}
			}),
		);
	});

	it('lookupFilter and targetsFilter preserve non-mutation, deduplication, and scalar vs array shape invariants', async () => {
		const linkListArb = fc.array(
			fc.record({
				resolvedPath: fc.option(fc.constantFrom('a.md', 'b.md', 'c.md'), { nil: null }),
				property: fc.option(fc.constantFrom('up', 'Up', 'UP', 'related'), { nil: null }),
			}),
			{ maxLength: 8 },
		);

		await assertProperty(
			'templates/graph-filters__link-paths-and-lookup-shape-invariants',
			fc.property(linkListArb, (links) => {
				const note = { file: { path: 'self.md' }, links };
				const before = JSON.stringify(note);

				const allPaths = targetsFilter(note);
				const upPaths = targetsFilter(note, upEvalArgs);

				expect(JSON.stringify(note)).toBe(before);
				expect(new Set(allPaths).size).toBe(allPaths.length);
				expect(new Set(upPaths).size).toBe(upPaths.length);
				for (const p of upPaths) {
					expect(allPaths).toContain(p);
				}

				const foreign = [
					{ file: { path: 'a.md', basename: 'A' } },
					{ file: { path: 'b.md', basename: 'B' } },
				];
				const ctx = new Context({ foreign });
				const arrProjected = lookupFilter.call(
					{ context: ctx },
					[note],
					lookupUpTargetsArgs,
				) as unknown[];
				expect(Array.isArray(arrProjected[0])).toBe(true);

				const scalarProjected = lookupFilter.call(
					{ context: ctx },
					[{ target: 'a.md' }, { target: 'missing.md' }],
					lookupTargetArgs,
				) as unknown[];
				expect(scalarProjected[0]).toBe(foreign[0]);
				expect(scalarProjected[1]).toBeNull();
			}),
		);
	});
});
