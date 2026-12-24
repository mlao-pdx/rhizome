import { XxHash64Accumulator } from '@core/hash/xxhash64';
import {
	tokenizeMentionSurface,
	type ParsedSearchPhraseToken,
} from '@core/scanner/prose-stopwords';
import {
	EMPTY_FROZEN_ARRAY,
	type MentionRef,
	type NormalizedDocument,
	type ProseIndex,
} from '@core/search';
import type { TFile } from 'obsidian';
import type { BacklinkSnapshot } from './backlink-index';

export interface MentionIndexDeps {
	readonly getProseIndex: () => ProseIndex | null;
	readonly getProseRevision: () => number;
	readonly getBacklinkSnapshot: () => BacklinkSnapshot | undefined;
	readonly getBacklinkProjectionRevision: () => number;
	readonly getLiveDocuments: () => Iterable<NormalizedDocument>;
	readonly getLiveDocumentCount?: (() => number) | undefined;
	readonly getDocumentByPath: (path: string) => NormalizedDocument | undefined;
	readonly getFileByPath: (path: string) => TFile | null;
	readonly isEligibleSource: (path: string) => boolean;
	readonly getDocumentMutationRevision?: (() => number) | undefined;
	readonly getLocale?: (() => string) | undefined;
}

interface CompiledTargetSurfaces {
	readonly targetPath: string;
	readonly coreDigestHex: string;
	readonly phrases: ReadonlyArray<readonly ParsedSearchPhraseToken[]>;
}

interface CachedIncomingEntry {
	readonly coreDigestHex: string;
	readonly proseRevision: number;
	readonly backlinkRevision: number;
	readonly refs: readonly MentionRef[];
}

/**
 * Lazy Plane-2 sidecar resolver joining `ProseIndex`, `NormalizedDocument` target surfaces
 * (`file.basename` + `aliases`), and `BacklinkIndex` subtraction (`ProseIndex \ Backlinks \ {self}`).
 */
export class MentionIndex {
	private readonly deps: MentionIndexDeps;
	private readonly incomingByTarget = new Map<string, CachedIncomingEntry>();
	private readonly compiledTargetByPath = new Map<string, CompiledTargetSurfaces>();
	private reverseAnchorIndex: Map<string, CompiledTargetSurfaces[]> | null = null;
	private reverseBuiltDocRev = -1;
	private reverseBuiltDocCount = -1;
	private readonly outgoingBySource = new Map<
		string,
		{
			readonly proseRev: number;
			readonly backlinkRev: number;
			readonly docRev: number;
			readonly targets: readonly string[];
		}
	>();

	constructor(deps: MentionIndexDeps) {
		this.deps = deps;
	}

	private compileSurfacesForDoc(doc: NormalizedDocument): CompiledTargetSurfaces {
		const cached = this.compiledTargetByPath.get(doc.file.path);
		if (cached && cached.coreDigestHex === doc.coreDigest.hex) return cached;
		const locale = this.deps.getLocale ? this.deps.getLocale() : 'en';
		const seenFp = new Set<string>();
		const phrases: Array<readonly ParsedSearchPhraseToken[]> = [];
		const pushSurface = (raw: string): void => {
			const toks = tokenizeMentionSurface(raw, locale);
			if (!toks || toks.length === 0) return;
			const fp = toks.map((t) => `${t.relOffset}:${t.term}`).join('|');
			if (seenFp.has(fp)) return;
			seenFp.add(fp);
			phrases.push(toks);
		};
		pushSurface(doc.file.basename);
		for (let i = 0; i < doc.aliases.length; i++) pushSurface(doc.aliases[i]!);
		const entry: CompiledTargetSurfaces = {
			targetPath: doc.file.path,
			coreDigestHex: doc.coreDigest.hex,
			phrases,
		};
		this.compiledTargetByPath.set(doc.file.path, entry);
		return entry;
	}

	private collectLinkedSourcesForTarget(targetPath: string): ReadonlySet<string> {
		const set = new Set<string>();
		const snapshot = this.deps.getBacklinkSnapshot();
		if (snapshot) {
			const tfile = this.deps.getFileByPath(targetPath);
			const sources = tfile ? snapshot.get(tfile) : undefined;
			if (sources) {
				for (const [srcFile, count] of sources) {
					if (count > 0) set.add(srcFile.path);
				}
			}
		}
		const targetDoc = this.deps.getDocumentByPath(targetPath);
		if (targetDoc?.backlinks) {
			for (let i = 0; i < targetDoc.backlinks.length; i++)
				set.add(targetDoc.backlinks[i]!.path);
		}
		return set;
	}

