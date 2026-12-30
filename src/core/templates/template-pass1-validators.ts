import type { SourceSpan } from '@core/search';
import { type Liquid, LiquidError, Tag, type Template } from 'liquidjs';
import { validateExportImportRootPass1 } from './export-pass1-validators';
import { validateDirectInteractiveTagsNotInLoop } from './interactive-loop-validator';
import {
	createRhizomeLiquidInstance,
	type ParsedRhizomeTemplate,
	type Pass1ParseOptions,
} from './liquid-factory';
import { validateQueriesNotInLoop } from './query-partitioner';
import {
	createQueryTagEnvironment,
	maskQueryBlockBodies,
	offsetRangeToSourceSpan,
	type QueryTagEnvironment,
	type ReadonlyQueryTagEnvironment,
} from './query-tag';
import { extractLiquidErrorDiagnostic } from './template-error-formatting';
import { collectPercentAdditionPass1Warnings } from './template-expr-linter';
import type { TemplateDiagnosticCode, TemplateFolderConfig } from './types';

export interface InspectableTag {
	readonly name: string;
	readonly token: Tag['token'];
	readonly file?: unknown;
	readonly fileSpan?: SourceSpan | null;
	readonly bindings?: unknown;
	readonly templates?: Template[];
	readonly branches?: unknown;
	readonly elseTemplates?: Template[];
}

export function getInFileChildTemplates(tag: InspectableTag): Template[] {
	const children: Template[] = [];
	if (Array.isArray(tag.templates)) {
		children.push(...tag.templates);
	}
	if (Array.isArray(tag.branches)) {
		for (const rawBranch of tag.branches as unknown[]) {
			if (rawBranch && typeof rawBranch === 'object') {
				const branchTemplates = (rawBranch as { templates?: unknown }).templates;
				if (Array.isArray(branchTemplates)) {
					children.push(...(branchTemplates as Template[]));
				}
			}
		}
	}
	if (Array.isArray(tag.elseTemplates)) {
		children.push(...tag.elseTemplates);
	}
	return children;
}

export function normalizeLookupCacheKey(kind: 'layout' | 'render', rawFile: string): string {
	const trimmed = rawFile.trim().replace(/\\/g, '/').replace(/^\/+/, '');
	const withoutExt = trimmed.toLowerCase().endsWith('.md')
		? trimmed.slice(0, trimmed.length - 3)
		: trimmed;
	return `${kind}:${withoutExt}`;
}

export function writeLiquidLookupAliasCache(
	liquid: Liquid,
	kind: 'layout' | 'render',
	rawFile: string,
	templates: Template[],
): void {
	const cache = (liquid.options as { cache?: { write?: (k: string, v: unknown) => void } }).cache;
	if (!cache || typeof cache.write !== 'function') {
		return;
	}
	const lookupPrefix = kind === 'layout' ? 'layouts' : 'partials';
	cache.write(`${lookupPrefix}:${rawFile}`, templates);
}

export interface MutableParsedRhizomeTemplate extends ParsedRhizomeTemplate {
	readonly env: QueryTagEnvironment;
}

export function resolveTemplateNodeFileSpan(
	rootSource: string,
	env: ReadonlyQueryTagEnvironment,
	currentFile: string | null,
	token: { begin?: unknown; end?: unknown; input?: unknown } | undefined,
): SourceSpan | null {
	if (!token || typeof token.begin !== 'number' || typeof token.end !== 'number') {
		return null;
	}
	const targetSource =
		currentFile !== null
			? (env.fileSources.get(currentFile) ??
				(typeof token.input === 'string' ? token.input : null))
			: rootSource;
	if (typeof targetSource !== 'string') {
		return null;
	}
	return offsetRangeToSourceSpan(targetSource, token.begin, Math.max(token.begin + 1, token.end));
}

