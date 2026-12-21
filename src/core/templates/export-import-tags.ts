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
	TypeGuards,
} from 'liquidjs';
import { freezeExportedValue, resolveImportPathFromTree } from './export-conflict-sentinel';
import {
	assignNestedVarPath,
	computeArgsBeginOffset,
	findTopLevelTrailingAsIndex,
	type ParsedExportEntry,
	type ParsedImportEntry,
	splitTopLevelTagItems,
} from './export-import-tag-args';
import { parseTargetPathFromTokenizer } from './rhizome-arg-parser';
import { readTemplateTargetState } from './template-target-state';
import { pushUncertainSeedOwner } from './uncertain-liquid-tokens';

export type { ParsedExportEntry, ParsedImportEntry };

const PLAIN_LOCAL_IDENT_RE = /^[\p{L}_][\p{L}\p{N}_-]*$/u;
const SIMPLE_OMITTED_AS_PATH_RE =
	/^(?:\.[\p{L}_][\p{L}\p{N}_-]*(?:\.[\p{L}_][\p{L}\p{N}_-]*)*|[\p{L}_][\p{L}\p{N}_-]*(?:\.[\p{L}_][\p{L}\p{N}_-]*)*)$/u;
const AS_KEYWORD_RE = /^as(?![\p{L}\p{N}_-])/u;
const TRAILING_DIRECTION_RE = /\s+(asc|desc)\s*$/i;

/**
 * Silent declaration tag `{% export <Expr> [as <ExportPath>], ... %}` (`Exports and Imports.md` §1.1).
 */
export class RhizomeExportTag extends Tag {
	public readonly entries: readonly ParsedExportEntry[];

	public constructor(tagToken: TagToken, remainTokens: TopLevelToken[], liquid: Liquid) {
		super(tagToken, remainTokens, liquid);
		const argsBeginOffset = computeArgsBeginOffset(tagToken);
		const rootTokenizer = new Tokenizer(tagToken.args, this.liquid.options.operators);
		rootTokenizer.skipBlank();
		if (rootTokenizer.end()) {
			throw rootTokenizer.error(
				"'{% export %}' requires at least 1 expression (e.g. '{% export sprintEnd as project.sprintEnd %}').",
			);
		}
		const createErr = (msg: string, relPos = 0): Error => rootTokenizer.error(msg, relPos);

		const rawItems = splitTopLevelTagItems(tagToken.args);
		const parsedEntries: ParsedExportEntry[] = [];

		for (const item of rawItems) {
			const trimmedItem = item.slice.trim();
			if (trimmedItem.length === 0) {
				throw createErr("Empty argument in '{% export %}'.", item.relOffset);
			}
			const dirMatch = TRAILING_DIRECTION_RE.exec(trimmedItem);
			if (dirMatch) {
				throw createErr(
					`Direction modifier '${dirMatch[1]}' is not allowed in '{% export %}'.`,
					item.relOffset,
				);
			}
			const asIdx = findTopLevelTrailingAsIndex(item.slice);
			let exprSlice: string;
			let resolvedSegments: readonly string[];
			let startOff: number;
			let endOff: number;

			if (asIdx !== -1) {
				exprSlice = item.slice.slice(0, asIdx);
				if (exprSlice.trim().length === 0) {
					throw createErr(
						"Missing value expression before 'as' in '{% export %}'.",
						item.relOffset + asIdx,
					);
				}
				const pathTok = new Tokenizer(
					item.slice,
					this.liquid.options.operators,
					tagToken.file,
				);
				pathTok.p = asIdx + 2;
				pathTok.skipBlank();
				const relTargetStart = pathTok.p;
				const parsedTarget = parseTargetPathFromTokenizer(pathTok);
				const relTargetEnd = pathTok.p;
				pathTok.skipBlank();
				if (!pathTok.end()) {
					throw createErr(
						`Unexpected trailing token ${pathTok.snapshot()} after 'as ${parsedTarget.raw}' in '{% export %}'.`,
						item.relOffset + pathTok.p,
					);
				}
				resolvedSegments = parsedTarget.segments;
				startOff = argsBeginOffset + item.relOffset + relTargetStart;
				endOff = argsBeginOffset + item.relOffset + relTargetEnd;
			} else {
				exprSlice = item.slice;
				const trimmedExpr = exprSlice.trim();
				if (!SIMPLE_OMITTED_AS_PATH_RE.test(trimmedExpr)) {
					throw createErr(
						`Computed export expression '${trimmedExpr}' requires an explicit 'as <ExportPath>' target (e.g. '{% export ${trimmedExpr} as metrics.result %}').`,
						item.relOffset,
					);
				}
				const dotParts = trimmedExpr.replace(/^\./, '').split('.');
				const rootIdent = dotParts[0]!;
				const leafIdent = dotParts[dotParts.length - 1]!;
				if (
					(dotParts.length === 1 && RESERVED_NON_EXPORT_ROOTS.has(rootIdent)) ||
					RESERVED_NON_EXPORT_ROOTS.has(leafIdent)
				) {
					throw createErr(
						`Computed or reserved export expression '${trimmedExpr}' requires an explicit 'as <ExportPath>' target.`,
						item.relOffset,
					);
				}
				resolvedSegments = Object.freeze([leafIdent]);
				const relIdx = item.slice.lastIndexOf(leafIdent);
				startOff = argsBeginOffset + item.relOffset + (relIdx >= 0 ? relIdx : 0);
				endOff = startOff + leafIdent.length;
			}

			const exprTok = new Tokenizer(exprSlice, this.liquid.options.operators, tagToken.file);
			exprTok.skipBlank();
			const parsedValue = exprTok.readFilteredValue();
			exprTok.skipBlank();
			if (!parsedValue || !exprTok.end()) {
				throw createErr(
					`Invalid export value expression '${exprSlice.trim()}' in '{% export %}'.`,
					item.relOffset + exprTok.p,
				);
			}
			if (
				asIdx === -1 &&
				TypeGuards.isFilteredValueToken(parsedValue) &&
				Array.isArray(parsedValue.filters) &&
				parsedValue.filters.length > 0
			) {
				throw createErr(
					`Filtered export expression '${exprSlice.trim()}' requires an explicit 'as <ExportPath>' target.`,
					item.relOffset,
				);
			}

			parsedEntries.push(
				Object.freeze({
					exprToken: parsedValue,
					rawExpr: exprSlice.trim(),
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
}

export function registerExportImportTags(liquid: Liquid): void {
	liquid.registerTag('export', RhizomeExportTag);
	liquid.registerTag('import', RhizomeImportTag);
}
