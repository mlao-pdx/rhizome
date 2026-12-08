import type { App, TAbstractFile, TFile, TFolder } from 'obsidian';
import { isVaultFile, isVaultFolder } from './bdd-probe-helpers';
import { assertDocumentationMutationPath, type ProbeYamlBridge } from './probe-harness';
import {
	canonicalizeYamlValue,
	cloneFrontmatterValue,
	decodeBase64Bytes,
	normalizeCanonicalBody,
	parseFrontmatterRecord,
	splitMarkdownFrontmatter,
	stripAnyProvenanceStamp,
	type UserDocsBinaryEntry,
	type UserDocsMarkdownEntry,
} from './user-docs-sync-helpers';

/** Mutates an Obsidian `processFrontMatter` object in place to match `target` keys exactly. */
export function applyTargetFrontmatter(
	fm: Record<string, unknown>,
	target: Readonly<Record<string, unknown>>,
): void {
	for (const existingKey of Object.keys(fm)) {
		if (
			existingKey === 'position' &&
			!Object.prototype.hasOwnProperty.call(target, 'position')
		) {
			continue;
		}
		if (!Object.prototype.hasOwnProperty.call(target, existingKey)) {
			delete fm[existingKey];
		}
	}
	for (const [key, val] of Object.entries(target)) {
		fm[key] = cloneFrontmatterValue(val);
	}
}

function bytesFingerprint(bytes: Uint8Array): string {
	let hex = `bin:${bytes.byteLength}:`;
	for (let i = 0; i < bytes.byteLength; i++) {
		hex += bytes[i]!.toString(16).padStart(2, '0');
	}
	return hex;
}

/**
 * Renames a file or folder under `Documentation/` via `FileManager.renameFile`, routing
 * case-only renames through a temporary intermediate name so case-insensitive filesystems
 * (macOS APFS, Windows NTFS) never fail with target-exists collisions.
 */
export async function renameDocumentationEntryCaseSafe(
	app: App,
	entry: TAbstractFile,
	targetPath: string,
): Promise<void> {
	const configDir = app.vault.configDir;
	assertDocumentationMutationPath(entry.path, configDir);
	const safeTarget = assertDocumentationMutationPath(targetPath, configDir);
	if (entry.path === safeTarget) {
		return;
	}
	if (entry.path.toLowerCase() === safeTarget.toLowerCase()) {
		const existingEntries = collectDocumentationEntries(app, configDir);
		const occupiedLower = new Set<string>(['documentation']);
		for (const f of existingEntries.files) occupiedLower.add(f.path.toLowerCase());
		for (const d of existingEntries.foldersPostOrder) occupiedLower.add(d.path.toLowerCase());
		let suffix = 0;
		let tempPath = `${safeTarget}.__rhizome_case_tmp__`;
		while (occupiedLower.has(tempPath.toLowerCase())) {
			suffix++;
			tempPath = `${safeTarget}.__rhizome_case_tmp_${suffix}__`;
		}
		assertDocumentationMutationPath(tempPath, configDir);
		await app.fileManager.renameFile(entry, tempPath);
		await app.fileManager.renameFile(entry, safeTarget);
		return;
	}
	await app.fileManager.renameFile(entry, safeTarget);
}

/** Enumerates all files and post-order child folders under `Documentation/`. */
export function collectDocumentationEntries(
	app: App,
	configDir: string,
): { readonly files: TFile[]; readonly foldersPostOrder: TFolder[] } {
	const root = app.vault.getAbstractFileByPath('Documentation');
	if (!isVaultFolder(root)) {
		return { files: [], foldersPostOrder: [] };
	}
	const files: TFile[] = [];
	const foldersPostOrder: TFolder[] = [];
	const visit = (folder: TFolder): void => {
		for (const child of [...folder.children]) {
			if (child.name.startsWith('.')) {
				continue;
			}
			assertDocumentationMutationPath(child.path, configDir);
			if (isVaultFile(child)) {
				files.push(child);
			} else if (isVaultFolder(child)) {
				visit(child);
				foldersPostOrder.push(child);
			}
		}
	};
	visit(root);
	return { files, foldersPostOrder };
}

/** Ensures `Documentation` and every nested parent folder of `safeFilePath` exist with exact casing. */
export async function ensureDocumentationParentFolders(
	app: App,
	safeFilePath: string,
): Promise<void> {
	const configDir = app.vault.configDir;
	const segments = safeFilePath.split('/');
	for (let i = 1; i < segments.length; i++) {
		const folderPath = segments.slice(0, i).join('/');
		if (i >= 2) {
			assertDocumentationMutationPath(folderPath, configDir);
		}
		const existing = app.vault.getAbstractFileByPath(folderPath);
		if (existing !== null) {
			if (!isVaultFolder(existing)) {
				assertDocumentationMutationPath(existing.path, configDir);
				await app.fileManager.trashFile(existing);
				await app.vault.createFolder(folderPath);
			}
			continue;
		}
		if (i >= 2) {
			const parentPath = segments.slice(0, i - 1).join('/');
			const parentFolder = app.vault.getAbstractFileByPath(parentPath);
			const wantedNameLower = segments[i - 1]!.toLowerCase();
			if (isVaultFolder(parentFolder)) {
				const caseSibling = parentFolder.children.find(
					(child): child is TFolder =>
						isVaultFolder(child) && child.name.toLowerCase() === wantedNameLower,
				);
				if (caseSibling !== undefined) {
					await renameDocumentationEntryCaseSafe(app, caseSibling, folderPath);
					continue;
				}
			}
		}
		await app.vault.createFolder(folderPath);
	}
}

