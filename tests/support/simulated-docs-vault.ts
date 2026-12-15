import vm from 'node:vm';
import type { App, TAbstractFile, TFile, TFolder } from 'obsidian';
import { hasInternalRhizomeFlag, INTERNAL_RHIZOME_CODES } from '@core/search/types';
import type { ExecFileLike } from '../../scripts/obsidian-ctl.mjs';
import type { ProbeYamlBridge } from '../obsidian/probes/probe-harness';
import {
	splitMarkdownFrontmatter,
	toExactArrayBuffer,
} from '../obsidian/probes/user-docs-sync-helpers';

interface SimulatedFileNode {
	path: string;
	name: string;
	basename: string;
	extension: string;
	textContent: string;
	binaryContent: Uint8Array | null;
}

interface SimulatedFolderNode {
	path: string;
	name: string;
	readonly children: Array<SimulatedFileNode | SimulatedFolderNode>;
}

/** Recorded mutation counters on `SimulatedDocsVault` for idempotency assertions. */
export interface SimulatedDocsMutationCounts {
	vaultCreate: number;
	vaultProcess: number;
	processFrontMatter: number;
	createBinary: number;
	modifyBinary: number;
	renameFile: number;
	trashFile: number;
}

function parseSimpleTestYamlScalar(raw: string): unknown {
	const trimmed = raw.trim();
	if (trimmed === '' || trimmed === 'null' || trimmed === '~') return null;
	if (trimmed === 'true') return true;
	if (trimmed === 'false') return false;
	if (
		(trimmed.startsWith('"') && trimmed.endsWith('"')) ||
		(trimmed.startsWith("'") && trimmed.endsWith("'"))
	) {
		return trimmed.slice(1, -1);
	}
	if (/^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(trimmed)) {
		return Number(trimmed);
	}
	if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
		return JSON.parse(trimmed) as unknown;
	}
	if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
		return trimmed
			.slice(1, -1)
			.split(',')
			.map((s) => s.trim())
			.filter((s) => s.length > 0)
			.map((s) => parseSimpleTestYamlScalar(s));
	}
	return trimmed;
}

/**
 * Minimal deterministic YAML subset parser used in headless unit tests to simulate
 * `window.require('obsidian').parseYaml` across nested mappings, arrays, and scalars.
 */
export function createTestYamlBridge(): ProbeYamlBridge {
	return {
		parseYaml(yamlSrc: string): unknown {
			const trimmed = yamlSrc.trim();
			if (trimmed.length === 0) return {};
			if (trimmed.startsWith('{')) {
				return JSON.parse(trimmed) as unknown;
			}
			const root: Record<string, unknown> = {};
			const lines = yamlSrc.replace(/\r\n?/g, '\n').split('\n');
			let i = 0;
			while (i < lines.length) {
				const line = lines[i]!;
				if (/^[ \t]*(?:#.*)?$/.test(line)) {
					i++;
					continue;
				}
				const topMatch = /^([^:\s][^:]*?|"[^"]+"|'[^']+')[ \t]*:[ \t]*(.*)$/.exec(line);
				if (!topMatch) {
					throw new Error(`Unsupported test YAML line: ${line}`);
				}
				const rawKey = topMatch[1]!.trim();
				const key =
					(rawKey.startsWith('"') && rawKey.endsWith('"')) ||
					(rawKey.startsWith("'") && rawKey.endsWith("'"))
						? rawKey.slice(1, -1)
						: rawKey;
				const rest = topMatch[2]!.trim();
				if (rest.length > 0) {
					root[key] = parseSimpleTestYamlScalar(rest);
					i++;
					continue;
				}
				i++;
				const childLines: string[] = [];
				while (
					i < lines.length &&
					(/^[ \t]+/.test(lines[i]!) || /^[ \t]*$/.test(lines[i]!))
				) {
					if (!/^[ \t]*$/.test(lines[i]!)) {
						childLines.push(lines[i]!);
					}
					i++;
				}
				if (childLines.length === 0) {
					root[key] = null;
				} else if (childLines[0]!.trimStart().startsWith('- ')) {
					root[key] = childLines.map((cl) =>
						parseSimpleTestYamlScalar(cl.trimStart().slice(2)),
					);
				} else {
					const nested: Record<string, unknown> = {};
					for (const cl of childLines) {
						const m = /^[ \t]+([^:\s][^:]*?|"[^"]+"|'[^']+')[ \t]*:[ \t]*(.*)$/.exec(
							cl,
						);
						if (!m) throw new Error(`Unsupported nested test YAML line: ${cl}`);
						const nkRaw = m[1]!.trim();
						const nk =
							(nkRaw.startsWith('"') && nkRaw.endsWith('"')) ||
							(nkRaw.startsWith("'") && nkRaw.endsWith("'"))
								? nkRaw.slice(1, -1)
								: nkRaw;
						nested[nk] = parseSimpleTestYamlScalar(m[2]!);
					}
					root[key] = nested;
				}
			}
			return root;
		},
	};
}