export function recordDynamicFilenameDiagnostic(
	rootSource: string,
	env: QueryTagEnvironment,
	currentFile: string | null,
	tag: InspectableTag,
): void {
	const span = resolveTemplateNodeFileSpan(rootSource, env, currentFile, tag.token);
	const inFileSuffix = currentFile !== null ? ` (in '${currentFile}')` : '';
	const alreadyReported = env.diagnostics.some(
		(d) => d.file === currentFile && d.span?.startOffset === span?.startOffset,
	);
	if (!alreadyReported) {
		env.diagnostics.push(
			Object.freeze({
				code: 'TEMPLATE_SYNTAX_ERROR',
				severity: 'error',
				issue: `Dynamic or variable filename in '${tag.token.getText()}' is not supported; '{% ${tag.name} %}' requires a static quoted string filename${inFileSuffix}.`,
				hint: `Pass a static quoted string literal to '{% ${tag.name} '...' %}'.`,
				span,
				file: currentFile,
			}),
		);
	}
}

export function recordChildTemplateLoadError(
	rootSource: string,
	env: QueryTagEnvironment,
	currentFile: string | null,
	tag: InspectableTag,
	err: unknown,
): void {
	const isMissingFile =
		err instanceof Error &&
		(err.message.includes('ENOENT') ||
			err.message.includes('Failed to lookup') ||
			err.message.includes('illegal file path'));
	const diagCode: TemplateDiagnosticCode = 'TEMPLATE_SYNTAX_ERROR';
	const rawErrFile =
		LiquidError.is(err) &&
		err.token &&
		typeof (err.token as { file?: unknown }).file === 'string' &&
		(err.token as { file: string }).file.trim().length > 0
			? (err.token as { file: string }).file.trim()
			: null;
	const diag = extractLiquidErrorDiagnostic(
		rootSource,
		err,
		diagCode,
		isMissingFile
			? 'Verify the referenced template file exists inside the configured vault folder.'
			: 'Check that all Liquid tags (`{% ... %}`) and output expressions (`{{ ... }}`) are balanced and closed.',
		env.fileSources,
		rawErrFile ?? currentFile,
	);
	const resolvedFile = diag.file ?? currentFile;
	const resolvedSpan =
		isMissingFile && currentFile === null && tag.fileSpan != null
			? tag.fileSpan
			: (diag.span ??
				(resolvedFile === currentFile
					? (tag.fileSpan ??
						resolveTemplateNodeFileSpan(rootSource, env, currentFile, tag.token))
					: null));
	const alreadyRecorded = env.diagnostics.some(
		(d) =>
			d.file === resolvedFile &&
			d.code === diag.code &&
			d.span?.startOffset === resolvedSpan?.startOffset &&
			d.issue === diag.issue,
	);
	if (!alreadyRecorded) {
		env.diagnostics.push(
			Object.freeze({
				...diag,
				span: resolvedSpan,
				file: resolvedFile,
			}),
		);
	}
}

export function parseAndValidateRoot(
	liquid: Liquid,
	source: string,
	env: QueryTagEnvironment,
	options?: Pass1ParseOptions,
): Template[] | null {
	let templates: Template[] | null = null;
	try {
		templates = liquid.parse(maskQueryBlockBodies(source));
		validateStaticPartialAndLayoutFilenames(source, env, templates, null);
		validateQueriesNotInLoop(source, env, templates, null, false);
		validateDirectInteractiveTagsNotInLoop(source, env, templates, null, false);
		validateNoTargetTagWithPinnedFrom(source, env, templates, null, options?.fromPath);
		validateExportImportRootPass1(source, env, templates);
		collectPercentAdditionPass1Warnings(templates, source, env, null);
	} catch (err: unknown) {
		env.diagnostics.push(
			extractLiquidErrorDiagnostic(
				source,
				err,
				'TEMPLATE_SYNTAX_ERROR',
				'Check that all Liquid tags (`{% ... %}`) and output expressions (`{{ ... }}`) are balanced and closed.',
				env.fileSources,
			),
		);
	}
	return templates;
}

export function parseRootPass1Mutable(
	source: string,
	folders?: TemplateFolderConfig,
	readTemplateFile?: (vaultRelativePath: string) => Promise<string | null>,
	options?: Pass1ParseOptions,
): MutableParsedRhizomeTemplate {
	const env = createQueryTagEnvironment();
	const liquid = createRhizomeLiquidInstance(
		env,
		source,
		folders,
		readTemplateFile,
		options?.sourcePath,
	);
	const templates = parseAndValidateRoot(liquid, source, env, options);
	return { liquid, env, templates };
}

