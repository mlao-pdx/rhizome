/** Posting entry per `shortDocId`: unboxed 30-bit SMI when `freq === 1`, else sorted `Uint32Array`. */
export type DocPostingValue = number | Uint32Array;

export type TermPostingMap = Map<number, DocPostingValue>;
export type ReadonlyTermPostingMap = ReadonlyMap<number, DocPostingValue>;

interface RadixNode {
	prefix: string;
	postings: TermPostingMap | null;
	children: Map<number, RadixNode> | null;
}

function commonPrefixLength(a: string, aOffset: number, b: string): number {
	const max = Math.min(a.length - aOffset, b.length);
	let i = 0;
	while (i < max && a.charCodeAt(aOffset + i) === b.charCodeAt(i)) {
		i++;
	}
	return i;
}

export interface FuzzyEditPolicy {
	readonly maxEdits: 0 | 1 | 2 | 3;
	readonly requireFirstCharMatch: boolean;
}

/**
 * Computes the length-scaled Damerau-Levenshtein edit budget for a normalized prose term:
 * - `length <= 3`: `0` edits (exact whole-word match; acronyms and short words stay crisp)
 * - `4 <= length <= 5`: `1` edit
 * - `6 <= length <= 11`: `2` edits
 * - `length >= 12`: `3` edits with a mandatory leading-character match (`term[0] === candidate[0]`)
 */
export function resolveFuzzyEditPolicy(term: string): FuzzyEditPolicy {
	const len = term.length;
	if (len <= 3) return { maxEdits: 0, requireFirstCharMatch: false };
	if (len <= 5) return { maxEdits: 1, requireFirstCharMatch: false };
	if (len <= 11) return { maxEdits: 2, requireFirstCharMatch: false };
	return { maxEdits: 3, requireFirstCharMatch: true };
}

/**
 * Compressed radix trie dictionary mapping normalized prose terms to `shortDocId` posting maps,
 * supporting exact lookup, prefix walks, bounded OSA Damerau-Levenshtein traversal, and compaction.
 */
export class ProseRadixTrie {
	private readonly root: RadixNode = { prefix: '', postings: null, children: null };
	private termCount = 0;

	/** Number of distinct terminal terms currently held in the trie. */
	get size(): number {
		return this.termCount;
	}

	/** Clears all terms and postings from the trie. */
	clear(): void {
		this.root.postings = null;
		this.root.children = null;
		this.termCount = 0;
	}

	/** Inserts or replaces `posting` for `(term, docId)`. */
	setPosting(term: string, docId: number, posting: DocPostingValue): void {
		let node = this.root;
		let offset = 0;

		while (offset < term.length) {
			const firstCode = term.charCodeAt(offset);
			let children = node.children;
			if (children === null) {
				children = new Map<number, RadixNode>();
				node.children = children;
			}
			const child = children.get(firstCode);
			if (child === undefined) {
				const postings: TermPostingMap = new Map([[docId, posting]]);
				children.set(firstCode, {
					prefix: term.slice(offset),
					postings,
					children: null,
				});
				this.termCount++;
				return;
			}

			const shared = commonPrefixLength(term, offset, child.prefix);
			if (shared < child.prefix.length) {
				const commonLabel = child.prefix.slice(0, shared);
				const childRest = child.prefix.slice(shared);
				const splitNode: RadixNode = {
					prefix: commonLabel,
					postings: null,
					children: new Map<number, RadixNode>([[childRest.charCodeAt(0), child]]),
				};
				child.prefix = childRest;
				children.set(firstCode, splitNode);

				offset += shared;
				if (offset === term.length) {
					splitNode.postings = new Map([[docId, posting]]);
					this.termCount++;
					return;
				}
				const leafLabel = term.slice(offset);
				splitNode.children!.set(leafLabel.charCodeAt(0), {
					prefix: leafLabel,
					postings: new Map([[docId, posting]]),
					children: null,
				});
				this.termCount++;
				return;
			}

			offset += shared;
			node = child;
		}

		if (node.postings === null) {
			node.postings = new Map([[docId, posting]]);
			this.termCount++;
		} else {
			node.postings.set(docId, posting);
		}
	}

	/** Exact $O(|term|)$ lookup without allocations. */
	lookupExact(term: string): ReadonlyTermPostingMap | null {
		let node = this.root;
		let offset = 0;
		while (offset < term.length) {
			const child = node.children?.get(term.charCodeAt(offset));
			if (child === undefined) return null;
			const shared = commonPrefixLength(term, offset, child.prefix);
			if (shared < child.prefix.length) return null;
			offset += shared;
			node = child;
		}
		return node.postings !== null && node.postings.size > 0 ? node.postings : null;
	}

	/** Appends posting maps of every indexed term beginning with `stem` into `out`. */
	collectPrefix(stem: string, out: ReadonlyTermPostingMap[]): void {
		let node = this.root;
		let offset = 0;
		while (offset < stem.length) {
			const child = node.children?.get(stem.charCodeAt(offset));
			if (child === undefined) return;
			const rem = stem.length - offset;
			const shared = commonPrefixLength(stem, offset, child.prefix);
			if (rem <= child.prefix.length) {
				if (shared < rem) return;
				this.collectSubtree(child, out);
				return;
			}
			if (shared < child.prefix.length) return;
			offset += shared;
			node = child;
		}
		this.collectSubtree(node, out);
	}

