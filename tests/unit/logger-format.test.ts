import { describe, expect, it } from 'vitest';
import {
	escapeMarkdownTableCell,
	formatDescriptions,
	formatLogLine,
	isLogLevel,
	LEVEL_ORDER,
	LOG_FILE_HEADER,
	markSensitive,
	redactQuerySyntax,
	redactSensitiveText,
} from '../../src/adapters/logger-format';

describe('LEVEL_ORDER & isLogLevel', () => {
	it('defines the three severity levels in ascending order and validates them', () => {
		expect(LEVEL_ORDER).toEqual(['debug', 'warn', 'error']);
		expect(isLogLevel('debug')).toBe(true);
		expect(isLogLevel('warn')).toBe(true);
		expect(isLogLevel('error')).toBe(true);
		expect(isLogLevel('info')).toBe(false);
		expect(isLogLevel(null)).toBe(false);
	});
});

describe('redactSensitiveText', () => {
	it('replaces uppercase and lowercase Unicode letters with X/x and digits with 9 while preserving punctuation, whitespace, and ◊', () => {
		expect(redactSensitiveText('Projects/2026/Secret_Note-1.md')).toBe(
			'Xxxxxxxx/9999/Xxxxxx_Xxxx-9.xx',
		);
		expect(redactSensitiveText('◊Rhizome\tÉclair & 漢字 42\n')).toBe(
			'◊Xxxxxxx\tXxxxxx & xx 99\n',
		);
	});

	it('replaces non-ASCII symbols and emoji with interpunct (·) except ◊', () => {
		expect(redactSensitiveText('◊Note 🚀 ©')).toBe('◊Xxxx · ·');
	});
});

describe('redactQuerySyntax', () => {
	it('preserves Rhizome syntax, collections, virtual file properties, and relative anchors while redacting user identifiers and literals', () => {
		const raw =
			'(#project or #area not .archived) and .status != "done" and not (file.modified == @thisweek..@today) and file.basename matches /junk\\s+$/i';
		expect(redactQuerySyntax(raw)).toBe(
			'(#xxxxxxx or #xxxx not .xxxxxxxx) and .xxxxxx != "xxxx" and not (file.modified == @thisweek..@today) and file.basename matches /xxxx\\s+$/i',
		);
	});

	it('falls back to character-class redaction (Option A) when a query fails parsing with a SYNTAX_ERROR', () => {
		const raw = '[~created: @thismonth] AND [~modified=@thismonth]';
		expect(redactQuerySyntax(raw)).toBe('[~xxxxxxx: @xxxxxxxxx] XXX [~xxxxxxxx=@xxxxxxxxx]');

		const customMalformed = '[SecretProp=2026-10-29] AND [[My Secret Note]]';
		expect(redactQuerySyntax(customMalformed)).toBe(
			'[XxxxxxXxxx=9999-99-99] XXX [[Xx Xxxxxx Xxxx]]',
		);
	});

	it('masks numeric duration offsets on relative date anchors while preserving the anchor keyword and range/set/nullable operators', () => {
		expect(redactQuerySyntax('file.created in (@today - 7d)..(@today + 14d)')).toBe(
			'file.created in (@today - 9d)..(@today + 99d)',
		);
		expect(
			redactQuerySyntax(
				'(.done / .total) * 100 >= 80 and .due ?<= (@thisquarter - 1q) + 30min and .role in ["lead", "qa"] and tags overlaps ["work"]',
			),
		).toBe(
			'(.xxxx / .xxxxx) * 999 >= 99 and .xxx ?<= (@thisquarter - 9q) + 99min and .xxxx in ["xxxx", "xx"] and tags overlaps ["xxxx"]',
		);
		// Unspaced @today-7d is now a SYNTAX_ERROR and falls back to full character-class redaction
		expect(redactQuerySyntax('file.created == @today-7d..@today+14d')).toBe(
			'xxxx.xxxxxxx == @xxxxx-9x..@xxxxx+99x',
		);
	});

	it('redacts sensitive letters and digits inside skipped Liquid inline comments and preserves bare this/query keywords while redacting user query names and custom properties', () => {
		const raw =
			'{% # SecretNote 42 %} #work and {%- # Private 99 -%} file.modified >= @today and links -> this and .owner == this.properties.secretOwner and .up -> query.ActiveGoals and .score >= query.ActiveGoals.properties.minScore and .path == query.ActiveGoals.file.basename';
		expect(redactQuerySyntax(raw)).toBe(
			'{% # XxxxxxXxxx 99 %} #xxxx and {%- # Xxxxxxx 99 -%} file.modified >= @today and links -> this and .xxxxx == this.properties.xxxxxxXxxxx and .xx -> query.XxxxxxXxxxx and .xxxxx >= query.XxxxxxXxxxx.properties.xxxXxxxx and .xxxx == query.XxxxxxXxxxx.file.basename',
		);

		const commentOnly = '{% # OnlySecret 123 %}';
		expect(redactQuerySyntax(commentOnly)).toBe('{% # XxxxXxxxxx 999 %}');
	});
});

