import { isStrictExportPathPrefix } from '@core/search';
import { Tag, type Template } from 'liquidjs';
import { type ParsedExportEntry, RhizomeExportTag, RhizomeImportTag } from './export-import-tags';
import { emitDrawInExportDiagnostics } from './export-draw-guard';
import { scanOuterTemplateExpressionsForAtExportAndImport } from './inline-export-guard';
import { offsetRangeToSourceSpan, type QueryTagEnvironment } from './query-tag';
import {
	getInFileChildTemplates,
	type InspectableTag,
	resolveTemplateNodeFileSpan,
} from './template-pass1-validators';
import { validateStaticTypographyKeyLiteral } from './formatting-pass1-validators';

const IMPURE_PRODUCER_TAGS: ReadonlySet<string> = new Set([
	'target',
	'frontmatter',
	'prompt',
	'suggest',
	'cursor',
]);

function resolveActiveFileSource(
	rootSource: string,
	env: QueryTagEnvironment,
	currentFile: string | null,
): string {
	return currentFile !== null ? (env.fileSources.get(currentFile) ?? '') : rootSource;
}

function pushSyntaxError(
	env: QueryTagEnvironment,
	fileSource: string,
	currentFile: string | null,
	startOffset: number,
	endOffset: number,
	issue: string,
	hint: string | null,
	suggestedCanonicalPath: string | null = null,
): void {
	const clampedStart = Math.max(0, Math.min(fileSource.length, startOffset));
	const clampedEnd = Math.max(clampedStart + 1, Math.min(fileSource.length, endOffset));
	const span =
		fileSource.length > 0
			? offsetRangeToSourceSpan(fileSource, clampedStart, clampedEnd)
			: null;
	const dup = env.diagnostics.some(
		(d) =>
			d.file === currentFile &&
			d.span?.startOffset === span?.startOffset &&
			d.issue === issue,
	);
	if (dup) return;
	env.diagnostics.push(
		Object.freeze({
			code: 'TEMPLATE_SYNTAX_ERROR',
			severity: 'error',
			issue,
			hint,
			span,
			file: currentFile,
			...(suggestedCanonicalPath !== null ? { suggestedCanonicalPath } : {}),
		}),
	);
}

