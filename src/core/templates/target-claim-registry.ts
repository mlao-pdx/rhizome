import {
	type ClaimIfMissingResult,
	type InspectVaultPathFn,
	normalizeExistingPathCanonical,
	type OccupyExactResult,
	type ReadDirectoryChildrenFn,
	type TargetClaimDiagnosticSite,
	type TargetPathClaimPort,
	type TargetPathClaimRegistryOptions,
	throwTargetClaimError,
} from './target-path';

type PathEntry = { readonly path: string; readonly lowerPath: string };

/**
 * Stateful per-invocation collision and folder-ancestor preflight resolver tracking live vault
 * paths (case-insensitively) alongside active per-block file and ancestor-directory claims.
 */
export class TargetPathClaimRegistry implements TargetPathClaimPort {
	private readonly existingPathByLower = new Map<string, string>();
	private readonly loadedParentDirs = new Set<string>();
	private readonly readDirectoryChildren: ReadDirectoryChildrenFn | undefined;
	private readonly inspectVaultPath: InspectVaultPathFn | undefined;
	private readonly claimsByBlock = new Map<
		number,
		{ readonly path: string; readonly lowerPath: string; readonly basePath: string }
	>();
	private readonly folderClaimsByBlock = new Map<number, readonly PathEntry[]>();

	public constructor(
		existingPathsOrLookup: Iterable<string> | ReadDirectoryChildrenFn = [],
		options?: TargetPathClaimRegistryOptions,
	) {
		this.inspectVaultPath = options?.inspectVaultPath;
		if (typeof existingPathsOrLookup === 'function') {
			this.readDirectoryChildren = existingPathsOrLookup;
		} else {
			for (const p of existingPathsOrLookup) {
				this.addExistingPath(p);
			}
		}
	}

	private ensureParentLoaded(normalizedPath: string): void {
		if (!this.readDirectoryChildren) return;
		const slashIdx = normalizedPath.lastIndexOf('/');
		const parentDir = slashIdx === -1 ? '' : normalizedPath.slice(0, slashIdx);
		const parentLower = parentDir.toLowerCase();
		if (this.loadedParentDirs.has(parentLower)) return;
		this.loadedParentDirs.add(parentLower);
		for (const childPath of this.readDirectoryChildren(parentDir)) {
			this.addExistingPath(childPath);
		}
	}

	/** Clears lazy directory lookups while preserving active per-block claims. */
	public resetLoadedDirectories(): void {
		this.loadedParentDirs.clear();
	}

	/** Records an existing vault path (case-insensitively) as occupied, keeping first-seen casing. */
	public addExistingPath(path: string): void {
		const canonical = normalizeExistingPathCanonical(path);
		const lower = canonical.toLowerCase();
		if (lower.length > 0 && !this.existingPathByLower.has(lower)) {
			this.existingPathByLower.set(lower, canonical);
		}
	}

	/** Returns the currently claimed file path for `blockIndex`, if any. */
	public getClaim(blockIndex: number): string | undefined {
		return this.claimsByBlock.get(blockIndex)?.path;
	}

	/** Drops any tentative or active file and ancestor-folder claims held by `blockIndex`. */
	public release(blockIndex: number): void {
		this.claimsByBlock.delete(blockIndex);
		this.folderClaimsByBlock.delete(blockIndex);
	}

	/** Returns the canonical on-disk file path matching `normalizedPath` case-insensitively, or `null`. */
	public findExistingOnDisk(normalizedPath: string): string | null {
		this.ensureParentLoaded(normalizedPath);
		const fromLoaded = this.existingPathByLower.get(normalizedPath.toLowerCase());
		if (fromLoaded !== undefined) {
			const inspected = this.inspectVaultPath?.(fromLoaded);
			return inspected?.kind === 'folder' ? null : fromLoaded;
		}
		const inspected = this.inspectVaultPath?.(normalizedPath);
		return inspected?.kind === 'file' ? inspected.canonicalPath : null;
	}

	private recordBlockClaim(blockIndex: number, path: string, basePath: string): void {
		this.claimsByBlock.set(blockIndex, { path, lowerPath: path.toLowerCase(), basePath });
		const segments = path.split('/');
		if (segments.length <= 1) {
			this.folderClaimsByBlock.delete(blockIndex);
			return;
		}
		const folders: PathEntry[] = [];
		let prefix = '';
		for (let i = 0; i < segments.length - 1; i++) {
			prefix = i === 0 ? segments[i]! : `${prefix}/${segments[i]!}`;
			folders.push({ path: prefix, lowerPath: prefix.toLowerCase() });
		}
		this.folderClaimsByBlock.set(blockIndex, folders);
	}

