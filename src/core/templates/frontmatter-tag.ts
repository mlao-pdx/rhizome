import {
	buildPropertiesViews,
	FORBIDDEN_KEYS,
	getMatchDocument,
	type NormalizedDocument,
	type SourceSpan,
} from '@core/search';
import {
	evalToken,
	type Context,
	type Liquid,
	Tag,
	type TagToken,
	type TopLevelToken,
	toPromise,
	TypeGuards,
	type ValueToken,
} from 'liquidjs';
import { offsetRangeToSourceSpan, type QueryTagBinding } from './query-tag';
import {
	MAX_TEMPLATE_OUTPUT_CHARS,
	measureSerializedFrontmatterCharsBounded,
} from './render-limits';
import { isArrayLiteralToken } from './rhizome-array-literal';
import { hasClassifierSegmentSubToken } from './liquid-4vl-tokens';
import {
	assertNoDirectionModifiers,
	parseArgListFromString,
	type ParsedPositionalArg,
	resolveDynamicLeafTargetSegmentsSync,
	resolveStaticTargetSegments,
} from './rhizome-arg-parser';
import { DurationLiteralToken, IsoDateLiteralToken } from './rhizome-operators';
import {
	isPlainRecord,
	overwriteDeepTargetValue,
	shallowClonePlainRecord,
} from './projection-evaluator';
import { TaggedTemplateDiagnosticError } from './target-tag';
import {
	applyFrontmatterMutation,
	readTemplateTargetState,
	serializeFrontmatterValue,
} from './template-target-state';
import {
	installTemporalTokenizerExtensions,
	TemporalDrop,
	unwrapLiquidValue,
} from './temporal-drop';
import type { TemplateDiagnostic } from './types';

function failFrontmatterArgs(
	issue: string,
	hint: string,
	span: SourceSpan,
	file: string | null,
): { readonly ok: false; readonly diagnostic: TemplateDiagnostic } {
	return {
		ok: false,
		diagnostic: Object.freeze({
			code: 'INVALID_FRONTMATTER_TAG_ARGS',
			severity: 'error',
			issue,
			hint,
			span,
			file,
		}),
	};
}

function isStaticScalarOrArrayToken(tok: ValueToken): boolean {
	if (
		TypeGuards.isQuotedToken(tok) ||
		TypeGuards.isNumberToken(tok) ||
		TypeGuards.isLiteralToken(tok) ||
		TypeGuards.isRangeToken(tok) ||
		isArrayLiteralToken(tok) ||
		tok instanceof DurationLiteralToken ||
		tok instanceof IsoDateLiteralToken
	) {
		return true;
	}
	if (
		TypeGuards.isPropertyAccessToken(tok) &&
		tok.variable === undefined &&
		tok.props.length === 1
	) {
		const onlyText = tok.props[0]?.getText() ?? '';
		// Bare `@today`, `@now`, `@vault`, `@tz`, `@language`, `@trigger` are scalars/temporals, not note records
		if (
			onlyText.startsWith('@') &&
			onlyText !== '@template' &&
			onlyText !== '@frontmatter' &&
			onlyText !== '@input' &&
			onlyText !== '@item'
		) {
			return true;
		}
	}
	return false;
}

/**
 * Parses and validates `<ArgList>` arguments for `{% frontmatter ... %}` at Pass 1.
 */
