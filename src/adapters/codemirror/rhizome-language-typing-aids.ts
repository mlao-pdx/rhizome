import type { EditorState } from '@codemirror/state';
import { resolveEditorZone } from './rhizome-editor-zone';
import { getCachedClassifiedMarkdownLines } from './rhizome-inline-doc-cache';
import {
	computeLanguageEmptyPairBackspaceSpec,
	getExprBeforeCursor,
	isAtInlinePropertyValueOrArrayElementStart,
	isAtPropertyDotPrefix,
	REGEX_PRECEDER_RE,
	SCALAR_EXPR_START_RE,
	scanActiveExprLexState,
} from './rhizome-language-typing-lex';

export { computeLanguageEmptyPairBackspaceSpec };

export interface TypingEditSpec {
	readonly from: number;
	readonly to: number;
	readonly insert: string;
	readonly anchor: number;
}

const LEX_TRIGGER_CHARS: ReadonlySet<string> = new Set(['`', '}', '%', '~', '/', ')', '|', '(']);

export function computeLanguageTypingInputSpec(
	state: EditorState,
	from: number,
	to: number,
	text: string,
	configDir?: string | null,
): TypingEditSpec | null {
	const doc = state.doc;

	if (from < to && (text === '{' || text === '{{')) {
		const selText = doc.sliceString(from, to);
		if (!selText.includes('\n') && !selText.includes('\r')) {
			const resFrom = resolveEditorZone(doc, from, configDir);
			if (
				resFrom.zone === 'inert' &&
				resFrom.enclosingBlock !== null &&
				!resFrom.inRawBlock &&
				!resFrom.inComment &&
				!resFrom.onClosingFence
			) {
				if (
					text === '{' &&
					from > 0 &&
					doc.sliceString(from - 1, from) === '{' &&
					doc.sliceString(to, to + 1) === '}'
				) {
					const insert = `{{ ${selText} }}`;
					return { from: from - 1, to: to + 1, insert, anchor: from - 1 + insert.length };
				}
				if (text === '{{') {
					const insert = `{{ ${selText} }}`;
					return { from, to, insert, anchor: from + insert.length };
				}
			}
		}
	}

	if (from !== to || text.length !== 1) return null;
	const pos = from;
	const prev = pos > 0 ? doc.sliceString(pos - 1, pos) : '';
	const next = pos < doc.length ? doc.sliceString(pos, pos + 1) : '';
	const next2 = doc.sliceString(pos, Math.min(doc.length, pos + 2));
	const next3 = doc.sliceString(pos, Math.min(doc.length, pos + 3));
	const resolved = resolveEditorZone(doc, pos, configDir);

	// 1. Inline `` `◊ ^` `` signet spacing inside empty backtick pairs in Markdown prose
	if (text === '\u25CA' && prev === '`' && next === '`') {
		const line = doc.lineAt(pos);
		const classified = getCachedClassifiedMarkdownLines(doc)[line.number - 1];
		if (
			classified &&
			!classified.skipLine &&
			resolved.zone === 'inert' &&
			!resolved.inComment
		) {
			let leftTicks = 0;
			while (
				pos - leftTicks > line.from &&
				doc.sliceString(pos - leftTicks - 1, pos - leftTicks) === '`'
			) {
				leftTicks++;
			}
			let rightTicks = 0;
			while (
				pos + rightTicks < line.to &&
				doc.sliceString(pos + rightTicks, pos + rightTicks + 1) === '`'
			) {
				rightTicks++;
			}
			if (leftTicks > 0 && leftTicks === rightTicks) {
				return { from: pos, to: pos, insert: '\u25CA ', anchor: pos + 2 };
			}
		}
	}

	// 2. Zone 1 outer delimiter pairing (`{{ ^ }}`, `{{- ^ -}}`, `{% ^ %}`, `{%- ^ -%}`, `{% # ^ %}`)
	const inZone1OuterProse =
		resolved.zone === 'inert' &&
		resolved.enclosingBlock !== null &&
		!resolved.inRawBlock &&
		!resolved.inComment &&
		!resolved.inRhizomeScript &&
		!resolved.onClosingFence;

	if (inZone1OuterProse || resolved.zone === 'query-body') {
		if (
			text === '{' &&
			inZone1OuterProse &&
			prev === '{' &&
			(pos < 2 || doc.sliceString(pos - 2, pos - 1) !== '{')
		) {
			const consumeAutoBrace = next === '}' && next2 !== '}}' ? 1 : 0;
			return { from: pos - 1, to: pos + consumeAutoBrace, insert: '{{  }}', anchor: pos + 2 };
		}
		if (
			text === '%' &&
			prev === '{' &&
			(pos < 2 || doc.sliceString(pos - 2, pos - 1) !== '{') &&
			(inZone1OuterProse || (resolved.zone === 'query-body' && !resolved.inScript))
		) {
			const consumeAutoBrace = next === '}' && next2 !== '}}' ? 1 : 0;
			return { from: pos - 1, to: pos + consumeAutoBrace, insert: '{%  %}', anchor: pos + 2 };
		}
	}

	if (resolved.zone === 'template-outer' && resolved.delimiter !== null) {
		const d = resolved.delimiter;
		const dText = doc.sliceString(d.from, d.to);
		if (text === '-') {
			if (/^\{\{[ \t]*\}\}$/.test(dText)) {
				return { from: d.from, to: d.to, insert: '{{-  -}}', anchor: d.from + 4 };
			}
			if (/^\{%[ \t]*%\}$/.test(dText)) {
				return { from: d.from, to: d.to, insert: '{%-  -%}', anchor: d.from + 4 };
			}
		}
		if (text === '#' && d.kind === 'tag' && /^\{%[ \t]*%\}$/.test(dText)) {
			return { from: d.from, to: d.to, insert: '{% #  %}', anchor: d.from + 5 };
		}
	}

	if (!LEX_TRIGGER_CHARS.has(text)) return null;

	// 3. Eat-on-close overtype (`}}`, `%}`, `` ` ``, `~`, `/`, `)`)
	const exprBefore = getExprBeforeCursor(doc, pos, resolved);
	const lex = exprBefore !== null ? scanActiveExprLexState(exprBefore) : null;

	if (
		resolved.zone === 'inline-lozenge' &&
		resolved.closed &&
		text === '`' &&
		lex?.inQuote === null &&
		pos === resolved.interiorTo &&
		next === '`'
	) {
		return { from: pos, to: pos, insert: '', anchor: pos + 1 };
	}
	if (resolved.zone === 'template-outer' && resolved.delimiter?.closed && lex?.inQuote === null) {
		if (text === '}' && resolved.delimiter.kind === 'output') {
			if (next2 === '}}') return { from: pos, to: pos, insert: '', anchor: pos + 1 };
			if (next3 === ' }}') return { from: pos, to: pos, insert: '', anchor: pos + 2 };
		}
		if (text === '%' && resolved.delimiter.kind === 'tag' && next2 === '%}') {
			return { from: pos, to: pos, insert: '', anchor: pos + 1 };
		}
	}
	if (
		resolved.zone === 'inert' &&
		resolved.touchingDelimiter?.closed &&
		text === '}' &&
		next === '}' &&
		(prev === '}' || prev === '%')
	) {
		return { from: pos, to: pos, insert: '', anchor: pos + 1 };
	}

	if (lex !== null && lex.inQuote === null) {
		if (text === '~' && lex.inTilde && next === '~' && next2 !== '~~') {
			return { from: pos, to: pos, insert: '', anchor: pos + 1 };
		}
		if (text === '/' && lex.inRegex && next === '/' && prev !== '\\') {
			return { from: pos, to: pos, insert: '', anchor: pos + 1 };
		}
		if (text === ')' && !lex.inRegex && lex.openParens > 0 && next === ')') {
			return { from: pos, to: pos, insert: '', anchor: pos + 1 };
		}
	}
	if (text === '~' && next === '~' && next2 !== '~~' && resolved.zone === 'inline-property') {
		const beforeProp = doc.sliceString(resolved.from, pos);
		if ((beforeProp.match(/~/g)?.length ?? 0) % 2 === (resolved.carrier === 'pair' ? 0 : 1)) {
			return { from: pos, to: pos, insert: '', anchor: pos + 1 };
		}
	}
	if (text === ')' && next === ')' && resolved.zone === 'task-line') {
		const beforeTask = doc.sliceString(resolved.lineFrom, pos);
		const opens =
			(beforeTask.match(/\(/g)?.length ?? 0) - (beforeTask.match(/\)/g)?.length ?? 0);
		if (opens > 0) return { from: pos, to: pos, insert: '', anchor: pos + 1 };
	}

	// 4. GFM table `|` -> `\|` inside `` `◊ ...` `` (outside string & regex literals)
	if (
		text === '|' &&
		resolved.zone === 'inline-lozenge' &&
		resolved.isTableRow &&
		lex !== null &&
		lex.inQuote === null &&
		!lex.inRegex &&
		prev !== '\\'
	) {
		return { from: pos, to: pos, insert: '\\|', anchor: pos + 2 };
	}

	// 5. Sub-expression pairers: `~^~`, `/^/`, and `.(^)`
	if (text === '~' && prev !== '~' && next !== '~') {
		if (
			lex !== null &&
			lex.inQuote === null &&
			!lex.inRegex &&
			!lex.inTilde &&
			SCALAR_EXPR_START_RE.test(exprBefore!.slice(Math.max(0, exprBefore!.length - 128)))
		) {
			return { from: pos, to: pos, insert: '~~', anchor: pos + 1 };
		}
		if (isAtInlinePropertyValueOrArrayElementStart(doc, pos, resolved)) {
			return { from: pos, to: pos, insert: '~~', anchor: pos + 1 };
		}
		if (
			resolved.zone === 'task-line' &&
			/\(Effort:\s*$/i.test(doc.sliceString(resolved.lineFrom, pos))
		) {
			return { from: pos, to: pos, insert: '~~', anchor: pos + 1 };
		}
	}

	if (
		text === '/' &&
		lex !== null &&
		lex.inQuote === null &&
		!lex.inRegex &&
		!lex.inTilde &&
		next !== '/' &&
		REGEX_PRECEDER_RE.test(exprBefore!.slice(Math.max(0, exprBefore!.length - 128)))
	) {
		return { from: pos, to: pos, insert: '//', anchor: pos + 1 };
	}

	if (
		text === '(' &&
		lex !== null &&
		lex.inQuote === null &&
		!lex.inRegex &&
		isAtPropertyDotPrefix(exprBefore!)
	) {
		const consumeAutoParen = next === ')' ? 1 : 0;
		return { from: pos, to: pos + consumeAutoParen, insert: '()', anchor: pos + 1 };
	}

	return null;
}
