import { isVaultFile, isVaultFolder } from './bdd-probe-helpers';
import {
	assertDocumentationMutationPath,
	defineProbe,
	ProbeError,
	type ProbeYamlBridge,
	requireDevRhizomePlugin,
} from './probe-harness';
import {
	applyUserDocsStageAction,
	computeDocsSyncExcludedFolders,
	consumeUserDocsStagedEntries,
	decodeBase64Bytes,
	extractVaultBodyAndStamp,
	formatStampedBody,
	frontmatterRecordsEqual,
	normalizeCanonicalBody,
	parseFrontmatterRecord,
	splitMarkdownFrontmatter,
	toExactArrayBuffer,
	uint8ArraysEqual,
	type UserDocsDriftIssue,
	type UserDocsSyncInput,
	type UserDocsSyncOutput,
	type UserDocsSyncStageAck,
} from './user-docs-sync-helpers';
import {
	applyDocumentationRenames,
	applyTargetFrontmatter,
	collectDocumentationEntries,
	ensureDocumentationParentFolders,
} from './user-docs-sync-vault';

export type {
	UserDocsBinaryEntry,
	UserDocsDriftIssue,
	UserDocsDriftKind,
	UserDocsMarkdownEntry,
	UserDocsSyncInput,
	UserDocsSyncOutput,
	UserDocsSyncStageAck,
} from './user-docs-sync-helpers';

function requireYamlBridge(yaml: ProbeYamlBridge | undefined): ProbeYamlBridge {
	if (!yaml || typeof yaml.parseYaml !== 'function') {
		throw new ProbeError(
			'PROBE_RUNTIME_ERROR',
			'Obsidian YAML parser bridge (ctx.yaml.parseYaml) is unavailable.',
		);
	}
	return yaml;
}

