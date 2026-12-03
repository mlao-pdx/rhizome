import type { TAbstractFile, TFile, TFolder } from 'obsidian';
import {
	assertTestMutationPath,
	defineProbe,
	ProbeError,
	requireDevRhizomePlugin,
} from './probe-harness';

/** Optional input parameters for `test-sandbox-roundtrip`. */
export interface TestSandboxRoundtripInput {
	readonly path?: string | undefined;
	readonly markerToken?: string | undefined;
}

/** Structured verification summary returned by `test-sandbox-roundtrip`. */
export interface TestSandboxRoundtripOutput {
	readonly targetPath: string;
	readonly literalsPreserved: boolean;
	readonly matchedPaths: readonly string[];
	readonly evictedAfterTrash: boolean;
	readonly preDocumentCacheSize: number;
	readonly postDocumentCacheSize: number;
	readonly preDocumentCacheDigest: string;
	readonly duringDocumentCacheDigest: string;
	readonly postDocumentCacheDigest: string;
	readonly digestRestored: boolean;
}

function sanitizeMarkerToken(raw: unknown): string {
	if (typeof raw === 'string' && /^[a-z0-9]{6,40}$/i.test(raw.trim())) {
		return raw.trim().toLowerCase();
	}
	return 'rhizomectlroundtriptoken';
}

function isFolderEmpty(candidate: TAbstractFile | null): candidate is TFolder {
	if (!candidate) {
		return false;
	}
	const children = (candidate as { children?: unknown }).children;
	return Array.isArray(children) && children.length === 0;
}

export default defineProbe<TestSandboxRoundtripInput, TestSandboxRoundtripOutput>(
	async ({ app, input }) => {
		const targetPath = assertTestMutationPath(
			input.path ?? 'Test/_ctl-probe-roundtrip.md',
			app.vault.configDir,
		);
		if (!targetPath.toLowerCase().endsWith('.md')) {
			throw new ProbeError(
				'INVALID_INPUT',
				`Round-trip target path "${targetPath}" must end with ".md".`,
			);
		}
		if (app.vault.getAbstractFileByPath(targetPath) !== null) {
			throw new ProbeError(
				'INVALID_INPUT',
				`Round-trip target path "${targetPath}" already exists in the vault.`,
			);
		}

		const plugin = requireDevRhizomePlugin(app);
		if (plugin.isPathIgnoredForIndexing(targetPath)) {
			throw new ProbeError(
				'INVALID_INPUT',
				`Round-trip target path "${targetPath}" is currently excluded from indexing.`,
			);
		}

		await plugin.devFlushAndSettle();
		await plugin.query({ probeCheck: '.probeKind == "ctl-roundtrip"' });
		const preDocumentCacheSize = plugin.documentCache.size;
		const preDocumentCacheDigest = plugin.documentCache.digest();

		const markerToken = sanitizeMarkerToken(input.markerToken);
		const expectedLiteralLine =
			"Literal escapes: \\#escaped \\:: \\| {{ 'ok' }} %%probe-comment%%";
		const expectedMarkdown = [
			'---',
			'probeKind: ctl-roundtrip',
			`probeToken: ${markerToken}`,
			'---',
			'',
			'# Sandbox Round-Trip Probe',
			'',
			`Prose marker ${markerToken} with [probeInline:: roundtrip-inline].`,
			'',
			expectedLiteralLine,
			'',
		].join('\n');

		const segments = targetPath.split('/');
		const createdFolderPaths: string[] = [];
		let createdFile: TFile | null = null;
		let literalsPreserved = false;
		let matchedPaths: string[] = [];
		let duringDocumentCacheDigest = '';

		try {
			for (let i = 1; i < segments.length; i++) {
				const folderPath = segments.slice(0, i).join('/');
				if (app.vault.getAbstractFileByPath(folderPath) === null) {
					await app.vault.createFolder(folderPath);
					createdFolderPaths.push(folderPath);
				}
			}

			createdFile = await app.vault.create(targetPath, expectedMarkdown);
			await plugin.devFlushAndSettle();

			const diskContent = await app.vault.read(createdFile);
			literalsPreserved =
				diskContent === expectedMarkdown && diskContent.includes(expectedLiteralLine);
			if (!literalsPreserved) {
				throw new ProbeError(
					'PROBE_RUNTIME_ERROR',
					`Disk content for "${targetPath}" did not preserve literal backslash/Liquified syntax.`,
				);
			}

			const queryExpression = `.probeKind == "ctl-roundtrip" and .probeInline == "roundtrip-inline" and search("${markerToken}")`;
			const queryResult = await plugin.query({ match: queryExpression });
			matchedPaths = (queryResult.match ?? []).map((m) => m.file.path);
			duringDocumentCacheDigest = plugin.documentCache.digest();

			if (matchedPaths.length !== 1 || matchedPaths[0] !== targetPath) {
				throw new ProbeError(
					'PROBE_RUNTIME_ERROR',
					`Expected query to match ["${targetPath}"], received ${JSON.stringify(matchedPaths)}.`,
				);
			}
		} finally {
			if (createdFile !== null) {
				await app.fileManager.trashFile(createdFile);
			}
			for (let i = createdFolderPaths.length - 1; i >= 0; i--) {
				const folderCandidate = app.vault.getAbstractFileByPath(createdFolderPaths[i]!);
				if (isFolderEmpty(folderCandidate)) {
					await app.fileManager.trashFile(folderCandidate);
				}
			}
		}

		await plugin.devFlushAndSettle();
		const postQueryResult = await plugin.query({
			match: '.probeKind == "ctl-roundtrip"',
		});
		const postMatched = (postQueryResult.match ?? []).map((m) => m.file.path);
		const evictedAfterTrash = postMatched.length === 0;
		const postDocumentCacheSize = plugin.documentCache.size;
		const postDocumentCacheDigest = plugin.documentCache.digest();
		const digestRestored =
			postDocumentCacheDigest === preDocumentCacheDigest &&
			postDocumentCacheSize === preDocumentCacheSize;

		if (!evictedAfterTrash) {
			throw new ProbeError(
				'PROBE_RUNTIME_ERROR',
				`Expected "${targetPath}" to be evicted after FileManager.trashFile(), still matched: ${JSON.stringify(postMatched)}.`,
			);
		}
		if (!digestRestored) {
			throw new ProbeError(
				'PROBE_RUNTIME_ERROR',
				`Document cache digest mismatch after round-trip cleanup (pre=${preDocumentCacheDigest} [${preDocumentCacheSize}], post=${postDocumentCacheDigest} [${postDocumentCacheSize}]).`,
			);
		}

		return {
			targetPath,
			literalsPreserved,
			matchedPaths,
			evictedAfterTrash,
			preDocumentCacheSize,
			postDocumentCacheSize,
			preDocumentCacheDigest,
			duringDocumentCacheDigest,
			postDocumentCacheDigest,
			digestRestored,
		};
	},
);
