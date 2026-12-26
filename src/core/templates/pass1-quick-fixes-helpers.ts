const STRUCTURAL_ROOTS: ReadonlySet<string> = new Set([
	'file',
	'prose',
	'this',
	'query',
	'properties',
	'tags',
	'aliases',
	'cssclasses',
	'headings',
	'tasks',
	'links',
	'embeds',
	'blocks',
	'backlinks',
	'mentions',
	'locations',
]);

export function findUnquotedMatch(slice: string, re: RegExp): RegExpExecArray | null {
	const chars = new Array<string>(slice.length);
	let quote: '"' | "'" | null = null;
	for (let i = 0; i < slice.length; i++) {
		const ch = slice[i]!;
		if (quote !== null) {
			chars[i] = ' ';
			if (ch === '\\' && i + 1 < slice.length) {
				chars[i + 1] = ' ';
				i++;
			} else if (ch === quote) {
				quote = null;
			}
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			chars[i] = ' ';
		} else {
			chars[i] = ch;
		}
	}
	const masked = chars.join('');
	const flags = re.flags.includes('d') ? re.flags : `${re.flags}d`;
	const reWithIndices = new RegExp(re.source, flags);
	const m = reWithIndices.exec(masked);
	if (!m) return null;
	const out = [slice.slice(m.index, m.index + m[0].length)] as unknown as RegExpExecArray;
	for (let i = 1; i < m.length; i++) {
		const pair = m.indices?.[i];
		out[i] =
			pair === undefined ? (undefined as unknown as string) : slice.slice(pair[0], pair[1]);
	}
	out.index = m.index;
	out.input = slice;
	return out;
}

