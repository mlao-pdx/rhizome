import { Tag, type Template } from 'liquidjs';
import { offsetRangeToSourceSpan, type QueryTagEnvironment } from './query-tag';
import { type ParsedArgList, RHIZOME_PARSED_ARGS_SYMBOL } from './rhizome-arg-parser';
import { getInFileChildTemplates } from './template-pass1-validators';

interface RawFilterSlice {
	readonly name?: unknown;
	readonly begin?: unknown;
	readonly end?: unknown;
	readonly args?: unknown;
	readonly token?: RawFilterSlice;
	readonly [RHIZOME_PARSED_ARGS_SYMBOL]?: ParsedArgList;
}

function collectDrawFilterTokensInValue(
	tok: unknown,
	out: Array<{ readonly begin: number; readonly end: number }>,
): void {
	if (!tok || typeof tok !== 'object') return;
	if (Array.isArray(tok)) {
		const arr = tok as readonly unknown[];
		for (let i = 0; i < arr.length; i++) collectDrawFilterTokensInValue(arr[i], out);
		return;
	}
	const rec = tok as Record<string, unknown>;
	if (Array.isArray(rec.items)) {
		const items = rec.items as readonly unknown[];
		for (let i = 0; i < items.length; i++) collectDrawFilterTokensInValue(items[i], out);
	}
	if (Array.isArray(rec.filters)) {
		const filters = rec.filters as readonly unknown[];
		for (let i = 0; i < filters.length; i++) {
			const rawF = filters[i];
			if (!rawF || typeof rawF !== 'object') continue;
			const f = rawF as RawFilterSlice;
			const innerTok = f.token && typeof f.token === 'object' ? f.token : f;
			const name = typeof f.name === 'string' ? f.name : innerTok.name;
			if (name === 'draw') {
				const b = typeof innerTok.begin === 'number' ? innerTok.begin : 0;
				const e = typeof innerTok.end === 'number' ? innerTok.end : b + 4;
				out.push({ begin: b, end: e });
			}
			const parsedArgs =
				innerTok[RHIZOME_PARSED_ARGS_SYMBOL] ?? f[RHIZOME_PARSED_ARGS_SYMBOL];
			if (parsedArgs) {
				for (const p of parsedArgs.positional) collectDrawFilterTokensInValue(p.expr, out);
				for (const n of parsedArgs.named) collectDrawFilterTokensInValue(n.expr, out);
			}
			if (Array.isArray(f.args)) {
				const argsArr = f.args as readonly unknown[];
				for (let j = 0; j < argsArr.length; j++)
					collectDrawFilterTokensInValue(argsArr[j], out);
			}
		}
	}
	if (rec.initial) collectDrawFilterTokensInValue(rec.initial, out);
	if (rec.variable) collectDrawFilterTokensInValue(rec.variable, out);
	if (Array.isArray(rec.postfix)) {
		const post = rec.postfix as readonly unknown[];
		for (let i = 0; i < post.length; i++) collectDrawFilterTokensInValue(post[i], out);
	}
	if (Array.isArray(rec.props)) {
		const props = rec.props as readonly unknown[];
		for (let i = 0; i < props.length; i++) collectDrawFilterTokensInValue(props[i], out);
	}
}

export function emitDrawInExportDiagnostics(
	fileSource: string,
	currentFile: string | null,
	templates: readonly Template[],
	env: QueryTagEnvironment,
): void {
	const hits: Array<{ readonly begin: number; readonly end: number }> = [];
	const visit = (nodes: readonly Template[]): void => {
		for (const tpl of nodes) {
			const maybeOut = tpl as unknown as { readonly value?: unknown };
			if (maybeOut.value) {
				collectDrawFilterTokensInValue(maybeOut.value, hits);
			}
			if (tpl instanceof Tag) {
				const rawArgs = (
					tpl as unknown as {
						readonly arguments?: () => IterableIterator<unknown>;
					}
				).arguments;
				if (typeof rawArgs === 'function') {
					for (const argTok of rawArgs.call(tpl)) {
						collectDrawFilterTokensInValue(argTok, hits);
					}
				}
				visit(getInFileChildTemplates(tpl));
			}
		}
	};
	visit(templates);

	for (const hit of hits) {
		const clampedStart = Math.max(0, Math.min(fileSource.length, hit.begin));
		const clampedEnd = Math.max(clampedStart + 1, Math.min(fileSource.length, hit.end));
		const span =
			fileSource.length > 0
				? offsetRangeToSourceSpan(fileSource, clampedStart, clampedEnd)
				: null;
		env.diagnostics.push(
			Object.freeze({
				code: 'TEMPLATE_SYNTAX_ERROR',
				severity: 'error',
				issue: "Non-deterministic '| draw' is not permitted inside '{% export %}' codeblocks.",
				hint: "Use '| spawn' inside '{% export %}' blocks to export deterministic distributions, and '| draw' where you consume or insert them.",
				span,
				file: currentFile,
			}),
		);
	}
}
