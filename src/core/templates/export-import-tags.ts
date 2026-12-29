import {
	formatCanonicalExportPath,
	RESERVED_NON_EXPORT_ROOTS,
	UNSAFE_EXPORT_PATH_SEGMENTS,
	validateExportPath,
} from '@core/search';
import { isAnyUncertainDrop, stampExportedUncertainProvenance } from '@core/uncertain';
import {
	type Context,
	evalToken,
	type Liquid,
	Tag,
	type TagToken,
	Tokenizer,
	type TopLevelToken,
	type ValueToken,
} from 'liquidjs';
import { freezeExportedValue, resolveImportPathFromTree } from './export-conflict-sentinel';
import {
	assignNestedVarPath,
	computeArgsBeginOffset,
	type ParsedExportEntry,
	type ParsedImportEntry,
	splitTopLevelTagItems,
} from './export-import-tag-args';
import {
	assertNoDirectionModifiers,
	assertStaticOnlyTargetPath,
	parseArgListFromTokenizer,
	parseTargetPathFromTokenizer,
	resolveStaticTargetSegments,
} from './rhizome-arg-parser';
import { readTemplateTargetState } from './template-target-state';
import { installTemporalTokenizerExtensions } from './temporal-drop';
import { pushUncertainSeedOwner } from './uncertain-liquid-tokens';
import { buildLocalScopeIdentToken, type LocalIdentToken } from './var-path-tag-args';

export type { ParsedExportEntry, ParsedImportEntry };

const PLAIN_LOCAL_IDENT_RE = /^[\p{L}_][\p{L}\p{N}_-]*$/u;
const AS_KEYWORD_RE = /^as(?![\p{L}\p{N}_-])/u;

/**
 * Silent declaration tag `{% export <Expr> [as <ExportPath>], ... %}` (`Exports and Imports.md` §1.1).
 */
export class RhizomeExportTag extends Tag {
	public readonly entries: readonly ParsedExportEntry[];

	public constructor(tagToken: TagToken, remainTokens: TopLevelToken[], liquid: Liquid) {
		super(tagToken, remainTokens, liquid);
		installTemporalTokenizerExtensions();
		const makeErr = (msg: string) => this.tokenizer.error(msg);
		this.tokenizer.skipBlank();
		if (this.tokenizer.end()) {
			throw makeErr(
				"'{% export %}' requires at least 1 expression (e.g. '{% export sprintEnd as project.sprintEnd %}').",
			);
		}
		const parsed = parseArgListFromTokenizer(this.tokenizer);
		assertNoDirectionModifiers(parsed, "'{% export %}' tag", makeErr);
		if (parsed.named.length > 0) {
			const nam = parsed.named[0]!;
			throw makeErr(
				`Named '${nam.key}: ${nam.rawExpr}' syntax is not supported in '{% export %}'; write '${nam.rawExpr} as ${nam.key}' instead.`,
			);
		}
		if (parsed.positional.length === 0) {
			throw makeErr(
				"'{% export %}' requires at least 1 expression (e.g. '{% export sprintEnd as project.sprintEnd %}').",
			);
		}

		const parsedEntries: ParsedExportEntry[] = [];
		for (const pos of parsed.positional) {
			let resolvedSegments: readonly string[];
			let startOff: number;
			let endOff: number;

			if (pos.targetPath !== null) {
				assertStaticOnlyTargetPath(pos.targetPath, "'{% export %}'", makeErr);
				resolvedSegments = pos.targetPath.segments;
				endOff = pos.end;
				startOff = Math.max(pos.begin, pos.end - pos.targetPath.raw.length);
			} else {
				const inferred = resolveStaticTargetSegments(pos);
				const leafIdent = inferred?.[0];
				const dotParts = pos.rawExpr.trim().replace(/^\./, '').split('.');
				const rootIdent = dotParts[0] ?? '';
				if (
					inferred === null ||
					!leafIdent ||
					/^\d+$/.test(leafIdent) ||
					(dotParts.length === 1 && RESERVED_NON_EXPORT_ROOTS.has(rootIdent)) ||
					RESERVED_NON_EXPORT_ROOTS.has(leafIdent)
				) {
					throw makeErr(
						`Computed export expression '${pos.rawExpr}' requires an explicit 'as <ExportPath>' target (e.g. '{% export ${pos.rawExpr} as metrics.result %}').`,
					);
				}
				resolvedSegments = inferred;
				const relIdx = pos.rawExpr.lastIndexOf(leafIdent);
				startOff = pos.begin + (relIdx >= 0 ? relIdx : 0);
				endOff = startOff + leafIdent.length;
			}

			parsedEntries.push(
				Object.freeze({
					exprToken: pos.expr,
					rawExpr: pos.rawExpr,
					segments: resolvedSegments,
					canonicalPath: formatCanonicalExportPath(resolvedSegments),
					pathStartOffset: startOff,
					pathEndOffset: endOff,
					pathValidation: validateExportPath(resolvedSegments, 'export'),
				}),
			);
		}

		this.entries = Object.freeze(parsedEntries);
	}