export function parseFrontmatterTagArgs(
	rawArgs: string,
	_liquid: Liquid,
	headerSpan: SourceSpan,
	file: string | null = null,
):
	| { readonly ok: true; readonly positional: readonly ParsedPositionalArg[] }
	| { readonly ok: false; readonly diagnostic: TemplateDiagnostic } {
	const trimmed = rawArgs.trim();
	if (trimmed.length === 0) {
		return failFrontmatterArgs(
			"Missing arguments in '{% frontmatter %}' tag.",
			"Pass record/note expressions or '<Expr> as <TargetPath>' projections, e.g., '{% frontmatter @template.tags, \"open\" as status %}'.",
			headerSpan,
			file,
		);
	}

	installTemporalTokenizerExtensions();
	try {
		const parsed = parseArgListFromString(trimmed, file ?? undefined);
		assertNoDirectionModifiers(parsed, "'{% frontmatter %}' tag", (m) => new Error(m));

		if (parsed.named.length > 0) {
			const firstNamed = parsed.named[0]!;
			return failFrontmatterArgs(
				`Named option syntax '${firstNamed.key}: ${firstNamed.rawExpr}' is not used in '{% frontmatter %}'.`,
				`Write '${firstNamed.rawExpr} as ${firstNamed.key}' instead of '${firstNamed.key}: ${firstNamed.rawExpr}'.`,
				headerSpan,
				file,
			);
		}

		if (parsed.positional.length === 0) {
			return failFrontmatterArgs(
				"Missing arguments in '{% frontmatter %}' tag.",
				"Pass at least one record/note or '<Expr> as <TargetPath>' projection.",
				headerSpan,
				file,
			);
		}

		for (const pos of parsed.positional) {
			if (pos.targetPath === null && hasClassifierSegmentSubToken(pos.expr)) {
				return failFrontmatterArgs(
					`Classifier selector '${pos.rawExpr}' in '{% frontmatter %}' requires 'as <key>'.`,
					`Specify an explicit target frontmatter key, e.g., '${pos.rawExpr} as value'.`,
					headerSpan,
					file,
				);
			}
			if (pos.targetPath === null && isStaticScalarOrArrayToken(pos.expr)) {
				return failFrontmatterArgs(
					`Literal or temporal expression '${pos.rawExpr}' in '{% frontmatter %}' requires 'as <key>'.`,
					`Specify a target frontmatter key, e.g., '${pos.rawExpr} as status'.`,
					headerSpan,
					file,
				);
			}
		}

		return { ok: true, positional: parsed.positional };
	} catch (err: unknown) {
		const msg = err instanceof Error ? err.message : String(err);
		return failFrontmatterArgs(
			msg.endsWith('.') ? msg : `${msg}.`,
			"Use '<Expr> [as <TargetPath>]' separated by commas (wrap filter pipelines in '(...)'), e.g., '{% frontmatter @today as created, \"open\" as status %}'.",
			headerSpan,
			file,
		);
	}
}

function mergeFrontmatterOnlyFromDocument(
	nextFrontmatter: Record<string, unknown>,
	clonedContainers: Set<Record<string, unknown>>,
	doc: NormalizedDocument,
): void {
	const fmAliases: string[] = [];
	const seenAliases = new Set<string>();
	for (let i = 0; i + 2 < doc.aliasLocationTuples.length; i += 3) {
		if (doc.aliasLocationTuples[i + 1] === 'frontmatter') {
			const alias = doc.aliasLocationTuples[i]!;
			if (!seenAliases.has(alias)) {
				seenAliases.add(alias);
				fmAliases.push(alias);
			}
		}
	}
	if (fmAliases.length > 0) {
		overwriteDeepTargetValue(nextFrontmatter, clonedContainers, ['aliases'], fmAliases);
	}

	const fmTags: string[] = [];
	const seenTags = new Set<string>();
	for (let i = 0; i + 2 < doc.tagLocationTuples.length; i += 3) {
		if (doc.tagLocationTuples[i + 1] === 'frontmatter') {
			const tag = doc.tagLocationTuples[i]!;
			if (!seenTags.has(tag)) {
				seenTags.add(tag);
				fmTags.push(tag);
			}
		}
	}
	if (fmTags.length > 0) {
		overwriteDeepTargetValue(nextFrontmatter, clonedContainers, ['tags'], fmTags);
	}

	if (doc.cssclasses.length > 0) {
		overwriteDeepTargetValue(
			nextFrontmatter,
			clonedContainers,
			['cssclasses'],
			[...doc.cssclasses],
		);
	}

	const fmOccs = doc.propertyOccurrences.filter((occ) => occ.source === 'frontmatter');
	if (fmOccs.length > 0) {
		const { properties } = buildPropertiesViews(fmOccs);
		mergeRecordIntoFrontmatter(nextFrontmatter, clonedContainers, properties);
	}
}

function mergeRecordIntoFrontmatter(
	nextFrontmatter: Record<string, unknown>,
	clonedContainers: Set<Record<string, unknown>>,
	recordSource: Readonly<Record<string, unknown>>,
): void {
	for (const key of Object.keys(recordSource)) {
		if (FORBIDDEN_KEYS.has(key) || key.startsWith('@')) continue;
		const serialized = serializeFrontmatterValue(recordSource[key]);
		overwriteDeepTargetValue(nextFrontmatter, clonedContainers, [key], serialized);
	}
}

/**
 * Registers the `{% frontmatter <ArgList> %}` tag on `liquid`.
 */