	private sourceLinksOrEmbedsHitTarget(
		sourcePath: string,
		targetPath: string,
		linkedSources?: ReadonlySet<string>,
	): boolean {
		const srcDoc = this.deps.getDocumentByPath(sourcePath);
		if (srcDoc) {
			for (let i = 0; i < srcDoc.links.length; i++) {
				if (srcDoc.links[i]!.path === targetPath) return true;
			}
			for (let i = 0; i < srcDoc.embeds.length; i++) {
				if (srcDoc.embeds[i]!.path === targetPath) return true;
			}
			return false;
		}
		if (linkedSources) return linkedSources.has(sourcePath);
		const snapshot = this.deps.getBacklinkSnapshot();
		const tfile = snapshot ? this.deps.getFileByPath(targetPath) : null;
		const srcFile = snapshot ? this.deps.getFileByPath(sourcePath) : null;
		if (snapshot && tfile && srcFile) {
			return (snapshot.get(tfile)?.get(srcFile) ?? 0) > 0;
		}
		return false;
	}

	/** Resolves sorted, frozen incoming unlinked `MentionRef[]` for `targetDoc`. */
	getMentionsForTarget(targetDoc: NormalizedDocument): readonly MentionRef[] {
		const proseIndex = this.deps.getProseIndex();
		if (!proseIndex) return EMPTY_FROZEN_ARRAY;
		const proseRev = this.deps.getProseRevision();
		const backlinkRev = this.deps.getBacklinkProjectionRevision();
		const hit = this.incomingByTarget.get(targetDoc.file.path);
		if (
			hit &&
			hit.coreDigestHex === targetDoc.coreDigest.hex &&
			hit.proseRevision === proseRev &&
			hit.backlinkRevision === backlinkRev
		) {
			return hit.refs;
		}
		const compiled = this.compileSurfacesForDoc(targetDoc);
		if (compiled.phrases.length === 0) {
			this.incomingByTarget.set(targetDoc.file.path, {
				coreDigestHex: targetDoc.coreDigest.hex,
				proseRevision: proseRev,
				backlinkRevision: backlinkRev,
				refs: EMPTY_FROZEN_ARRAY,
			});
			return EMPTY_FROZEN_ARRAY;
		}
		const linkedSources = this.collectLinkedSourcesForTarget(targetDoc.file.path);
		const candidates = new Set<string>();
		for (let i = 0; i < compiled.phrases.length; i++) {
			const matches = proseIndex.findPathsMatchingPhraseTokens(compiled.phrases[i]!);
			for (let j = 0; j < matches.length; j++) {
				const src = matches[j]!;
				if (
					src !== targetDoc.file.path &&
					!linkedSources.has(src) &&
					this.deps.isEligibleSource(src) &&
					!this.sourceLinksOrEmbedsHitTarget(src, targetDoc.file.path, linkedSources)
				) {
					candidates.add(src);
				}
			}
		}
		const sorted = [...candidates].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
		const refs: readonly MentionRef[] =
			sorted.length === 0
				? EMPTY_FROZEN_ARRAY
				: Object.freeze(sorted.map((p) => Object.freeze({ path: p })));
		this.incomingByTarget.set(targetDoc.file.path, {
			coreDigestHex: targetDoc.coreDigest.hex,
			proseRevision: proseRev,
			backlinkRevision: backlinkRev,
			refs,
		});
		return refs;
	}

