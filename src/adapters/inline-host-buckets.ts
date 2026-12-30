import { normalizePath } from 'obsidian';
import type { InlineTaskDependencyTracker } from './task-reactive-helpers';

export interface ActiveInlineSubscriber {
	readonly id: number;
	path: string;
	readonly usesTreeOrder: boolean;
	readonly usesProse: boolean;
	readonly usesMentions: boolean;
	readonly onChange: () => void;
	readonly onRename: ((newPath: string) => void) | undefined;
	readonly signal: AbortSignal | undefined;
	readonly onAbort: () => void;
}

export interface PathSubscriberBucket {
	readonly subs: Set<ActiveInlineSubscriber>;
	lastRevisionHash: string;
	lastTreeOrderRevisionHash: string;
	lastProseRevisionHash: string;
	lastMentionsRevisionHash: string;
	lastHeadingStructureKey: string;
}

export interface ResolvedBucketHashes {
	readonly revisionHash: string;
	readonly treeOrderRevisionHash: string;
	readonly proseRevisionHash: string;
	readonly mentionsRevisionHash: string;
	readonly headingStructureKey: string;
}

export function createEmptyPathBucket(initial?: ResolvedBucketHashes): PathSubscriberBucket {
	return {
		subs: new Set(),
		lastRevisionHash: initial?.revisionHash ?? '',
		lastTreeOrderRevisionHash: initial?.treeOrderRevisionHash ?? '',
		lastProseRevisionHash: initial?.proseRevisionHash ?? '',
		lastMentionsRevisionHash: initial?.mentionsRevisionHash ?? '',
		lastHeadingStructureKey: initial?.headingStructureKey ?? '',
	};
}

export function bucketHasActiveSubscriberWith(
	bucket: PathSubscriberBucket | undefined,
	predicate: (sub: ActiveInlineSubscriber) => boolean,
): boolean {
	if (!bucket) return false;
	for (const s of bucket.subs) {
		if (!s.signal?.aborted && predicate(s)) return true;
	}
	return false;
}

export function fireBucketSubscribers(
	bucketsByPath: Map<string, PathSubscriberBucket>,
	taskDeps: InlineTaskDependencyTracker,
	path: string,
	bucket: PathSubscriberBucket,
	filter?: (sub: ActiveInlineSubscriber) => boolean,
): void {
	for (const sub of [...bucket.subs]) {
		if (sub.signal?.aborted) bucket.subs.delete(sub);
	}
	if (bucket.subs.size === 0) {
		bucketsByPath.delete(path);
		taskDeps.clearPath(path);
		return;
	}
	for (const sub of [...bucket.subs]) {
		if (sub.signal?.aborted || (filter && !filter(sub))) continue;
		try {
			sub.onChange();
		} catch {
			// Ignore subscriber callback error
		}
	}
}

export function evaluateAndFireBucketChanges(
	bucketsByPath: Map<string, PathSubscriberBucket>,
	taskDeps: InlineTaskDependencyTracker,
	path: string,
	bucket: PathSubscriberBucket,
	resolveNext: (p: string) => ResolvedBucketHashes,
): void {
	for (const sub of [...bucket.subs]) {
		if (sub.signal?.aborted) bucket.subs.delete(sub);
	}
	if (bucket.subs.size === 0) {
		bucketsByPath.delete(path);
		return;
	}
	const next = resolveNext(path);
	const baseChanged =
		next.revisionHash !== bucket.lastRevisionHash ||
		next.headingStructureKey !== bucket.lastHeadingStructureKey;
	const treeChanged = next.treeOrderRevisionHash !== bucket.lastTreeOrderRevisionHash;
	const proseChanged = next.proseRevisionHash !== bucket.lastProseRevisionHash;
	const mentionsChanged = next.mentionsRevisionHash !== bucket.lastMentionsRevisionHash;
	if (baseChanged || treeChanged || proseChanged || mentionsChanged) {
		bucket.lastRevisionHash = next.revisionHash;
		bucket.lastTreeOrderRevisionHash = next.treeOrderRevisionHash;
		bucket.lastProseRevisionHash = next.proseRevisionHash;
		bucket.lastMentionsRevisionHash = next.mentionsRevisionHash;
		bucket.lastHeadingStructureKey = next.headingStructureKey;
		if (baseChanged) taskDeps.clearPath(path);
		fireBucketSubscribers(
			bucketsByPath,
			taskDeps,
			path,
			bucket,
			baseChanged
				? undefined
				: (sub) =>
						(treeChanged && sub.usesTreeOrder) ||
						(proseChanged && sub.usesProse) ||
						(mentionsChanged && sub.usesMentions),
		);
	}
}

export function dispatchProseChangedToBuckets(
	bucketsByPath: Map<string, PathSubscriberBucket>,
	memoByPath: { delete(key: string): boolean },
	changedPaths: string | ReadonlySet<string> | undefined,
	checkBucket: (path: string, bucket: PathSubscriberBucket) => void,
): void {
	const normSet =
		typeof changedPaths === 'string'
			? new Set([normalizePath(changedPaths)])
			: changedPaths
				? new Set([...changedPaths].map((p) => normalizePath(p)))
				: null;
	if (normSet) {
		for (const p of normSet) memoByPath.delete(p);
	}
	for (const [path, bucket] of [...bucketsByPath.entries()]) {
		if (
			bucketHasActiveSubscriberWith(
				bucket,
				(s) => s.usesMentions || (s.usesProse && (normSet === null || normSet.has(path))),
			)
		) {
			memoByPath.delete(path);
			checkBucket(path, bucket);
		}
	}
}

export function migratePathBucketOnRename(
	bucketsByPath: Map<string, PathSubscriberBucket>,
	normOld: string,
	normNew: string,
): void {
	const oldBucket = bucketsByPath.get(normOld);
	if (!oldBucket || normOld === normNew) return;
	bucketsByPath.delete(normOld);
	let targetBucket = bucketsByPath.get(normNew);
	if (!targetBucket) {
		targetBucket = createEmptyPathBucket();
		bucketsByPath.set(normNew, targetBucket);
	}
	for (const sub of [...oldBucket.subs]) {
		if (sub.signal?.aborted) continue;
		sub.path = normNew;
		targetBucket.subs.add(sub);
		try {
			sub.onRename?.(normNew);
		} catch {
			// Ignore subscriber error during rename notification
		}
	}
}