function serializeSimulatedYaml(record: Readonly<Record<string, unknown>>): string {
	// Intentionally reverse key order so `--check` verifies key-order-independent semantic comparison!
	const keys = Object.keys(record).sort().reverse();
	const lines: string[] = [];
	for (const key of keys) {
		const quotedKey = /[:>#\s"']/.test(key) ? JSON.stringify(key) : key;
		const val = record[key];
		if (Array.isArray(val)) {
			lines.push(`${quotedKey}:`);
			for (const item of val) {
				lines.push(`  - ${typeof item === 'string' ? JSON.stringify(item) : String(item)}`);
			}
		} else if (val !== null && typeof val === 'object') {
			lines.push(`${quotedKey}:`);
			for (const [nk, nv] of Object.entries(val as Record<string, unknown>)) {
				lines.push(`  ${JSON.stringify(nk)}: ${JSON.stringify(nv)}`);
			}
		} else if (typeof val === 'string') {
			lines.push(`${quotedKey}: ${JSON.stringify(val)}`);
		} else {
			lines.push(`${quotedKey}: ${String(val)}`);
		}
	}
	return lines.join('\n');
}

/** Creates an in-memory simulated Obsidian `App`, `RhizomePlugin`, and `execFileImpl` harness. */
export function createSimulatedDocsVault(initialExcluded: readonly string[] = []) {
	const yamlBridge = createTestYamlBridge();
	const files = new Map<string, SimulatedFileNode>();
	const folders = new Map<string, SimulatedFolderNode>();
	const counts: SimulatedDocsMutationCounts = {
		vaultCreate: 0,
		vaultProcess: 0,
		processFrontMatter: 0,
		createBinary: 0,
		modifyBinary: 0,
		renameFile: 0,
		trashFile: 0,
	};
	let devErrorsOutput = '';
	let evalCalls = 0;
	let maxCodeArgBytes = 0;

	const refreshChildren = (): void => {
		for (const folder of folders.values()) {
			folder.children.length = 0;
		}
		for (const folder of folders.values()) {
			const slash = folder.path.lastIndexOf('/');
			if (slash !== -1) {
				folders.get(folder.path.slice(0, slash))?.children.push(folder);
			}
		}
		for (const file of files.values()) {
			const slash = file.path.lastIndexOf('/');
			if (slash !== -1) {
				folders.get(file.path.slice(0, slash))?.children.push(file);
			}
		}
	};

	const makeFileNode = (
		filePath: string,
		textContent: string,
		binaryContent: Uint8Array | null,
	): SimulatedFileNode => {
		const slash = filePath.lastIndexOf('/');
		const name = slash === -1 ? filePath : filePath.slice(slash + 1);
		const dot = name.lastIndexOf('.');
		return {
			path: filePath,
			name,
			basename: dot === -1 ? name : name.slice(0, dot),
			extension: dot === -1 ? '' : name.slice(dot + 1),
			textContent,
			binaryContent,
		};
	};

	const ensureFolderChain = (folderPath: string): SimulatedFolderNode => {
		const segs = folderPath.split('/');
		let last: SimulatedFolderNode | undefined;
		for (let i = 1; i <= segs.length; i++) {
			const cur = segs.slice(0, i).join('/');
			let node = folders.get(cur);
			if (!node) {
				node = { path: cur, name: segs[i - 1]!, children: [] };
				folders.set(cur, node);
			}
			last = node;
		}
		refreshChildren();
		return last!;
	};

	const settings = {
		rhizomeFolder: 'Rhizome',
		newNoteDefaultFolderRung: 'fallback' as const,
		newNoteFallbackFolder: '',
		excludedFolders: [...initialExcluded],
		loggingEnabled: false,
	};

	const computeIndexedKeys = (): string[] => {
		const out: string[] = [];
		for (const file of files.values()) {
			if (file.extension.toLowerCase() !== 'md') continue;
			if (
				settings.excludedFolders.some(
					(ex) => file.path === ex || file.path.startsWith(`${ex}/`),
				)
			) {
				continue;
			}
			const split = splitMarkdownFrontmatter(file.textContent);
			const fm =
				split.rawYaml !== null
					? (yamlBridge.parseYaml(split.rawYaml) as Record<string, unknown>)
					: null;
			if (hasInternalRhizomeFlag(fm, INTERNAL_RHIZOME_CODES.DO_NOT_INDEX_OR_QUERY)) {
				continue;
			}
			out.push(file.path);
		}
		return out.sort();
	};

	const plugin = {
		settings,
		settingTab: {
			setControlValue: async (key: keyof typeof settings, val: unknown) => {
				await Promise.resolve();
				(settings as Record<string, unknown>)[key] = Array.isArray(val)
					? [...(val as unknown[])]
					: val;
			},
		},
		loggerAdapter: { flush: async () => {}, clearLogs: async () => {} },
		documentCache: {
			keys: () => computeIndexedKeys()[Symbol.iterator](),
			get size() {
				return computeIndexedKeys().length;
			},
			digest: () => `doc-digest:${computeIndexedKeys().join('|')}`,
		},
		devFlushAndSettle: async () => {},
		query: async () => ({}),
	};

	const app = {
		__rhizomeTestYaml: yamlBridge,
		isMobile: false,
		plugins: { plugins: { rhizome: plugin } },
		workspace: {
			layoutReady: true,
			getActiveFile: () => null,
			iterateAllLeaves: () => {},
			setActiveLeaf: () => {},
		},
		vault: {
			configDir: '.obsidian',
			getName: () => 'obsidian-narradin',
			adapter: {
				exists: async (p: string) => folders.has(p) || files.has(p),
				stat: async (p: string) => {
					const node = files.get(p);
					if (node) {
						const size =
							node.binaryContent?.byteLength ??
							new TextEncoder().encode(node.textContent).byteLength;
						return { type: 'file' as const, ctime: 0, mtime: 1, size };
					}
					if (folders.has(p)) {
						return { type: 'folder' as const, ctime: 0, mtime: 1, size: 0 };
					}
					return null;
				},
				list: async (dirPath: string) => ({
					folders: [...folders.keys()].filter(
						(f) =>
							f.startsWith(`${dirPath}/`) &&
							!f.slice(dirPath.length + 1).includes('/'),
					),
					files: [...files.keys()].filter(
						(f) =>
							f.startsWith(`${dirPath}/`) &&
							!f.slice(dirPath.length + 1).includes('/'),
					),
				}),
				read: async (p: string) => files.get(p)?.textContent ?? '',
				readBinary: async (p: string) => {
					const node = files.get(p);
					const bytes =
						node?.binaryContent ?? new TextEncoder().encode(node?.textContent ?? '');
					return toExactArrayBuffer(bytes);
				},
			},
			getRoot: (): TFolder =>
				({
					path: '/',
					name: '',
					children: [
						...[...folders.values()].filter((f) => !f.path.includes('/')),
						...[...files.values()].filter((f) => !f.path.includes('/')),
					],
				}) as unknown as TFolder,
			getAbstractFileByPath: (p: string): TAbstractFile | null =>
				((files.get(p) ?? folders.get(p)) as unknown as TAbstractFile | undefined) ?? null,
			createFolder: async (p: string): Promise<TFolder> =>
				ensureFolderChain(p) as unknown as TFolder,
			create: async (p: string, content: string): Promise<TFile> => {
				counts.vaultCreate++;
				const slash = p.lastIndexOf('/');
				if (slash !== -1) ensureFolderChain(p.slice(0, slash));
				const node = makeFileNode(p, content, null);
				files.set(p, node);
				refreshChildren();
				return node as unknown as TFile;
			},
			process: async (file: TFile, fn: (data: string) => string): Promise<string> => {
				counts.vaultProcess++;
				const node = files.get(file.path)!;
				node.textContent = fn(node.textContent);
				return node.textContent;
			},
			read: async (file: TFile): Promise<string> => files.get(file.path)?.textContent ?? '',
			createBinary: async (p: string, data: ArrayBuffer): Promise<TFile> => {
				counts.createBinary++;
				const slash = p.lastIndexOf('/');
				if (slash !== -1) ensureFolderChain(p.slice(0, slash));
				const node = makeFileNode(p, '', new Uint8Array(data.slice(0)));
				files.set(p, node);
				refreshChildren();
				return node as unknown as TFile;
			},
			modifyBinary: async (file: TFile, data: ArrayBuffer): Promise<void> => {
				counts.modifyBinary++;
				const node = files.get(file.path)!;
				node.binaryContent = new Uint8Array(data.slice(0));
			},
			readBinary: async (file: TFile): Promise<ArrayBuffer> => {
				const bytes = files.get(file.path)?.binaryContent ?? new Uint8Array(0);
				return toExactArrayBuffer(bytes);
			},
		},
		fileManager: {
			processFrontMatter: async (
				file: TFile,
				fn: (fm: Record<string, unknown>) => void,
			): Promise<void> => {
				counts.processFrontMatter++;
				const node = files.get(file.path)!;
				const split = splitMarkdownFrontmatter(node.textContent);
				const currentFm =
					split.rawYaml !== null
						? { ...(yamlBridge.parseYaml(split.rawYaml) as Record<string, unknown>) }
						: {};
				fn(currentFm);
				const yamlText = serializeSimulatedYaml(currentFm);
				const cleanBody = split.body.replace(/^\n+/, '');
				node.textContent =
					Object.keys(currentFm).length > 0
						? `---\n${yamlText}\n---\n\n${cleanBody}`
						: cleanBody;
			},
			renameFile: async (entry: TAbstractFile, newPath: string): Promise<void> => {
				counts.renameFile++;
				if (entry.path !== newPath && entry.path.toLowerCase() === newPath.toLowerCase()) {
					throw new Error(
						`Simulated case-insensitive FS rejects direct case-only rename "${entry.path}" -> "${newPath}" without intermediate temp path.`,
					);
				}
				const fileNode = files.get(entry.path);
				if (fileNode) {
					files.delete(entry.path);
					const slash = newPath.lastIndexOf('/');
					if (slash !== -1) ensureFolderChain(newPath.slice(0, slash));
					const updated = makeFileNode(
						newPath,
						fileNode.textContent,
						fileNode.binaryContent,
					);
					fileNode.path = updated.path;
					fileNode.name = updated.name;
					fileNode.basename = updated.basename;
					fileNode.extension = updated.extension;
					files.set(newPath, fileNode);
					refreshChildren();
					return;
				}
				const folderNode = folders.get(entry.path);
				if (folderNode) {
					const oldPrefix = entry.path;
					const slash = newPath.lastIndexOf('/');
					if (slash !== -1) ensureFolderChain(newPath.slice(0, slash));
					folders.delete(oldPrefix);
					folderNode.path = newPath;
					folderNode.name = slash === -1 ? newPath : newPath.slice(slash + 1);
					folders.set(newPath, folderNode);
					for (const [dp, childFolder] of [...folders.entries()]) {
						if (dp.startsWith(`${oldPrefix}/`)) {
							folders.delete(dp);
							const nextDp = `${newPath}${dp.slice(oldPrefix.length)}`;
							childFolder.path = nextDp;
							folders.set(nextDp, childFolder);
						}
					}
					for (const [fp, childFile] of [...files.entries()]) {
						if (fp.startsWith(`${oldPrefix}/`)) {
							files.delete(fp);
							const nextFp = `${newPath}${fp.slice(oldPrefix.length)}`;
							const updated = makeFileNode(
								nextFp,
								childFile.textContent,
								childFile.binaryContent,
							);
							childFile.path = updated.path;
							childFile.name = updated.name;
							childFile.basename = updated.basename;
							childFile.extension = updated.extension;
							files.set(nextFp, childFile);
						}
					}
					refreshChildren();
					return;
				}
				throw new Error(`Cannot rename missing simulated entry "${entry.path}"`);
			},
			trashFile: async (entry: TAbstractFile): Promise<void> => {
				counts.trashFile++;
				files.delete(entry.path);
				for (const fp of [...files.keys()]) {
					if (fp.startsWith(`${entry.path}/`)) files.delete(fp);
				}
				folders.delete(entry.path);
				for (const dp of [...folders.keys()]) {
					if (dp.startsWith(`${entry.path}/`)) folders.delete(dp);
				}
				refreshChildren();
			},
		},
	};

	const execFileImpl: ExecFileLike = (_file, args, _opts, cb) => {
		const cmd = args[1];
		if (cmd === 'dev:errors') {
			cb(null, devErrorsOutput, '');
			return;
		}
		if (cmd === 'eval') {
			const codeArg = args.find((a) => a.startsWith('code='))!;
			evalCalls++;
			maxCodeArgBytes = Math.max(maxCodeArgBytes, Buffer.byteLength(codeArg, 'utf8'));
			const expr = codeArg.slice('code='.length);
			const runner = vm.runInThisContext(`(function(app) { return ${expr}; })`) as (
				appObj: unknown,
			) => Promise<string> | string;
			void Promise.resolve(runner(app)).then(
				(res) => cb(null, `=> ${res}\n`, ''),
				(err: unknown) => cb(err instanceof Error ? err : new Error(String(err)), '', ''),
			);
			return;
		}
		cb(new Error(`Unexpected CLI command in test: ${args.join(' ')}`), '', '');
	};

	return {
		app: app as unknown as App,
		yamlBridge,
		files,
		folders,
		settings,
		counts,
		execFileImpl,
		seedRawTextFile(vaultPath: string, content: string): void {
			const slash = vaultPath.lastIndexOf('/');
			if (slash !== -1) ensureFolderChain(vaultPath.slice(0, slash));
			files.set(vaultPath, makeFileNode(vaultPath, content, null));
			refreshChildren();
		},
		setDevErrorsOutput(out: string): void {
			devErrorsOutput = out;
		},
		resetCounts(): void {
			for (const k of Object.keys(counts) as Array<keyof SimulatedDocsMutationCounts>) {
				counts[k] = 0;
			}
			evalCalls = 0;
			maxCodeArgBytes = 0;
		},
		getEvalStats(): { readonly evalCalls: number; readonly maxCodeArgBytes: number } {
			return { evalCalls, maxCodeArgBytes };
		},
	};
}