	private findClaimedFolder(blockIndex: number, probeLower: string): string | null {
		const sortedBlocks = [...this.folderClaimsByBlock.keys()].sort((a, b) => a - b);
		for (const otherIdx of sortedBlocks) {
			if (otherIdx === blockIndex) continue;
			const match = this.folderClaimsByBlock
				.get(otherIdx)
				?.find((f) => f.lowerPath === probeLower);
			if (match) return match.path;
		}
		return null;
	}

	private canonicalizeAndValidateAncestors(
		blockIndex: number,
		normalizedPath: string,
		site?: TargetClaimDiagnosticSite,
	): string {
		const segments = normalizedPath.split('/');
		if (segments.length <= 1) return normalizedPath;
		let canonicalPrefix = '';
		for (let i = 0; i < segments.length - 1; i++) {
			const probePath = i === 0 ? segments[i]! : `${canonicalPrefix}/${segments[i]!}`;
			const probeLower = probePath.toLowerCase();
			const inspected = this.inspectVaultPath?.(probePath) ?? null;
			if (inspected?.kind === 'file') {
				this.release(blockIndex);
				throwTargetClaimError(
					`Cannot create folders for '${normalizedPath}' because '${inspected.canonicalPath}' is already a file in the vault.`,
					`Choose a different folder name or move '${inspected.canonicalPath}' before running this template.`,
					site,
				);
			}
			for (const [otherIdx, entry] of this.claimsByBlock) {
				if (otherIdx !== blockIndex && entry.lowerPath === probeLower) {
					this.release(blockIndex);
					throwTargetClaimError(
						`Cannot use '${probePath}' as a folder for '${normalizedPath}' because an earlier block in this template already targets a note at '${entry.path}'.`,
						'Change either target path so a note path is not also used as a parent folder.',
						site,
					);
				}
			}
			canonicalPrefix =
				inspected?.kind === 'folder'
					? inspected.canonicalPath
					: (this.findClaimedFolder(blockIndex, probeLower) ?? probePath);
		}
		return `${canonicalPrefix}/${segments[segments.length - 1]!}`;
	}

	private findLeafFolderObstruction(
		blockIndex: number,
		candidatePath: string,
		candidateLower: string,
	): { readonly path: string; readonly source: 'disk' | 'block' } | null {
		const inspected = this.inspectVaultPath?.(candidatePath) ?? null;
		if (inspected?.kind === 'folder') return { path: inspected.canonicalPath, source: 'disk' };
		const claimed = this.findClaimedFolder(blockIndex, candidateLower);
		return claimed !== null ? { path: claimed, source: 'block' } : null;
	}

	private prepareExactTarget(
		blockIndex: number,
		normalizedPath: string,
		site?: TargetClaimDiagnosticSite,
	): { readonly canonicalPath: string; readonly existing: string | null } {
		const canonicalPath = this.canonicalizeAndValidateAncestors(
			blockIndex,
			normalizedPath,
			site,
		);
		this.ensureParentLoaded(canonicalPath);
		const lower = canonicalPath.toLowerCase();
		const obstruction = this.findLeafFolderObstruction(blockIndex, canonicalPath, lower);
		if (obstruction) {
			this.release(blockIndex);
			if (obstruction.source === 'disk') {
				throwTargetClaimError(
					`Cannot target note '${canonicalPath}' because a folder already exists at '${obstruction.path}'.`,
					'Choose a different note path or use default create mode so Rhizome can pick an available name.',
					site,
				);
			}
			throwTargetClaimError(
				`Cannot target note '${canonicalPath}' because an earlier block in this template uses '${obstruction.path}' as a parent folder.`,
				'Choose a different note path so a parent folder and a target note do not share the same path.',
				site,
			);
		}
		return {
			canonicalPath,
			existing: this.findExistingOrOtherFileClaimPath(blockIndex, canonicalPath, lower),
		};
	}

	private findExistingOrOtherFileClaimPath(
		blockIndex: number,
		candidatePath: string,
		candidateLower: string,
	): string | null {
		const onDisk = this.existingPathByLower.get(candidateLower);
		if (onDisk !== undefined) {
			const inspected = this.inspectVaultPath?.(onDisk);
			if (inspected?.kind !== 'folder') return inspected?.canonicalPath ?? onDisk;
		}
		const inspected = this.inspectVaultPath?.(candidatePath);
		if (inspected?.kind === 'file') return inspected.canonicalPath;
		for (const [otherBlockIdx, entry] of this.claimsByBlock) {
			if (otherBlockIdx !== blockIndex && entry.lowerPath === candidateLower) {
				return entry.path;
			}
		}
		return null;
	}