export function freezeParsedRhizomeTemplate(
	parsed: MutableParsedRhizomeTemplate,
): ParsedRhizomeTemplate {
	parsed.env.pass1Complete = true;
	for (const q of parsed.env.queries) Object.freeze(q);
	for (const d of parsed.env.diagnostics) Object.freeze(d);
	Object.freeze(parsed.env.queries);
	Object.freeze(parsed.env.diagnostics);
	Object.freeze(parsed.env);
	if (parsed.templates !== null) {
		Object.freeze(parsed.templates);
	}
	return Object.freeze(parsed);
}

function validateStaticPartialAndLayoutFilenames(
	rootSource: string,
	env: QueryTagEnvironment,
	templates: readonly Template[],
	currentFile: string | null,
): void {
	for (const tpl of templates) {
		if (!(tpl instanceof Tag)) continue;
		const tag = tpl as unknown as InspectableTag;
		if (tag.name === 'layout' || tag.name === 'render') {
			if (tag.name === 'layout' && Array.isArray(tag.templates)) {
				validateStaticPartialAndLayoutFilenames(
					rootSource,
					env,
					tag.templates,
					currentFile,
				);
			}
			if (tag.file !== undefined && typeof tag.file !== 'string') {
				recordDynamicFilenameDiagnostic(rootSource, env, currentFile, tag);
			}
			continue;
		}
		const nested = getInFileChildTemplates(tag);
		if (nested.length > 0) {
			validateStaticPartialAndLayoutFilenames(rootSource, env, nested, currentFile);
		}
	}
}

function findFirstTargetTagNode(templates: readonly Template[]): InspectableTag | null {
	for (const tpl of templates) {
		if (!(tpl instanceof Tag)) continue;
		const tag = tpl as unknown as InspectableTag;
		if (tag.name === 'target') return tag;
		const children = getInFileChildTemplates(tag);
		if (children.length > 0) {
			const hit = findFirstTargetTagNode(children);
			if (hit !== null) return hit;
		}
	}
	return null;
}

/**
 * Returns `true` when `parsed` is a `CreateBlock` — i.e., its compiled root template tree
 * or any transitively referenced `{% layout %}` / `{% render %}` file contains at least one
 * `{% target %}` tag.
 */
export function parsedTemplateHasTargetTag(parsed: ParsedRhizomeTemplate): boolean {
	if (parsed.templates !== null && findFirstTargetTagNode(parsed.templates) !== null) {
		return true;
	}
	for (const entry of parsed.env.visitedFiles.values()) {
		if (findFirstTargetTagNode(entry.templates) !== null) {
			return true;
		}
	}
	return false;
}

export function validateNoTargetTagWithPinnedFrom(
	rootSource: string,
	env: QueryTagEnvironment,
	templates: readonly Template[],
	currentFile: string | null,
	fromPath: string | null | undefined,
): void {
	if (typeof fromPath !== 'string' || fromPath.trim().length === 0) return;
	const targetTag = findFirstTargetTagNode(templates);
	if (targetTag === null) return;
	const span = resolveTemplateNodeFileSpan(rootSource, env, currentFile, targetTag.token);
	const inFileSuffix = currentFile !== null ? ` (in '${currentFile}')` : '';
	const already = env.diagnostics.some(
		(d) =>
			d.code === 'TEMPLATE_SYNTAX_ERROR' &&
			d.file === currentFile &&
			d.span?.startOffset === span?.startOffset,
	);
	if (!already) {
		env.diagnostics.push(
			Object.freeze({
				code: 'TEMPLATE_SYNTAX_ERROR',
				severity: 'error',
				issue: `Cannot combine opening-fence 'from "${fromPath}"' with '{% target %}'${inFileSuffix}.`,
				hint: "Remove 'from \"...\"' from the opening fence to create/edit a target note, or remove '{% target %}' to render with a pinned 'this' host.",
				span,
				file: currentFile,
			}),
		);
	}
}