	public *render(ctx: Context): Generator<unknown, void, unknown> {
		const targetState = readTemplateTargetState(ctx);
		for (const entry of this.entries) {
			const popOwner = pushUncertainSeedOwner(ctx, `assign:${entry.canonicalPath}`);
			let rawVal: unknown;
			try {
				rawVal = yield evalToken(entry.exprToken, ctx, false);
			} finally {
				popOwner();
			}
			if (!targetState) continue;
			const finalVal = isAnyUncertainDrop(rawVal)
				? stampExportedUncertainProvenance(
						rawVal,
						entry.canonicalPath,
						targetState.sourcePath,
					)
				: freezeExportedValue(rawVal);
			targetState.exportedValues.set(entry.canonicalPath, finalVal);
		}
	}

	public *arguments(): IterableIterator<ValueToken> {
		for (const entry of this.entries) {
			yield entry.exprToken;
		}
	}
}

/**
 * Scoped import tag `{% import <ExportPath> [as <VarPath>], ... %}` (`Exports and Imports.md` §1.2).
 */
export class RhizomeImportTag extends Tag {
	public readonly entries: readonly ParsedImportEntry[];

	public constructor(tagToken: TagToken, remainTokens: TopLevelToken[], liquid: Liquid) {
		super(tagToken, remainTokens, liquid);
		const argsBeginOffset = computeArgsBeginOffset(tagToken);
		const rootTokenizer = new Tokenizer(tagToken.args, this.liquid.options.operators);
		rootTokenizer.skipBlank();
		if (rootTokenizer.end()) {
			throw rootTokenizer.error(
				"'{% import %}' requires at least 1 <ExportPath> (e.g. '{% import project.finish %}').",
			);
		}

		const rawItems = splitTopLevelTagItems(tagToken.args);
		const parsedEntries: ParsedImportEntry[] = [];

		for (const item of rawItems) {
			const tokenizer = new Tokenizer(item.slice, this.liquid.options.operators);
			tokenizer.skipBlank();
			if (tokenizer.end()) {
				throw rootTokenizer.error("Empty argument in '{% import %}'.", item.relOffset);
			}

			const relStart = tokenizer.p;
			const parsedPath = parseTargetPathFromTokenizer(tokenizer);
			assertStaticOnlyTargetPath(parsedPath, "'{% import %}'", (m) =>
				rootTokenizer.error(m, item.relOffset + relStart),
			);
			const relEnd = tokenizer.p;
			const staticSegs = parsedPath.segments;
			const canonicalPath = formatCanonicalExportPath(staticSegs);
			const pathValidation = validateExportPath(staticSegs, 'import');

			tokenizer.skipBlank();
			let varSegments: readonly string[];
			if (!tokenizer.end()) {
				if (!AS_KEYWORD_RE.test(tokenizer.remaining())) {
					throw rootTokenizer.error(
						`Unexpected token ${tokenizer.snapshot()} in '{% import %}' (expected ',' or 'as <VarPath>').`,
						item.relOffset + tokenizer.p,
					);
				}
				tokenizer.advance(2);
				tokenizer.skipBlank();
				const aliasBegin = tokenizer.p;
				if (tokenizer.end()) {
					throw rootTokenizer.error(
						"Expected a local variable path after 'as' in '{% import %}'.",
						item.relOffset + aliasBegin,
					);
				}
				const parsedVarPath = parseTargetPathFromTokenizer(tokenizer);
				assertStaticOnlyTargetPath(parsedVarPath, "'{% import %}'", (m) =>
					rootTokenizer.error(m, item.relOffset + aliasBegin),
				);
				for (const vSeg of parsedVarPath.segments) {
					if (UNSAFE_EXPORT_PATH_SEGMENTS.has(vSeg)) {
						throw rootTokenizer.error(
							`Unsafe segment '${vSeg}' in '{% import %}' target.`,
							item.relOffset + aliasBegin,
						);
					}
				}
				const varRoot = parsedVarPath.segments[0] ?? '';
				if (varRoot.startsWith('@') || RESERVED_NON_EXPORT_ROOTS.has(varRoot)) {
					throw rootTokenizer.error(
						`Invalid local alias '${parsedVarPath.raw}' in '{% import %}'.`,
						item.relOffset + aliasBegin,
					);
				}
				tokenizer.skipBlank();
				if (!tokenizer.end()) {
					throw rootTokenizer.error(
						`Unexpected trailing token ${tokenizer.snapshot()} after 'as ${parsedVarPath.raw}' in '{% import %}'.`,
						item.relOffset + tokenizer.p,
					);
				}
				varSegments = parsedVarPath.segments;
			} else {
				const lastSeg = staticSegs[staticSegs.length - 1] ?? '';
				if (
					!PLAIN_LOCAL_IDENT_RE.test(lastSeg) ||
					RESERVED_NON_EXPORT_ROOTS.has(lastSeg) ||
					UNSAFE_EXPORT_PATH_SEGMENTS.has(lastSeg)
				) {
					throw rootTokenizer.error(
						`Import path '${canonicalPath}' ends with '${lastSeg}', which cannot bind directly as a local variable; add 'as <identifier>'.`,
						item.relOffset + relStart,
					);
				}
				varSegments = Object.freeze([lastSeg]);
			}

			parsedEntries.push(
				Object.freeze({
					segments: staticSegs,
					canonicalPath,
					varSegments,
					pathStartOffset: argsBeginOffset + item.relOffset + relStart,
					pathEndOffset: argsBeginOffset + item.relOffset + relEnd,
					pathValidation,
				}),
			);
		}

		this.entries = Object.freeze(parsedEntries);
	}