	private ensureReverseAnchorIndex(docRev: number): Map<string, CompiledTargetSurfaces[]> {
		const knownCount = this.deps.getLiveDocumentCount?.();
		if (
			this.reverseAnchorIndex !== null &&
			this.reverseBuiltDocRev === docRev &&
			(knownCount === undefined || this.reverseBuiltDocCount === knownCount)
		) {
			return this.reverseAnchorIndex;
		}
		const map = new Map<string, CompiledTargetSurfaces[]>();
		let count = 0;
		for (const d of this.deps.getLiveDocuments()) {
			count++;
			if (!this.deps.isEligibleSource(d.file.path)) continue;
			const compiled = this.compileSurfacesForDoc(d);
			if (compiled.phrases.length === 0) continue;
			const anchors = new Set<string>();
			for (let p = 0; p < compiled.phrases.length; p++)
				anchors.add(compiled.phrases[p]![0]!.term);
			for (const anchor of anchors) {
				const bucket = map.get(anchor);
				if (bucket) bucket.push(compiled);
				else map.set(anchor, [compiled]);
			}
		}
		this.reverseAnchorIndex = map;
		this.reverseBuiltDocRev = docRev;
		this.reverseBuiltDocCount = count;
		return map;
	}

	/** Resolves sorted target paths mentioned unlinked inside `sourcePath` in O(|source terms|). */
	getOutgoingMentionsFromSource(sourcePath: string): readonly string[] {
		const proseIndex = this.deps.getProseIndex();
		if (!proseIndex || !this.deps.isEligibleSource(sourcePath)) return EMPTY_FROZEN_ARRAY;
		const proseRev = this.deps.getProseRevision();
		const backlinkRev = this.deps.getBacklinkProjectionRevision();
		const docRev = this.deps.getDocumentMutationRevision?.() ?? 0;
		const hit = this.outgoingBySource.get(sourcePath);
		if (
			hit &&
			hit.proseRev === proseRev &&
			hit.backlinkRev === backlinkRev &&
			hit.docRev === docRev
		) {
			return hit.targets;
		}
		const docTerms = proseIndex.getDocumentTerms(sourcePath);
		if (docTerms.length === 0) {
			this.outgoingBySource.set(sourcePath, {
				proseRev,
				backlinkRev,
				docRev,
				targets: EMPTY_FROZEN_ARRAY,
			});
			return EMPTY_FROZEN_ARRAY;
		}
		const anchorMap = this.ensureReverseAnchorIndex(docRev);
		const checked = new Set<string>();
		const matched: string[] = [];
		for (let i = 0; i < docTerms.length; i++) {
			const bucket = anchorMap.get(docTerms[i]!);
			if (!bucket) continue;
			for (let j = 0; j < bucket.length; j++) {
				const cand = bucket[j]!;
				if (cand.targetPath === sourcePath || checked.has(cand.targetPath)) continue;
				checked.add(cand.targetPath);
				if (this.sourceLinksOrEmbedsHitTarget(sourcePath, cand.targetPath)) continue;
				for (let p = 0; p < cand.phrases.length; p++) {
					if (proseIndex.pathMatchesPhraseTokens(sourcePath, cand.phrases[p]!)) {
						matched.push(cand.targetPath);
						break;
					}
				}
			}
		}
		matched.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
		const frozen = matched.length === 0 ? EMPTY_FROZEN_ARRAY : Object.freeze(matched);
		this.outgoingBySource.set(sourcePath, { proseRev, backlinkRev, docRev, targets: frozen });
		return frozen;
	}

	evictPath(path: string): void {
		this.incomingByTarget.delete(path);
		this.compiledTargetByPath.delete(path);
		this.outgoingBySource.clear();
		this.reverseAnchorIndex = null;
	}

	rename(oldPath: string, newPath: string): void {
		this.evictPath(oldPath);
		this.evictPath(newPath);
	}

	clear(): void {
		this.incomingByTarget.clear();
		this.compiledTargetByPath.clear();
		this.outgoingBySource.clear();
		this.reverseAnchorIndex = null;
		this.reverseBuiltDocRev = -1;
		this.reverseBuiltDocCount = -1;
	}

	digest(): string {
		const acc = new XxHash64Accumulator();
		const sortedDocs = [...this.deps.getLiveDocuments()]
			.filter((d) => this.deps.isEligibleSource(d.file.path))
			.sort((a, b) => (a.file.path < b.file.path ? -1 : a.file.path > b.file.path ? 1 : 0));
		acc.updateTag(0x6d, sortedDocs.length);
		for (let i = 0; i < sortedDocs.length; i++) {
			const d = sortedDocs[i]!;
			const refs = this.getMentionsForTarget(d);
			acc.updateString(d.file.path);
			acc.updateU32(refs.length);
			for (let j = 0; j < refs.length; j++) acc.updateString(refs[j]!.path);
		}
		return acc.digest().hex;
	}
}
