import { type App, normalizePath, TFile, TFolder } from 'obsidian';
import type {
	InspectVaultPathFn,
	ReadDirectoryChildrenFn,
	VaultPathInspection,
} from '@core/templates';

interface TreeLikeNode {
	readonly path?: unknown;
	readonly name?: unknown;
	readonly children?: ReadonlyArray<TreeLikeNode>;
}

function isFolderLikeWithChildren(
	node: unknown,
): node is TreeLikeNode & { readonly children: ReadonlyArray<TreeLikeNode> } {
	return Boolean(
		node &&
		typeof node === 'object' &&
		(node instanceof TFolder ||
			('children' in node && Array.isArray((node as TreeLikeNode).children))),
	);
}

function isFileLikeNode(node: unknown): node is { readonly path: string } {
	if (!node || typeof node !== 'object') return false;
	if (node instanceof TFile) return typeof node.path === 'string';
	return !isFolderLikeWithChildren(node) && typeof (node as TreeLikeNode).path === 'string';
}

function nodeSegmentName(node: TreeLikeNode): string | null {
	if (typeof node.name === 'string' && node.name.length > 0) {
		return node.name;
	}
	if (typeof node.path === 'string' && node.path.length > 0) {
		return node.path.slice(node.path.lastIndexOf('/') + 1);
	}
	return null;
}

function extractChildPaths(children: ReadonlyArray<TreeLikeNode>): string[] {
	const out: string[] = [];
	for (const child of children) {
		if (typeof child?.path === 'string' && child.path.length > 0) {
			out.push(child.path);
		}
	}
	return out;
}

function listLoadedVaultEntries(app: App): ReadonlyArray<unknown> {
	const vaultWithLists = app.vault as {
		getAllLoadedFiles?: () => ReadonlyArray<unknown>;
		getFiles?: () => ReadonlyArray<unknown>;
		getMarkdownFiles?: () => ReadonlyArray<unknown>;
	};
	if (typeof vaultWithLists.getAllLoadedFiles === 'function') {
		return vaultWithLists.getAllLoadedFiles();
	}
	if (typeof vaultWithLists.getFiles === 'function') {
		return vaultWithLists.getFiles();
	}
	if (typeof vaultWithLists.getMarkdownFiles === 'function') {
		return vaultWithLists.getMarkdownFiles();
	}
	return [];
}

/**
 * Inspects whether `normalizedPrefix` matches an existing vault file or folder case-insensitively,
 * returning its canonical vault-relative path and kind (`'file'` or `'folder'`).
 */
export function inspectVaultTargetPath(
	app: App,
	normalizedPrefix: string,
): VaultPathInspection | null {
	const norm = normalizePath(normalizedPrefix).replace(/^\/+|\/+$/g, '');
	if (norm.length === 0) {
		return { canonicalPath: '', kind: 'folder' };
	}

	const vaultWithTree = app.vault as {
		getRoot?: () => unknown;
		getAbstractFileByPath?: (path: string) => unknown;
	};

	const exact =
		typeof vaultWithTree.getAbstractFileByPath === 'function'
			? vaultWithTree.getAbstractFileByPath(norm)
			: null;
	if (exact) {
		if (isFolderLikeWithChildren(exact)) {
			const canonicalPath =
				typeof exact.path === 'string' && exact.path.length > 0 ? exact.path : norm;
			return { canonicalPath, kind: 'folder' };
		}
		if (isFileLikeNode(exact)) {
			return { canonicalPath: exact.path.length > 0 ? exact.path : norm, kind: 'file' };
		}
	}

	const rootCandidate =
		typeof vaultWithTree.getRoot === 'function' ? vaultWithTree.getRoot() : null;
	if (isFolderLikeWithChildren(rootCandidate) && rootCandidate.children.length > 0) {
		const segments = norm.split('/');
		let cursor: TreeLikeNode & { readonly children: ReadonlyArray<TreeLikeNode> } =
			rootCandidate;
		for (let i = 0; i < segments.length; i++) {
			const segLower = segments[i]!.toLowerCase();
			const match = cursor.children.find(
				(child) => nodeSegmentName(child)?.toLowerCase() === segLower,
			);
			if (!match) {
				return null;
			}
			const isLast = i === segments.length - 1;
			if (isLast) {
				const rawMatchPath =
					typeof match.path === 'string' && match.path.length > 0 ? match.path : norm;
				return {
					canonicalPath: normalizePath(rawMatchPath).replace(/^\/+|\/+$/g, ''),
					kind: isFolderLikeWithChildren(match) ? 'folder' : 'file',
				};
			}
			if (!isFolderLikeWithChildren(match)) {
				return null;
			}
			cursor = match;
		}
		return null;
	}

	const normLower = norm.toLowerCase();
	const targetSegCount = norm.split('/').length;
	let inferredFolderPrefix: string | null = null;

	for (const item of listLoadedVaultEntries(app)) {
		if (!item || typeof item !== 'object') continue;
		const rawPath = (item as TreeLikeNode).path;
		if (typeof rawPath !== 'string' || rawPath.length === 0 || rawPath === '/') continue;
		const itemNorm = normalizePath(rawPath).replace(/^\/+|\/+$/g, '');
		const itemLower = itemNorm.toLowerCase();
		if (itemLower === normLower) {
			return {
				canonicalPath: itemNorm,
				kind: isFolderLikeWithChildren(item) ? 'folder' : 'file',
			};
		}
		if (inferredFolderPrefix === null && itemLower.startsWith(`${normLower}/`)) {
			inferredFolderPrefix = itemNorm.split('/').slice(0, targetSegCount).join('/');
		}
	}

	if (inferredFolderPrefix !== null) {
		return { canonicalPath: inferredFolderPrefix, kind: 'folder' };
	}
	return null;
}

