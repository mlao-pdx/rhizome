import type { Context, Liquid } from 'liquidjs';
import {
	applyStage3InlineAndSignetTransforms,
	applyStage5And6Finalization,
	collectLiquidRawRanges,
} from './content-inline-transforms';
import {
	EMPTY_EXCLUDE_SET,
	type ParsedExcludeSet,
	type ParsedSectionSelector,
	parseExcludeRulesValue,
	parseSectionSelector,
} from './content-rules';
import {
	applyStage2BlockTransforms,
	applyTextEdits,
	slicePositiveSection,
	stripLeadingFrontmatter,
	type TextEdit,
} from './content-sections';
import {
	getFilterContext,
	isPlainRecord,
	type LiquidFilterThis,
	overwriteDeepTargetValue,
	shallowClonePlainRecord,
} from './projection-evaluator';
import { checkFilterOutputSize, checkFilterRenderLimit } from './render-limits';
import { EMPTY_PARSED_ARG_LIST, markLazyFilter, type ParsedArgList } from './rhizome-arg-parser';
import { evalExprOuterSync, evalExprWithItemSync } from './rhizome-context-scope';
import {
	isReactiveTemplateContext,
	readActiveRenderBudget,
	readTemplateTargetState,
	recordContentReadPath,
	recordTemplateRuntimeDiagnostic,
	type TemplateTargetState,
} from './template-target-state';
import {
	readContextHeadingLevel,
	readContextTemporalMeta,
	unwrapLiquidValue,
} from './temporal-drop';
import {
	type ContentPort,
	isRawNormalizedDocument,
	projectVaultQueryMatch,
	type TemplatePlatformFlags,
	type TemplateRuntimeContext,
} from './types';
import { scanUnifiedMarkdown, type TextRange } from '@core/scanner';

export const MAX_CONTENT_TRANSCLUSION_DEPTH = 5;

const BLOCK_ID_SUBPATH_RE = /^[A-Za-z0-9-]+$/;
const EXTERNAL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;

function canonicalSelectorKey(selector: ParsedSectionSelector): string {
	if (selector.kind === 'whole') return '';
	if (selector.kind === 'block') return `^${selector.id.toLowerCase()}`;
	return `#${selector.path.map((p) => p.toLowerCase()).join('#')}`;
}

function overlapsSorted(from: number, to: number, ranges: readonly TextRange[]): boolean {
	for (const r of ranges) {
		if (r.to <= from) continue;
		if (r.from >= to) break;
		return true;
	}
	return false;
}

function extractNotePathFromInput(
	val: unknown,
	callerSourcePath: string,
	contentPort: ContentPort | undefined,
): { readonly path: string | null; readonly matchObj: object | null } {
	const u = unwrapLiquidValue(val);
	if (u === null || u === undefined) return { path: null, matchObj: null };
	if (typeof u === 'string') {
		const trimmed = u.trim();
		if (trimmed.length === 0) return { path: null, matchObj: null };
		const resolved = contentPort?.resolveMarkdownLink(trimmed, callerSourcePath);
		if (
			resolved &&
			!resolved.isNonMarkdownAsset &&
			resolved.path.toLowerCase().endsWith('.md')
		) {
			return { path: resolved.path, matchObj: null };
		}
		const normalized = trimmed.toLowerCase().endsWith('.md') ? trimmed : `${trimmed}.md`;
		return { path: normalized, matchObj: null };
	}
	if (isRawNormalizedDocument(u)) {
		const projected = projectVaultQueryMatch(u);
		return { path: u.file.path || null, matchObj: projected };
	}
	if (isPlainRecord(u)) {
		const fileField = u.file;
		if (
			isPlainRecord(fileField) &&
			typeof fileField.path === 'string' &&
			fileField.path.length > 0
		) {
			return { path: fileField.path, matchObj: u };
		}
		if (typeof u.path === 'string' && u.path.length > 0) {
			return { path: u.path, matchObj: null };
		}
	}
	return { path: null, matchObj: null };
}

