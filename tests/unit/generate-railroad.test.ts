import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatTableCodeSpan, formatTokenPatternCell } from '../../scripts/generate-railroad.mjs';

describe('scripts/generate-railroad.mjs — Markdown table code-span formatting', () => {
	it('preserves regex backslashes verbatim inside backtick code spans', () => {
		expect(formatTableCodeSpan('/\\s+/')).toBe('`/\\s+/`');
		expect(formatTableCodeSpan('/\\[\\[[^\\]\\r\\n]+\\]\\]/')).toBe(
			'`/\\[\\[[^\\]\\r\\n]+\\]\\]/`',
		);
		expect(formatTableCodeSpan('/"(?:\\\\.|[^"\\\\\\r\\n])*"/')).toBe(
			'`/"(?:\\\\.\\|[^"\\\\\\r\\n])*"/`',
		);
	});

	it('ensures every pipe has an odd number of preceding backslashes so GFM never splits the cell', () => {
		// 0 slashes -> 1 slash
		expect(formatTableCodeSpan('/==|!=|>=|<=/')).toBe('`/==\\|!=\\|>=\\|<=/`');
		// 2 slashes (escaped literal backslash before alternation) -> 3 slashes
		expect(formatTableCodeSpan('/\\\\|foo/')).toBe('`/\\\\\\|foo/`');
		// 1 slash (escaped literal pipe) -> kept at 1 slash rather than becoming 2 slashes (`\\|`)
		expect(formatTableCodeSpan('/a\\|b/')).toBe('`/a\\|b/`');
		// 3 slashes -> kept at 3 slashes
		expect(formatTableCodeSpan('/a\\\\\\|b/')).toBe('`/a\\\\\\|b/`');
	});

	it('widens backtick fences and pads leading/trailing spaces or backticks', () => {
		expect(formatTableCodeSpan('a`b')).toBe('``a`b``');
		expect(formatTableCodeSpan('`leading')).toBe('`` `leading ``');
		expect(formatTableCodeSpan('trailing``')).toBe('``` trailing`` ```');
		expect(formatTableCodeSpan(' spaced ')).toBe('`  spaced  `');
		expect(formatTableCodeSpan('')).toBe('`  `');
	});

	it('normalizes embedded line breaks so multi-line inputs cannot break GFM table rows', () => {
		expect(formatTableCodeSpan('line1\nline2\r\nline3\rline4')).toBe(
			'`line1 line2 line3 line4`',
		);
	});

	it('formats RegExp, custom matcher functions, and string patterns safely', () => {
		expect(formatTokenPatternCell(/\/(?:\\.|[^/\\\r\n])+\/[a-zA-Z]*/)).toBe(
			'`/\\/(?:\\\\.\\|[^/\\\\\\r\\n])+\\/[a-zA-Z]*/`',
		);
		expect(
			formatTokenPatternCell((text: string, startOffset: number) =>
				text.startsWith('@this', startOffset) ? ['@this'] : null,
			),
		).toBe('*(custom matcher)*');
		expect(formatTokenPatternCell('(')).toBe('`(`');
	});

	it('keeps Section 5 of docs/railroad/README.md formatted as intact single-line GFM table rows', () => {
		const readme = fs.readFileSync(
			path.resolve(import.meta.dirname, '..', '..', 'docs', 'railroad', 'README.md'),
			'utf8',
		);
		const sectionIdx = readme.indexOf('## 5. Lexical Tokens Reference');
		expect(sectionIdx).toBeGreaterThan(-1);

		const sectionLines = readme
			.slice(sectionIdx)
			.trim()
			.split('\n')
			.filter((line) => line.startsWith('|'));
		// Header + separator + 31 tokens = 33 lines
		expect(sectionLines.length).toBeGreaterThanOrEqual(30);

		for (const row of sectionLines.slice(2)) {
			// Split on unescaped pipes (pipes preceded by an even number of backslashes)
			const unescapedPipes = [...row.matchAll(/(?<!\\)(?:\\\\)*\|/g)];
			// Leading pipe + 3 column dividers + trailing pipe = 5 unescaped pipes per row
			expect(unescapedPipes).toHaveLength(5);
		}
	});
});
