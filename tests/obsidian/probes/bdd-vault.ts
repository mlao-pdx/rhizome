import type { App } from 'obsidian';
import { isVaultFile, isVaultFolder } from './bdd-probe-helpers';
import {
	assertTestMutationPath,
	defineProbe,
	ProbeError,
	requireDevRhizomePlugin,
} from './probe-harness';

/** Discriminated input union for `bdd-vault` Rung 2 & Rung 3 operations inside `Test/`. */
export type BddVaultInput =
	| {
			readonly action: 'seedNotes';
			readonly notes: ReadonlyArray<{ readonly path: string; readonly content: string }>;
	  }
	| {
			readonly action: 'seedFolders';
			readonly folders: readonly string[];
	  }
	| {
			readonly action: 'modifyContent';
			readonly path: string;
			readonly content: string;
	  }
	| {
			readonly action: 'updateFrontmatter';
			readonly path: string;
			readonly set?: Readonly<Record<string, unknown>> | undefined;
			readonly unset?: readonly string[] | undefined;
	  }
	| {
			readonly action: 'rename';
			readonly fromPath: string;
			readonly toPath: string;
	  }
	| {
			readonly action: 'trash';
			readonly path: string;
	  }
	| {
			readonly action: 'readNote';
			readonly path: string;
	  }
	| {
			readonly action: 'checkFolder';
			readonly path: string;
	  }
	| {
			readonly action: 'verifyRebuildIndexTaskDigest';
	  };

/** Output returned by `bdd-vault` operations. */
export interface BddVaultOutput {
	readonly action: BddVaultInput['action'];
	readonly paths: readonly string[];
	readonly exists?: boolean | undefined;
	readonly content?: string | null | undefined;
	readonly frontmatter?: Readonly<Record<string, unknown>> | null | undefined;
	readonly preDigest?: string | undefined;
	readonly postDigest?: string | undefined;
}

async function ensureParentFoldersUnderTest(app: App, safeFilePath: string): Promise<void> {
	const segments = safeFilePath.split('/');
	for (let i = 1; i < segments.length; i++) {
		const folderPath = segments.slice(0, i).join('/');
		if (i >= 2) {
			assertTestMutationPath(folderPath, app.vault.configDir);
		}
		if (app.vault.getAbstractFileByPath(folderPath) === null) {
			await app.vault.createFolder(folderPath);
		}
	}
}

export default defineProbe<BddVaultInput, BddVaultOutput>(async ({ app, input }) => {
	const plugin = requireDevRhizomePlugin(app);
	const configDir = app.vault.configDir;

	if (input.action === 'seedNotes') {
		const seeded: string[] = [];
		for (const item of input.notes) {
			const safePath = assertTestMutationPath(item.path, configDir);
			await ensureParentFoldersUnderTest(app, safePath);
			const existing = app.vault.getAbstractFileByPath(safePath);
			if (isVaultFile(existing)) {
				await app.vault.process(existing, () => item.content);
			} else if (existing !== null) {
				throw new ProbeError(
					'INVALID_INPUT',
					`Cannot seed note at "${safePath}": a folder already exists at that path.`,
				);
			} else {
				await app.vault.create(safePath, item.content);
			}
			seeded.push(safePath);
		}
		await plugin.devFlushAndSettle();
		return { action: 'seedNotes', paths: seeded };
	}

	if (input.action === 'seedFolders') {
		const createdPaths: string[] = [];
		for (const rawFolder of input.folders) {
			const safeFolder = assertTestMutationPath(rawFolder, configDir);
			await ensureParentFoldersUnderTest(app, `${safeFolder}/__placeholder`);
			createdPaths.push(safeFolder);
		}
		await plugin.devFlushAndSettle();
		return { action: 'seedFolders', paths: createdPaths };
	}

	if (input.action === 'modifyContent') {
		const safePath = assertTestMutationPath(input.path, configDir);
		const file = app.vault.getAbstractFileByPath(safePath);
		if (!isVaultFile(file)) {
			throw new ProbeError('INVALID_INPUT', `Note not found at "${safePath}".`);
		}
		await app.vault.process(file, () => input.content);
		await plugin.devFlushAndSettle();
		return { action: 'modifyContent', paths: [safePath] };
	}

	if (input.action === 'updateFrontmatter') {
		const safePath = assertTestMutationPath(input.path, configDir);
		const file = app.vault.getAbstractFileByPath(safePath);
		if (!isVaultFile(file)) {
			throw new ProbeError('INVALID_INPUT', `Note not found at "${safePath}".`);
		}
		await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
			if (input.unset) {
				for (const key of input.unset) {
					delete fm[key];
				}
			}
			if (input.set) {
				for (const [key, val] of Object.entries(input.set)) {
					fm[key] = val;
				}
			}
		});
		await plugin.devFlushAndSettle();
		return { action: 'updateFrontmatter', paths: [safePath] };
	}

	if (input.action === 'rename') {
		const safeFrom = assertTestMutationPath(input.fromPath, configDir);
		const safeTo = assertTestMutationPath(input.toPath, configDir);
		const target = app.vault.getAbstractFileByPath(safeFrom);
		if (!isVaultFile(target) && !isVaultFolder(target)) {
			throw new ProbeError('INVALID_INPUT', `Target not found at "${safeFrom}".`);
		}
		await ensureParentFoldersUnderTest(app, safeTo);
		await app.fileManager.renameFile(target, safeTo);
		await plugin.devFlushAndSettle();
		return { action: 'rename', paths: [safeFrom, safeTo] };
	}

	if (input.action === 'trash') {
		const safePath = assertTestMutationPath(input.path, configDir);
		const target = app.vault.getAbstractFileByPath(safePath);
		if (target !== null) {
			await app.fileManager.trashFile(target);
			await plugin.devFlushAndSettle();
		}
		return { action: 'trash', paths: [safePath] };
	}

	if (input.action === 'readNote') {
		const safePath = assertTestMutationPath(input.path, configDir);
		const file = app.vault.getAbstractFileByPath(safePath);
		if (!isVaultFile(file)) {
			return {
				action: 'readNote',
				paths: [safePath],
				exists: false,
				content: null,
				frontmatter: null,
			};
		}
		const content = await app.vault.read(file);
		const cache = app.metadataCache.getFileCache(file);
		const frontmatter = cache?.frontmatter ? { ...cache.frontmatter } : null;
		return {
			action: 'readNote',
			paths: [safePath],
			exists: true,
			content,
			frontmatter,
		};
	}

	if (input.action === 'checkFolder') {
		const safePath = assertTestMutationPath(input.path, configDir);
		const target = app.vault.getAbstractFileByPath(safePath);
		return {
			action: 'checkFolder',
			paths: [safePath],
			exists: isVaultFolder(target),
		};
	}

	if (input.action === 'verifyRebuildIndexTaskDigest') {
		await plugin.devFlushAndSettle();
		const preDigest = plugin.taskBlockIndex.digest();
		await plugin.rebuildIndex();
		await plugin.devFlushAndSettle();
		const postDigest = plugin.taskBlockIndex.digest();
		return {
			action: 'verifyRebuildIndexTaskDigest',
			paths: [],
			preDigest,
			postDigest,
		};
	}

	throw new ProbeError('INVALID_INPUT', `Unsupported bdd-vault action: ${JSON.stringify(input)}`);
});
