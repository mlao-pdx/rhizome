import type { ExcludedRange, TextRange } from './unified-scanner-types';

/**
 * Scans `rawText` outside `excludedRanges` (frontmatter and code spans/blocks) for HTML comments
 * (`<!-- ... -->`), display LaTeX math (`$$ ... $$`), and single-line inline LaTeX math (`$...$`).
 */
export function scanHtmlAndMathRanges(
	rawText: string,
	excludedRanges: readonly ExcludedRange[],
): readonly TextRange[] {
	const codeOrFrontmatterRanges = excludedRanges.filter((ex) => ex.kind !== 'block-comment');
	const out: TextRange[] = [];
	const len = rawText.length;
	let exIdx = 0;
	let i = 0;

	while (i < len) {
		while (exIdx < codeOrFrontmatterRanges.length && codeOrFrontmatterRanges[exIdx]!.to <= i) {
			exIdx++;
		}
		if (exIdx < codeOrFrontmatterRanges.length) {
			const ex = codeOrFrontmatterRanges[exIdx]!;
			if (i >= ex.from && i < ex.to) {
				i = ex.to;
				continue;
			}
		}

		if (
			rawText[i] === '<' &&
			rawText[i + 1] === '!' &&
			rawText[i + 2] === '-' &&
			rawText[i + 3] === '-'
		) {
			const closeIdx = rawText.indexOf('-->', i + 4);
			const end = closeIdx === -1 ? len : closeIdx + 3;
			out.push({ from: i, to: end });
			i = end;
			continue;
		}

		if (rawText[i] === '\\') {
			i += 2;
			continue;
		}

		if (rawText[i] === '$') {
			if (rawText[i + 1] === '$') {
				let j = i + 2;
				let end = len;
				while (j + 1 < len) {
					if (rawText[j] === '\\') {
						j += 2;
						continue;
					}
					if (rawText[j] === '$' && rawText[j + 1] === '$') {
						end = j + 2;
						break;
					}
					j++;
				}
				out.push({ from: i, to: end });
				i = end;
				continue;
			}

			const afterOpen = rawText[i + 1];
			if (
				afterOpen !== undefined &&
				afterOpen !== ' ' &&
				afterOpen !== '\t' &&
				afterOpen !== '\n' &&
				afterOpen !== '\r'
			) {
				let j = i + 1;
				let closedAt = -1;
				while (j < len) {
					const ch = rawText[j]!;
					if (ch === '\n' || ch === '\r' || ch === '`') break;
					if (ch === '\\') {
						j += 2;
						continue;
					}
					if (ch === '$' && j > i + 1) {
						const prev = rawText[j - 1]!;
						const next = rawText[j + 1];
						const nextIsDigit = next !== undefined && next >= '0' && next <= '9';
						if (prev !== ' ' && prev !== '\t' && !nextIsDigit) {
							closedAt = j + 1;
							break;
						}
					}
					j++;
				}
				if (closedAt !== -1) {
					out.push({ from: i, to: closedAt });
					i = closedAt;
					continue;
				}
			}
		}

		i++;
	}

	return out;
}

/** Returns `true` when `[from, to)` overlaps any range in `ranges`. */
export function overlapsAnyTextRange(
	ranges: readonly TextRange[],
	from: number,
	to: number,
): boolean {
	for (const r of ranges) {
		if (from < r.to && to > r.from) return true;
	}
	return false;
}