function collectExportAndImportTagsInFile(
	rootSource: string,
	env: QueryTagEnvironment,
	templates: readonly Template[],
	currentFile: string | null,
	inContainer: boolean,
	seenRootExports: ParsedExportEntry[],
	impureTagsFound: InspectableTag[],
): { hasAnyExport: boolean } {
	let hasAnyExport = false;
	const fileSource = resolveActiveFileSource(rootSource, env, currentFile);

	for (const tpl of templates) {
		if (!(tpl instanceof Tag)) continue;
		const tag = tpl as unknown as InspectableTag;

		if (tpl instanceof RhizomeExportTag) {
			hasAnyExport = true;
			for (const entry of tpl.entries) {
				if (!entry.pathValidation.ok) {
					pushSyntaxError(
						env,
						fileSource,
						currentFile,
						entry.pathStartOffset,
						entry.pathEndOffset,
						entry.pathValidation.issue ??
							`Invalid export path '${entry.canonicalPath}'.`,
						entry.pathValidation.hint,
						entry.pathValidation.suggestedCanonicalPath,
					);
				} else if (
					entry.segments.length === 3 &&
					entry.segments[0] === 'rhizome' &&
					entry.segments[1] === 'typography'
				) {
					const litCheck = validateStaticTypographyKeyLiteral(
						entry.segments[2]!,
						entry.exprToken,
					);
					if (!litCheck.ok) {
						pushSyntaxError(
							env,
							fileSource,
							currentFile,
							entry.exprToken.begin,
							entry.pathEndOffset,
							`Invalid value for '${entry.canonicalPath}': ${litCheck.reason}`,
							litCheck.reason,
						);
					}
				}
			}
			if (currentFile !== null || inContainer) {
				const span = resolveTemplateNodeFileSpan(rootSource, env, currentFile, tag.token);
				env.diagnostics.push(
					Object.freeze({
						code: 'TEMPLATE_SYNTAX_ERROR',
						severity: 'error',
						issue: '`{% export %}` must appear at the top level of a codeblock so vault exports remain statically discoverable.',
						hint: "Hoist the computation to the root level of your 'rhizome' codeblock (using 'choose' or conditional expressions if needed) and export once at top level.",
						span,
						file: currentFile,
					}),
				);
			} else {
				for (const entry of tpl.entries) {
					if (!entry.pathValidation.ok) continue;
					const exactPrior = seenRootExports.find(
						(p) => p.canonicalPath === entry.canonicalPath,
					);
					if (exactPrior) {
						pushSyntaxError(
							env,
							fileSource,
							currentFile,
							entry.pathStartOffset,
							entry.pathEndOffset,
							`Duplicate export path '${entry.canonicalPath}' in the same codeblock.`,
							`Remove or rename one '{% export ... as ${entry.canonicalPath} %}' declaration so each exported path is declared at most once.`,
						);
					} else {
						const prefixPrior = seenRootExports.find(
							(p) =>
								isStrictExportPathPrefix(p.segments, entry.segments) ||
								isStrictExportPathPrefix(entry.segments, p.segments),
						);
						if (prefixPrior) {
							pushSyntaxError(
								env,
								fileSource,
								currentFile,
								entry.pathStartOffset,
								entry.pathEndOffset,
								`Conflicting export paths '${prefixPrior.canonicalPath}' and '${entry.canonicalPath}' in the same codeblock: a path cannot be both a scalar export and a namespace prefix.`,
								`Move '${prefixPrior.canonicalPath}' under a leaf key (e.g. '${prefixPrior.canonicalPath}.value') or rename '${entry.canonicalPath}'.`,
							);
						} else {
							seenRootExports.push(entry);
						}
					}
				}
			}
			continue;
		}

		if (tpl instanceof RhizomeImportTag) {
			for (const entry of tpl.entries) {
				if (!entry.pathValidation.ok) {
					pushSyntaxError(
						env,
						fileSource,
						currentFile,
						entry.pathStartOffset,
						entry.pathEndOffset,
						entry.pathValidation.issue ??
							`Invalid import path '${entry.canonicalPath}'.`,
						entry.pathValidation.hint,
						entry.pathValidation.suggestedCanonicalPath,
					);
				}
			}
			continue;
		}

		if (IMPURE_PRODUCER_TAGS.has(tag.name)) {
			impureTagsFound.push(tag);
		}

		const children = getInFileChildTemplates(tag);
		if (children.length > 0) {
			const childInContainer =
				inContainer || !(currentFile === null && tag.name === 'rhizome');
			const sub = collectExportAndImportTagsInFile(
				rootSource,
				env,
				children,
				currentFile,
				childInContainer,
				seenRootExports,
				impureTagsFound,
			);
			if (sub.hasAnyExport) hasAnyExport = true;
		}
	}

	return { hasAnyExport };
}

function emitImpureProducerDiagnostics(
	rootSource: string,
	env: QueryTagEnvironment,
	currentFile: string | null,
	impureTags: readonly InspectableTag[],
): void {
	for (const tag of impureTags) {
		const span = resolveTemplateNodeFileSpan(rootSource, env, currentFile, tag.token);
		const dup = env.diagnostics.some(
			(d) =>
				d.file === currentFile &&
				d.span?.startOffset === span?.startOffset &&
				d.issue.includes(`'{% ${tag.name} %}'`),
		);
		if (dup) continue;
		env.diagnostics.push(
			Object.freeze({
				code: 'TEMPLATE_SYNTAX_ERROR',
				severity: 'error',
				issue: `Exporting codeblocks must be pure reactive computations and cannot use '{% ${tag.name} %}'.`,
				hint: "Move note-creation or interactive tags ('{% target %}', '{% frontmatter %}', '{% prompt %}', '{% suggest %}', '{% cursor %}') into a separate template.",
				span,
				file: currentFile,
			}),
		);
	}
}