	public render(ctx: Context): void {
		const envObj = ctx.environments as Record<string, unknown> | undefined;
		const importTree =
			envObj && typeof envObj['@import'] === 'object' && envObj['@import'] !== null
				? (envObj['@import'] as Readonly<Record<string, unknown>>)
				: (Object.freeze(Object.create(null)) as Readonly<Record<string, unknown>>);
		const targetState = readTemplateTargetState(ctx);
		const bottom = ctx.bottom() as Record<string, unknown>;
		for (const entry of this.entries) {
			const resolved = resolveImportPathFromTree(
				importTree,
				entry.segments,
				(missingPath) => {
					targetState?.unresolvedImportPaths.add(missingPath);
				},
			);
			assignNestedVarPath(bottom, entry.varSegments, resolved);
		}
	}

	public *localScope(): IterableIterator<LocalIdentToken> {
		const seen = new Set<string>();
		for (const entry of this.entries) {
			const root = entry.varSegments[0];
			if (root && !seen.has(root)) {
				seen.add(root);
				yield buildLocalScopeIdentToken(root);
			}
		}
	}
}

export function registerExportImportTags(liquid: Liquid): void {
	liquid.registerTag('export', RhizomeExportTag);
	liquid.registerTag('import', RhizomeImportTag);
}
