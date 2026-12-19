import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import type { App, TFile } from 'obsidian';
import {
	computeContentReadPathsHash,
	createObsidianContentPort,
} from '../../src/adapters/obsidian-content-adapter';
import {
	FALLBACK_CIRCLE_HELP_SVG,
	renderRhizomeTemplate,
	type ContentPort,
	type IconPort,
} from '../../src/core/templates';
import type RhizomePlugin from '../../src/main';

function makeHostObj(path: string, props: Record<string, unknown> = {}) {
	const name = path.split('/').pop() ?? path;
	const basename = name.replace(/\.md$/i, '');
	const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
	return Object.freeze({
		file: Object.freeze({ path, name, basename, ext: 'md', folder }),
		properties: Object.freeze({ ...props }),
	});
}

function makeGraphContentPort(
	files: Readonly<Record<string, string>>,
	hosts: Readonly<Record<string, object>> = {},
): ContentPort {
	return {
		readNoteContent(vaultPath: string): string | null {
			return Object.prototype.hasOwnProperty.call(files, vaultPath)
				? files[vaultPath]!
				: null;
		},
		resolveMarkdownLink(rawLinkpath: string) {
			const clean = rawLinkpath.trim();
			if (Object.prototype.hasOwnProperty.call(files, clean)) {
				return { path: clean, isNonMarkdownAsset: !clean.endsWith('.md') };
			}
			const withMd = `${clean}.md`;
			if (Object.prototype.hasOwnProperty.call(files, withMd)) {
				return { path: withMd };
			}
			for (const k of Object.keys(files)) {
				const base = k.split('/').pop() ?? '';
				if (base === clean || base.replace(/\.md$/i, '') === clean) {
					return { path: k, isNonMarkdownAsset: !k.endsWith('.md') };
				}
			}
			return null;
		},
		resolveNoteHostMatch(vaultPath: string): object | null {
			return hosts[vaultPath] ?? makeHostObj(vaultPath);
		},
	};
}