interface ContentPipelineEnv {
	readonly filterThis: LiquidFilterThis | void;
	readonly ctx: Context;
	readonly targetState: TemplateTargetState | null;
	readonly contentPort: ContentPort | undefined;
	readonly isReactive: boolean;
	readonly maxOutputChars: number;
	readonly ambientHeadingLevel: number;
	readonly callerSourcePath: string;
	readonly exclude: ParsedExcludeSet;
	readonly transclude: boolean;
	readonly noteMemo: Map<string, Promise<string | null>>;
	readonly hostMemo: Map<string, Promise<object | null>>;
}

function readNoteCached(env: ContentPipelineEnv, vaultPath: string): Promise<string | null> {
	recordContentReadPath(env.targetState, vaultPath);
	const existing = env.noteMemo.get(vaultPath);
	if (existing !== undefined) return existing;
	const p = Promise.resolve(
		env.contentPort ? env.contentPort.readNoteContent(vaultPath) : null,
	).then((raw) => {
		checkFilterRenderLimit(env.filterThis);
		return typeof raw === 'string' ? raw : null;
	});
	env.noteMemo.set(vaultPath, p);
	return p;
}

function resolveHostMatchCached(
	env: ContentPipelineEnv,
	vaultPath: string,
): Promise<object | null> {
	const existing = env.hostMemo.get(vaultPath);
	if (existing !== undefined) return existing;
	const p = Promise.resolve(
		env.contentPort?.resolveNoteHostMatch
			? env.contentPort.resolveNoteHostMatch(vaultPath)
			: null,
	).then((raw) => {
		if (!raw || typeof raw !== 'object') return null;
		return isRawNormalizedDocument(raw)
			? projectVaultQueryMatch(
					raw,
					raw.backlinks,
					env.targetState?.resolveTreeOrderRank?.(raw.file.path) ?? null,
				)
			: raw;
	});
	env.hostMemo.set(vaultPath, p);
	return p;
}

function buildChildInlineRuntimeContext(
	env: ContentPipelineEnv,
	sourcePath: string,
): TemplateRuntimeContext {
	const { timeZone, referenceTimeMs } = readContextTemporalMeta(env.ctx);
	const root = env.targetState?.rootRecord;
	const vault = typeof root?.['@vault'] === 'string' ? root['@vault'] : undefined;
	const language = typeof root?.['@language'] === 'string' ? root['@language'] : undefined;
	const platform = isPlainRecord(root?.['@platform'])
		? (root['@platform'] as Partial<TemplatePlatformFlags>)
		: undefined;
	return {
		sourcePath,
		referenceTimeMs,
		timeZone,
		...(vault !== undefined ? { vault } : {}),
		...(language !== undefined ? { language } : {}),
		...(platform !== undefined ? { platform } : {}),
		trigger: env.targetState?.trigger ?? 'dynamicCodeblock',
		hostPinned: true,
		isReactive: env.isReactive,
		renderBudget: readActiveRenderBudget(env.ctx).kind,
		...(env.targetState?.resolvedConfig !== undefined
			? { resolvedConfig: env.targetState.resolvedConfig }
			: {}),
		configDir: env.targetState?.configDir ?? null,
		rhizomeFolder: env.targetState?.rhizomeFolder ?? null,
		...(env.targetState?.iconPort !== undefined ? { iconPort: env.targetState.iconPort } : {}),
	};
}

function parseEmbedSubpathSelector(rawSubpath: string): ParsedSectionSelector | null {
	if (rawSubpath.length === 0) return { kind: 'whole' };
	if (rawSubpath.startsWith('^')) {
		const id = rawSubpath.slice(1).trim();
		return BLOCK_ID_SUBPATH_RE.test(id) ? { kind: 'block', id } : null;
	}
	const parts = rawSubpath
		.split('#')
		.map((s) => s.trim())
		.filter((s) => s.length > 0);
	return parts.length > 0 ? { kind: 'heading', path: parts } : { kind: 'whole' };
}

