import {
	formatCanonicalExportPath,
	isStrictExportPathPrefix,
	parseExportPathString,
} from './export-path-schema';
import { formatInlineCode, formatRhsOperandDisplay } from './explain-helpers';
import type { AstExplainTreeContext } from './explain-scalar-expr';
import type { QueryImportBinding, QueryImportsMap } from './import-reference';
import { compileScalarExpr } from './scalar-expr-plan';
import { parseTemporalExpr } from './temporal';
import type { DateInterval, ObsidianPropertyType, QueryScalarExpr } from './types';

export function tryFoldStaticInterval(
	expr: QueryScalarExpr,
	propType: ObsidianPropertyType,
	ctx: AstExplainTreeContext,
): DateInterval | null {
	if (!ctx.validRefTime) return null;
	const isYearNum =
		(propType === 'date' || propType === 'datetime') &&
		expr.kind === 'number' &&
		/^\d{4}$/.test(expr.raw);
	if (expr.kind === 'temporal' || isYearNum) {
		const p = parseTemporalExpr(expr.raw, {
			allowYearOnly: true,
			allowRelative: true,
			timeZone: ctx.effectiveConfig.timeZone,
			referenceTimeMs: ctx.referenceTimeMs,
		});
		if (p.ok) return p.interval;
	}
	if (
		expr.kind === 'binary' ||
		expr.kind === 'range' ||
		expr.kind === 'this' ||
		expr.kind === 'import'
	) {
		try {
			const c = compileScalarExpr(
				expr,
				null,
				ctx.effectiveConfig,
				ctx.referenceTimeMs,
				ctx.hostDoc,
				null,
				undefined,
				ctx.imports,
			);
			if (c.tier === 1 && c.singleInterval !== null) {
				return { ...c.singleInterval, raw: formatRhsOperandDisplay(expr) };
			}
		} catch {
			/* ignore */
		}
	}
	return null;
}

function summarizeImportValue(val: unknown): string {
	if (val === null || val === undefined || val === '') return '`null`';
	if (typeof val === 'string') return formatInlineCode(JSON.stringify(val));
	if (typeof val === 'number' || typeof val === 'boolean') return formatInlineCode(String(val));
	if (Array.isArray(val)) {
		return val.length === 0
			? '`[]`'
			: `\`[${String(val.length)} ${val.length === 1 ? 'item' : 'items'}]\``;
	}
	if (typeof val === 'object') {
		const customToStr = (val as { toString?: () => string }).toString;
		if (typeof customToStr === 'function' && customToStr !== Object.prototype.toString) {
			const s = customToStr.call(val);
			if (s && s !== '[object Object]') {
				return formatInlineCode(s.length <= 48 ? s : `${s.slice(0, 45)}...`);
			}
		}
	}
	return '`object`';
}

function formatOwnerProvenance(binding: Extract<QueryImportBinding, { status: 'value' }>): string {
	if (!binding.ownerPath) return '';
	const wiki = `[[${binding.ownerPath.replace(/\.md$/i, '')}]]`;
	const linePart =
		typeof binding.ownerLine === 'number' ? `, line ${String(binding.ownerLine)}` : '';
	return ` in ${wiki}${linePart}`;
}

export function lookupImportBindingOrConflict(
	segments: readonly string[],
	imports: QueryImportsMap | undefined,
):
	| { readonly kind: 'unknown' }
	| { readonly kind: 'conflict'; readonly issue: string }
	| { readonly kind: 'value'; readonly binding: Extract<QueryImportBinding, { status: 'value' }> }
	| { readonly kind: 'namespace_object' }
	| { readonly kind: 'missing'; readonly canonicalPath: string } {
	if (imports === undefined) return { kind: 'unknown' };
	for (let k = 1; k <= segments.length; k++) {
		const hit = imports.get(formatCanonicalExportPath(segments.slice(0, k)));
		if (hit?.status === 'conflict') {
			return { kind: 'conflict', issue: hit.issue };
		}
	}
	const canonicalPath = formatCanonicalExportPath(segments);
	const exact = imports.get(canonicalPath);
	if (exact?.status === 'value') {
		return { kind: 'value', binding: exact };
	}
	for (const key of imports.keys()) {
		const parsed = parseExportPathString(key);
		if (parsed && isStrictExportPathPrefix(segments, parsed)) {
			return { kind: 'namespace_object' };
		}
	}
	return { kind: 'missing', canonicalPath };
}

export function describeImportScalarExpr(
	raw: string,
	segments: readonly string[],
	imports: QueryImportsMap | undefined,
): string {
	const code = formatInlineCode(raw);
	const status = lookupImportBindingOrConflict(segments, imports);
	switch (status.kind) {
		case 'unknown':
			return `imported value ${code}`;
		case 'conflict':
			return `${code} (currently unusable due to conflict/cycle: ${status.issue})`;
		case 'value':
			return `${summarizeImportValue(status.binding.value)} (from ${code}${formatOwnerProvenance(status.binding)})`;
		case 'namespace_object':
			return `${code} (namespace prefix rather than a scalar value — unusable in scalar comparisons)`;
		case 'missing':
			return `${code} (currently unresolved — no codeblock exports ${formatInlineCode(status.canonicalPath)})`;
	}
}
