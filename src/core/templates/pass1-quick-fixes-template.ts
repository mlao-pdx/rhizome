import { levenshteinDistance } from '@core/search';
import { splitTopLevelTagItems } from './export-import-tag-args';
import type { Pass1QuickFixSpec } from './pass1-quick-fixes';
import { needsAsExprGrouping, unquotedPropertyReplacement } from './pass1-quick-fixes-helpers';
import { findEnclosingTagBounds, findMatchingEndBlockTag } from './pass1-quick-fixes-tags';
import type { CodeBlockDiagnosticSpan } from './template-analyzer';

function convertNamedBindingsList(rawList: string): string {
	const parts = splitTopLevelTagItems(rawList);
	const converted: string[] = [];
	for (const part of parts) {
		const p = part.slice.trim();
		const kv = /^([a-zA-Z_][a-zA-Z0-9_.-]*)\s*(?::|=(?!=))\s*([\s\S]+)$/.exec(p);
		if (kv) {
			const k = kv[1]!;
			const v = kv[2]!.trim();
			if (v === k) converted.push(k);
			else converted.push(`${needsAsExprGrouping(v) ? `(${v})` : v} as ${k}`);
		} else {
			converted.push(p);
		}
	}
	return converted.join(', ');
}

export function resolveTemplatePass1QuickFixSpecs(
	diag: CodeBlockDiagnosticSpan,
	containerSource: string,
	baseOffset: number,
): readonly Pass1QuickFixSpec[] {
	const start = diag.startOffset;
	const end = diag.endOffset;
	const slice = containerSource.slice(start, end);
	const issue = diag.issue;

	// 0. Trailing comma before `]` in `[...]` array literals (`Chunk 5.6f`)
	if (issue.includes('Trailing comma is not allowed before "]"')) {
		const mTrail = /,\s*(?=\])/.exec(slice);
		if (mTrail) {
			return [
				{
					name: 'Remove trailing comma',
					from: baseOffset + start + mTrail.index,
					to: baseOffset + start + mTrail.index + mTrail[0].length,
					insert: '',
				},
			];
		}
		if (slice.startsWith(',')) {
			const mComma = /^,\s*(?=\])/.exec(containerSource.slice(start));
			if (mComma) {
				return [
					{
						name: 'Remove trailing comma',
						from: baseOffset + start,
						to: baseOffset + start + mComma[0].length,
						insert: '',
					},
				];
			}
		}
	}

	// 1. Filter property quote-purity (`Static string literal "..." is not a property lookup`)
	const mQuotedProp = /Static string literal (["'][\s\S]*?["']) is not a property lookup/.exec(
		issue,
	);
	if (mQuotedProp) {
		const lit = mQuotedProp[1]!;
		const relIdx = slice.lastIndexOf(lit);
		if (relIdx !== -1) {
			const inner = lit.slice(1, -1);
			const replacement = diag.suggestedCanonicalPath ?? unquotedPropertyReplacement(inner);
			return [
				{
					name: 'Remove quotes',
					from: baseOffset + start + relIdx,
					to: baseOffset + start + relIdx + lit.length,
					insert: replacement,
				},
			];
		}
	}

	// 2. Legacy `{% assign x = expr %}` -> `{% assign expr as x %}` (or `{% assign this.x %}`)
	if (
		issue.includes("Legacy '=' syntax in '{% assign %}'") ||
		issue.includes("Legacy '=' syntax is retired in '{% assign %}'")
	) {
		const mAssign =
			/^(\{%-?\s*assign\s+|\s*assign\s+)?([a-zA-Z_][a-zA-Z0-9_.-]*)\s*=\s*([\s\S]*?)(\s*-?%\}|\s*)$/.exec(
				slice,
			);
		if (mAssign) {
			const prefix = mAssign[1] ?? '';
			const lhs = mAssign[2]!;
			const rhs = mAssign[3]!.trim();
			const suffix = mAssign[4] ?? '';
			const isSimplePathWithMatchingLeaf =
				!lhs.includes('.') &&
				/^(?:this|@?[a-zA-Z_][a-zA-Z0-9_-]*)(?:\.[a-zA-Z_][a-zA-Z0-9_-]*)+$/.test(rhs) &&
				rhs.split('.').pop() === lhs;
			const body = isSimplePathWithMatchingLeaf
				? rhs
				: `${needsAsExprGrouping(rhs) ? `(${rhs})` : rhs} as ${lhs}`;
			return [
				{
					name: `Convert to '{% assign ... as ${lhs} %}'`,
					from: baseOffset + start,
					to: baseOffset + end,
					insert: `${prefix}${body}${suffix}`,
				},
			];
		}
	}

	// 3. Legacy `{% render "p", k: v %}` / `{% layout "l", k: v %}`
	if (
		issue.includes('syntax is retired in') &&
		(issue.includes("'{% render %}'") || issue.includes("'{% layout %}'"))
	) {
		const tagBounds = findEnclosingTagBounds(containerSource, start, end);
		const targetSlice = tagBounds ? tagBounds.tagSlice : slice;
		const targetStart = tagBounds ? tagBounds.tagStart : start;
		const targetEnd = tagBounds ? tagBounds.tagEnd : end;
		const mWhole =
			/^(\{%-?\s*(?:render|layout)\s+|\s*(?:render|layout)\s+)([\s\S]*?)(\s*-?%\}|\s*)$/.exec(
				targetSlice,
			);
		if (mWhole) {
			const parts = splitTopLevelTagItems(mWhole[2]!);
			if (parts.length >= 2) {
				const tail = convertNamedBindingsList(
					parts
						.slice(1)
						.map((p) => p.slice)
						.join(', '),
				);
				return [
					{
						name: "Convert to 'v as k'",
						from: baseOffset + targetStart,
						to: baseOffset + targetEnd,
						insert: `${mWhole[1]}${parts[0]!.slice.trim()}, ${tail}${mWhole[3]}`,
					},
				];
			}
		}
	}

	// 4. Retired `unless` -> `if not (<cond>)` (+ matching `endunless` -> `endif`)
	if (issue.includes("'unless'") || issue.includes('tag "unless" not found')) {
		const tagBounds = findEnclosingTagBounds(containerSource, start, end);
		if (tagBounds) {
			const mUnless = /^\{%(-?)\s*unless\s+([\s\S]*?)\s*(-?)%\}$/.exec(tagBounds.tagSlice);
			if (mUnless) {
				const [, lTrim, cond, rTrim] = mUnless;
				const openRepl = `{%${lTrim} if not (${cond!.trim()}) ${rTrim}%}`;
				const endMatch = findMatchingEndBlockTag(
					containerSource,
					tagBounds.tagEnd,
					'unless',
					'endunless',
				);
				if (endMatch) {
					const middle = containerSource.slice(tagBounds.tagEnd, endMatch.start);
					const closeRepl = `{%${endMatch.leftTrim ? '-' : ''} endif ${endMatch.rightTrim ? '-' : ''}%}`;
					return [
						{
							name: "Convert to 'if not'",
							from: baseOffset + tagBounds.tagStart,
							to: baseOffset + endMatch.end,
							insert: `${openRepl}${middle}${closeRepl}`,
						},
					];
				}
				return [
					{
						name: "Convert to 'if not'",
						from: baseOffset + tagBounds.tagStart,
						to: baseOffset + tagBounds.tagEnd,
						insert: openRepl,
					},
				];
			}
		}
	}

	// 5. Retired `comment` -> `{% # ... %}` (only when interior contains no `%}` that would terminate `{% # ... %}` early)
	if (
		issue.includes("'{% comment %}'") ||
		issue.includes("'comment'") ||
		issue.includes('tag "comment" not found')
	) {
		const tagBounds = findEnclosingTagBounds(containerSource, start, end);
		if (tagBounds && /^\{%-?\s*comment\s*-?%\}$/.test(tagBounds.tagSlice)) {
			const endMatch = findMatchingEndBlockTag(
				containerSource,
				tagBounds.tagEnd,
				'comment',
				'endcomment',
			);
			if (endMatch) {
				const rawInterior = containerSource.slice(tagBounds.tagEnd, endMatch.start);
				if (!rawInterior.includes('%}')) {
					const insert = rawInterior.includes('\n')
						? `{% #${rawInterior}%}`
						: `{% # ${rawInterior.trim()} %}`;
					return [
						{
							name: "Convert to '{% # ... %}'",
							from: baseOffset + tagBounds.tagStart,
							to: baseOffset + endMatch.end,
							insert,
						},
					];
				}
			}
		}
	}

	// 6. Retired filters (`| body`, `| compact`, `| strikethrough`, `| wikilink: embed: true`)
	const filterRewrites: ReadonlyArray<{
		readonly match: (s: string) => boolean;
		readonly filterName: string;
		readonly actionName: string;
		readonly bareReplacement: string;
	}> = [
		{
			match: (s) => s.includes("'| body'") || s.includes('undefined filter: body'),
			filterName: 'body',
			actionName: "Replace with '| content'",
			bareReplacement: 'content',
		},
		{
			match: (s) => s.includes("'| compact'") || s.includes('undefined filter: compact'),
			filterName: 'compact',
			actionName: "Replace with '| where: (@item is not null)'",
			bareReplacement: 'where: (@item is not null)',
		},
		{
			match: (s) =>
				s.includes("'| strikethrough'") ||
				s.includes("'strikethrough'") ||
				s.includes('undefined filter: strikethrough'),
			filterName: 'strikethrough',
			actionName: "Replace with '| strike'",
			bareReplacement: 'strike',
		},
	];
	for (const rule of filterRewrites) {
		if (rule.match(issue)) {
			const mPipe = new RegExp(`(\\\\*\\|)\\s*${rule.filterName}\\b`).exec(slice);
			if (mPipe) {
				return [
					{
						name: rule.actionName,
						from: baseOffset + start + mPipe.index,
						to: baseOffset + start + mPipe.index + mPipe[0].length,
						insert: `${mPipe[1]} ${rule.bareReplacement}`,
					},
				];
			}
			const mBare = new RegExp(`^\\s*${rule.filterName}\\b`).exec(slice);
			if (mBare) {
				return [
					{
						name: rule.actionName,
						from: baseOffset + start,
						to: baseOffset + start + mBare[0].length,
						insert: rule.bareReplacement,
					},
				];
			}
		}
	}

	if (issue.includes("Option 'embed:' on '| wikilink' is retired")) {
		const mPipeWiki = /(\\*\|)\s*wikilink\s*:\s*embed\s*:\s*true\b/.exec(slice);
		if (mPipeWiki) {
			return [
				{
					name: "Convert to '| embed'",
					from: baseOffset + start + mPipeWiki.index,
					to: baseOffset + start + mPipeWiki.index + mPipeWiki[0].length,
					insert: `${mPipeWiki[1]} embed`,
				},
			];
		}
		const mBareWiki = /^\s*wikilink\s*:\s*embed\s*:\s*true\b/.exec(slice);
		if (mBareWiki) {
			return [
				{
					name: "Convert to '| embed'",
					from: baseOffset + start,
					to: baseOffset + start + mBareWiki[0].length,
					insert: 'embed',
				},
			];
		}
	}

	// 7. `UNEXPECTED_RENDER_PARAM_WARNING` (single-edit-distance `as <param>` + unused param removal)
	if (diag.code === 'UNEXPECTED_RENDER_PARAM_WARNING') {
		const actions: Pass1QuickFixSpec[] = [];
		const mParam = /^Unexpected parameter '([^']+)'/.exec(issue);
		const badParam = mParam?.[1] ?? slice.trim();
		if (diag.hint) {
			const mKnown = /Declared\/used parameters in '[^']+': ([^.]+)\./.exec(diag.hint);
			if (mKnown) {
				const candidates = [...mKnown[1]!.matchAll(/'([^']+)'/g)].map((x) => x[1]!);
				const close = candidates.filter((c) => levenshteinDistance(badParam, c) === 1);
				if (close.length === 1) {
					const targetParam = close[0]!;
					const mExplicitAs = /^([\s\S]*?\bas\s+)([a-zA-Z_][a-zA-Z0-9_.-]*)$/.exec(slice);
					actions.push({
						name: `Change to 'as ${targetParam}'`,
						from: baseOffset + start,
						to: baseOffset + end,
						insert: mExplicitAs
							? `${mExplicitAs[1]}${targetParam}`
							: `${slice.trim()} as ${targetParam}`,
					});
				}
			}
		}
		const before = containerSource.slice(Math.max(0, start - 32), start);
		const mCommaBefore = /,\s*$/.exec(before);
		actions.push({
			name: `Remove unused '${badParam}'`,
			from: baseOffset + start - (mCommaBefore ? mCommaBefore[0].length : 0),
			to: baseOffset + end,
			insert: '',
		});
		return actions;
	}

	return [];
}