async function extractStages1To4(
	env: ContentPipelineEnv,
	vaultPath: string,
	selector: ParsedSectionSelector,
	depth: number,
	ancestors: Set<string>,
): Promise<string> {
	checkFilterRenderLimit(env.filterThis);
	const rawNote = await readNoteCached(env, vaultPath);
	if (rawNote === null || rawNote.length === 0) return '';

	const bodyText = stripLeadingFrontmatter(rawNote);
	const sliced = slicePositiveSection(bodyText, selector);
	if (sliced.length === 0) return '';

	const stage2 = applyStage2BlockTransforms(sliced, {
		exclude: env.exclude,
		isReactive: env.isReactive,
		sourcePath: vaultPath,
		configDir: env.targetState?.configDir ?? null,
	});
	if (stage2.length === 0) return '';

	const stage3 = await applyStage3InlineAndSignetTransforms(stage2, {
		exclude: env.exclude,
		sourcePath: vaultPath,
		resolveSourceHostMatch: () => resolveHostMatchCached(env, vaultPath),
		inlineRuntimeContext: buildChildInlineRuntimeContext(env, vaultPath),
		targetState: env.targetState,
	});
	if (stage3.length === 0 || !env.transclude || env.exclude.embeds || !stage3.includes('![[')) {
		return stage3;
	}

	const scan = scanUnifiedMarkdown(stage3);
	const prot: TextRange[] = [
		...scan.excludedRanges.map((r) => ({ from: r.from, to: r.to })),
		...scan.inlineComments.map((c) => ({ from: c.from, to: c.to })),
	];
	for (const hm of stage3.matchAll(/<!--[\s\S]*?-->/g)) {
		const hIdx = hm.index ?? 0;
		prot.push({ from: hIdx, to: hIdx + hm[0].length });
	}
	prot.sort((a, b) => a.from - b.from || a.to - b.to);
	const rawBlocks = collectLiquidRawRanges(stage3, prot);
	const allProtected = [...prot, ...rawBlocks].sort((a, b) => a.from - b.from || a.to - b.to);

	const edits: TextEdit[] = [];
	for (const em of stage3.matchAll(/!\[\[([^[\]\r\n]+)\]\]/g)) {
		const eFrom = em.index ?? 0;
		const eTo = eFrom + em[0].length;
		if (overlapsSorted(eFrom, eTo, allProtected)) continue;

		const inner = em[1]!;
		const targetAndSub = inner.split(/\\?\|/)[0]!.trim();
		const hashIdx = targetAndSub.indexOf('#');
		const rawLinkpath = (hashIdx === -1 ? targetAndSub : targetAndSub.slice(0, hashIdx)).trim();
		const rawSubpath = hashIdx === -1 ? '' : targetAndSub.slice(hashIdx + 1).trim();
		if (EXTERNAL_SCHEME_RE.test(rawLinkpath)) continue;

		let resolvedPath: string | null = null;
		if (rawLinkpath.length === 0) {
			resolvedPath = vaultPath.length > 0 ? vaultPath : null;
		} else if (env.contentPort) {
			const resolved = env.contentPort.resolveMarkdownLink(rawLinkpath, vaultPath);
			if (resolved === null) {
				if (
					!/\.[a-z0-9]{1,8}$/i.test(rawLinkpath) ||
					rawLinkpath.toLowerCase().endsWith('.md')
				) {
					const probe = rawLinkpath.toLowerCase().endsWith('.md')
						? rawLinkpath
						: `${rawLinkpath}.md`;
					recordContentReadPath(env.targetState, probe);
				}
				continue;
			}
			if (resolved.isNonMarkdownAsset || !resolved.path.toLowerCase().endsWith('.md')) {
				continue;
			}
			resolvedPath = resolved.path;
		}
		if (resolvedPath === null) continue;

		const childSelector = parseEmbedSubpathSelector(rawSubpath);
		if (childSelector === null) {
			edits.push({ from: eFrom, to: eTo, replacement: '' });
			continue;
		}

		const visitKey = `${resolvedPath}\0${canonicalSelectorKey(childSelector)}`;
		if (ancestors.has(visitKey)) {
			recordTemplateRuntimeDiagnostic(env.targetState, {
				code: 'CONTENT_TRANSCLUSION_WARNING',
				severity: 'warning',
				issue: `Skipped circular Markdown transclusion '![[${inner}]]' (-> '${resolvedPath}') in '| content'.`,
				hint: "Break the transclusion cycle between the notes, or pass 'transclude: false' to preserve raw '![[...]]' embeds.",
				span: null,
				file: vaultPath || null,
			});
			edits.push({ from: eFrom, to: eTo, replacement: '' });
			continue;
		}

		if (depth + 1 > MAX_CONTENT_TRANSCLUSION_DEPTH) {
			recordTemplateRuntimeDiagnostic(env.targetState, {
				code: 'CONTENT_TRANSCLUSION_WARNING',
				severity: 'warning',
				issue: `Skipped Markdown transclusion '![[${inner}]]' beyond maximum depth (${String(MAX_CONTENT_TRANSCLUSION_DEPTH)}) in '| content'.`,
				hint: "Flatten deeply nested note embeds (maximum depth is 5), or pass 'transclude: false' to preserve raw '![[...]]' embeds.",
				span: null,
				file: vaultPath || null,
			});
			edits.push({ from: eFrom, to: eTo, replacement: '' });
			continue;
		}

		ancestors.add(visitKey);
		let inlined: string;
		try {
			inlined = await extractStages1To4(
				env,
				resolvedPath,
				childSelector,
				depth + 1,
				ancestors,
			);
		} finally {
			ancestors.delete(visitKey);
		}
		checkFilterOutputSize(inlined.length, env.maxOutputChars);
		edits.push({ from: eFrom, to: eTo, replacement: inlined });
	}

	return applyTextEdits(stage3, edits);
}

