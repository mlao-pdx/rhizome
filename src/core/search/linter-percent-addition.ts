import { formatScalarExprDisplay } from './linter';
import type { QueryScalarExpr, SearchDiagnostic } from './types';

export interface PercentAdditionWarningCopy {
	readonly issue: string;
	readonly hint: string;
}

export function buildPercentAdditionWarningCopy(params: {
	readonly fullRaw: string;
	readonly numRaw: string;
	readonly pctRaw: string;
	readonly op: '+' | '-';
	readonly numOnLeft: boolean;
}): PercentAdditionWarningCopy {
	const { fullRaw, numRaw, pctRaw, op, numOnLeft } = params;
	let suggested: string;
	if (numOnLeft) {
		suggested = `${numRaw} * (1 ${op} ${pctRaw})`;
	} else if (op === '+') {
		suggested = `${numRaw} * (1 + ${pctRaw})`;
	} else if (numRaw.startsWith('-')) {
		const posRaw = numRaw.slice(1).trim();
		suggested = `${posRaw} * (1 + ${pctRaw})`;
	} else if (numRaw.startsWith('+')) {
		const posRaw = numRaw.slice(1).trim();
		suggested = `-${posRaw} * (1 - ${pctRaw})`;
	} else {
		suggested = `-${numRaw} * (1 - ${pctRaw})`;
	}
	return {
		issue: `'${fullRaw}' adds/subtracts '${pctRaw}' as a raw fraction (1% = 0.01) rather than scaling '${numRaw}' by a percentage.`,
		hint: `To scale '${numRaw}' by '${pctRaw}', write '${suggested}'.`,
	};
}

function isPercentLiteralExpr(expr: QueryScalarExpr): boolean {
	if (expr.kind === 'number') return Boolean(expr.isPercent);
	if (expr.kind === 'uncertain') {
		if (expr.arity === 1) return false;
		const parts = [expr.minExpr, expr.lowExpr, expr.likelyExpr, expr.highExpr, expr.maxExpr];
		const nonNull = parts.filter((p): p is QueryScalarExpr => p !== null);
		return nonNull.every((p) => p.kind === 'number' && Boolean(p.isPercent));
	}
	return false;
}

function asLargeNonPercentNumberLiteral(
	expr: QueryScalarExpr,
): Extract<QueryScalarExpr, { kind: 'number' }> | null {
	if (expr.kind === 'number' && !expr.isPercent && Math.abs(expr.value) > 1) {
		return expr;
	}
	return null;
}

export function lintPercentAdditionInScalarExpr(
	expr: QueryScalarExpr,
	diagnostics: SearchDiagnostic[],
): void {
	switch (expr.kind) {
		case 'binary': {
			lintPercentAdditionInScalarExpr(expr.lhs, diagnostics);
			lintPercentAdditionInScalarExpr(expr.rhs, diagnostics);
			if (expr.operator === '+' || expr.operator === '-') {
				const lNum = asLargeNonPercentNumberLiteral(expr.lhs);
				const rNum = asLargeNonPercentNumberLiteral(expr.rhs);
				const lPct = isPercentLiteralExpr(expr.lhs);
				const rPct = isPercentLiteralExpr(expr.rhs);
				if ((lNum && rPct) || (lPct && rNum)) {
					const numRaw = (lNum ?? rNum)!.raw;
					const pctExpr = lPct ? expr.lhs : expr.rhs;
					const pctRaw = formatScalarExprDisplay(pctExpr);
					const fullRaw = `${formatScalarExprDisplay(expr.lhs)} ${expr.operator} ${formatScalarExprDisplay(expr.rhs)}`;
					const copy = buildPercentAdditionWarningCopy({
						fullRaw,
						numRaw,
						pctRaw,
						op: expr.operator,
						numOnLeft: lNum !== null,
					});
					diagnostics.push({
						code: 'WARN_PERCENT_ADDITION',
						severity: 'warning',
						issue: copy.issue,
						hint: copy.hint,
						span: expr.span ?? null,
					});
				}
			}
			return;
		}
		case 'range':
			lintPercentAdditionInScalarExpr(expr.lhs, diagnostics);
			lintPercentAdditionInScalarExpr(expr.rhs, diagnostics);
			return;
		case 'array':
			for (const el of expr.elements) lintPercentAdditionInScalarExpr(el, diagnostics);
			return;
		case 'uncertain':
			for (const p of [
				expr.minExpr,
				expr.lowExpr,
				expr.likelyExpr,
				expr.highExpr,
				expr.maxExpr,
			]) {
				if (p) lintPercentAdditionInScalarExpr(p, diagnostics);
			}
			return;
		case 'query':
		case 'this':
		case 'subject':
		case 'regex':
		case 'duration':
		case 'temporal':
		case 'wikilink':
		case 'string':
		case 'number':
		case 'boolean':
		case 'null':
		case 'import':
			return;
	}
}

export function extractSubjectKeyForContradiction(expr: QueryScalarExpr): string | null {
	if (expr.kind !== 'subject') return null;
	const s = expr.subject;
	switch (s.kind) {
		case 'property':
			return `prop:${s.key}`;
		case 'classifier':
			return `cls:${s.rawClassifier.trim()}`;
		case 'file_field':
			return `file:${s.field}`;
		case 'prose_field':
			return `prose:${s.field}`;
		case 'string_collection':
		case 'object_collection':
			return `col:${s.collection}`;
		case 'collection_field':
			return `colf:${s.collection}.${s.field}`;
		case 'item_field':
			return `item:${s.field}`;
	}
}