/** Creates an `InspectVaultPathFn` bound to `app`. */
export function createVaultTargetPathInspector(app: App): InspectVaultPathFn {
	return (normalizedPrefix: string) => inspectVaultTargetPath(app, normalizedPrefix);
}

/**
 * Creates a lazy folder-scoped path lookup (`ReadDirectoryChildrenFn`) inspecting direct children
 * of `parentDir` via `vault.getRoot()` / `vault.getAbstractFileByPath()`, with flat-list fallback.
 */
export function createVaultDirectoryChildrenLookup(app: App): ReadDirectoryChildrenFn {
	return (parentDir: string): Iterable<string> => {
		const vaultWithTree = app.vault as {
			getRoot?: () => unknown;
			getAbstractFileByPath?: (path: string) => unknown;
		};

		const rootCandidate =
			typeof vaultWithTree.getRoot === 'function'
				? vaultWithTree.getRoot()
				: typeof vaultWithTree.getAbstractFileByPath === 'function'
					? vaultWithTree.getAbstractFileByPath('/')
					: null;

		if (isFolderLikeWithChildren(rootCandidate) && rootCandidate.children.length > 0) {
			if (parentDir === '') {
				return extractChildPaths(rootCandidate.children);
			}
			const exactNode =
				typeof vaultWithTree.getAbstractFileByPath === 'function'
					? vaultWithTree.getAbstractFileByPath(parentDir)
					: null;
			if (isFolderLikeWithChildren(exactNode) && exactNode.children.length > 0) {
				return extractChildPaths(exactNode.children);
			}
			let cursor: TreeLikeNode & { readonly children: ReadonlyArray<TreeLikeNode> } =
				rootCandidate;
			for (const seg of parentDir.split('/')) {
				const segLower = seg.toLowerCase();
				const nextFolder = cursor.children.find(
					(child) =>
						isFolderLikeWithChildren(child) &&
						nodeSegmentName(child)?.toLowerCase() === segLower,
				);
				if (!nextFolder || !isFolderLikeWithChildren(nextFolder)) {
					return [];
				}
				cursor = nextFolder;
			}
			return extractChildPaths(cursor.children);
		}

		const targetDirLower = parentDir.toLowerCase();
		const bucket: string[] = [];
		for (const p of collectVaultExistingPaths(app)) {
			const norm = normalizePath(p).replace(/^\/+|\/+$/g, '');
			if (norm.length === 0) continue;
			const slashIdx = norm.lastIndexOf('/');
			const dirLower = slashIdx === -1 ? '' : norm.slice(0, slashIdx).toLowerCase();
			if (dirLower === targetDirLower) {
				bucket.push(norm);
			}
		}
		return bucket;
	};
}

/** Collects all existing vault file and folder paths for fallback collision seeding. */
export function collectVaultExistingPaths(app: App): string[] {
	const paths: string[] = [];
	for (const item of listLoadedVaultEntries(app)) {
		if (!item || typeof item !== 'object') continue;
		const rawPath = (item as TreeLikeNode).path;
		if (typeof rawPath === 'string' && rawPath.length > 0 && rawPath !== '/') {
			paths.push(rawPath);
		}
	}
	return paths;
}

/**
 * Ensures every parent directory segment of `normalizedFilePath` exists on disk using
 * case-insensitive `TFolder` lookup so existing case-mismatched folders are reused without
 * `EEXIST` errors and concurrent sync creation races resolve cleanly. Returns the canonicalized
 * vault-relative file path (`<canonicalParent>/<fileName>`).
 */
export async function ensureVaultParentFolders(
	app: App,
	normalizedFilePath: string,
): Promise<string> {
	const cleanFilePath = normalizePath(normalizedFilePath).replace(/^\/+|\/+$/g, '');
	const segments = cleanFilePath.split('/');
	if (segments.length <= 1) {
		return cleanFilePath;
	}
	const fileName = segments[segments.length - 1]!;
	let canonicalPrefix = '';
	for (let i = 0; i < segments.length - 1; i++) {
		const seg = segments[i]!;
		const probePrefix = normalizePath(i === 0 ? seg : `${canonicalPrefix}/${seg}`);
		const existing = inspectVaultTargetPath(app, probePrefix);
		if (existing !== null) {
			if (existing.kind === 'file') {
				throw new Error(
					`Cannot create folder "${probePrefix}" because "${existing.canonicalPath}" is already a file in the vault.`,
				);
			}
			canonicalPrefix = existing.canonicalPath;
			continue;
		}
		try {
			await app.vault.createFolder(probePrefix);
		} catch (err: unknown) {
			const raced = inspectVaultTargetPath(app, probePrefix);
			if (raced?.kind === 'folder') {
				canonicalPrefix = raced.canonicalPath;
				continue;
			}
			if (raced?.kind === 'file') {
				throw new Error(
					`Cannot create folder "${probePrefix}" because "${raced.canonicalPath}" is already a file in the vault.`,
				);
			}
			throw err;
		}
		const created = inspectVaultTargetPath(app, probePrefix);
		canonicalPrefix = created?.kind === 'folder' ? created.canonicalPath : probePrefix;
	}
	return `${canonicalPrefix}/${fileName}`;
}

export {
	resolveAndVerifyUnresolvedLinkTarget,
	resolveUnresolvedLinkTargetForFile,
	type UnresolvedLinkObstructionReason,
	type UnresolvedLinkTargetResolution,
} from './unresolved-link-target-verifier';
