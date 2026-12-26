import {
	findUnquotedMatch,
	resolveNullableNullRewrite,
	resolveNullCheckCombinationRewrite,
} from './pass1-quick-fixes-helpers';
import { resolveTemplatePass1QuickFixSpecs } from './pass1-quick-fixes-template';
import type { CodeBlockDiagnosticSpan } from './template-analyzer';

/**
 * Pure document-coordinate text replacement produced for a Pass-1 `@codemirror/lint` quick-fix.
 */
export interface Pass1QuickFixSpec {
	readonly name: string;
	readonly from: number;
	readonly to: number;
	readonly insert: string;
}

/**
 * Resolves deterministic 1-click quick-fix replacement specs for Pass-1 Query, Template,
 * `{% mock %}` call-site, and inline `◊` diagnostics (`docs/spec/Editor Ergonomics and Autocomplete.md` §4.2).
 */
export function resolvePass1QuickFixSpecs(
	diag: CodeBlockDiagnosticSpan,
	containerSource: string,
	containerDocOffset = 0,
): readonly Pass1QuickFixSpec[] {
	const start = diag.startOffset;
	const end = diag.endOffset;
	if (start < 0 || end < start || end > containerSource.length) return [];
	const slice = containerSource.slice(start, end);
	const issue = diag.issue;
	const hint = diag.hint ?? '';

	// 1. Reserved `rhizome.*` export path / `.docx` mode canonical path typos (`Chunk 5.5c`)
	if (diag.suggestedCanonicalPath && !issue.includes('is not a property lookup')) {
		return [
			{
				name: `Change to '${diag.suggestedCanonicalPath}'`,
				from: containerDocOffset + start,
				to: containerDocOffset + end,
				insert: diag.suggestedCanonicalPath,
			},
		];
	}

	// 2. `@this` -> `this` & `@query[.<name>]` -> `query[.<name>]`
	if (issue.includes("Retired '@this")) {
		const m = findUnquotedMatch(slice, /@this(?![a-zA-Z0-9_-])/);
		if (m) {
			return [
				{
					name: "Replace with 'this'",
					from: containerDocOffset + start + m.index,
					to: containerDocOffset + start + m.index + 5,
					insert: 'this',
				},
			];
		}
	}
	if (issue.includes("Retired '@query")) {
		const m = findUnquotedMatch(slice, /@query(?:\.([a-zA-Z_][a-zA-Z0-9_-]*))?/);
		if (m) {
			const clean = slice.slice(m.index + 1, m.index + m[0].length);
			return [
				{
					name: `Replace with '${clean}'`,
					from: containerDocOffset + start + m.index,
					to: containerDocOffset + start + m.index + m[0].length,
					insert: clean,
				},
			];
		}
	}

	// 3. Retired / migrated `file.*` fields (`file.order` -> `file.nnOrder`, `file.words` -> `prose.words`, `file.ext` -> `file.extension`)
	if (issue.includes('Unknown file metadata field')) {
		const mProse = /\bprose\.(words|sentences|paragraphs)\b/.exec(hint);
		if (mProse) {
			const targetProseField = `prose.${mProse[1]!}`;
			const mField = findUnquotedMatch(
				slice,
				/\bfile\.(?:words|wordCount|word_count|sentences|sentenceCount|sentence_count|paragraphs|paragraphCount|paragraph_count)\b/i,
			);
			if (mField) {
				return [
					{
						name: `Replace with '${targetProseField}'`,
						from: containerDocOffset + start + mField.index,
						to: containerDocOffset + start + mField.index + mField[0].length,
						insert: targetProseField,
					},
				];
			}
		}
		const mFileTarget = /\bfile\.(nnOrder|extension|created|modified)\b/.exec(hint);
		if (mFileTarget) {
			const targetFileField = `file.${mFileTarget[1]!}`;
			const mField = findUnquotedMatch(slice, /\bfile\.(?:order|ext|ctime|mtime)\b/i);
			if (mField) {
				return [
					{
						name: `Replace with '${targetFileField}'`,
						from: containerDocOffset + start + mField.index,
						to: containerDocOffset + start + mField.index + mField[0].length,
						insert: targetFileField,
					},
				];
			}
		}
	}

	// 4. Single `=`, uppercase `AND`/`OR`/`NOT`, and `nil` -> `null`
	if (issue.includes('Single "="') || issue.includes("Single '='")) {
		const mEq = findUnquotedMatch(slice, /(^|[^=!<>?])=(?![=?])/);
		if (mEq) {
			const eqIdx = mEq.index + (mEq[1] ? mEq[1].length : 0);
			return [
				{
					name: "Replace with '=='",
					from: containerDocOffset + start + eqIdx,
					to: containerDocOffset + start + eqIdx + 1,
					insert: '==',
				},
			];
		}
	}
	if (
		issue.includes('Uppercase "') ||
		issue.includes('Logical operators must be lowercase') ||
		issue.includes('Logical negation must be lowercase')
	) {
		const mOp = findUnquotedMatch(slice, /\b(AND|OR|NOT|And|Or|Not)\b/);
		if (mOp) {
			return [
				{
					name: 'Lowercase operator',
					from: containerDocOffset + start + mOp.index,
					to: containerDocOffset + start + mOp.index + mOp[0].length,
					insert: mOp[0].toLowerCase(),
				},
			];
		}
	}
	if (issue.includes("'nil' is not supported") || issue.includes('"nil" is not supported')) {
		const mNil = findUnquotedMatch(slice, /\bnil\b/);
		if (mNil) {
			return [
				{
					name: "Replace with 'null'",
					from: containerDocOffset + start + mNil.index,
					to: containerDocOffset + start + mNil.index + 3,
					insert: 'null',
				},
			];
		}
	}

	// 5. Unspaced binary `+` / `-` & compact `@today-7d` / `2026-12-06-14d`
	const lowerIssue = issue.toLowerCase();
	if (
		lowerIssue.includes('compact negative offset') ||
		lowerIssue.includes('requires surrounding spaces') ||
		lowerIssue.includes('surround binary')
	) {
		const mCompact = findUnquotedMatch(
			slice,
			/(@[a-zA-Z]+|\d{4}-\d{2}-\d{2})([+-])(\d+(?:ms|min|mo|[dwqyhs]))\b/,
		);
		if (mCompact) {
			const rawMatch = slice.slice(mCompact.index, mCompact.index + mCompact[0].length);
			const opIdx = rawMatch.startsWith('@')
				? Math.max(rawMatch.indexOf('+'), rawMatch.indexOf('-'))
				: 10;
			const lhs = rawMatch.slice(0, opIdx);
			const op = rawMatch[opIdx]!;
			const rhs = rawMatch.slice(opIdx + 1);
			const absFrom = start + mCompact.index;
			const absTo = absFrom + rawMatch.length;
			const touchesRange =
				containerSource.slice(Math.max(0, absFrom - 2), absFrom) === '..' ||
				containerSource.slice(absTo, absTo + 2) === '..';
			const spaced = `${lhs} ${op} ${rhs}`;
			return [
				{
					name: `Add spaces around '${op}'`,
					from: containerDocOffset + absFrom,
					to: containerDocOffset + absTo,
					insert: touchesRange ? `(${spaced})` : spaced,
				},
			];
		}
		const mLeadingSign = /^\s*([+-])\s*(\S+)/.exec(slice);
		if (mLeadingSign) {
			const op = mLeadingSign[1]!;
			const rhs = mLeadingSign[2]!;
			const prevChar = start > 0 ? containerSource[start - 1] : ' ';
			const leadSpace = prevChar === ' ' || prevChar === '\t' || prevChar === '\n' ? '' : ' ';
			return [
				{
					name: `Add spaces around '${op}'`,
					from: containerDocOffset + start,
					to: containerDocOffset + start + mLeadingSign[0].length,
					insert: `${leadSpace}${op} ${rhs}`,
				},
			];
		}
		const mBin = findUnquotedMatch(slice, /([^\s([{+-])\s*([+-])\s*([^\s)\]}])/);
		if (mBin) {
			const sub = slice.slice(mBin.index, mBin.index + mBin[0].length);
			const opMatch = /^(\S+)\s*([+-])\s*(\S+)$/.exec(sub);
			if (opMatch) {
				const op = opMatch[2]!;
				return [
					{
						name: `Add spaces around '${op}'`,
						from: containerDocOffset + start + mBin.index,
						to: containerDocOffset + start + mBin.index + mBin[0].length,
						insert: `${opMatch[1]} ${op} ${opMatch[3]}`,
					},
				];
			}
		}
	}

	// 6. Empty root classifier selector `.( > X)` -> `.(* > X)` & `matches?` -> `?matches`
	if (issue.includes('Leading ">"') || issue.includes('Missing root segment before ">"')) {
		const mSel = findUnquotedMatch(slice, /\.\(\s*>/);
		if (mSel) {
			return [
				{
					name: "Insert wildcard '*'",
					from: containerDocOffset + start + mSel.index,
					to: containerDocOffset + start + mSel.index + mSel[0].length,
					insert: '.(* >',
				},
			];
		}
	}
	if (issue.includes("Right-side nullable 'matches?'")) {
		const mMatches = findUnquotedMatch(slice, /\??matches\?/);
		if (mMatches) {
			return [
				{
					name: "Replace with '?matches'",
					from: containerDocOffset + start + mMatches.index,
					to: containerDocOffset + start + mMatches.index + mMatches[0].length,
					insert: '?matches',
				},
			];
		}
	}

	// 7. `?== null` / `?!= null` / `null ?== x` -> `is null` / `is not null`
	if (issue.includes('Nullable comparison operator') && issue.includes('null')) {
		const hit = resolveNullableNullRewrite(slice, start, end, containerDocOffset);
		if (hit) return [hit];
	}

	// 8. Static grain-mismatched `==` / `!=` & contradictory/redundant null-check rewrites
	if (
		diag.code === 'WARN_GRAIN_MISMATCH_EQ' ||
		issue.includes('checks exact interval bound equality rather than containment')
	) {
		const targetOp = /\bcontains\??\b/.test(hint) ? 'contains' : 'in';
		const mEqEq = findUnquotedMatch(slice, /\??==\??/);
		if (mEqEq) {
			const rawEq = mEqEq[0];
			const newOp = `${rawEq.startsWith('?') ? '?' : ''}${targetOp}${rawEq.endsWith('?') ? '?' : ''}`;
			return [
				{
					name: `Replace '${rawEq}' with '${newOp}'`,
					from: containerDocOffset + start + mEqEq.index,
					to: containerDocOffset + start + mEqEq.index + rawEq.length,
					insert: newOp,
				},
			];
		}
		const mNotSuggestion = /Use ['"](not \([\s\S]+?\))['"]/.exec(hint);
		if (mNotSuggestion) {
			const repl = mNotSuggestion[1]!;
			return [
				{
					name: `Replace with '${repl}'`,
					from: containerDocOffset + start,
					to: containerDocOffset + end,
					insert: repl,
				},
			];
		}
	}
	if (
		diag.code === 'HINT_PROP_NEQ_EXISTENCE' ||
		diag.code === 'WARN_CONTRADICTORY_NULL_CHECK' ||
		diag.code === 'WARN_REDUNDANT_NULL_CHECK'
	) {
		const mStrict =
			/Use (?:strict )?['"]((?:\?)?(?:==|!=|<=|>=|<|>|in|contains|overlaps|matches)(?:\?)?)['"]/.exec(
				hint,
			);
		if (mStrict && slice.trim().length <= 16) {
			const strictOp = mStrict[1]!;
			return [
				{
					name: `Replace with '${strictOp}'`,
					from: containerDocOffset + start,
					to: containerDocOffset + end,
					insert: strictOp,
				},
			];
		}
		const hit = resolveNullCheckCombinationRewrite(
			containerSource,
			start,
			end,
			slice,
			hint,
			containerDocOffset,
		);
		if (hit) return [hit];
	}

	return resolveTemplatePass1QuickFixSpecs(diag, containerSource, containerDocOffset);
}
