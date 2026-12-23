import { XxHash64Accumulator } from '@core/hash/xxhash64';
import type { TreeOrderPort, TreeOrderSnapshot } from '@ports/tree-order-port';

const EMPTY_RANKS: ReadonlyMap<string, number> = new Map<string, number>();

export interface VaultTreeOrderIndexOptions {
	readonly onOrderChanged?: (snapshot: TreeOrderSnapshot, digest: string) => void;
}

function computeTreeOrderSnapshotDigest(snapshot: TreeOrderSnapshot): string {
	const acc = new XxHash64Accumulator();
	acc.updateTag(0x54, snapshot.active ? 1 : 0);
	acc.updateValue(snapshot.providerId);
	acc.updateU32(snapshot.ranks.size);
	if (snapshot.ranks.size > 0) {
		const ordered = [...snapshot.ranks.entries()].sort((a, b) => a[1] - b[1]);
		for (let i = 0; i < ordered.length; i++) {
			const [path, rank] = ordered[i]!;
			acc.updateString(path);
			acc.updateU32(rank);
		}
	}
	return acc.digest().hex;
}

/**
 * Standalone in-memory sidecar index maintaining `file.nnOrder` (`1..K` or `null`)
 * and a microtask-coalesced `orderDigest` without mutating `NormalizedDocumentCache`.
 *
 * @see docs/spec/Tree Order.md
 * @remarks
 * (design, 2026-12-23) Coalesces rapid file/frontmatter/settings events onto a single
 * microtask pass and fires `onOrderChanged` strictly when `orderDigest` changes.
 */
export class VaultTreeOrderIndex {
	private snapshot: TreeOrderSnapshot = {
		active: false,
		providerId: null,
		ranks: EMPTY_RANKS,
	};
	private digestHex = computeTreeOrderSnapshotDigest(this.snapshot);
	private initialized = false;
	private disposed = false;
	private pendingMicrotask: Promise<void> | null = null;
	private readonly unsubPort: () => void;

	public constructor(
		private readonly port: TreeOrderPort,
		private readonly options?: VaultTreeOrderIndexOptions,
	) {
		this.unsubPort = this.port.subscribe(() => {
			this.scheduleRecompute();
		});
	}

	public get isActive(): boolean {
		return this.snapshot.active;
	}

	public get orderDigest(): string {
		return this.digestHex;
	}

	public get size(): number {
		return this.snapshot.ranks.size;
	}

	public get ranks(): ReadonlyMap<string, number> {
		return this.snapshot.ranks;
	}

	public getRank(path: string): number | null {
		if (!this.snapshot.active || typeof path !== 'string' || path.length === 0) {
			return null;
		}
		return this.snapshot.ranks.get(path) ?? null;
	}

	public reconcileNow(): boolean {
		if (this.disposed) return false;
		const nextSnapshot = this.port.computeOrder();
		const nextDigest = computeTreeOrderSnapshotDigest(nextSnapshot);
		const wasInitialized = this.initialized;
		this.initialized = true;
		if (wasInitialized && nextDigest === this.digestHex) {
			this.snapshot = nextSnapshot;
			return false;
		}
		this.snapshot = nextSnapshot;
		this.digestHex = nextDigest;
		this.options?.onOrderChanged?.(nextSnapshot, nextDigest);
		return true;
	}

	public scheduleRecompute(): void {
		if (this.disposed || this.pendingMicrotask !== null) return;
		this.pendingMicrotask = new Promise<void>((resolve) => {
			queueMicrotask(() => {
				this.pendingMicrotask = null;
				this.reconcileNow();
				resolve();
			});
		});
	}

	public flushAsync(): Promise<void> {
		return this.pendingMicrotask ?? Promise.resolve();
	}

	public dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.unsubPort();
		this.port.dispose();
	}
}
