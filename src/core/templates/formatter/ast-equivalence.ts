import { parseQuery } from '@core/search';
import type { Template, ValueToken } from 'liquidjs';
import type { ParsedRhizomeTemplate } from '../liquid-factory';
import { fingerprintValueToken, serializeNormalizedSearchAst } from './ast-value-fingerprint';
import { extractOrderedCommentsFingerprint } from './span-scanner';

function fingerprintTemplates(templates: readonly Template[], inRhizomeScript = false): unknown[] {
	const out: unknown[] = [];
	for (const tpl of templates) {
		const token = tpl.token as {
			readonly trimLeft?: boolean;
			readonly trimRight?: boolean;
			readonly name?: string;
			getText(): string;
		};
		if ('str' in tpl && typeof (tpl as { str?: unknown }).str === 'string') {
			const s = (tpl as unknown as { str: string }).str;
			if (inRhizomeScript && s.trim().length === 0) continue;
			if (s.length > 0) {
				if (out.length > 0 && typeof out[out.length - 1] === 'string') {
					out[out.length - 1] = (out[out.length - 1] as string) + s;
				} else {
					out.push(s);
				}
			}
			continue;
		}
		if ('value' in tpl && !('name' in tpl)) {
			out.push({
				t: 'output',
				tl: Boolean(token.trimLeft),
				tr: Boolean(token.trimRight),
				v: fingerprintValueToken((tpl as unknown as { value: ValueToken }).value),
			});
			continue;
		}

		const tagName = (tpl as unknown as { name?: string }).name ?? token.name ?? '';
		if (tagName === 'echo') {
			const val = (tpl as unknown as { value?: ValueToken }).value;
			out.push({
				t: 'echo',
				tl: Boolean(token.trimLeft),
				tr: Boolean(token.trimRight),
				v: val ? fingerprintValueToken(val) : null,
			});
			continue;
		}
		if (tagName === 'rhizome') {
			out.push({
				t: 'rhizome',
				tl: Boolean(token.trimLeft),
				tr: Boolean(token.trimRight),
				body: fingerprintTemplates(
					(tpl as unknown as { templates: Template[] }).templates,
					true,
				),
			});
			continue;
		}
		if (tagName === 'raw') {
			out.push({
				t: 'raw',
				tl: Boolean(token.trimLeft),
				tr: Boolean(token.trimRight),
				raw: token.getText(),
			});
			continue;
		}
		if (tagName === 'query') {
			const qt = tpl as unknown as {
				queryName: string | null;
				cutoffExpr: ValueToken | null;
			};
			out.push({
				t: 'query',
				tl: Boolean(token.trimLeft),
				tr: Boolean(token.trimRight),
				name: qt.queryName,
				cutoff: qt.cutoffExpr ? fingerprintValueToken(qt.cutoffExpr) : null,
			});
			continue;
		}
		if (tagName === 'if') {
			const ifTag = tpl as unknown as {
				branches: ReadonlyArray<{ value: ValueToken; templates: Template[] }>;
				elseTemplates: Template[];
			};
			out.push({
				t: 'if',
				tl: Boolean(token.trimLeft),
				tr: Boolean(token.trimRight),
				branches: ifTag.branches.map((b) => ({
					cond: fingerprintValueToken(b.value),
					body: fingerprintTemplates(b.templates, inRhizomeScript),
				})),
				elseBody: fingerprintTemplates(ifTag.elseTemplates, inRhizomeScript),
			});
			continue;
		}
		if (tagName === 'for') {
			const forTag = tpl as unknown as {
				variable: string;
				collection: ValueToken;
				templates: Template[];
				elseTemplates: Template[];
			};
			out.push({
				t: 'for',
				tl: Boolean(token.trimLeft),
				tr: Boolean(token.trimRight),
				variable: forTag.variable,
				collection: fingerprintValueToken(forTag.collection),
				body: fingerprintTemplates(forTag.templates, inRhizomeScript),
				elseBody: fingerprintTemplates(forTag.elseTemplates, inRhizomeScript),
			});
			continue;
		}

		const argTokens: unknown[] = [];
		const maybeArgs = (tpl as unknown as { arguments?: () => Iterable<unknown> }).arguments;
		if (typeof maybeArgs === 'function') {
			for (const a of maybeArgs.call(tpl)) {
				if (a && typeof a === 'object' && 'getText' in a) {
					argTokens.push(fingerprintValueToken(a as ValueToken));
				}
			}
		}
		const childLists: unknown[] = [];
		const maybeChildren = (
			tpl as unknown as {
				children?: (
					partials: boolean,
					sync: boolean,
				) => Generator<unknown, Template[], unknown>;
			}
		).children;
		if (typeof maybeChildren === 'function') {
			const res = maybeChildren.call(tpl, false, true).next();
			if (Array.isArray(res.value)) {
				childLists.push(...fingerprintTemplates(res.value, inRhizomeScript));
			}
		}
		const entriesMeta =
			'entries' in tpl && Array.isArray((tpl as { entries?: unknown }).entries)
				? (tpl as { entries: ReadonlyArray<Record<string, unknown>> }).entries.map((e) => ({
						canonicalPath: e['canonicalPath'] ?? e['canonicalVarPath'] ?? null,
						varSegments: e['varSegments'] ?? e['staticSegments'] ?? null,
						expr: e['expr'] ? fingerprintValueToken(e['expr'] as ValueToken) : null,
					}))
				: 'bindings' in tpl && Array.isArray((tpl as { bindings?: unknown }).bindings)
					? (tpl as { bindings: ReadonlyArray<Record<string, unknown>> }).bindings.map(
							(b) => ({
								canonicalVarPath: b['canonicalVarPath'] ?? null,
								expr: b['expr']
									? fingerprintValueToken(b['expr'] as ValueToken)
									: null,
							}),
						)
					: null;

		out.push({
			t: tagName,
			tl: Boolean(token.trimLeft),
			tr: Boolean(token.trimRight),
			file: (tpl as { file?: unknown }).file ?? null,
			blockName:
				(tpl as { blockName?: unknown }).blockName ??
				(tpl as { variable?: unknown }).variable ??
				null,
			entries: entriesMeta,
			args: argTokens,
			children: childLists,
		});
	}
	return out;
}