/**
 * Matches orphan vault files under `Documentation/` 1:1 against target paths—first by
 * case-insensitive path identity (for case-only renames even when body prose also changed) and
 * then by canonical unstamped body + semantic frontmatter (`.md`) or byte equality (binary)—
 * executing `FileManager.renameFile` so internal wiki-links update natively.
 */
export async function applyDocumentationRenames(
	app: App,
	yamlBridge: ProbeYamlBridge,
	expectedPaths: ReadonlySet<string>,
	mdEntries: readonly UserDocsMarkdownEntry[],
	binEntries: readonly UserDocsBinaryEntry[],
): Promise<Array<{ readonly fromPath: string; readonly toPath: string }>> {
	const configDir = app.vault.configDir;
	const renamedPaths: Array<{ readonly fromPath: string; readonly toPath: string }> = [];

	// Pass 1: 1:1 case-only path renames (handles simultaneous filename recasing + body edits).
	const expectedByLower = new Map<string, string>();
	for (const targetPath of expectedPaths) {
		expectedByLower.set(targetPath.toLowerCase(), targetPath);
	}
	const initialFiles = collectDocumentationEntries(app, configDir).files;
	const exactVaultPaths = new Set(initialFiles.map((f) => f.path));
	const orphansByLower = new Map<string, TFile[]>();
	for (const file of initialFiles) {
		if (expectedPaths.has(file.path)) continue;
		const lower = file.path.toLowerCase();
		const list = orphansByLower.get(lower) ?? [];
		list.push(file);
		orphansByLower.set(lower, list);
	}
	for (const [lower, orphans] of orphansByLower.entries()) {
		const caseTarget = expectedByLower.get(lower);
		if (orphans.length === 1 && caseTarget !== undefined && !exactVaultPaths.has(caseTarget)) {
			const orphan = orphans[0]!;
			const fromPath = assertDocumentationMutationPath(orphan.path, configDir);
			await ensureDocumentationParentFolders(app, caseTarget);
			const liveFile =
				collectDocumentationEntries(app, configDir).files.find(
					(f) => f.path.toLowerCase() === lower,
				) ?? orphan;
			if (liveFile.path !== caseTarget) {
				await renameDocumentationEntryCaseSafe(app, liveFile, caseTarget);
			}
			exactVaultPaths.add(caseTarget);
			renamedPaths.push({ fromPath, toPath: caseTarget });
		}
	}

	// Pass 2: 1:1 content-fingerprint renames across moved/retitled notes and assets.
	const remainingFiles = collectDocumentationEntries(app, configDir).files;
	const orphanByFp = new Map<string, TFile[]>();
	for (const file of remainingFiles) {
		if (expectedPaths.has(file.path)) continue;
		let key: string;
		if (file.extension.toLowerCase() === 'md') {
			const split = splitMarkdownFrontmatter(await app.vault.read(file));
			const fm = parseFrontmatterRecord(yamlBridge, split.rawYaml, file.path);
			key = `md:${JSON.stringify(canonicalizeYamlValue(fm))}\n---\n${stripAnyProvenanceStamp(split.body)}`;
		} else {
			key = bytesFingerprint(new Uint8Array(await app.vault.readBinary(file)));
		}
		const list = orphanByFp.get(key) ?? [];
		list.push(file);
		orphanByFp.set(key, list);
	}

	const targetByFp = new Map<string, string[]>();
	for (const entry of mdEntries) {
		if (app.vault.getAbstractFileByPath(entry.vaultPath) !== null) continue;
		const fm = parseFrontmatterRecord(yamlBridge, entry.rawYaml, entry.sourceRelPath);
		const key = `md:${JSON.stringify(canonicalizeYamlValue(fm))}\n---\n${normalizeCanonicalBody(entry.body)}`;
		const list = targetByFp.get(key) ?? [];
		list.push(entry.vaultPath);
		targetByFp.set(key, list);
	}
	for (const entry of binEntries) {
		if (app.vault.getAbstractFileByPath(entry.vaultPath) !== null) continue;
		const key = bytesFingerprint(decodeBase64Bytes(entry.bytesBase64));
		const list = targetByFp.get(key) ?? [];
		list.push(entry.vaultPath);
		targetByFp.set(key, list);
	}

	for (const [key, orphans] of orphanByFp.entries()) {
		const targets = targetByFp.get(key);
		if (orphans.length === 1 && targets !== undefined && targets.length === 1) {
			const orphan = orphans[0]!;
			const targetPath = targets[0]!;
			const fromPath = assertDocumentationMutationPath(orphan.path, configDir);
			await ensureDocumentationParentFolders(app, targetPath);
			await renameDocumentationEntryCaseSafe(app, orphan, targetPath);
			renamedPaths.push({ fromPath, toPath: targetPath });
		}
	}
	return renamedPaths;
}
