import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { initEngineConfig } from '@core/search';
import {
	analyzeInlineRhizomeSpan,
	analyzeRhizomeCodeBlock,
	createRhizomeLiquidInstance,
	extractTopLevelRhizomeBlocks,
} from '@core/templates';
import {
	DEFAULT_DOCS_SITE_URL,
	MAX_DUCK_AI_URL_LENGTH,
	updateAiGuideReleaseBlock,
} from '../../scripts/release-notes.mjs';

const REPO_ROOT = path.resolve(__dirname, '../..');
const DOCS_DIR = path.join(REPO_ROOT, 'docs', 'user');
const ZENSICAL_TOML_PATH = path.join(REPO_ROOT, 'zensical.toml');
const BUILD_DOCS_ACTION_PATH = path.join(
	REPO_ROOT,
	'.github',
	'actions',
	'build-docs',
	'action.yml',
);
const README_PATH = path.join(REPO_ROOT, 'README.md');
const PACKAGE_JSON_PATH = path.join(REPO_ROOT, 'package.json');
const REF_TIME_MS = Date.UTC(2026, 11, 17, 12, 0, 0);

interface DocPillarBudget {
	readonly pillar: string;
	readonly maxLines: number;
	readonly maxBytes: number;
}

const DOC_PILLAR_BUDGETS = {
	index: { pillar: 'Landing hub', maxLines: 150, maxBytes: 8 * 1024 },
	aiGuide: { pillar: 'Build with AI', maxLines: 350, maxBytes: 20 * 1024 },
	explanation: { pillar: 'Concept explanations', maxLines: 400, maxBytes: 20 * 1024 },
	reference: { pillar: 'Reference', maxLines: 700, maxBytes: 32 * 1024 },
} as const satisfies Record<string, DocPillarBudget>;

function resolveDocBudget(rel: string): DocPillarBudget | null {
	if (rel === 'index.md') return DOC_PILLAR_BUDGETS.index;
	if (rel === 'ai-guide.md') return DOC_PILLAR_BUDGETS.aiGuide;
	if (rel.startsWith('explanation/') && rel.indexOf('/', 'explanation/'.length) === -1) {
		return DOC_PILLAR_BUDGETS.explanation;
	}
	if (rel.startsWith('reference/') && rel.indexOf('/', 'reference/'.length) === -1) {
		return DOC_PILLAR_BUDGETS.reference;
	}
	return null;
}

const BANNED_JARGON_RE =
	/\b(?:VaultQueryMatch|InlineHostResolver|NULL_MATCH_PROTO|TemporalDrop|DurationDrop|UncertainSpec|ExportGraph|ExportValueCache|or4VL|DocumentCache|RhizomeCodeBlock|PositionMarkers|TemplateDirectory|FolderLadder|Kleene|Belnap|4VL|2VL|ERROR_TYPE_MISMATCH|TEMPLATE_SYNTAX_ERROR|DOC_INVALID_PROPERTY_VALUE)\b|FileManager\.processFrontMatter|\bclassify\(\)|UTF-16/g;

const BANNED_FILLER_RE = /\b(?:simply|just|obviously|easily|powerful|seamlessly|leverage)\b/gi;

const DEFAULT_MAX_TABLE_DATA_ROWS = 15;
const ATOMIC_SCHEMA_TABLE_ROW_CAPS: Readonly<Record<string, number>> = Object.freeze({
	'reference/note-and-collection-fields.md': 22,
});

function collectMarkdownFiles(dir: string, relPrefix = ''): string[] {
	const out: string[] = [];
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		if (entry.name.startsWith('.')) continue;
		const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			out.push(...collectMarkdownFiles(full, rel));
		} else if (entry.isFile() && entry.name.endsWith('.md')) {
			out.push(rel);
		}
	}
	return out.sort();
}