export function resolveNullableNullRewrite(
	slice: string,
	start: number,
	end: number,
	baseOffset: number,
): {
	readonly name: string;
	readonly from: number;
	readonly to: number;
	readonly insert: string;
} | null {
	const mBareOpNull =
		/^\s*(\?(?:==|!=|<=|>=|<|>|in|contains|overlaps)\??|(?:==|!=|<=|>=|<|>|in|contains|overlaps)\?)\s*null\s*$/.exec(
			slice,
		);
	if (mBareOpNull) {
		const checkKw = mBareOpNull[1]!.includes('!=') ? 'is not null' : 'is null';
		return {
			name: `Replace with '${checkKw}'`,
			from: baseOffset + start,
			to: baseOffset + end,
			insert: checkKw,
		};
	}
	const mRhsNull = findUnquotedMatch(
		slice,
		/([a-zA-Z0-9_.@"')\]-]+)\s*(\?(?:==|!=|<=|>=|<|>|in|contains|overlaps)\??|(?:==|!=|<=|>=|<|>|in|contains|overlaps)\?)\s*null\b/,
	);
	if (mRhsNull) {
		const full = slice.slice(mRhsNull.index, mRhsNull.index + mRhsNull[0].length);
		const checkKw = full.includes('!=') ? 'is not null' : 'is null';
		const lhs = full.replace(/\s*(?:\?[^\s]+|[^\s]+\?)\s*null$/, '').trim();
		return {
			name: `Replace with '${checkKw}'`,
			from: baseOffset + start + mRhsNull.index,
			to: baseOffset + start + mRhsNull.index + mRhsNull[0].length,
			insert: `${lhs} ${checkKw}`,
		};
	}
	const mLhsNull = findUnquotedMatch(
		slice,
		/\bnull\s*(\?(?:==|!=|<=|>=|<|>|in|contains|overlaps)\??|(?:==|!=|<=|>=|<|>|in|contains|overlaps)\?)\s*([a-zA-Z0-9_.@"')\]-]+)/,
	);
	if (mLhsNull) {
		const full = slice.slice(mLhsNull.index, mLhsNull.index + mLhsNull[0].length);
		const checkKw = full.includes('!=') ? 'is not null' : 'is null';
		const rhs = full.replace(/^null\s*(?:\?[^\s]+|[^\s]+\?)\s*/, '').trim();
		return {
			name: `Replace with '${checkKw}'`,
			from: baseOffset + start + mLhsNull.index,
			to: baseOffset + start + mLhsNull.index + mLhsNull[0].length,
			insert: `${rhs} ${checkKw}`,
		};
	}
	return null;
}

export function resolveNullCheckCombinationRewrite(
	containerSource: string,
	start: number,
	end: number,
	slice: string,
	hint: string,
	baseOffset: number,
): {
	readonly name: string;
	readonly from: number;
	readonly to: number;
	readonly insert: string;
} | null {
	const mOp = findUnquotedMatch(
		slice,
		/(^|[^?=!<>])(==|!=|<=|>=|<|>|\bin\b|\bcontains\b|\boverlaps\b)/,
	);
	const prefixLen = mOp?.[1] ? mOp[1].length : 0;
	const opText = mOp ? mOp[0].slice(prefixLen) : null;
	const opIdx = mOp ? mOp.index + prefixLen : -1;
	const lhsOperand = opIdx >= 0 ? slice.slice(0, opIdx).trim() : '';
	const rhsOperand = opIdx >= 0 && opText ? slice.slice(opIdx + opText.length).trim() : '';
	const placeRight =
		opText !== null &&
		(hint.includes(` ${opText}? `) ||
			hint.includes(`'${opText}?'`) ||
			hint.includes(`"${opText}?"`));
	const targetSubject = placeRight ? rhsOperand : lhsOperand;

	let repStart = start;
	let repEnd = end;
	const after = containerSource.slice(end, Math.min(containerSource.length, end + 128));
	const mTrail = /^\s+(?:and|or)\s+([a-zA-Z0-9_.@"')\]-]+)\s+is\s+(?:not\s+)?null\b/i.exec(after);
	if (mTrail && (targetSubject.length === 0 || mTrail[1] === targetSubject)) {
		repEnd = end + mTrail[0].length;
	} else {
		const before = containerSource.slice(Math.max(0, start - 128), start);
		const mLead = /([a-zA-Z0-9_.@"')\]-]+)\s+is\s+(?:not\s+)?null\s+(?:and|or)\s+$/i.exec(
			before,
		);
		if (mLead && (targetSubject.length === 0 || mLead[1] === targetSubject)) {
			repStart = start - mLead[0].length;
		}
	}

	if (hint.includes('can be removed')) {
		const kept = slice.trim();
		return {
			name: `Simplify to '${kept}'`,
			from: baseOffset + repStart,
			to: baseOffset + repEnd,
			insert: kept,
		};
	}

	if (mOp && opText !== null) {
		const nullableOp = placeRight ? `${opText}?` : `?${opText}`;
		const nullableExpr =
			slice.slice(0, opIdx) + nullableOp + slice.slice(opIdx + opText.length);
		return {
			name: `Replace with '${nullableExpr.trim()}'`,
			from: baseOffset + repStart,
			to: baseOffset + repEnd,
			insert: nullableExpr,
		};
	}
	return null;
}

export function needsAsExprGrouping(expr: string): boolean {
	let quote: '"' | "'" | null = null;
	let depth = 0;
	let inTilde = false;
	for (let i = 0; i < expr.length; i++) {
		const ch = expr[i]!;
		if (quote !== null) {
			if (ch === '\\') i++;
			else if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") quote = ch;
		else if (ch === '~') inTilde = !inTilde;
		else if (!inTilde && (ch === '(' || ch === '[')) depth++;
		else if (!inTilde && (ch === ')' || ch === ']')) depth = Math.max(0, depth - 1);
		else if (!inTilde && depth === 0 && (ch === '|' || ch === ' ' || ch === '\t')) return true;
	}
	return false;
}

export function unquotedPropertyReplacement(inner: string): string {
	const trimmed = inner.trim();
	if (trimmed.length === 0) return trimmed;
	if (trimmed.startsWith('.') || trimmed.startsWith('@')) return trimmed;
	const dotIdx = trimmed.indexOf('.');
	const firstSeg = dotIdx === -1 ? trimmed : trimmed.slice(0, dotIdx);
	if (STRUCTURAL_ROOTS.has(firstSeg)) return trimmed;
	if (/^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(trimmed)) return `.${trimmed}`;
	return `."${trimmed.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}