async function extractCompleteSelectorUnit(
	env: ContentPipelineEnv,
	vaultPath: string,
	selector: ParsedSectionSelector,
): Promise<string> {
	const rootKey = `${vaultPath}\0${canonicalSelectorKey(selector)}`;
	const ancestors = new Set<string>([rootKey]);
	const assembled = await extractStages1To4(env, vaultPath, selector, 0, ancestors);
	const finalized = applyStage5And6Finalization(assembled, {
		ambientHeadingLevel: env.ambientHeadingLevel,
		regexes: env.exclude.regexes,
	});
	checkFilterOutputSize(finalized.length, env.maxOutputChars);
	return finalized;
}

function evalRuntimeSelector(rawVal: unknown): ParsedSectionSelector | null {
	const u = unwrapLiquidValue(rawVal);
	if (u === null || u === undefined) return null;
	if (typeof u !== 'string') {
		throw new Error(
			`Section expression in '| content' must evaluate to a string (e.g. "*", "Section", or "^block-id").`,
		);
	}
	return parseSectionSelector(u, (msg) => new Error(msg));
}

/**
 * Asynchronous Pass 2 `| content` filter implementation.
 */
export const contentFilter = markLazyFilter(async function contentFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): Promise<unknown> {
	const ctx = getFilterContext(this);
	const targetState = readTemplateTargetState(ctx);
	const activeBudget = readActiveRenderBudget(ctx);
	const isReactive = isReactiveTemplateContext(ctx);
	const unwrapped = unwrapLiquidValue(input);

	let exclude: ParsedExcludeSet = EMPTY_EXCLUDE_SET;
	let transclude = true;
	for (const nam of args.named) {
		const val = unwrapLiquidValue(evalExprOuterSync(nam.expr, ctx));
		if (nam.key === 'exclude') {
			exclude = parseExcludeRulesValue(val, (msg) => new Error(msg));
		} else if (nam.key === 'transclude') {
			if (val !== null && val !== undefined && typeof val !== 'boolean') {
				throw new Error(
					`Option 'transclude:' in '| content' expects a boolean (true or false).`,
				);
			}
			if (typeof val === 'boolean') {
				transclude = val;
			}
		}
	}

	const isEnrichment =
		args.positional.length > 0 && args.positional.every((p) => p.targetPath !== null);
	if (unwrapped === null || unwrapped === undefined) {
		return isEnrichment ? null : '';
	}

	const callerSourcePath = targetState?.sourcePath ?? '';
	const env: ContentPipelineEnv = {
		filterThis: this,
		ctx,
		targetState,
		contentPort: targetState?.contentPort,
		isReactive,
		maxOutputChars: activeBudget.maxOutputChars,
		ambientHeadingLevel: readContextHeadingLevel(ctx),
		callerSourcePath,
		exclude,
		transclude,
		noteMemo: new Map(),
		hostMemo: new Map(),
	};

	let cumulativeChars = 0;
	const trackChars = (s: string): string => {
		cumulativeChars += s.length;
		checkFilterOutputSize(cumulativeChars, activeBudget.maxOutputChars);
		return s;
	};

	const extractTextForSingle = async (item: unknown): Promise<string> => {
		const { path, matchObj } = extractNotePathFromInput(
			item,
			env.callerSourcePath,
			env.contentPort,
		);
		if (path !== null && matchObj !== null && !env.hostMemo.has(path)) {
			env.hostMemo.set(path, Promise.resolve(matchObj));
		}
		if (path === null) return '';
		if (args.positional.length === 0) {
			return trackChars(await extractCompleteSelectorUnit(env, path, { kind: 'whole' }));
		}
		const chunks: string[] = [];
		for (const pos of args.positional) {
			const rawSel = isPlainRecord(item)
				? evalExprWithItemSync(pos.expr, ctx, item)
				: evalExprOuterSync(pos.expr, ctx);
			const sel = evalRuntimeSelector(rawSel);
			if (!sel) continue;
			const part = await extractCompleteSelectorUnit(env, path, sel);
			if (part.length > 0) chunks.push(part);
		}
		return trackChars(chunks.join('\n\n'));
	};

	const enrichSingleRecord = async (rawItem: unknown): Promise<unknown> => {
		const item = unwrapLiquidValue(rawItem);
		if (item === null || item === undefined) return null;
		if (!isPlainRecord(item) && !isRawNormalizedDocument(item)) return null;
		const record = isRawNormalizedDocument(item)
			? (projectVaultQueryMatch(item) as unknown as Record<string, unknown>)
			: item;
		const { path, matchObj } = extractNotePathFromInput(
			record,
			env.callerSourcePath,
			env.contentPort,
		);
		if (path !== null && matchObj !== null && !env.hostMemo.has(path)) {
			env.hostMemo.set(path, Promise.resolve(matchObj));
		}
		const clone = shallowClonePlainRecord(record);
		const clonedContainers = new Set<Record<string, unknown>>([clone]);
		for (const pos of args.positional) {
			const targetSegs = pos.targetPath!.segments;
			let valStr = '';
			if (path !== null) {
				const sel = evalRuntimeSelector(evalExprWithItemSync(pos.expr, ctx, record));
				if (sel !== null) {
					valStr = trackChars(await extractCompleteSelectorUnit(env, path, sel));
				}
			}
			overwriteDeepTargetValue(clone, clonedContainers, targetSegs, valStr);
		}
		return clone;
	};

	if (isEnrichment) {
		if (Array.isArray(unwrapped)) {
			const out: unknown[] = new Array(unwrapped.length);
			for (let i = 0; i < unwrapped.length; i++) {
				checkFilterRenderLimit(this);
				out[i] = await enrichSingleRecord(unwrapped[i]);
			}
			return out;
		}
		return enrichSingleRecord(unwrapped);
	}

	if (Array.isArray(unwrapped)) {
		const out = new Array<string>(unwrapped.length);
		for (let i = 0; i < unwrapped.length; i++) {
			checkFilterRenderLimit(this);
			out[i] = await extractTextForSingle(unwrapped[i]);
		}
		return out;
	}

	return extractTextForSingle(unwrapped);
});

/**
 * Registers the `content` filter on `liquid`.
 */
export function registerContentLiquidFilter(liquid: Liquid): void {
	liquid.registerFilter('content', contentFilter);
}
