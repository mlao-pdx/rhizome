import type { TypographyDashesMode, TypographyEllipsisMode } from './typography-config';

const CMOS_3DOT = '.\u00A0.\u00A0.';
const CMOS_4DOT = '.\u00A0.\u00A0.\u00A0.';
const ELLIPSIS_TOKEN_RE = /\.\u00A0\.\u00A0\.|\.[ \t]+\.[ \t]+\.|\.{3}|\u2026/g;
const CORE_DASH_TOKEN_RE = /---|--|\u2014|\u2013/g;

export function applyEllipsisTransform(text: string, mode: TypographyEllipsisMode): string {
	if (mode === 'none') return text;
	if (mode === 'ascii') {
		return text
			.replace(/\.\u00A0\.\u00A0\.\u00A0\./g, '....')
			.replace(/\.\u00A0\.\u00A0\.|\.\s+\.\s+\.|\u2026/g, '...');
	}
	if (mode === 'unicode') {
		return text
			.replace(/\.\u00A0\.\u00A0\.\u00A0\.|\.{4}/g, '.\u2026')
			.replace(/\.\u00A0\.\u00A0\.|\.\s+\.\s+\.|\.{3}/g, '\u2026');
	}
	const s = text.replace(
		/([\p{L}\p{N}\u201D\u2019\u00BB)\]])(?:\.\u00A0\.\u00A0\.\u00A0\.|\.[ \t]*(?:\.\.\.|\.[ \t]+\.[ \t]+\.|\u2026|\.\u00A0\.\u00A0\.))/gu,
		`$1${CMOS_4DOT}`,
	);
	if (!/[.\u2026]/.test(s)) return s;

	let out = '';
	let cursor = 0;
	ELLIPSIS_TOKEN_RE.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = ELLIPSIS_TOKEN_RE.exec(s)) !== null) {
		const tokStart = m.index;
		const tokEnd = tokStart + m[0].length;
		if (
			(tokStart >= 2 && s[tokStart - 2] === '.' && s[tokStart - 1] === '\u00A0') ||
			(s[tokEnd] === '\u00A0' && s[tokEnd + 1] === '.')
		) {
			continue;
		}
		let preStart = tokStart;
		while (
			preStart > cursor &&
			(s[preStart - 1] === ' ' || s[preStart - 1] === '\t' || s[preStart - 1] === '\u00A0')
		) {
			preStart--;
		}
		let postEnd = tokEnd;
		while (postEnd < s.length && (s[postEnd] === ' ' || s[postEnd] === '\t')) postEnd++;

		out += s.slice(cursor, preStart);
		const preSpace = s.slice(preStart, tokStart);
		const prevChar = preStart > 0 ? s[preStart - 1] : undefined;
		const nextChar = postEnd < s.length ? s[postEnd] : undefined;

		if (prevChar !== undefined && !/\s/.test(prevChar)) {
			if (preSpace === '\u00A0') {
				out += '\u00A0';
			} else if (
				preSpace.length > 0 ||
				(nextChar !== undefined &&
					!/\s/.test(nextChar) &&
					!/^["'\u201D\u2019\u00BB\u201C)\]}]/.test(nextChar))
			) {
				out += ' ';
			} else if (nextChar !== undefined && /^["'\u201D\u2019\u00BB\u201C]/.test(nextChar)) {
				out += '\u00A0';
			}
		} else {
			out += preSpace;
		}
		out += CMOS_3DOT;
		if (postEnd > tokEnd && nextChar !== undefined && !/\s/.test(nextChar)) {
			out += ' ';
		}
		cursor = postEnd;
	}
	if (cursor === 0) return s;
	out += s.slice(cursor);
	return out;
}

function replaceDashTokensLinear(input: string, mode: 'cmos' | 'spaced-em' | 'endash'): string {
	const glyph = mode === 'endash' ? '\u2013' : '\u2014';
	let out = '';
	let cursor = 0;
	CORE_DASH_TOKEN_RE.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = CORE_DASH_TOKEN_RE.exec(input)) !== null) {
		const tok = m[0];
		const tokStart = m.index;
		const tokEnd = tokStart + tok.length;
		if (tok === '\u2013') {
			if (mode === 'cmos') continue;
			const hasLeadSpace = tokStart > 0 && /[ \t\u00A0\u202F]/.test(input[tokStart - 1]!);
			const hasTrailSpace = tokEnd < input.length && /[ \t\u00A0\u202F]/.test(input[tokEnd]!);
			if (mode === 'spaced-em' || (!hasLeadSpace && !hasTrailSpace)) continue;
		}
		let left = tokStart;
		while (left > cursor && /[ \t\u00A0\u202F]/.test(input[left - 1]!)) left--;
		let right = tokEnd;
		while (right < input.length && /[ \t\u00A0\u202F]/.test(input[right]!)) right++;

		out += input.slice(cursor, left);
		if (mode === 'cmos') {
			out += '\u2014';
		} else {
			const atStart = left === 0 || input[left - 1] === '\n' || input[left - 1] === '\r';
			const atEnd = right >= input.length || input[right] === '\n' || input[right] === '\r';
			out += `${atStart ? '' : '\u00A0'}${glyph}${atEnd ? '' : ' '}`;
		}
		cursor = right;
	}
	if (cursor > 0) out += input.slice(cursor);
	const base = cursor === 0 ? input : out;
	return mode === 'cmos'
		? base.replace(/[ \t]+-[ \t]+/g, '\u2014')
		: base.replace(/[ \t]+-[ \t]+/g, `\u00A0${glyph} `);
}

export function applyDashesTransform(text: string, mode: TypographyDashesMode): string {
	if (mode === 'none') return text;
	let s = text
		.replace(/(^|[^-])-{6}(?!-)/g, '$1\u2E3B')
		.replace(/(^|[^-])-{4}(?!-)/g, '$1\u2E3A');
	s = replaceDashTokensLinear(s, mode);
	s = s.replace(/(^|[^\w-])(\d+(?::\d+)?)-(\d+(?::\d+)?)(?![\w-])/g, '$1$2\u2013$3');
	return s;
}

export function applyHairspaceTransform(text: string, enabled: boolean): string {
	if (!enabled) return text;
	return text
		.replace(/([\u201C\u2018])\u202F?([\u201C\u2018])/g, '$1\u202F$2')
		.replace(/([\u201D\u2019])\u202F?([\u201D\u2019])/g, '$1\u202F$2')
		.replace(
			/([^\s\u00A0\u202F])\u202F?\u2014\u202F?([^\s\u00A0\u202F])/g,
			'$1\u202F\u2014\u202F$2',
		);
}

export function collapseDoubleSentenceSpaces(text: string): string {
	return text
		.split('\n')
		.map((line, idx, lines) => {
			const leadMatch = /^(?:[ \t>]*)(?:(?:[-*+]|\d+[.)])[ \t]+)?/.exec(line)!;
			const prefix = leadMatch[0];
			const rest = line.slice(prefix.length);
			if (rest.length === 0) return line;
			const hasHardBreak = idx < lines.length - 1 && / {2}$/.test(rest);
			const core = hasHardBreak ? rest.replace(/[ \t]+$/, '') : rest;
			const collapsed = core.replace(/(\S) {2,}(?=\S)/g, '$1 ');
			return hasHardBreak ? `${prefix}${collapsed}  ` : `${prefix}${collapsed}`;
		})
		.join('\n');
}