	private collectSubtree(node: RadixNode, out: ReadonlyTermPostingMap[]): void {
		if (node.postings !== null && node.postings.size > 0) {
			out.push(node.postings);
		}
		if (node.children !== null) {
			for (const child of node.children.values()) {
				this.collectSubtree(child, out);
			}
		}
	}

	/**
	 * Appends posting maps of every indexed term within Optimal String Alignment (OSA)
	 * Damerau-Levenshtein distance `<= maxEdits` (`0..3`, counting adjacent transpositions as `1`
	 * edit) of `term` using two-row branch-and-bound DP pruning. When `requireFirstCharMatch` is
	 * `true` (e.g. `maxEdits === 3` on `12+`-char words), restricts traversal to the root child
	 * matching `term[0]`.
	 */
	collectFuzzy(
		term: string,
		maxEdits: 0 | 1 | 2 | 3,
		out: ReadonlyTermPostingMap[],
		requireFirstCharMatch = false,
	): void {
		if (maxEdits === 0 || term.length === 0) {
			const exact = this.lookupExact(term);
			if (exact !== null) out.push(exact);
			return;
		}
		if (this.root.children === null) return;

		const m = term.length;
		const initRow = new Uint16Array(m + 1);
		for (let j = 0; j <= m; j++) initRow[j] = j;

		const walk = (
			node: RadixNode,
			parentRow: Uint16Array,
			parentPrevRow: Uint16Array | null,
			parentLastChCode: number,
		): void => {
			let curRow = parentRow;
			let prevRow = parentPrevRow;
			let prevChCode = parentLastChCode;
			const label = node.prefix;

			for (let k = 0; k < label.length; k++) {
				const chCode = label.charCodeAt(k);
				const nextRow = new Uint16Array(m + 1);
				nextRow[0] = curRow[0]! + 1;
				let rowMin = nextRow[0];

				for (let j = 1; j <= m; j++) {
					const cost = term.charCodeAt(j - 1) === chCode ? 0 : 1;
					const del = curRow[j]! + 1;
					const ins = nextRow[j - 1]! + 1;
					const sub = curRow[j - 1]! + cost;
					let best = del < ins ? (del < sub ? del : sub) : ins < sub ? ins : sub;
					if (
						prevRow !== null &&
						j >= 2 &&
						chCode === term.charCodeAt(j - 2) &&
						prevChCode === term.charCodeAt(j - 1)
					) {
						const trans = prevRow[j - 2]! + 1;
						if (trans < best) best = trans;
					}
					nextRow[j] = best;
					if (best < rowMin) rowMin = best;
				}
				// Even if a future step uses an adjacent transposition with `chCode`, that step ends
				// with cost `prevRow[j - 2] + 1 >= curRowMin + 1`, so `Math.min(rowMin, curRowMin + 1) > maxEdits`
				// is an exact lower bound on every descendant row.
				let curRowMin = curRow[0]!;
				for (let j = 1; j <= m; j++) {
					const v = curRow[j]!;
					if (v < curRowMin) curRowMin = v;
				}
				if (rowMin > maxEdits && curRowMin + 1 > maxEdits) {
					return;
				}
				prevRow = curRow;
				curRow = nextRow;
				prevChCode = chCode;
			}

			if (node.postings !== null && node.postings.size > 0 && curRow[m]! <= maxEdits) {
				out.push(node.postings);
			}
			if (node.children !== null) {
				for (const child of node.children.values()) {
					walk(child, curRow, prevRow, prevChCode);
				}
			}
		};

		if (requireFirstCharMatch) {
			const firstChild = this.root.children.get(term.charCodeAt(0));
			if (firstChild !== undefined) {
				walk(firstChild, initRow, null, -1);
			}
			return;
		}

		for (const child of this.root.children.values()) {
			walk(child, initRow, null, -1);
		}
	}

	/**
	 * Removes postings for tombstoned `docId`s not in `liveDocIds` and re-compresses
	 * emptied branches.
	 */
	vacuum(liveDocIds: ReadonlySet<number>): void {
		let survivingTerms = 0;

		const compact = (node: RadixNode, isRoot: boolean): boolean => {
			if (node.postings !== null) {
				for (const docId of node.postings.keys()) {
					if (!liveDocIds.has(docId)) {
						node.postings.delete(docId);
					}
				}
				if (node.postings.size === 0) {
					node.postings = null;
				} else {
					survivingTerms++;
				}
			}

			if (node.children !== null) {
				for (const [keyCode, child] of node.children) {
					if (!compact(child, false)) {
						node.children.delete(keyCode);
					}
				}
				if (node.children.size === 0) {
					node.children = null;
				} else if (!isRoot && node.postings === null && node.children.size === 1) {
					const onlyChild = node.children.values().next().value!;
					node.prefix += onlyChild.prefix;
					node.postings = onlyChild.postings;
					node.children = onlyChild.children;
				}
			}

			return isRoot || node.postings !== null || node.children !== null;
		};

		compact(this.root, true);
		this.termCount = survivingTerms;
	}
}
