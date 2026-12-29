import {
	Tag,
	type Context,
	type Liquid,
	type TagToken,
	type TopLevelToken,
	type ValueToken,
} from 'liquidjs';
import { isPathInPartialsOrLayoutsFolder } from './partial-layout-block';
import { offsetRangeToSourceSpan, type QueryTagBinding } from './query-tag';
import { readTemplateTargetState } from './template-target-state';
import { installTemporalTokenizerExtensions } from './temporal-drop';
import {
	buildLocalScopeIdentToken,
	evaluateAndWriteToBottomScope,
	type LocalIdentToken,
	type ParsedVarPathBinding,
	parseVarPathBindingsFromTokenizer,
} from './var-path-tag-args';

function resolveTagSource(
	tagToken: TagToken,
	binding: QueryTagBinding,
	externalFile: string | null,
): string {
	return (
		(externalFile !== null
			? binding.env.fileSources.get(externalFile)
			: binding.originalSource) ?? tagToken.input
	);
}

/**
 * Registers `{% assign <Expr> [as <VarPath>], ... %}` on `liquid`.
 */
export function registerRhizomeAssignTag(liquid: Liquid, getBinding: () => QueryTagBinding): void {
	class RhizomeAssignTag extends Tag {
		public readonly entries: readonly ParsedVarPathBinding[];
		private readonly localIdentTokens: readonly LocalIdentToken[];

		public constructor(token: TagToken, remainTokens: TopLevelToken[], liq: Liquid) {
			super(token, remainTokens, liq);
			installTemporalTokenizerExtensions();
			const binding = getBinding();
			const externalFile =
				typeof token.file === 'string' && token.file.trim().length > 0
					? token.file.trim()
					: null;
			const source = resolveTagSource(token, binding, externalFile);
			this.entries = parseVarPathBindingsFromTokenizer(this.tokenizer, source, 'assign', {
				minBindings: 1,
			});

			const seenRoots = new Set<string>();
			const idents: LocalIdentToken[] = [];
			for (const entry of this.entries) {
				const root = entry.staticSegments?.[0] ?? entry.pos.targetPath?.segments[0];
				if (root && !seenRoots.has(root)) {
					seenRoots.add(root);
					idents.push(buildLocalScopeIdentToken(root));
				}
			}
			this.localIdentTokens = Object.freeze(idents);
		}

		public *render(ctx: Context): Generator<unknown, void, unknown> {
			const state = readTemplateTargetState(ctx);
			const hostPath =
				state?.sourcePath && state.sourcePath.length > 0 ? state.sourcePath : null;
			yield* evaluateAndWriteToBottomScope(this.entries, ctx, hostPath);
		}

		public *arguments(): IterableIterator<ValueToken> {
			for (const entry of this.entries) {
				yield entry.expr;
				if (entry.pos.targetPath !== null) {
					for (const part of entry.pos.targetPath.parts) {
						if (part.kind === 'dynamic') yield part.expr;
					}
				}
			}
		}

		public *localScope(): IterableIterator<LocalIdentToken> {
			for (const ident of this.localIdentTokens) {
				yield ident;
			}
		}
	}

	liquid.registerTag('assign', RhizomeAssignTag);
}

/**
 * Registers `{% mock <Expr> [as <VarPath>], ... %}` on `liquid`:
 * - Restricted in Pass 1 strictly to `.md` files in `partialsFolder` and `layoutsFolder`.
 * - Executes in Pass 2 strictly when the partial or layout itself is rendered standalone
 *   (`externalFile === null` in reactive preview or `CollectTemplateInputs` `previewMode`).
 * - Pure 0-character, 0-allocation no-op whenever invoked via `{% render %}` or `{% layout %}`.
 * - Deliberately omits `localScope()` so static analyzers treat mocked `<VarPath>`s as expected inputs.
 */
export function registerRhizomeMockTag(liquid: Liquid, getBinding: () => QueryTagBinding): void {
	class RhizomeMockTag extends Tag {
		public readonly entries: readonly ParsedVarPathBinding[];
		private readonly externalFile: string | null;

		public constructor(token: TagToken, remainTokens: TopLevelToken[], liq: Liquid) {
			super(token, remainTokens, liq);
			installTemporalTokenizerExtensions();
			const binding = getBinding();
			const externalFile =
				typeof token.file === 'string' && token.file.trim().length > 0
					? token.file.trim()
					: null;
			this.externalFile = externalFile;
			const source = resolveTagSource(token, binding, externalFile);

			if (
				externalFile === null &&
				!isPathInPartialsOrLayoutsFolder(binding.sourcePath, binding.folders)
			) {
				this.entries = Object.freeze([]);
				const span = offsetRangeToSourceSpan(source, token.begin, token.end);
				binding.env.diagnostics.push(
					Object.freeze({
						code: 'TEMPLATE_SYNTAX_ERROR',
						severity: 'error',
						issue: "'{% mock %}' is only allowed inside partial and layout files ('partials/' and 'layouts/').",
						hint: "Use '{% assign <Expr> [as <VarPath>] %}' for local variables, or run 'Collect template inputs' to preview interactive template prompts.",
						span,
						file: null,
					}),
				);
				return;
			}

			this.entries = parseVarPathBindingsFromTokenizer(this.tokenizer, source, 'mock', {
				minBindings: 1,
			});
		}

		public render(ctx: Context): Generator<unknown, void, unknown> | undefined {
			if (this.externalFile !== null || this.entries.length === 0) return undefined;
			const state = readTemplateTargetState(ctx);
			if (state === null || (!state.isReactive && !state.previewMode)) return undefined;
			const inPartialOrLayout = isPathInPartialsOrLayoutsFolder(state.sourcePath, {
				...(state.rhizomeFolder !== null ? { rhizomeFolder: state.rhizomeFolder } : {}),
				...(state.configDir !== null ? { configDir: state.configDir } : {}),
			});
			if (!inPartialOrLayout) return undefined;

			const hostPath = state.sourcePath.length > 0 ? state.sourcePath : null;
			return evaluateAndWriteToBottomScope(this.entries, ctx, hostPath);
		}

		public *arguments(): IterableIterator<ValueToken> {
			for (const entry of this.entries) {
				yield entry.expr;
				if (entry.pos.targetPath !== null) {
					for (const part of entry.pos.targetPath.parts) {
						if (part.kind === 'dynamic') yield part.expr;
					}
				}
			}
		}
	}

	liquid.registerTag('mock', RhizomeMockTag);
}