describe('| content filter — transclusions, per-source ◊, embedded fences, and ObsidianContentAdapter', () => {
	it('inlines .md transclusions, preserves assets & unresolved embeds, and respects child subpaths vs caller exclude', async () => {
		const files = {
			'Chapters/Root.md': [
				'# Root Title',
				'',
				'## Main Section',
				'',
				'Before embed.',
				'',
				'![[Child#Target Sub]]',
				'',
				'![[Child#^quote-1]]',
				'',
				'![[Missing Note]]',
				'',
				'![[Atlas.png]]',
				'',
				'```md',
				'![[Child]]',
				'```',
			].join('\n'),
			'Snippets/Child.md': [
				'---',
				'secret: child-yaml',
				'---',
				'',
				'# Child Opening',
				'',
				'Outside target.',
				'',
				'## Target Sub',
				'',
				'Child prose with [[Places/Town|The Town]] and #meta tag.',
				'',
				'## Quotes',
				'',
				'Quoted wisdom ^quote-1',
			].join('\n'),
			'Assets/Atlas.png': 'binary-bytes',
		};
		const port = makeGraphContentPort(files);

		// Outer positive selector "Main Section" must NOT leak onto Child; Child uses its own #Target Sub / #^quote-1,
		// while caller's exclude: ["links", "tags"] DOES propagate to Child!
		const res = await renderRhizomeTemplate(
			'{{ "Chapters/Root.md" | content: "Main Section", exclude: ["links", "tags"] }}',
			{
				runQueries: async () => ({}),
				runtimeContext: { sourcePath: 'Host.md', isReactive: true, contentPort: port },
			},
		);
		expect(res.ok).toBe(true);
		expect(res.diagnostics).toEqual([]);
		expect(res.markdown).toContain('Child prose with The Town and tag.');
		expect(res.markdown).toContain('Quoted wisdom');
		expect(res.markdown).not.toContain('^quote-1');
		expect(res.markdown).not.toContain('Outside target.');
		expect(res.markdown).not.toContain('child-yaml');
		expect(res.markdown).toContain('![[Missing Note]]');
		expect(res.markdown).toContain('![[Atlas.png]]');
		// Codeblock embed stayed untouched
		expect(res.markdown).toContain('```md\n![[Child]]\n```');

		// transclude: false preserves raw ![[...]] embeds verbatim
		const noTransclude = await renderRhizomeTemplate(
			'{{ "Chapters/Root.md" | content: "Main Section", transclude: false }}',
			{
				runQueries: async () => ({}),
				runtimeContext: { sourcePath: 'Host.md', isReactive: true, contentPort: port },
			},
		);
		expect(noTransclude.markdown).toContain('![[Child#Target Sub]]');
		expect(noTransclude.markdown).toContain('![[Child#^quote-1]]');
	});

	it('allows sibling embed reuse while breaking ancestor cycles and capping depth at 5 with CONTENT_TRANSCLUSION_WARNING', async () => {
		// 1. Sibling reuse (diamond, no cycle) + Cycle A -> B -> A
		const cycleFiles = {
			'Reusable.md': 'Shared snippet.',
			'Diamond.md': 'First: ![[Reusable]]\n\nSecond: ![[Reusable]]',
			'CycleA.md': 'Start A\n\n![[CycleB]]\n\nEnd A',
			'CycleB.md': 'In B\n\n![[CycleA]]',
		};
		const cyclePort = makeGraphContentPort(cycleFiles);
		const diamondRes = await renderRhizomeTemplate('{{ "Diamond.md" | content }}', {
			runQueries: async () => ({}),
			runtimeContext: { sourcePath: 'Host.md', isReactive: true, contentPort: cyclePort },
		});
		expect(diamondRes.ok).toBe(true);
		expect(diamondRes.diagnostics).toEqual([]);
		expect(diamondRes.markdown).toBe('First: Shared snippet.\n\nSecond: Shared snippet.');

		const cycleRes = await renderRhizomeTemplate('{{ "CycleA.md" | content }}', {
			runQueries: async () => ({}),
			runtimeContext: { sourcePath: 'Host.md', isReactive: true, contentPort: cyclePort },
		});
		expect(cycleRes.ok).toBe(true);
		expect(cycleRes.markdown).toBe('Start A\n\nIn B\n\nEnd A');
		expect(
			cycleRes.diagnostics.some(
				(d) => d.code === 'CONTENT_TRANSCLUSION_WARNING' && d.issue.includes('circular'),
			),
		).toBe(true);

		// 2. Depth cap 5: N0 -> N1 -> N2 -> N3 -> N4 -> N5 (allowed, depth 5) -> N6 (skipped, depth 6)
		const deepFiles: Record<string, string> = {
			'N0.md': 'L0 ![[N1]]',
			'N1.md': 'L1 ![[N2]]',
			'N2.md': 'L2 ![[N3]]',
			'N3.md': 'L3 ![[N4]]',
			'N4.md': 'L4 ![[N5]]',
			'N5.md': 'L5 ![[N6]]',
			'N6.md': 'L6_TOO_DEEP',
		};
		const deepRes = await renderRhizomeTemplate('{{ "N0.md" | content }}', {
			runQueries: async () => ({}),
			runtimeContext: {
				sourcePath: 'Host.md',
				isReactive: true,
				contentPort: makeGraphContentPort(deepFiles),
			},
		});
		expect(deepRes.ok).toBe(true);
		expect(deepRes.markdown).toContain('L5');
		expect(deepRes.markdown).not.toContain('L6_TOO_DEEP');
		expect(
			deepRes.diagnostics.some(
				(d) =>
					d.code === 'CONTENT_TRANSCLUSION_WARNING' &&
					d.issue.includes('maximum depth (5)'),
			),
		).toBe(true);
	});

	it('evaluates embedded `◊ ...` per source note `this` and switches fence & icon behavior between reactive and one-time modes', async () => {
		const iconPort: IconPort = {
			resolveIconSvg: (name) =>
				name === 'star' || name === 'circle-help' ? FALLBACK_CIRCLE_HELP_SVG : null,
		};
		const files = {
			'Chapters/Ch 01.md': [
				'Chapter host is `◊ this.file.basename` (`◊ this.properties.pov | icon: color: "dimmed"`).',
				'',
				'| Speaker | Icon |',
				'| --- | --- |',
				'| `◊ this.file.basename` | `◊ this.properties.pov \\| icon` |',
				'',
				'Broken span: `◊ 1 +`',
				'',
				'{% raw %}Raw span: `◊ this.file.basename`{% endraw %}',
				'',
				'![[Scene B]]',
				'',
				'```rhizome active',
				'{{ this.file.path }}',
				'```',
				'',
				'```rhizome from "Pinned/Other.md"',
				'{{ this.file.path }}',
				'```',
			].join('\n'),
			'Chapters/Scene B.md':
				'Child host is `◊ this.file.basename` with prop `◊ this.properties.weather`.',
		};
		const port = makeGraphContentPort(files, {
			'Chapters/Ch 01.md': makeHostObj('Chapters/Ch 01.md', { pov: 'lucide-Star' }),
			'Chapters/Scene B.md': makeHostObj('Chapters/Scene B.md', { weather: 'stormy' }),
		});

		// Reactive mode: strips rhizome fences, emits inline SVG for | icon, evaluates each note's own `this`
		const reactive = await renderRhizomeTemplate('{{ "Chapters/Ch 01.md" | content }}', {
			runQueries: async () => ({}),
			runtimeContext: {
				sourcePath: 'Dashboard.md',
				isReactive: true,
				iconPort,
				contentPort: port,
			},
		});
		expect(reactive.ok).toBe(true);
		expect(reactive.markdown).toContain(
			'Chapter host is Ch 01 (<span class="rhizome-icon rhizome-icon-muted"',
		);
		expect(reactive.markdown).toContain('Child host is Scene B with prop stormy.');
		expect(reactive.markdown).toContain('Broken span: `◊ 1 +`');
		expect(reactive.markdown).toContain(
			'{% raw %}Raw span: `◊ this.file.basename`{% endraw %}',
		);
		expect(reactive.markdown).not.toContain('```rhizome');
		expect(reactive.diagnostics.some((d) => d.code === 'CONTENT_INLINE_WARNING')).toBe(true);

		// One-time newNote mode: keeps per-source `this` pinned (never overwritten by newNote virtual untitled.md!),
		// rewrites unpinned rhizome fence with from "Chapters/Ch 01.md" active, preserves pinned fence, emits `◊ "star" | icon`
		const oneTime = await renderRhizomeTemplate('{{ "Chapters/Ch 01.md" | content }}', {
			runQueries: async () => ({}),
			runtimeContext: {
				sourcePath: 'Compile.md',
				trigger: 'newNote',
				isReactive: false,
				iconPort,
				contentPort: port,
			},
		});
		expect(oneTime.ok).toBe(true);
		expect(oneTime.markdown).toContain(
			'Chapter host is Ch 01 (`◊ "star" | icon: color: "muted"`).',
		);
		expect(oneTime.markdown).toContain('Child host is Scene B with prop stormy.');
		expect(oneTime.markdown).toContain('| Ch 01 | `◊ "star" \\| icon` |');
		expect(oneTime.markdown).toContain('```rhizome from "Chapters/Ch 01.md" active');
		expect(oneTime.markdown).toContain('```rhizome from "Pinned/Other.md"');
	});

	it('enforces configDir, traversal, non-md, and 001 boundaries in ObsidianContentAdapter and hashes contentReadPaths', async () => {
		const mockFiles = new Map<
			string,
			{ file: TFile; content: string; frontmatter?: Record<string, unknown> }
		>();
		const addMockFile = (
			path: string,
			content: string,
			mtime: number,
			frontmatter?: Record<string, unknown>,
		) => {
			const ext = path.split('.').pop() ?? 'md';
			const name = path.split('/').pop() ?? path;
			const basename = name.slice(0, Math.max(0, name.length - ext.length - 1));
			const file = {
				path,
				name,
				basename,
				extension: ext,
				stat: { ctime: mtime, mtime, size: content.length },
			} as unknown as TFile;
			mockFiles.set(path, { file, content, ...(frontmatter ? { frontmatter } : {}) });
		};

		addMockFile('Notes/Public.md', '# Public\n\nBody text.', 1000);
		addMockFile('Excluded/Allowed.md', 'Allowed explicit read.', 1000);
		addMockFile('Notes/Hidden001.md', 'Secret 001 body.', 1000, {
			'◊Rhizome': { '001': 'Internal test fixture' },
		});
		addMockFile('.obsidian/plugins/rhizome/secret.md', 'Config secret', 1000);
		addMockFile('Assets/Diagram.png', 'PNGDATA', 1000);

		const app = {
			vault: {
				configDir: '.obsidian',
				getFileByPath: (p: string) => mockFiles.get(p)?.file ?? null,
				getAbstractFileByPath: (p: string) => mockFiles.get(p)?.file ?? null,
				getMarkdownFiles: () =>
					[...mockFiles.values()]
						.filter((e) => e.file.extension === 'md')
						.map((e) => e.file),
				cachedRead: async (f: TFile) => mockFiles.get(f.path)?.content ?? '',
			},
			metadataCache: {
				getFileCache: (f: TFile) => {
					const fm = mockFiles.get(f.path)?.frontmatter;
					return fm ? { frontmatter: fm } : {};
				},
				getFirstLinkpathDest: (link: string) => {
					for (const e of mockFiles.values()) {
						if (
							e.file.path === link ||
							e.file.basename === link ||
							e.file.name === link
						) {
							return e.file;
						}
					}
					return null;
				},
			},
		} as unknown as App;

		const plugin = {
			app,
			settings: { rhizomeFolder: 'Rhizome', excludedFolders: ['Excluded'] },
		} as unknown as RhizomePlugin;

		const adapter = createObsidianContentPort(plugin);
		expect(await adapter.readNoteContent('Notes/Public.md')).toBe('# Public\n\nBody text.');
		expect(await adapter.readNoteContent('Excluded/Allowed.md')).toBe('Allowed explicit read.');
		expect(await adapter.readNoteContent('Notes/Hidden001.md')).toBeNull();
		expect(await adapter.readNoteContent('.obsidian/plugins/rhizome/secret.md')).toBeNull();
		expect(await adapter.readNoteContent('../Notes/Public.md')).toBeNull();
		expect(await adapter.readNoteContent('Notes/../Notes/Public.md')).toBeNull();
		expect(await adapter.readNoteContent('Assets/Diagram.png')).toBeNull();

		expect(adapter.resolveMarkdownLink('Public', 'Host.md')).toEqual({
			path: 'Notes/Public.md',
		});
		expect(adapter.resolveMarkdownLink('Hidden001', 'Host.md')).toBeNull();
		expect(adapter.resolveMarkdownLink('Diagram.png', 'Host.md')).toEqual({
			path: 'Assets/Diagram.png',
			isNonMarkdownAsset: true,
		});

		const h1 = computeContentReadPathsHash(app, ['Notes/Public.md', 'Notes/Missing.md']);
		expect(typeof h1).toBe('string');
		// Mutating mtime/size changes digest immediately
		addMockFile('Notes/Public.md', '# Public\n\nUpdated text!', 2000);
		const h2 = computeContentReadPathsHash(app, ['Notes/Public.md', 'Notes/Missing.md']);
		expect(h2).not.toBe(h1);
		// Creating a previously missing note also changes digest immediately
		addMockFile('Notes/Missing.md', 'Now exists!', 2500);
		const h3 = computeContentReadPathsHash(app, ['Notes/Public.md', 'Notes/Missing.md']);
		expect(h3).not.toBe(h2);
	});
});