	private isTakenForBlock(
		blockIndex: number,
		candidatePath: string,
		candidateLower: string,
	): boolean {
		return (
			this.findExistingOrOtherFileClaimPath(blockIndex, candidatePath, candidateLower) !==
				null ||
			this.findLeafFolderObstruction(blockIndex, candidatePath, candidateLower) !== null
		);
	}

	/** Claims `normalizedPath` only when no on-disk file or earlier block occupies it. */
	public claimIfMissing(
		blockIndex: number,
		normalizedPath: string,
		site?: TargetClaimDiagnosticSite,
	): ClaimIfMissingResult {
		const { canonicalPath, existing } = this.prepareExactTarget(
			blockIndex,
			normalizedPath,
			site,
		);
		if (existing !== null) {
			this.release(blockIndex);
			return { claimed: false, existingPath: existing };
		}
		this.recordBlockClaim(blockIndex, canonicalPath, canonicalPath);
		return { claimed: true, path: canonicalPath };
	}

	/** Occupies exact `normalizedPath` without appending `" 1"` collision suffixes. */
	public occupyExact(
		blockIndex: number,
		normalizedPath: string,
		site?: TargetClaimDiagnosticSite,
	): OccupyExactResult {
		const { canonicalPath, existing } = this.prepareExactTarget(
			blockIndex,
			normalizedPath,
			site,
		);
		const resolvedPath = existing ?? canonicalPath;
		this.recordBlockClaim(blockIndex, resolvedPath, resolvedPath);
		return { path: resolvedPath, existedPriorToBlock: existing !== null };
	}

	/** Claims `normalizedPath` or the lowest available `<Name> <N>.md` sibling on collision. */
	public claim(
		blockIndex: number,
		normalizedPath: string,
		site?: TargetClaimDiagnosticSite,
	): string {
		const canonicalPath = this.canonicalizeAndValidateAncestors(
			blockIndex,
			normalizedPath,
			site,
		);
		this.ensureParentLoaded(canonicalPath);
		const prior = this.claimsByBlock.get(blockIndex);
		const baseLower = canonicalPath.toLowerCase();
		const effectiveBasePath =
			prior !== undefined && prior.lowerPath === baseLower ? prior.basePath : canonicalPath;
		if (!this.isTakenForBlock(blockIndex, canonicalPath, baseLower)) {
			this.recordBlockClaim(blockIndex, canonicalPath, effectiveBasePath);
			return canonicalPath;
		}
		return this.claimNextAvailableFromBase(blockIndex, effectiveBasePath);
	}

	/** Verifies at commit time that `blockIndex`'s preflight claim is still free on disk. */
	public reverifyClaim(
		blockIndex: number,
		fallbackPath: string,
		site?: TargetClaimDiagnosticSite,
	): string {
		const existingEntry = this.claimsByBlock.get(blockIndex);
		const rawCurrent = existingEntry?.path ?? fallbackPath;
		const rawBase = existingEntry?.basePath ?? fallbackPath;
		const currentPath = this.canonicalizeAndValidateAncestors(blockIndex, rawCurrent, site);
		const basePath =
			rawBase === rawCurrent
				? currentPath
				: this.canonicalizeAndValidateAncestors(blockIndex, rawBase, site);
		this.ensureParentLoaded(currentPath);
		const currentLower = currentPath.toLowerCase();
		if (!this.isTakenForBlock(blockIndex, currentPath, currentLower)) {
			this.recordBlockClaim(blockIndex, currentPath, basePath);
			return currentPath;
		}
		return this.claimNextAvailableFromBase(blockIndex, basePath);
	}

	private claimNextAvailableFromBase(blockIndex: number, basePath: string): string {
		this.ensureParentLoaded(basePath);
		const baseLower = basePath.toLowerCase();
		if (!this.isTakenForBlock(blockIndex, basePath, baseLower)) {
			this.recordBlockClaim(blockIndex, basePath, basePath);
			return basePath;
		}
		const slashIdx = basePath.lastIndexOf('/');
		const dirPrefix = slashIdx === -1 ? '' : basePath.slice(0, slashIdx + 1);
		const fileName = slashIdx === -1 ? basePath : basePath.slice(slashIdx + 1);
		const hasMd = fileName.toLowerCase().endsWith('.md');
		const stem = hasMd ? fileName.slice(0, -3) : fileName;
		const ext = hasMd ? fileName.slice(-3) : '';
		for (let suffix = 1; ; suffix++) {
			const candidate = `${dirPrefix}${stem} ${suffix}${ext}`;
			const candidateLower = candidate.toLowerCase();
			if (!this.isTakenForBlock(blockIndex, candidate, candidateLower)) {
				this.recordBlockClaim(blockIndex, candidate, basePath);
				return candidate;
			}
		}
	}
}