export function validateExportImportRootPass1(
	rootSource: string,
	env: QueryTagEnvironment,
	templates: readonly Template[],
): void {
	const seenRootExports: ParsedExportEntry[] = [];
	const impureTags: InspectableTag[] = [];
	const { hasAnyExport } = collectExportAndImportTagsInFile(
		rootSource,
		env,
		templates,
		null,
		false,
		seenRootExports,
		impureTags,
	);
	if (hasAnyExport && impureTags.length > 0) {
		emitImpureProducerDiagnostics(rootSource, env, null, impureTags);
	}
	scanOuterTemplateExpressionsForAtExportAndImport(rootSource, null, env, pushSyntaxError);
}

export function validateExportImportAcrossTreePass1(
	rootSource: string,
	env: QueryTagEnvironment,
	rootTemplates: readonly Template[],
	visitedFiles: ReadonlyMap<
		string,
		{ readonly templates: readonly Template[]; readonly resolvedFile: string }
	>,
): void {
	const rootImpure: InspectableTag[] = [];
	const rootScan = collectExportAndImportTagsInFile(
		rootSource,
		env,
		rootTemplates,
		null,
		false,
		[],
		rootImpure,
	);
	let treeHasAnyExport = rootScan.hasAnyExport;
	const childImpureByFile: Array<{ readonly file: string; readonly tags: InspectableTag[] }> = [];

	for (const entry of visitedFiles.values()) {
		const childImpure: InspectableTag[] = [];
		const sub = collectExportAndImportTagsInFile(
			rootSource,
			env,
			entry.templates,
			entry.resolvedFile,
			true,
			[],
			childImpure,
		);
		if (sub.hasAnyExport) treeHasAnyExport = true;
		if (childImpure.length > 0) {
			childImpureByFile.push({ file: entry.resolvedFile, tags: childImpure });
		}
		const childSource = resolveActiveFileSource(rootSource, env, entry.resolvedFile);
		scanOuterTemplateExpressionsForAtExportAndImport(
			childSource,
			entry.resolvedFile,
			env,
			pushSyntaxError,
		);
	}

	if (treeHasAnyExport) {
		if (rootImpure.length > 0) {
			emitImpureProducerDiagnostics(rootSource, env, null, rootImpure);
		}
		emitDrawInExportDiagnostics(rootSource, null, rootTemplates, env);
		for (const item of childImpureByFile) {
			emitImpureProducerDiagnostics(rootSource, env, item.file, item.tags);
		}
		for (const entry of visitedFiles.values()) {
			const childSrc = resolveActiveFileSource(rootSource, env, entry.resolvedFile);
			emitDrawInExportDiagnostics(childSrc, entry.resolvedFile, entry.templates, env);
		}
	}
}

export function extractRootExportSeedKey(templates: readonly Template[] | null): string | null {
	if (!templates || templates.length === 0) return null;
	const paths: string[] = [];
	const visitRoot = (tpls: readonly Template[]): void => {
		for (const tpl of tpls) {
			if (tpl instanceof RhizomeExportTag) {
				for (const entry of tpl.entries) {
					if (entry.pathValidation.ok) paths.push(entry.canonicalPath);
				}
				continue;
			}
			if (tpl instanceof Tag) {
				const tag = tpl as unknown as InspectableTag;
				if (tag.name === 'rhizome' && Array.isArray(tag.templates)) {
					visitRoot(tag.templates);
				}
			}
		}
	};
	visitRoot(templates);
	if (paths.length === 0) return null;
	paths.sort();
	return paths.join('\0');
}