export default defineProbe<UserDocsSyncInput, UserDocsSyncOutput | UserDocsSyncStageAck>(
	async ({ app, input, yaml }) => {
		if (
			input.action === 'stageReset' ||
			input.action === 'stageAppend' ||
			input.action === 'stageBinarySlice' ||
			input.action === 'stageMarkdownSlice'
		) {
			return applyUserDocsStageAction(app, input);
		}

		const staged = input.useStaged ? consumeUserDocsStagedEntries(app) : null;
		const rawMarkdownEntries = staged ? staged.markdownEntries : (input.markdownEntries ?? []);
		const rawBinaryEntries = staged ? staged.binaryEntries : (input.binaryEntries ?? []);

		const plugin = requireDevRhizomePlugin(app);
		const yamlBridge = requireYamlBridge(yaml);
		const configDir = app.vault.configDir;

		const expectedPaths = new Set<string>();
		const mdEntries = rawMarkdownEntries.map((entry) => {
			const safeVaultPath = assertDocumentationMutationPath(entry.vaultPath, configDir);
			if (expectedPaths.has(safeVaultPath)) {
				throw new ProbeError(
					'INVALID_INPUT',
					`Duplicate target vault path "${safeVaultPath}".`,
				);
			}
			expectedPaths.add(safeVaultPath);
			return { ...entry, vaultPath: safeVaultPath };
		});
		const binEntries = rawBinaryEntries.map((entry) => {
			const safeVaultPath = assertDocumentationMutationPath(entry.vaultPath, configDir);
			if (expectedPaths.has(safeVaultPath)) {
				throw new ProbeError(
					'INVALID_INPUT',
					`Duplicate target vault path "${safeVaultPath}".`,
				);
			}
			expectedPaths.add(safeVaultPath);
			return { ...entry, vaultPath: safeVaultPath };
		});

		if (input.action === 'inspect') {
			await plugin.devFlushAndSettle();
			const drift: UserDocsDriftIssue[] = [];

			for (const entry of mdEntries) {
				const expectedFm = parseFrontmatterRecord(
					yamlBridge,
					entry.rawYaml,
					entry.sourceRelPath,
				);
				const existing = app.vault.getAbstractFileByPath(entry.vaultPath);
				if (existing === null) {
					drift.push({
						kind: 'missing-file',
						path: entry.vaultPath,
						detail: 'Vault note is missing.',
					});
					continue;
				}
				if (!isVaultFile(existing)) {
					drift.push({
						kind: 'type-collision',
						path: entry.vaultPath,
						detail: 'Expected a file, found a folder.',
					});
					continue;
				}
				const vaultSplit = splitMarkdownFrontmatter(await app.vault.read(existing));
				const vaultFm = parseFrontmatterRecord(
					yamlBridge,
					vaultSplit.rawYaml,
					entry.vaultPath,
				);
				if (!frontmatterRecordsEqual(expectedFm, vaultFm)) {
					drift.push({
						kind: 'frontmatter-mismatch',
						path: entry.vaultPath,
						detail: 'YAML frontmatter differs from repository source.',
					});
				}
				const stampInfo = extractVaultBodyAndStamp(vaultSplit.body, entry.stampLine);
				if (!stampInfo.hasExpectedStamp) {
					drift.push({
						kind: 'missing-stamp',
						path: entry.vaultPath,
						detail: `Missing provenance stamp "${entry.stampLine}".`,
					});
				}
				if (stampInfo.canonicalBody !== normalizeCanonicalBody(entry.body)) {
					drift.push({
						kind: 'body-mismatch',
						path: entry.vaultPath,
						detail: 'Markdown body differs from repository source.',
					});
				}
			}

			for (const entry of binEntries) {
				const existing = app.vault.getAbstractFileByPath(entry.vaultPath);
				if (existing === null) {
					drift.push({
						kind: 'missing-file',
						path: entry.vaultPath,
						detail: 'Vault binary asset is missing.',
					});
					continue;
				}
				if (!isVaultFile(existing)) {
					drift.push({
						kind: 'type-collision',
						path: entry.vaultPath,
						detail: 'Expected a binary file, found a folder.',
					});
					continue;
				}
				const vaultBytes = new Uint8Array(await app.vault.readBinary(existing));
				if (!uint8ArraysEqual(vaultBytes, decodeBase64Bytes(entry.bytesBase64))) {
					drift.push({
						kind: 'binary-mismatch',
						path: entry.vaultPath,
						detail: 'Binary bytes differ from repository source.',
					});
				}
			}

			for (const file of collectDocumentationEntries(app, configDir).files) {
				if (!expectedPaths.has(file.path)) {
					drift.push({
						kind: 'orphan-file',
						path: file.path,
						detail: 'Unexpected file under Documentation/ not present in repository.',
					});
				}
			}

			const isolation = computeDocsSyncExcludedFolders(plugin.settings.excludedFolders);
			if (!isolation.matches) {
				drift.push({
					kind: 'settings-isolation',
					path: 'RhizomeSettings.excludedFolders',
					detail: `Expected excludedFolders ${JSON.stringify(isolation.next)}, found ${JSON.stringify(plugin.settings.excludedFolders)}.`,
				});
			}

			const indexedDocPaths = [...plugin.documentCache.keys()]
				.filter((p) => p.startsWith('Documentation/'))
				.sort();
			return {
				action: 'inspect',
				clean: drift.length === 0,
				drift,
				createdPaths: [],
				updatedPaths: [],
				unchangedPaths: [],
				renamedPaths: [],
				trashedPaths: [],
				settingsUpdated: false,
				excludedFolders: [...plugin.settings.excludedFolders],
				indexedDocPaths,
			};
		}

		if (input.action === 'apply') {
			const createdPaths: string[] = [];
			const updatedPaths: string[] = [];
			const unchangedPaths: string[] = [];
			const trashedPaths: string[] = [];

			const renamedPaths = await applyDocumentationRenames(
				app,
				yamlBridge,
				expectedPaths,
				mdEntries,
				binEntries,
			);

			for (const file of collectDocumentationEntries(app, configDir).files) {
				if (!expectedPaths.has(file.path)) {
					assertDocumentationMutationPath(file.path, configDir);
					await app.fileManager.trashFile(file);
					trashedPaths.push(file.path);
				}
			}
			for (const targetPath of expectedPaths) {
				const cur = app.vault.getAbstractFileByPath(targetPath);
				if (isVaultFolder(cur)) {
					assertDocumentationMutationPath(cur.path, configDir);
					await app.fileManager.trashFile(cur);
					trashedPaths.push(cur.path);
				}
			}

			for (const entry of mdEntries) {
				const expectedFm = parseFrontmatterRecord(
					yamlBridge,
					entry.rawYaml,
					entry.sourceRelPath,
				);
				const hasFmKeys = Object.keys(expectedFm).length > 0;
				const expectedBody = normalizeCanonicalBody(entry.body);
				const stampedBody = formatStampedBody(entry.stampLine, entry.body);
				const existing = app.vault.getAbstractFileByPath(entry.vaultPath);

				if (!isVaultFile(existing)) {
					await ensureDocumentationParentFolders(app, entry.vaultPath);
					const created = await app.vault.create(entry.vaultPath, '');
					await app.vault.process(created, () => stampedBody);
					if (hasFmKeys) {
						await app.fileManager.processFrontMatter(
							created,
							(fm: Record<string, unknown>) => {
								applyTargetFrontmatter(fm, expectedFm);
							},
						);
					}
					createdPaths.push(entry.vaultPath);
					continue;
				}

				const vaultSplit = splitMarkdownFrontmatter(await app.vault.read(existing));
				const vaultFm = parseFrontmatterRecord(
					yamlBridge,
					vaultSplit.rawYaml,
					entry.vaultPath,
				);
				const fmMatches = frontmatterRecordsEqual(expectedFm, vaultFm);
				const stampInfo = extractVaultBodyAndStamp(vaultSplit.body, entry.stampLine);
				const bodyMatches =
					stampInfo.hasExpectedStamp && stampInfo.canonicalBody === expectedBody;
				const staleEmptyFm = !hasFmKeys && vaultSplit.rawFrontmatterBlock !== null;

				if (fmMatches && bodyMatches && !staleEmptyFm) {
					unchangedPaths.push(entry.vaultPath);
					continue;
				}

				if (!bodyMatches || staleEmptyFm) {
					await app.vault.process(existing, (cur) => {
						const curSplit = splitMarkdownFrontmatter(cur);
						return hasFmKeys && curSplit.rawFrontmatterBlock !== null
							? `${curSplit.rawFrontmatterBlock}\n${stampedBody}`
							: stampedBody;
					});
				}
				if (!fmMatches && hasFmKeys) {
					await app.fileManager.processFrontMatter(
						existing,
						(fm: Record<string, unknown>) => {
							applyTargetFrontmatter(fm, expectedFm);
						},
					);
				}
				updatedPaths.push(entry.vaultPath);
			}

			for (const entry of binEntries) {
				const expectedBytes = decodeBase64Bytes(entry.bytesBase64);
				const existing = app.vault.getAbstractFileByPath(entry.vaultPath);
				if (!isVaultFile(existing)) {
					await ensureDocumentationParentFolders(app, entry.vaultPath);
					await app.vault.createBinary(
						entry.vaultPath,
						toExactArrayBuffer(expectedBytes),
					);
					createdPaths.push(entry.vaultPath);
					continue;
				}
				const vaultBytes = new Uint8Array(await app.vault.readBinary(existing));
				if (uint8ArraysEqual(vaultBytes, expectedBytes)) {
					unchangedPaths.push(entry.vaultPath);
				} else {
					await app.vault.modifyBinary(existing, toExactArrayBuffer(expectedBytes));
					updatedPaths.push(entry.vaultPath);
				}
			}

			for (const folder of collectDocumentationEntries(app, configDir).foldersPostOrder) {
				const live = app.vault.getAbstractFileByPath(folder.path);
				if (isVaultFolder(live) && live.children.length === 0) {
					assertDocumentationMutationPath(live.path, configDir);
					await app.fileManager.trashFile(live);
					trashedPaths.push(live.path);
				}
			}

			const isolation = computeDocsSyncExcludedFolders(plugin.settings.excludedFolders);
			let settingsUpdated = false;
			if (!isolation.matches) {
				await plugin.settingTab.setControlValue('excludedFolders', isolation.next);
				settingsUpdated = true;
			}
			await plugin.devFlushAndSettle();
			if (!plugin.settings.loggingEnabled) {
				await plugin.query({});
				await plugin.devFlushAndSettle();
			}

			const indexedDocPaths = [...plugin.documentCache.keys()]
				.filter((p) => p.startsWith('Documentation/'))
				.sort();
			return {
				action: 'apply',
				clean: true,
				drift: [],
				createdPaths,
				updatedPaths,
				unchangedPaths,
				renamedPaths,
				trashedPaths,
				settingsUpdated,
				excludedFolders: [...plugin.settings.excludedFolders],
				indexedDocPaths,
			};
		}

		throw new ProbeError(
			'INVALID_INPUT',
			`Unsupported user-docs-sync action: ${JSON.stringify(input)}`,
		);
	},
);