function maskFencesAndInlineCode(markdown: string): string {
	const lines = markdown.replace(/\r\n/g, '\n').split('\n');
	let fenceMarker: string | null = null;
	const maskedLines = lines.map((line) => {
		const trimmed = line.replace(/^ {0,3}(?:> ?)*[ \t]*/, '');
		const openMatch = /^(`{3,}|~{3,})/.exec(trimmed);
		if (fenceMarker === null) {
			if (openMatch) {
				fenceMarker = openMatch[1]!;
				return '';
			}
			return line.replace(/(`+)([\s\S]*?)\1/g, (m) => ' '.repeat(m.length));
		}
		const fenceChar = fenceMarker[0]!;
		const closeRe = new RegExp(`^${fenceChar}{${fenceMarker.length},}[ \\t]*$`);
		if (closeRe.test(trimmed)) {
			fenceMarker = null;
		}
		return '';
	});
	return maskedLines.join('\n');
}

function slugifyPythonMarkdownHeading(rawHeading: string): string {
	const plain = rawHeading
		.replace(/`([^`]*)`/g, '$1')
		.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
		.replace(/[*_~]/g, '')
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '');
	return plain
		.replace(/[^\w\s-]/g, '')
		.trim()
		.toLowerCase()
		.replace(/[-\s]+/g, '-');
}

function collectHeadingSlugs(markdown: string, levelFilter?: number): Set<string> {
	const slugs = new Set<string>();
	const counts = new Map<string, number>();
	const lines = markdown.replace(/\r\n/g, '\n').split('\n');
	let fenceMarker: string | null = null;

	for (const line of lines) {
		const openMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line);
		if (fenceMarker === null) {
			if (openMatch) {
				fenceMarker = openMatch[1]!;
				continue;
			}
		} else {
			const fenceChar = fenceMarker[0]!;
			if (new RegExp(`^ {0,3}${fenceChar}{${fenceMarker.length},}[ \\t]*$`).test(line)) {
				fenceMarker = null;
			}
			continue;
		}
		const headingMatch = /^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*$/.exec(line);
		if (!headingMatch) continue;
		const base = slugifyPythonMarkdownHeading(headingMatch[2]!);
		if (!base) continue;
		const seen = counts.get(base) ?? 0;
		counts.set(base, seen + 1);
		const slug = seen === 0 ? base : `${base}_${seen}`;
		if (levelFilter === undefined || headingMatch[1]!.length === levelFilter) {
			slugs.add(slug);
		}
	}
	return slugs;
}

function collectShippedCommandSlugs(): string[] {
	const commandAdapterFiles = [
		'src/adapters/template-commands.ts',
		'src/adapters/prose-inline-commands.ts',
		'src/adapters/block-authoring-commands.ts',
		'src/adapters/uncertain-commands.ts',
	];
	const slugs = new Set<string>();
	const addCmdRe = /addCommand\(\{[\s\S]*?name:\s*(['"])([^'"]+)\1/g;
	for (const rel of commandAdapterFiles) {
		const src = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
		let m: RegExpExecArray | null;
		while ((m = addCmdRe.exec(src)) !== null) {
			slugs.add(slugifyPythonMarkdownHeading(m[2]!));
		}
	}
	return Array.from(slugs).sort();
}

function extractMarkdownExampleContainers(
	markdown: string,
): Array<{ readonly text: string; readonly sourcePath: string | null }> {
	const containers: Array<{ readonly text: string; readonly sourcePath: string | null }> = [
		{ text: markdown, sourcePath: null },
	];
	const lines = markdown.replace(/\r\n/g, '\n').split('\n');
	let outerFence: string | null = null;
	let currentSourcePath: string | null = null;
	let pendingHeaderPath: string | null = null;
	let buffer: string[] = [];

	for (const line of lines) {
		if (outerFence === null) {
			const noteMatch = /^\*\*(?:Note|Template|Existing note):\s*`([^`]+\.md)`\*\*/i.exec(
				line.trim(),
			);
			if (noteMatch) {
				pendingHeaderPath = noteMatch[1]!;
				continue;
			}
			const m = /^ {0,3}(`{3,}|~{3,})[ \t]*markdown\b/i.exec(line);
			if (m) {
				outerFence = m[1]!;
				currentSourcePath = pendingHeaderPath;
				pendingHeaderPath = null;
				buffer = [];
				continue;
			}
			if (line.trim().length > 0) {
				pendingHeaderPath = null;
			}
			continue;
		}
		const ch = outerFence[0]!;
		if (new RegExp(`^ {0,3}${ch}{${outerFence.length},}[ \\t]*$`).test(line)) {
			containers.push({ text: buffer.join('\n'), sourcePath: currentSourcePath });
			outerFence = null;
			currentSourcePath = null;
			buffer = [];
		} else {
			buffer.push(line);
		}
	}
	return containers;
}

interface ExtractedInlineDocSpan {
	readonly interior: string;
	readonly unescapeTablePipes: boolean;
}

function extractConcreteInlineExpressions(markdown: string): ExtractedInlineDocSpan[] {
	const spans: ExtractedInlineDocSpan[] = [];
	const codeSpanRe = /`([^`\r\n]+)`/g;
	for (const container of extractMarkdownExampleContainers(markdown)) {
		for (const line of container.text.split(/\r?\n/)) {
			const isTableRow = /^[ \t]{0,3}\|.*\|[ \t]*$/.test(line);
			codeSpanRe.lastIndex = 0;
			let m: RegExpExecArray | null;
			while ((m = codeSpanRe.exec(line)) !== null) {
				const interior = m[1]!;
				if (!interior.startsWith('◊ ')) continue;
				if (interior.includes('...') || /<[a-zA-Z][^>]*>/.test(interior)) continue;
				spans.push({ interior, unescapeTablePipes: isTableRow });
			}
		}
	}
	return spans;
}

describe('Zensical user documentation pipeline & content hygiene', () => {
	const docFiles = collectMarkdownFiles(DOCS_DIR);

	it('enforces kebab-case filenames, pillar-specific line/byte budgets, and zensical.toml nav parity', () => {
		expect(docFiles.length).toBeGreaterThanOrEqual(16);

		for (const rel of docFiles) {
			for (const seg of rel.split('/')) {
				expect(seg, `non-kebab path segment in ${rel}`).toMatch(/^[a-z0-9-]+(?:\.md)?$/);
				expect(seg, `reserved Zensical exclude_docs folder in ${rel}`).not.toBe(
					'templates',
				);
			}
			const budget = resolveDocBudget(rel);
			expect(
				budget,
				`docs/user/${rel} must live at index.md, ai-guide.md, explanation/<slug>.md, or reference/<slug>.md`,
			).not.toBeNull();

			const content = fs
				.readFileSync(path.join(DOCS_DIR, rel), 'utf8')
				.replace(/\r\n/g, '\n');
			const lineCount = content.split('\n').length;
			const byteCount = Buffer.byteLength(content, 'utf8');
			expect(
				lineCount,
				`docs/user/${rel} (${lineCount} lines) exceeds ${budget!.pillar} ${budget!.maxLines}-line cap`,
			).toBeLessThanOrEqual(budget!.maxLines);
			expect(
				byteCount,
				`docs/user/${rel} (${byteCount} bytes) exceeds ${budget!.pillar} ${budget!.maxBytes}-byte cap`,
			).toBeLessThanOrEqual(budget!.maxBytes);
		}

		const tomlRaw = fs.readFileSync(ZENSICAL_TOML_PATH, 'utf8');
		const siteUrlMatch = /^site_url\s*=\s*"([^"]+)"/m.exec(tomlRaw);
		expect(siteUrlMatch, 'zensical.toml must declare site_url').not.toBeNull();
		expect(siteUrlMatch![1]).toBe(DEFAULT_DOCS_SITE_URL);

		const navMatch = /nav\s*=\s*\[([\s\S]*?)\n\]/.exec(tomlRaw);
		expect(navMatch, 'zensical.toml must declare nav = [...]').not.toBeNull();
		const navPaths = Array.from(
			navMatch![1]!.matchAll(/=\s*"([^"]+\.md)"/g),
			(m) => m[1]!,
		).sort();
		expect(navPaths).toEqual(docFiles);

		const docFilesSet = new Set(docFiles);
		const buildDocsActionRaw = fs.readFileSync(BUILD_DOCS_ACTION_PATH, 'utf8');
		const actionTwinPaths = Array.from(
			buildDocsActionRaw.matchAll(/\bsite\/([a-z0-9/-]+\.md)\b/g),
			(m) => m[1]!,
		);
		expect(actionTwinPaths.length).toBeGreaterThanOrEqual(4);
		for (const twinRel of actionTwinPaths) {
			const sourceDoc =
				twinRel === 'index.md'
					? 'index.md'
					: twinRel.endsWith('/index.md')
						? `${twinRel.slice(0, -'/index.md'.length)}.md`
						: twinRel;
			expect(
				docFilesSet.has(sourceDoc),
				`.github/actions/build-docs/action.yml checks "site/${twinRel}", but docs/user/${sourceDoc} does not exist`,
			).toBe(true);
		}

		// Catch case-only Git index drift on case-insensitive macOS filesystems before Linux CI runs
		if (fs.existsSync(path.join(REPO_ROOT, '.git'))) {
			const tracked = execFileSync(
				'git',
				['-c', 'core.quotepath=false', 'ls-files', '--cached', '--', 'docs/user'],
				{ cwd: REPO_ROOT, encoding: 'utf8' },
			)
				.split('\n')
				.filter(Boolean);
			for (const gitRel of tracked) {
				if (!gitRel.endsWith('.md')) continue;
				if (!fs.existsSync(path.join(REPO_ROOT, gitRel))) continue;
				const docRel = gitRel.slice('docs/user/'.length);
				expect(
					docFilesSet.has(docRel),
					`Git index tracks "${gitRel}" with non-matching case vs on-disk docs/user/${docRel.toLowerCase()} — run git mv to fix case`,
				).toBe(true);
			}
		}

		// Guard against Python fnmatch `**/*.md` trap inside [project.plugins.llmstxt.sections]
		const llmstxtIdx = tomlRaw.indexOf('[project.plugins.llmstxt');
		expect(llmstxtIdx).toBeGreaterThanOrEqual(0);
		expect(tomlRaw.slice(llmstxtIdx)).not.toContain('**/*.md');
	});

	it('keeps prose free of WikiLinks, ◊Rhizome 001 frontmatter, legacy vault paths, invalid callouts, and internal jargon', () => {
		const targets = [
			...docFiles.map((rel) => ({
				label: `docs/user/${rel}`,
				rel,
				raw: fs.readFileSync(path.join(DOCS_DIR, rel), 'utf8'),
				isUserDoc: true,
			})),
			{
				label: 'README.md',
				rel: null,
				raw: fs.readFileSync(README_PATH, 'utf8'),
				isUserDoc: false,
			},
		];

		for (const { label, rel, raw, isUserDoc } of targets) {
			expect(raw, `${label} must not reference Documentation/Examples`).not.toContain(
				'Documentation/Examples',
			);
			expect(raw, `${label} must not reference publish.obsidian.md`).not.toContain(
				'publish.obsidian.md',
			);
			expect(
				raw,
				`${label} must use \`\`\`text (never \`\`\`liquid) for syntax templates`,
			).not.toMatch(/^ {0,3}(?:`{3,}|~{3,})[ \t]*liquid\b/im);
			if (rel !== 'ai-guide.md') {
				expect(
					raw,
					`${label} must not carry pre-0.9.0 "Migration from earlier versions" or "Retired Liquid" boxes`,
				).not.toMatch(
					/Migration from earlier versions|Retired (?:Liquid )?(?:tags|filters)/i,
				);
			}
			if (isUserDoc) {
				expect(raw, `${label} must not start with YAML frontmatter`).not.toMatch(
					/^---\r?\n/,
				);
			}

			const masked = maskFencesAndInlineCode(raw);
			expect(masked, `${label} contains unescaped [[WikiLink]] in prose`).not.toMatch(
				/\[\[[^\]]+\]\]/,
			);
			expect(masked, `${label} contains %% Obsidian comment in prose`).not.toContain('%%');
			expect(masked, `${label} leaks internal symbol`).not.toMatch(BANNED_JARGON_RE);
			expect(masked, `${label} uses banned filler word`).not.toMatch(BANNED_FILLER_RE);
			if (rel !== 'ai-guide.md') {
				expect(
					masked,
					`${label} must document Rhizome as its own language without calling it "Liquid"`,
				).not.toMatch(/\bliquid\b/i);
			}

			if (isUserDoc) {
				for (const line of masked.split('\n')) {
					const calloutMatch = /^ {0,3}>\s*\[!([^\]]*)\](.*)$/.exec(line);
					if (calloutMatch) {
						expect(
							calloutMatch[1],
							`${label}: Zensical blockquote callouts must use uppercase NOTE/TIP/WARNING/IMPORTANT/CAUTION`,
						).toMatch(/^(?:NOTE|TIP|WARNING|IMPORTANT|CAUTION)$/);
						expect(
							calloutMatch[2]!.trim(),
							`${label}: custom titles or +/- folding require !!! or ??? admonitions`,
						).toBe('');
					}
				}

				const rawLines = raw.replace(/\r\n/g, '\n').split('\n');
				let fenceMarker: string | null = null;
				for (let i = 0; i < rawLines.length; i++) {
					const line = rawLines[i]!;
					const openMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line);
					if (fenceMarker === null) {
						if (openMatch) {
							fenceMarker = openMatch[1]!;
							continue;
						}
					} else {
						const ch = fenceMarker[0]!;
						if (new RegExp(`^ {0,3}${ch}{${fenceMarker.length},}[ \\t]*$`).test(line)) {
							fenceMarker = null;
						}
						continue;
					}
					if (/^(?:!!!|\?\?\?\+?)\s+[a-z]+/.test(line)) {
						const blankLine = rawLines[i + 1] ?? '';
						const bodyLine = rawLines[i + 2] ?? '';
						expect(
							blankLine,
							`${label}:${i + 1} leave one blank line after !!!/??? header so Prettier preserves 4-space body indentation`,
						).toBe('');
						expect(
							bodyLine,
							`${label}:${i + 3} admonition body must be indented by 4 spaces`,
						).toMatch(/^ {4}\S/);
					}
				}
			}
		}
	});

	it('enforces prose-first section openings, grouped table row caps, and curated index.md overview structure', () => {
		expect(
			docFiles.includes('reference/query-syntax.md'),
			'Query syntax reference page must be named reference/query-syntax.md (not filter-syntax.md)',
		).toBe(true);
		expect(docFiles.includes('reference/filter-syntax.md')).toBe(false);

		for (const rel of docFiles) {
			const label = `docs/user/${rel}`;
			const rawLines = fs
				.readFileSync(path.join(DOCS_DIR, rel), 'utf8')
				.replace(/\r\n/g, '\n')
				.split('\n');

			let fenceMarker: string | null = null;
			let tableRowsInCurrentTable = 0;
			let tableStartLine = 0;
			let bulletCount = 0;
			const maxTableRows = ATOMIC_SCHEMA_TABLE_ROW_CAPS[rel] ?? DEFAULT_MAX_TABLE_DATA_ROWS;

			const flushTable = () => {
				if (tableRowsInCurrentTable > 0) {
					// Subtract header row + alignment separator row
					const dataRows = Math.max(0, tableRowsInCurrentTable - 2);
					expect(
						dataRows,
						`${label}:${tableStartLine} table has ${dataRows} data rows (cap is ${maxTableRows}); split into domain or behavioral subsections`,
					).toBeLessThanOrEqual(maxTableRows);
					tableRowsInCurrentTable = 0;
					tableStartLine = 0;
				}
			};

			for (let i = 0; i < rawLines.length; i++) {
				const line = rawLines[i]!;
				const openMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line);
				if (fenceMarker === null) {
					if (openMatch) {
						flushTable();
						fenceMarker = openMatch[1]!;
						continue;
					}
				} else {
					const ch = fenceMarker[0]!;
					if (new RegExp(`^ {0,3}${ch}{${fenceMarker.length},}[ \\t]*$`).test(line)) {
						fenceMarker = null;
					}
					continue;
				}

				if (/^ {0,3}\|/.test(line)) {
					if (tableRowsInCurrentTable === 0) tableStartLine = i + 1;
					tableRowsInCurrentTable += 1;
				} else {
					flushTable();
				}

				if (/^ {0,3}[-*+]\s+/.test(line)) {
					bulletCount += 1;
				}

				// Every `#` and `##` heading in docs/user/** must open with explanatory prose
				// before any bare bullet/numbered list, Markdown table, or subheading.
				const h1OrH2 = /^ {0,3}(#{1,2})[ \t]+(.+?)[ \t]*#*$/.exec(line);
				if (h1OrH2 && rel !== 'ai-guide.md') {
					let nextIdx = i + 1;
					while (nextIdx < rawLines.length) {
						const candidate = rawLines[nextIdx]!.trim();
						if (candidate === '' || /^<!--.*-->$/.test(candidate)) {
							nextIdx += 1;
							continue;
						}
						break;
					}
					const firstContentLine = (rawLines[nextIdx] ?? '').trim();
					expect(
						firstContentLine,
						`${label}:${i + 1} heading "${h1OrH2[0]}" must open with explanatory prose before a list, table, or subheading`,
					).not.toMatch(/^(?:[-*+]\s+|\d+\.\s+|\||#{1,6}\s+|`{3,}|~{3,})/);
				}
			}
			flushTable();

			if (rel === 'index.md') {
				expect(
					bulletCount,
					'docs/user/index.md must offer curated workflow signposts (<= 12 bullets) rather than a raw file-inventory sitemap',
				).toBeLessThanOrEqual(12);
				expect(rawLines.length).toBeGreaterThanOrEqual(55);
			}
		}
	});

	it('resolves every relative Markdown link, #heading-slug anchor, and image path across docs/user/', () => {
		const slugsByDoc = new Map<string, Set<string>>();
		for (const rel of docFiles) {
			slugsByDoc.set(
				rel,
				collectHeadingSlugs(fs.readFileSync(path.join(DOCS_DIR, rel), 'utf8')),
			);
		}
		const linkRe = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

		for (const rel of docFiles) {
			const raw = fs.readFileSync(path.join(DOCS_DIR, rel), 'utf8');
			const masked = maskFencesAndInlineCode(raw);
			let m: RegExpExecArray | null;
			while ((m = linkRe.exec(masked)) !== null) {
				const href = m[1]!;
				if (href.startsWith('https://')) continue;
				expect(href.startsWith('http://'), `insecure http:// link in ${rel}: ${href}`).toBe(
					false,
				);

				const [rawPathPart, rawHash] = href.split('#');
				if (!rawPathPart) {
					expect(
						slugsByDoc.get(rel)?.has(rawHash ?? ''),
						`broken same-page anchor #${rawHash} in docs/user/${rel}`,
					).toBe(true);
					continue;
				}

				const resolvedRel = path.posix.normalize(
					path.posix.join(path.posix.dirname(rel), rawPathPart),
				);
				const diskTarget = path.join(DOCS_DIR, resolvedRel);
				expect(
					fs.existsSync(diskTarget),
					`broken relative target "${href}" in docs/user/${rel}`,
				).toBe(true);

				if (rawHash !== undefined) {
					expect(
						slugsByDoc.get(resolvedRel)?.has(rawHash),
						`broken heading anchor "${href}" in docs/user/${rel} (available: ${Array.from(slugsByDoc.get(resolvedRel) ?? []).join(', ')})`,
					).toBe(true);
				}
			}
		}
	});

	it('validates every authored rhizome, rhizome-sample, and inline ◊ example with @core parsers', () => {
		const cfgRes = initEngineConfig();
		expect(cfgRes.ok).toBe(true);
		if (!cfgRes.ok) return;
		const engineConfig = cfgRes.config;
		const filesToCheck = [
			...docFiles.map((rel) => ({
				label: `docs/user/${rel}`,
				raw: fs.readFileSync(path.join(DOCS_DIR, rel), 'utf8'),
			})),
			{ label: 'README.md', raw: fs.readFileSync(README_PATH, 'utf8') },
		];

		let checkedBlocks = 0;
		let checkedInline = 0;

		for (const { label, raw } of filesToCheck) {
			const seenSources = new Set<string>();
			for (const container of extractMarkdownExampleContainers(raw)) {
				for (const block of extractTopLevelRhizomeBlocks(container.text)) {
					const dedupeKey = `${block.flavor}:${block.fromPath ?? ''}:${container.sourcePath ?? ''}:${block.source}`;
					if (seenSources.has(dedupeKey)) continue;
					seenSources.add(dedupeKey);

					expect(
						block.fenceInfoError,
						`${label} has invalid fence options: ${block.fenceInfoError?.issue ?? ''}`,
					).toBeNull();
					const analysis = analyzeRhizomeCodeBlock(
						block.source,
						engineConfig,
						REF_TIME_MS,
						null,
						{
							fromPath: block.fromPath,
							...(container.sourcePath !== null
								? { sourcePath: container.sourcePath }
								: {}),
						},
					);
					const errors = analysis.diagnostics.filter((d) => d.severity === 'error');
					expect(
						errors,
						`${label} example failed static analysis:\n${block.source}\nErrors: ${JSON.stringify(errors)}`,
					).toEqual([]);
					checkedBlocks += 1;
				}
			}

			for (const { interior, unescapeTablePipes } of extractConcreteInlineExpressions(raw)) {
				const analysis = analyzeInlineRhizomeSpan(
					interior,
					unescapeTablePipes ? { unescapeTablePipes: true } : undefined,
				);
				const errors = analysis.diagnostics.filter((d) => d.severity === 'error');
				expect(
					errors,
					`${label} inline expression \`${interior}\` failed analysis: ${JSON.stringify(errors)}`,
				).toEqual([]);
				checkedInline += 1;
			}
		}

		expect(checkedBlocks).toBeGreaterThanOrEqual(15);
		expect(checkedInline).toBeGreaterThanOrEqual(8);
	});

	it('keeps docs/user/ai-guide.md release markers, package.json version, and <= 600-char Duck.ai URLs in sync', () => {
		const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8')) as { version: string };
		const aiGuideRaw = fs
			.readFileSync(path.join(DOCS_DIR, 'ai-guide.md'), 'utf8')
			.replace(/\r\n/g, '\n');
		const restamped = updateAiGuideReleaseBlock(aiGuideRaw, pkg.version);
		expect(aiGuideRaw).toBe(restamped);

		const duckUrls = Array.from(
			aiGuideRaw.matchAll(/\(https:\/\/duckduckgo\.com\/\?q=[^)\s]+\)/g),
			(m) => m[0].slice(1, -1),
		);
		expect(duckUrls).toHaveLength(3);
		for (const url of duckUrls) {
			expect(url.endsWith('&ia=chat&bang=true')).toBe(true);
			expect(url.length).toBeLessThanOrEqual(MAX_DUCK_AI_URL_LENGTH);
			expect(decodeURIComponent(url)).toContain(`Rhizome v${pkg.version}`);
		}
	});

	it('provides a dedicated ## man-page entry and alphabetical lookup-index.md link for every shipped command, tag, filter, and code surface', () => {
		const lookupRel = 'reference/lookup-index.md';
		expect(
			docFiles.includes(lookupRel),
			'docs/user/reference/lookup-index.md must exist as the alphabetical A-Z lookup directory',
		).toBe(true);
		expect(
			docFiles.includes('reference/template-filters.md'),
			'summary-only reference/template-filters.md must be retired in favor of full per-item filter sheets',
		).toBe(false);

		const h2SlugsByDoc = new Map<string, Set<string>>();
		for (const rel of docFiles) {
			if (!rel.startsWith('reference/')) continue;
			h2SlugsByDoc.set(
				rel,
				collectHeadingSlugs(fs.readFileSync(path.join(DOCS_DIR, rel), 'utf8'), 2),
			);
		}

		const lookupRaw = fs.readFileSync(path.join(DOCS_DIR, lookupRel), 'utf8');
		const lookupMasked = maskFencesAndInlineCode(lookupRaw);
		const lookupLinkTargets = new Set<string>();
		const linkRe = /\[[^\]]+\]\(([^)\s]+)\)/g;
		let m: RegExpExecArray | null;
		while ((m = linkRe.exec(lookupMasked)) !== null) {
			const href = m[1]!;
			if (href.startsWith('https://') || href.startsWith('#')) continue;
			const [rawPath, rawHash] = href.split('#');
			if (!rawPath || !rawHash) continue;
			const resolvedRel = path.posix.normalize(
				path.posix.join(path.posix.dirname(lookupRel), rawPath),
			);
			expect(
				h2SlugsByDoc.get(resolvedRel)?.has(rawHash),
				`lookup-index.md link "${href}" must point to a dedicated ## H2 man-page heading on docs/user/${resolvedRel}`,
			).toBe(true);
			lookupLinkTargets.add(`${resolvedRel}#${rawHash}`);
		}

		const indexedSlugs = new Set(
			Array.from(lookupLinkTargets, (t) => t.slice(t.indexOf('#') + 1)),
		);

		const liquid = createRhizomeLiquidInstance({
			queries: [],
			diagnostics: [],
			seenNames: new Map(),
			fileSources: new Map(),
			fileLineOffsets: new Map(),
			visitedFiles: new Map(),
			dynamicCutoffExprs: new Map(),
			pass1Complete: false,
		});
		const registeredTags = Object.keys(liquid.tags as Record<string, unknown>)
			.map((name) => (name === '#' ? 'inline-comment' : name))
			.sort();
		const registeredFilters = Object.keys(liquid.filters as Record<string, unknown>).sort();
		const shippedCommands = collectShippedCommandSlugs();
		const requiredCodeSurfaceSlugs = [
			'rhizome-codeblock',
			'rhizome-sample-codeblock',
			'inline-expression',
			'single-inline-properties',
			'paired-prose-properties',
			'bare-list-properties',
			'position-markers',
		];

		for (const tagSlug of registeredTags) {
			expect(
				indexedSlugs.has(tagSlug),
				`registered tag "${tagSlug}" must have a dedicated ## #${tagSlug} man-page entry linked from reference/lookup-index.md`,
			).toBe(true);
		}
		for (const filterSlug of registeredFilters) {
			expect(
				indexedSlugs.has(filterSlug),
				`registered filter "| ${filterSlug}" must have a dedicated ## #${filterSlug} man-page entry linked from reference/lookup-index.md`,
			).toBe(true);
		}
		for (const cmdSlug of shippedCommands) {
			expect(
				indexedSlugs.has(cmdSlug),
				`shipped command "${cmdSlug}" must have a dedicated ## #${cmdSlug} man-page entry linked from reference/lookup-index.md`,
			).toBe(true);
		}
		for (const surfaceSlug of requiredCodeSurfaceSlugs) {
			expect(
				indexedSlugs.has(surfaceSlug),
				`code surface "${surfaceSlug}" must have a dedicated ## #${surfaceSlug} man-page entry linked from reference/lookup-index.md`,
			).toBe(true);
		}
	});
});
