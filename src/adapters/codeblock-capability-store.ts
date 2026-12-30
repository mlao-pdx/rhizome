import { type App, MarkdownView, normalizePath, TFile } from 'obsidian';
import { BoundedLruMap } from '@core/cache/bounded-lru-map';
import {
	type CodeBlockCapabilityBadge,
	resolveCodeBlockAuthoringFolderKind,
	type ResolvedDocumentBlockCapabilityEntry,
	resolveDocumentCodeBlockCapabilities,
	type ResolveTargetContractFn,
	type TargetContractLookupResult,
	type TemplateFolderConfig,
} from '@core/templates';
import {
	createSnapshotTargetContractResolver,
	formatOpenEditorsContractSig,
} from './codeblock-contract-mirror';
import { isDoNotIndexFile } from './template-session';

export type { ResolvedDocumentBlockCapabilityEntry };

/**
 * Maintains an always-warm synchronous in-memory mirror of `.md` files inside
 * `<rhizomeFolder>/{partials,layouts}` so CodeMirror 6 fence decorations, call-site lints, and
 * collapsed Live Preview embeds can evaluate partial/layout metadata without disk I/O on keystrokes.
 */
export class AuthoringCapabilityStore {
	private readonly fileTexts = new Map<string, string>();
	private readonly docPlanCache = new BoundedLruMap<
		string,
		readonly ResolvedDocumentBlockCapabilityEntry[]
	>(64);
	private readonly contractCache = new BoundedLruMap<string, TargetContractLookupResult>(256);
	private readonly embedListeners = new Set<(targetHostPath: string | null) => void>();
	private fileRevision = 0;

	constructor(
		private readonly app: App,
		private readonly getFolderConfig: () => TemplateFolderConfig,
		private readonly onUpdate?: () => void,
	) {}

	/** Monotonic revision incremented whenever any cached partial/layout text or folder config changes. */
	get revision(): number {
		return this.fileRevision;
	}

	subscribeEmbedRefresh(
		listener: (targetHostPath: string | null) => void,
		signal?: AbortSignal,
	): () => void {
		if (signal?.aborted) return () => {};
		this.embedListeners.add(listener);
		const cleanup = (): void => {
			this.embedListeners.delete(listener);
		};
		signal?.addEventListener('abort', cleanup, { once: true });
		return () => {
			signal?.removeEventListener('abort', cleanup);
			cleanup();
		};
	}

	notifyHostEditorChanged(hostPath: string | null): void {
		if (hostPath !== null) {
			const kind = resolveCodeBlockAuthoringFolderKind(hostPath, this.getFolderConfig());
			if (kind === 'note') return;
			if (kind === 'partial' || kind === 'layout') {
				this.bumpRevision();
				return;
			}
		}
		for (const listener of [...this.embedListeners]) {
			listener(hostPath);
		}
	}

	private isPartialOrLayoutFile(path: string): boolean {
		if (!path.toLowerCase().endsWith('.md')) return false;
		const kind = resolveCodeBlockAuthoringFolderKind(path, this.getFolderConfig());
		return kind === 'partial' || kind === 'layout';
	}

	private bumpRevision(): void {
		this.fileRevision++;
		this.docPlanCache.clear();
		this.contractCache.clear();
		this.onUpdate?.();
		for (const listener of [...this.embedListeners]) {
			listener(null);
		}
	}

