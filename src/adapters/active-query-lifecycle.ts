import { normalizePath } from 'obsidian';
import type { LoggerPort } from '@ports/logger-port';
import type { ActiveSubscription } from './active-query-hashing';
import { markSensitive } from './logger-format';

export function hasTreeOrderOrExtraHashSubscriber(
	subscriptions: Iterable<ActiveSubscription>,
): boolean {
	for (const sub of subscriptions) {
		if (!sub.signal?.aborted && (sub.usesTreeOrder || sub.extraHash !== undefined)) {
			return true;
		}
	}
	return false;
}

export function collectSubscriptionsMountedInPath(
	subscriptions: Iterable<ActiveSubscription>,
	notePath: string,
): ActiveSubscription[] {
	const normTarget = normalizePath(notePath.trim());
	const matched: ActiveSubscription[] = [];
	for (const sub of subscriptions) {
		const sp = sub.mountSourcePath ?? sub.sourcePath;
		if (sp !== undefined && (sp === notePath || normalizePath(sp) === normTarget)) {
			matched.push(sub);
		}
	}
	return matched;
}

export function invokeSubscriptionResetCallbacks(
	snapshot: readonly ActiveSubscription[],
	logger: LoggerPort | undefined,
): void {
	for (const sub of snapshot) {
		sub.signal?.removeEventListener('abort', sub.onAbort);
		if (sub.signal?.aborted || typeof sub.onReset !== 'function') continue;
		try {
			sub.onReset();
		} catch (error) {
			logger?.log(
				'error',
				`Reactive query reset callback failed: ${markSensitive(String(error))}`,
				{ source: 'query.reactive', error: markSensitive(String(error)) },
			);
		}
	}
}

export function propagateSubscriptionFileRename(
	subscriptions: Iterable<ActiveSubscription>,
	oldPath: string,
	newPath: string,
): number {
	const normOld = normalizePath(oldPath);
	const normNew = normalizePath(newPath);
	let renameBumps = 0;

	for (const sub of subscriptions) {
		if (sub.signal?.aborted) continue;
		if (
			sub.pinnedFromPath !== null &&
			normOld !== normNew &&
			(normalizePath(sub.pinnedFromPath) === normOld ||
				normalizePath(sub.pinnedFromPath) === normNew)
		) {
			sub.lastPayloadHash = null;
			renameBumps++;
		}
		const sourceMatched =
			sub.sourcePath !== undefined &&
			(sub.sourcePath === oldPath || normalizePath(sub.sourcePath) === normOld);
		const mountMatched =
			sub.mountSourcePath !== undefined &&
			(sub.mountSourcePath === oldPath || normalizePath(sub.mountSourcePath) === normOld);
		if (sourceMatched) {
			sub.sourcePath = newPath;
			if (normOld !== normNew && sub.pinnedFromPath === null) sub.lastPayloadHash = null;
		}
		if (mountMatched) sub.mountSourcePath = newPath;
		if (sourceMatched || mountMatched) {
			renameBumps++;
			try {
				sub.onSourcePathRename?.(newPath);
			} catch {
				// Ignore callback error during rename propagation
			}
		}
	}
	return renameBumps;
}