export function registerFrontmatterTag(liquid: Liquid, getBinding: () => QueryTagBinding): void {
	class FrontmatterTag extends Tag {
		public readonly positional: readonly ParsedPositionalArg[] | null;
		private readonly headerSpan: SourceSpan;
		private readonly externalFile: string | null;

		public constructor(
			tagToken: TagToken,
			remainTokens: TopLevelToken[],
			liquidInstance: Liquid,
		) {
			super(tagToken, remainTokens, liquidInstance);

			const { env, originalSource } = getBinding();
			const externalFile =
				typeof tagToken.file === 'string' && tagToken.file.trim().length > 0
					? tagToken.file.trim()
					: null;
			const source =
				(externalFile !== null ? env.fileSources.get(externalFile) : originalSource) ??
				tagToken.input;
			const headerSpan = offsetRangeToSourceSpan(source, tagToken.begin, tagToken.end);

			this.headerSpan = headerSpan;
			this.externalFile = externalFile;

			const parsed = parseFrontmatterTagArgs(
				tagToken.args,
				liquidInstance,
				headerSpan,
				externalFile,
			);
			if (parsed.ok) {
				this.positional = parsed.positional;
			} else {
				this.positional = null;
				env.diagnostics.push(parsed.diagnostic);
			}
		}

		public async render(ctx: Context): Promise<void> {
			if (this.positional === null) {
				return;
			}

			const state = readTemplateTargetState(ctx);
			if (state === null) {
				return;
			}

			const nextFrontmatter = shallowClonePlainRecord(state.frontmatterRaw);
			const clonedContainers = new Set<Record<string, unknown>>([nextFrontmatter]);

			for (const pos of this.positional) {
				let rawVal: unknown;
				try {
					rawVal = await toPromise(evalToken(pos.expr, ctx));
				} catch (err: unknown) {
					const msg = err instanceof Error ? err.message : String(err);
					throw new TaggedTemplateDiagnosticError(
						Object.freeze({
							code: 'TEMPLATE_RENDER_ERROR',
							severity: 'error',
							issue: msg.endsWith('.') ? msg : `${msg}.`,
							hint: "Verify the expressions inside '{% frontmatter %}'.",
							span: this.headerSpan,
							file: this.externalFile,
						}),
					);
				}

				if (pos.targetPath !== null) {
					const serialized = serializeFrontmatterValue(rawVal);
					overwriteDeepTargetValue(
						nextFrontmatter,
						clonedContainers,
						pos.targetPath.segments,
						serialized,
					);
					continue;
				}

				const unwrapped = unwrapLiquidValue(rawVal);
				const implicitLeaf =
					resolveStaticTargetSegments(pos) ??
					resolveDynamicLeafTargetSegmentsSync(pos, ctx);

				if (
					isPlainRecord(unwrapped) &&
					!(unwrapped instanceof TemporalDrop) &&
					!(unwrapped instanceof Date)
				) {
					const matchedDoc = getMatchDocument(unwrapped);
					if (matchedDoc !== undefined) {
						mergeFrontmatterOnlyFromDocument(
							nextFrontmatter,
							clonedContainers,
							matchedDoc,
						);
					} else if (
						'file' in unwrapped &&
						'properties' in unwrapped &&
						isPlainRecord(unwrapped.properties) &&
						'tags' in unwrapped &&
						Array.isArray(unwrapped.tags)
					) {
						mergeRecordIntoFrontmatter(
							nextFrontmatter,
							clonedContainers,
							unwrapped.properties,
						);
					} else {
						mergeRecordIntoFrontmatter(nextFrontmatter, clonedContainers, unwrapped);
					}
					continue;
				}

				if (implicitLeaf !== null) {
					const serialized = serializeFrontmatterValue(rawVal);
					overwriteDeepTargetValue(
						nextFrontmatter,
						clonedContainers,
						implicitLeaf,
						serialized,
					);
					continue;
				}

				throw new TaggedTemplateDiagnosticError(
					Object.freeze({
						code: 'INVALID_FRONTMATTER_TAG_ARGS',
						severity: 'error',
						issue: `Expression '${pos.rawExpr}' in '{% frontmatter %}' did not evaluate to a note/record and has no target key.`,
						hint: `Add 'as <key>' to project a scalar or array value, e.g., '${pos.rawExpr} as my_field'.`,
						span: this.headerSpan,
						file: this.externalFile,
					}),
				);
			}

			try {
				measureSerializedFrontmatterCharsBounded(
					nextFrontmatter,
					MAX_TEMPLATE_OUTPUT_CHARS,
				);
			} catch (err: unknown) {
				const msg = err instanceof Error ? err.message : String(err);
				const customHint = (err as { hint?: unknown }).hint;
				throw new TaggedTemplateDiagnosticError(
					Object.freeze({
						code: 'TEMPLATE_RENDER_ERROR',
						severity: 'error',
						issue: msg.endsWith('.') ? msg : `${msg}.`,
						hint:
							typeof customHint === 'string' && customHint.length > 0
								? customHint
								: "Reduce the size of values staged via '{% frontmatter %}'.",
						span: this.headerSpan,
						file: this.externalFile,
					}),
				);
			}

			applyFrontmatterMutation(state, nextFrontmatter);
		}

		public *arguments(): IterableIterator<ValueToken> {
			if (this.positional !== null) {
				for (const pos of this.positional) {
					yield pos.expr;
				}
			}
		}
	}

	liquid.registerTag('frontmatter', FrontmatterTag);
}
