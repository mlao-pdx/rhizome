import { collectAtImportRefsInSlice, type ScannedImportPathRef } from '@core/scanner';
import type { TemplateDiagnostic } from '@core/templates';
import type { LoggerPort } from '@ports/logger-port';
import type { ExportGraph } from './export-graph';
import type { ExportValueCache } from './export-value-cache';
import { trackDevPromise } from './dev-quiescence';
import { markSensitive } from './logger-format';

export function logDeduplicatedInlineWarning(
	logger: LoggerPort | undefined,
	loggedWarningsByPath: Map<string, Set<string>>,
	normalizedPath: string,
	rawSourcePath: string,
	expr: string,
	diagnostic: Pick<TemplateDiagnostic, 'code' | 'issue'>,
): void {
	if (!logger) return;
	const dedupKey = `${expr}\0${diagnostic.code}\0${diagnostic.issue}`;
	let seen = loggedWarningsByPath.get(normalizedPath);
	if (!seen) {
		seen = new Set<string>();
		loggedWarningsByPath.set(normalizedPath, seen);
	}
	if (seen.has(dedupKey)) return;
	seen.add(dedupKey);
	const targetLabel =
		rawSourcePath.trim().length > 0 ? markSensitive(rawSourcePath) : '<detached>';
	logger.log('warn', `Inline rhizome expression error in ${targetLabel}`, {
		source: 'template.inline',
		code: diagnostic.code,
		expression: markSensitive(expr),
		issue: markSensitive(diagnostic.issue),
	});
}

interface InlineImportSubscription {
	readonly id: number;
	readonly importSegmentsList: ReadonlyArray<readonly string[]>;
	readonly onUpdate: () => void;
	readonly signal: AbortSignal | undefined;
	readonly onAbort: () => void;
}

/**
 * Extracts all static `@import.<ExportPath>` segment arrays from a list of inline `◊` expressions.
 */
export function collectInlineExpressionsImportSegments(
	expressions: readonly string[],
): ReadonlyArray<readonly string[]> {
	const outMap = new Map<string, ScannedImportPathRef>();
	for (const expr of expressions) {
		if (expr.includes('@import') || expr.includes('typography')) {
			collectAtImportRefsInSlice(expr, 1, outMap);
		}
	}
	if (outMap.size === 0) return [];
	return Object.freeze([...outMap.values()].map((r) => r.segments));
}

/**
 * Selective fan-out coordinator for inline `◊ ... @import.*` spans across Reading mode and
 * CodeMirror 6 Live Preview (`Exports and Imports.md` §2.3 & §3), completely decoupled from
 * `ActiveQueryRoster` and `InlineHostResolver` host-note buckets.
 */
export class InlineImportCoordinator {
	private readonly subscriptions = new Map<number, InlineImportSubscription>();
	private nextId = 1;

	public constructor(private readonly exportGraph: ExportGraph) {}

	public get size(): number {
		return this.subscriptions.size;
	}

	public subscribe(
		importSegmentsList: ReadonlyArray<readonly string[]>,
		onUpdate: () => void,
		signal?: AbortSignal,
	): () => void {
		if (importSegmentsList.length === 0 || signal?.aborted === true) {
			return () => {};
		}
		const id = this.nextId++;
		const cleanup = (): void => {
			this.subscriptions.delete(id);
		};
		const onAbort = (): void => {
			cleanup();
		};
		const sub: InlineImportSubscription = {
			id,
			importSegmentsList,
			onUpdate,
			signal,
			onAbort,
		};
		this.subscriptions.set(id, sub);
		signal?.addEventListener('abort', onAbort, { once: true });
		return () => {
			signal?.removeEventListener('abort', onAbort);
			cleanup();
		};
	}

	/**
	 * Notifies ONLY inline subscribers whose `@import.<ExportPath>` paths match (exact, ancestor,
	 * or descendant prefix) `changedCanonicalPaths`.
	 */
	public notifyChangedPaths(changedCanonicalPaths: ReadonlySet<string>): void {
		if (changedCanonicalPaths.size === 0 || this.subscriptions.size === 0) return;
		for (const sub of [...this.subscriptions.values()]) {
			if (sub.signal?.aborted) {
				this.subscriptions.delete(sub.id);
				continue;
			}
			if (
				this.exportGraph.consumerMatchesChangedPaths(
					sub.importSegmentsList,
					changedCanonicalPaths,
				)
			) {
				try {
					sub.onUpdate();
				} catch {
					// Ignore subscriber error
				}
			}
		}
	}

	public notifyAll(): void {
		for (const sub of [...this.subscriptions.values()]) {
			if (sub.signal?.aborted) {
				this.subscriptions.delete(sub.id);
				continue;
			}
			try {
				sub.onUpdate();
			} catch {
				// Ignore subscriber error
			}
		}
	}

	public dispose(): void {
		for (const sub of this.subscriptions.values()) {
			sub.signal?.removeEventListener('abort', sub.onAbort);
		}
		this.subscriptions.clear();
	}
}

export function bindLivePreviewInlineImports(
	importSegs: ReadonlyArray<readonly string[]>,
	exportValueCache: ExportValueCache | undefined,
	coordinator: InlineImportCoordinator | undefined,
	signal: AbortSignal,
	onRefresh: () => void,
	app?: object,
): (() => void) | null {
	if (importSegs.length === 0 || !exportValueCache) return null;
	const refreshFromImports = (onlyWhenEvaluated: boolean): void => {
		const run = exportValueCache.ensureForImportSegments(importSegs).then((didEval) => {
			if ((!onlyWhenEvaluated || didEval) && !signal.aborted) {
				onRefresh();
			}
		});
		if (__DEV__ && app) {
			void trackDevPromise(app, run, 'inline.livePreviewImports');
		} else {
			void run;
		}
	};
	const unsub =
		coordinator?.subscribe(
			importSegs,
			() => {
				if (!signal.aborted) {
					refreshFromImports(false);
				}
			},
			signal,
		) ?? null;
	refreshFromImports(true);
	return unsub;
}