	private snapshotOpenEditorTexts(onlyPartialsAndLayouts: boolean): ReadonlyMap<string, string> {
		const map = new Map<string, string>();
		for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
			const view = leaf.view;
			if (view instanceof MarkdownView && view.file) {
				const norm = normalizePath(view.file.path);
				if (!onlyPartialsAndLayouts || this.isPartialOrLayoutFile(norm)) {
					map.set(norm, view.editor.getValue());
				}
			}
		}
		return map;
	}

	async hydrateAll(signal?: AbortSignal): Promise<void> {
		const files = this.app.vault
			.getMarkdownFiles()
			.filter((file) => this.isPartialOrLayoutFile(file.path));
		let changed = false;
		for (const file of files) {
			if (signal?.aborted) return;
			try {
				const text = await this.app.vault.cachedRead(file);
				if (signal?.aborted) return;
				const norm = normalizePath(file.path);
				if (this.fileTexts.get(norm) !== text) {
					this.fileTexts.set(norm, text);
					changed = true;
				}
			} catch {
				// Ignore unreadable files
			}
		}
		if (changed) this.bumpRevision();
	}

	ingestChangedFile(file: TFile, data?: string): void {
		const norm = normalizePath(file.path);
		if (!this.isPartialOrLayoutFile(norm)) {
			if (this.fileTexts.delete(norm)) {
				this.bumpRevision();
			} else if (
				resolveCodeBlockAuthoringFolderKind(norm, this.getFolderConfig()) === 'template'
			) {
				this.docPlanCache.clear();
				for (const listener of [...this.embedListeners]) {
					listener(norm);
				}
			}
			return;
		}
		if (typeof data === 'string') {
			if (this.fileTexts.get(norm) !== data) {
				this.fileTexts.set(norm, data);
				this.bumpRevision();
			}
			return;
		}
		void this.app.vault
			.cachedRead(file)
			.then((text) => {
				if (!this.isPartialOrLayoutFile(norm)) return;
				if (this.fileTexts.get(norm) !== text) {
					this.fileTexts.set(norm, text);
					this.bumpRevision();
				}
			})
			.catch(() => {});
	}

	deleteFile(path: string): void {
		if (this.fileTexts.delete(normalizePath(path))) {
			this.bumpRevision();
		}
	}

	renameFile(oldPath: string, newPath: string, file?: unknown): void {
		const normOld = normalizePath(oldPath);
		const normNew = normalizePath(newPath);
		let changed = false;

		const oldContent = this.fileTexts.get(normOld);
		if (oldContent !== undefined) {
			this.fileTexts.delete(normOld);
			changed = true;
			if (this.isPartialOrLayoutFile(normNew)) {
				this.fileTexts.set(normNew, oldContent);
			}
		} else if (file instanceof TFile && this.isPartialOrLayoutFile(normNew)) {
			this.ingestChangedFile(file);
			return;
		}

		for (const [key, val] of [...this.fileTexts.entries()]) {
			if (key.startsWith(`${normOld}/`)) {
				this.fileTexts.delete(key);
				changed = true;
				const relocated = `${normNew}${key.slice(normOld.length)}`;
				if (this.isPartialOrLayoutFile(relocated)) {
					this.fileTexts.set(relocated, val);
				}
			}
		}
		if (changed) this.bumpRevision();
	}

	handleFolderConfigChanged(signal?: AbortSignal): void {
		this.fileTexts.clear();
		this.bumpRevision();
		void this.hydrateAll(signal);
	}

	clear(): void {
		this.fileTexts.clear();
		this.docPlanCache.clear();
		this.contractCache.clear();
		this.embedListeners.clear();
	}

	private lookupPartialOrLayoutWithSnapshot(
		vaultRelativePath: string,
		openPartialEditors: ReadonlyMap<string, string>,
	): string | null {
		const norm = normalizePath(vaultRelativePath);
		const file = this.app.vault.getFileByPath(norm);
		if (file && isDoNotIndexFile(this.app, file)) {
			return null;
		}
		return openPartialEditors.get(norm) ?? this.fileTexts.get(norm) ?? null;
	}

	createPerPassPartialReader(): (vaultRelativePath: string) => string | null {
		let cachedSnapshot: ReadonlyMap<string, string> | null = null;
		return (vaultRelativePath: string): string | null => {
			cachedSnapshot ??= this.snapshotOpenEditorTexts(true);
			return this.lookupPartialOrLayoutWithSnapshot(vaultRelativePath, cachedSnapshot);
		};
	}

	/**
	 * Snapshots open partial/layout editors once per analysis pass, returning the cache signature
	 * and a lazy contract resolver that initializes only if `{% render %}` / `{% layout %}` is hit.
	 */
	prepareContractAnalysisPass(): {
		readonly signature: string;
		readonly resolveTargetContract: ResolveTargetContractFn;
	} {
		const openSnap = this.snapshotOpenEditorTexts(true);
		const openSig = formatOpenEditorsContractSig(openSnap);
		const signature =
			openSig.length > 0 ? `${this.fileRevision}|${openSig}` : String(this.fileRevision);
		let lazyResolver: ResolveTargetContractFn | null = null;
		const resolveTargetContract: ResolveTargetContractFn = (kind, rawPath) => {
			lazyResolver ??= createSnapshotTargetContractResolver({
				revision: this.fileRevision,
				folderCfg: this.getFolderConfig(),
				openSnap,
				precomputedOpenSig: openSig,
				lookupText: (p) => this.lookupPartialOrLayoutWithSnapshot(p, openSnap),
				cache: this.contractCache,
			});
			return lazyResolver(kind, rawPath);
		};
		return { signature, resolveTargetContract };
	}

	/** Creates a per-pass contract resolver sharing one open-editor snapshot across all call sites. */
	createTargetContractResolver(): ResolveTargetContractFn {
		return this.prepareContractAnalysisPass().resolveTargetContract;
	}

	/** Resolves the cached parameter contract for a target partial or layout synchronously with zero disk I/O. */
	resolveTargetContract(kind: 'partial' | 'layout', rawPath: string): TargetContractLookupResult {
		return this.prepareContractAnalysisPass().resolveTargetContract(kind, rawPath);
	}

	resolveLiveHostText(hostPath: string, fallbackText: string): string {
		const norm = normalizePath(hostPath);
		const openMap = this.snapshotOpenEditorTexts(false);
		return openMap.get(norm) ?? fallbackText;
	}

	resolveDocumentCapabilities(
		hostPath: string | null | undefined,
		docText: string,
	): readonly ResolvedDocumentBlockCapabilityEntry[] {
		if (typeof hostPath !== 'string' || hostPath.length === 0 || docText.length === 0) {
			return [];
		}
		const folderConfig = this.getFolderConfig();
		const folderKind = resolveCodeBlockAuthoringFolderKind(hostPath, folderConfig);
		if (folderKind === 'note') return [];

		const openPartialEditors =
			folderKind === 'template'
				? this.snapshotOpenEditorTexts(true)
				: new Map<string, string>();
		const openSig =
			openPartialEditors.size === 0
				? ''
				: [...openPartialEditors.entries()].map(([k, v]) => `${k}:${v}`).join('\0');
		const cacheKey = `${String(this.fileRevision)}\0${folderConfig.rhizomeFolder ?? ''}\0${folderConfig.configDir ?? ''}\0${hostPath}\0${openSig}\0${docText}`;
		const hit = this.docPlanCache.get(cacheKey);
		if (hit !== undefined) return hit;

		const frozen = resolveDocumentCodeBlockCapabilities(
			folderKind,
			docText,
			folderConfig,
			folderKind === 'template'
				? (rel) => this.lookupPartialOrLayoutWithSnapshot(rel, openPartialEditors)
				: undefined,
			hostPath,
		);
		this.docPlanCache.set(cacheKey, frozen);
		return frozen;
	}

	resolveBlockCapabilitiesAtLine(
		hostPath: string | null | undefined,
		docText: string,
		fenceLineZeroBased: number,
	): readonly CodeBlockCapabilityBadge[] {
		const entries = this.resolveDocumentCapabilities(hostPath, docText);
		const targetOneBased = fenceLineZeroBased + 1;
		const match = entries.find((e) => e.fenceStartLine === targetOneBased);
		return match?.badges ?? [];
	}
}
