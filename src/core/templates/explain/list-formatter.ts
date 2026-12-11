/**
 * Structured list item for `Template Walkthrough`, `Query <name>`, and `Things to Check` sections.
 * Dynamically computes CommonMark child-block indentation from the list marker width (`3` spaces
 * for `1.`–`9.`, `4` spaces for `10.`–`99.`, `5` spaces for `100.`+, and `2` spaces for `- `).
 */
export interface ExplainListItem {
	readonly lead: string;
	readonly blocks?: readonly ExplainChildBlock[] | undefined;
}

/**
 * Child block attached beneath an {@link ExplainListItem} at its exact CommonMark content column.
 */
export type ExplainChildBlock =
	| { readonly kind: 'paragraph'; readonly text: string }
	| { readonly kind: 'code'; readonly snippet: string; readonly language: string }
	| { readonly kind: 'ordered-list'; readonly items: readonly ExplainListItem[] }
	| { readonly kind: 'unordered-list'; readonly items: readonly ExplainListItem[] }
	| {
			readonly kind: 'callout';
			readonly header: string;
			readonly bodyLines: readonly string[];
	  };

/**
 * Escapes Markdown image/link syntax (`![` and `](`) in untrusted diagnostic prose so vault-derived
 * property values cannot inject external network image loads or disguised links.
 */
export function escapeExplainProse(text: string): string {
	return text.replace(/!\[/g, '\\![').replace(/\]\(/g, ']\\(');
}

/**
 * Wraps `snippet` inside an indented backtick code fence whose delimiter length is strictly wider
 * than any backtick run inside `snippet` so embedded triple-backticks never break out of the fence.
 */
export function wrapCodeFenceLines(snippet: string, info: string, indent = '  '): string[] {
	let maxRun = 2;
	const runs = snippet.match(/`+/g);
	if (runs) {
		for (const r of runs) {
			if (r.length > maxRun) {
				maxRun = r.length;
			}
		}
	}
	const fence = '`'.repeat(maxRun + 1);
	const out: string[] = [`${indent}${fence}${info}`];
	for (const sLine of snippet.split(/\r?\n/)) {
		out.push(sLine.length === 0 ? indent.trimEnd() : `${indent}${sLine}`);
	}
	out.push(`${indent}${fence}`);
	return out;
}

/**
 * Wraps `source` in a fenced code block with 1-based `N | ...` line numbers, right-aligning
 * line numbers when `source` spans `10` or more lines.
 */
export function formatLineNumberedCodeFence(
	source: string,
	language: string,
	indent = '',
): string[] {
	const rawLines = source.split(/\r\n|\r|\n/);
	const width = String(rawLines.length).length;
	const numbered = rawLines
		.map((line, idx) => {
			const num = String(idx + 1).padStart(width, ' ');
			const clean = line.replace(/\t/g, '  ');
			return clean.length === 0 ? `${num} |` : `${num} | ${clean}`;
		})
		.join('\n');
	return wrapCodeFenceLines(numbered, language, indent);
}

/**
 * Appends a standalone bold section pseudo-heading (`**Title**`) to `target`, ensuring exactly
 * one empty line precedes and follows it without duplicating an existing trailing blank line.
 */
export function appendStandaloneBoldHeading(target: string[], title: string): void {
	if (target.length === 0 || target[target.length - 1] !== '') {
		target.push('');
	}
	target.push(`**${title}**`, '');
}

/**
 * Splits embedded line breaks and prefixes every resulting line with `> ` (or bare `>` when empty)
 * so multi-line strings, lists, and code fences never escape an Obsidian callout block.
 */
export function prefixCalloutBodyLines(lines: readonly string[]): string[] {
	return lines
		.flatMap((l) => l.split(/\r?\n/))
		.map((line) => (line.length === 0 ? '>' : `> ${line}`));
}

/**
 * Formats a second-level nested callout (`> > [!info]- ...`) for `Concepts Reference`.
 * Blank lines inside the nested callout emit `> >`; callers must separate sibling nested
 * callouts with a single outer `>` line so CommonMark closes each inner blockquote cleanly.
 */
export function prefixNestedCalloutLines(header: string, bodyLines: readonly string[]): string[] {
	const cleanHeader = header.replace(/^(?:>\s*)+/, '');
	const out: string[] = [`> > ${cleanHeader}`];
	for (const raw of bodyLines) {
		for (const line of raw.split(/\r?\n/)) {
			out.push(line.length === 0 ? '> >' : `> > ${line}`);
		}
	}
	return out;
}

/**
 * Renders an ordered (`1.`, `2.`, ..., `10.`) or unordered (`- `) {@link ExplainListItem} tree
 * with exact CommonMark marker-width child indentation (`indent + ' '.repeat(marker.length)`).
 */
export function formatExplainList(
	items: readonly ExplainListItem[],
	ordered = true,
	indent = '',
): string[] {
	const out: string[] = [];
	for (let idx = 0; idx < items.length; idx++) {
		const item = items[idx]!;
		const marker = ordered ? `${String(idx + 1)}. ` : '- ';
		const childIndent = indent + ' '.repeat(marker.length);

		const leadLines = item.lead.split(/\r?\n/);
		out.push(`${indent}${marker}${leadLines[0] ?? ''}`);
		for (let l = 1; l < leadLines.length; l++) {
			const rest = leadLines[l]!;
			out.push(rest.length === 0 ? '' : `${childIndent}${rest}`);
		}

		if (!item.blocks || item.blocks.length === 0) {
			continue;
		}

		for (const block of item.blocks) {
			switch (block.kind) {
				case 'paragraph': {
					for (const pLine of block.text.split(/\r?\n/)) {
						out.push(pLine.length === 0 ? '' : `${childIndent}${pLine}`);
					}
					break;
				}
				case 'code': {
					out.push(...wrapCodeFenceLines(block.snippet, block.language, childIndent));
					break;
				}
				case 'ordered-list': {
					out.push(...formatExplainList(block.items, true, childIndent));
					break;
				}
				case 'unordered-list': {
					out.push(...formatExplainList(block.items, false, childIndent));
					break;
				}
				case 'callout': {
					const cleanHeader = block.header.replace(/^>\s?/, '');
					out.push(`${childIndent}> ${cleanHeader}`);
					for (const bRaw of block.bodyLines) {
						for (const bLine of bRaw.split(/\r?\n/)) {
							out.push(
								bLine.length === 0 ? `${childIndent}>` : `${childIndent}> ${bLine}`,
							);
						}
					}
					break;
				}
			}
		}
	}
	return out;
}