describe('escapeMarkdownTableCell', () => {
	it('escapes backslashes, pipes, newlines, carriage returns, and tabs with backslashes', () => {
		expect(escapeMarkdownTableCell('a|b\\c\nd\re\tf')).toBe('a\\|b\\\\c\\nd\\re\\tf');
	});
});

describe('formatDescriptions', () => {
	it('returns identical Description and ‼️Description‼️ when no ‼️...‼️ markers are present', () => {
		const res = formatDescriptions('Rhizome loaded', { version: '0.1.0' });
		expect(res.description).toBe('Rhizome loaded {"version":"0.1.0"}');
		expect(res.unredactedDescription).toBe('Rhizome loaded {"version":"0.1.0"}');
	});

	it('strips ‼️ markers and redacts sensitive content in Description while keeping ‼️...‼️ in ‼️Description‼️', () => {
		const res = formatDescriptions('Compiled query ‼️query1‼️', {
			query: '‼️(#project or #area) and .status != "done"‼️',
			executable: true,
			hintCodes: [],
		});
		expect(res.description).toBe(
			'Compiled query xxxxx9 {"query":"(#xxxxxxx or #xxxx) and .xxxxxx != \\"xxxx\\"","executable":true,"hintCodes":[]}',
		);
		expect(res.unredactedDescription).toBe(
			'Compiled query ‼️query1‼️ {"query":"‼️(#project or #area) and .status != \\"done\\"‼️","executable":true,"hintCodes":[]}',
		);
	});

	it('prevents embedded ‼️ characters inside sensitive values from prematurely closing the redaction span', () => {
		const res = formatDescriptions(
			`${markSensitive('NoteA.md')} linked to ${markSensitive('secret1 ‼️ secret2')}`,
			{
				query: '‼️alpha ‼️ beta‼️',
			},
		);
		expect(res.description).toBe(
			'XxxxX.xx linked to xxxxxx9 !! xxxxxx9 {"query":"xxxxx · xxxx"}',
		);
		expect(res.unredactedDescription).toBe(
			'‼️NoteA.md‼️ linked to ‼️secret1 !! secret2‼️ {"query":"‼️alpha ‼️ beta‼️"}',
		);
	});
});

describe('formatLogLine & LOG_FILE_HEADER', () => {
	it('declares ◊Rhizome code 001 frontmatter and the 7-column Markdown table header', () => {
		expect(LOG_FILE_HEADER).toContain('◊Rhizome:\n  "001": Do not index or query.');
		expect(LOG_FILE_HEADER).toContain(
			'| Timestamp | Level | Source | Duration | Count | Description | ‼️Description‼️ |',
		);
	});

	it('formats a 7-column Markdown table row extracting source, durationMs, and count from meta', () => {
		const line = formatLogLine(
			'2026-10-29T19:00:06.318Z',
			'debug',
			'Completed vault query run',
			{
				source: 'query.run',
				durationMs: 15,
				count: 129,
				executableCount: 2,
				matchCounts: { '‼️query2‼️': 1, '‼️query3‼️': 2 },
			},
		);
		expect(line).toBe(
			'| 2026-10-29T19:00:06.318Z | DEBUG | query.run | 15 ms | 129 | Completed vault query run {"executableCount":2,"matchCounts":{"xxxxx9":1,"xxxxx9#2":2}} | Completed vault query run {"executableCount":2,"matchCounts":{"‼️query2‼️":1,"‼️query3‼️":2}} |\n',
		);
	});

	it('escapes pipes and control whitespace inside table cells', () => {
		const line = formatLogLine('2026-08-09T00:00:00.000Z', 'warn', 'Check ‼️/a|b/\nnext‼️');
		expect(line).toBe(
			'| 2026-08-09T00:00:00.000Z | WARN | plugin |  |  | Check /x\\|x/\\nxxxx | Check ‼️/a\\|b/\\nnext‼️ |\n',
		);
	});

	it('uppercases every level in the Level column', () => {
		for (const level of ['debug', 'warn', 'error'] as const) {
			expect(formatLogLine('2026-08-09T00:00:00.000Z', level, 'x')).toContain(
				`| ${level.toUpperCase()} |`,
			);
		}
	});
});
