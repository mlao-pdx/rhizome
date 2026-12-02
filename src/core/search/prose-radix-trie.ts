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

/**
 * Compressed radix trie dictionary mapping normalized prose terms to `shortDocId` posting maps,
 * supporting exact lookup, prefix walks, bounded row-vector Levenshtein traversal, and compaction.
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
	 * Appends posting maps of every indexed term within Levenshtein edit distance `<= maxEdits`
	 * (`1` or `2`) of `term` using branch-and-bound row-vector DP pruning.
	 */
	collectFuzzy(term: string, maxEdits: 0 | 1 | 2, out: ReadonlyTermPostingMap[]): void {
		if (maxEdits === 0) {
			const exact = this.lookupExact(term);
			if (exact !== null) out.push(exact);
			return;
		}
		if (this.root.children === null) return;

		const m = term.length;
		const initRow = new Uint16Array(m + 1);
		for (let j = 0; j <= m; j++) initRow[j] = j;

		const walk = (node: RadixNode, parentRow: Uint16Array): void => {
			let curRow = parentRow;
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
					const best = del < ins ? (del < sub ? del : sub) : ins < sub ? ins : sub;
					nextRow[j] = best;
					if (best < rowMin) rowMin = best;
				}
				if (rowMin > maxEdits) {
					return;
				}
				curRow = nextRow;
			}

			if (node.postings !== null && node.postings.size > 0 && curRow[m]! <= maxEdits) {
				out.push(node.postings);
			}
			if (node.children !== null) {
				for (const child of node.children.values()) {
					walk(child, curRow);
				}
			}
		};

		for (const child of this.root.children.values()) {
			walk(child, initRow);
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