/**
 * Verifies that `beforeParsed` and `afterParsed` produce structurally identical Pass-1 ASTs,
 * lowered `QueryAst`s, outer Markdown literal text nodes, and ordered comments.
 */
export function areParsedCodeblocksAstEquivalent(
	beforeSource: string,
	beforeParsed: ParsedRhizomeTemplate,
	afterSource: string,
	afterParsed: ParsedRhizomeTemplate,
): boolean {
	if (!beforeParsed.templates || !afterParsed.templates) return false;
	if (beforeParsed.env.queries.length !== afterParsed.env.queries.length) return false;
	for (let i = 0; i < beforeParsed.env.queries.length; i++) {
		const qb = beforeParsed.env.queries[i]!;
		const qa = afterParsed.env.queries[i]!;
		if (qb.name !== qa.name || qb.cutoff !== qa.cutoff) return false;
		const parsedQb = parseQuery(qb.query);
		const parsedQa = parseQuery(qa.query);
		if (
			parsedQb.diagnostics.some((d) => d.severity === 'error') ||
			parsedQa.diagnostics.some((d) => d.severity === 'error') ||
			serializeNormalizedSearchAst(parsedQb.ast) !==
				serializeNormalizedSearchAst(parsedQa.ast)
		) {
			return false;
		}
	}

	const beforeComments = extractOrderedCommentsFingerprint(beforeSource);
	const afterComments = extractOrderedCommentsFingerprint(afterSource);
	if (
		beforeComments.length !== afterComments.length ||
		beforeComments.some((c, idx) => c !== afterComments[idx])
	) {
		return false;
	}

	return (
		JSON.stringify(fingerprintTemplates(beforeParsed.templates)) ===
		JSON.stringify(fingerprintTemplates(afterParsed.templates))
	);
}
