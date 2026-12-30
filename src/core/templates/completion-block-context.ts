import type { AuthoringFolderRole } from './completion-registry';
import type { LanguageCompletionCandidate } from './completion-engine';
import { COMPLETION_TAGS_MAP } from './completion-tag-catalog';
import { resolveTemplateFolders } from './vault-liquid-fs';

const PAIRED_OPEN_TAGS: ReadonlySet<string> = new Set(
	Object.values(COMPLETION_TAGS_MAP)
		.filter((t) => t.pairedCloser !== null)
		.map((t) => t.name),
);

const CLOSER_TO_OPENER: Readonly<Record<string, string>> = Object.freeze(
	Object.assign(
		Object.create(null) as Record<string, string>,
		Object.fromEntries(
			Object.values(COMPLETION_TAGS_MAP)
				.filter(
					(t): t is typeof t & { readonly pairedCloser: string } =>
						t.pairedCloser !== null,
				)
				.map((t) => [t.pairedCloser, t.name]),
		),
	),
);

const IMPURE_PRODUCER_TAGS: ReadonlySet<string> = new Set([
	'target',
	'frontmatter',
	'prompt',
	'suggest',
	'cursor',
]);

export interface BlockTagContext {
	readonly openTagStack: readonly string[];
	readonly innermostOpenTag: string | null;
	readonly inForLoop: boolean;
	readonly inIfBranch: boolean;
	readonly isTopLevel: boolean;
	readonly hasImpureProducerTag: boolean;
}

/**
 * Classifies `filePath` against Rhizome's configured authoring folders (`templates/`, `partials/`, `layouts/`).
 */
export function resolveAuthoringFolderRole(
	filePath: string | null | undefined,
	rhizomeFolder?: string | null,
): AuthoringFolderRole {
	if (!filePath) return 'note';
	const normalized = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
	const folders = resolveTemplateFolders(rhizomeFolder ? { rhizomeFolder } : undefined);
	if (
		normalized === folders.partialsFolder ||
		normalized.startsWith(`${folders.partialsFolder}/`)
	) {
		return 'partials';
	}
	if (
		normalized === folders.layoutsFolder ||
		normalized.startsWith(`${folders.layoutsFolder}/`)
	) {
		return 'layouts';
	}
	if (
		normalized === folders.templatesFolder ||
		normalized.startsWith(`${folders.templatesFolder}/`)
	) {
		return 'templates';
	}
	return 'note';
}

function applyStatementName(
	tagName: string,
	beforeCursor: boolean,
	openStack: string[],
	state: { hasImpure: boolean },
): void {
	if (IMPURE_PRODUCER_TAGS.has(tagName)) {
		state.hasImpure = true;
	}
	if (!beforeCursor) return;
	if (PAIRED_OPEN_TAGS.has(tagName)) {
		openStack.push(tagName);
		return;
	}
	const opener = CLOSER_TO_OPENER[tagName];
	if (!opener) return;
	for (let i = openStack.length - 1; i >= 0; i--) {
		if (openStack[i] === opener) {
			openStack.splice(i, 1);
			return;
		}
	}
}

function scanScriptBodyStatements(
	scriptBody: string,
	scriptBodyStartInBlock: number,
	cursorRelOffset: number,
	openStack: string[],
	state: { hasImpure: boolean },
): void {
	let lineStart = 0;
	while (lineStart <= scriptBody.length) {
		const nl = scriptBody.indexOf('\n', lineStart);
		const lineEnd = nl === -1 ? scriptBody.length : nl;
		const absLineStart = scriptBodyStartInBlock + lineStart;
		const absLineEnd = scriptBodyStartInBlock + lineEnd;
		const cursorOnThisLine = cursorRelOffset >= absLineStart && cursorRelOffset <= absLineEnd;
		if (!cursorOnThisLine) {
			const trimmed = scriptBody.slice(lineStart, lineEnd).trimStart();
			if (trimmed.length > 0 && !trimmed.startsWith('#')) {
				const m = /^([a-zA-Z_][a-zA-Z0-9_-]*)\b/.exec(trimmed);
				if (m) {
					applyStatementName(m[1]!, absLineEnd <= cursorRelOffset, openStack, state);
				}
			}
		}
		if (nl === -1) break;
		lineStart = nl + 1;
	}
}

/**
 * Scans `blockSource` linearly to find unclosed paired tags before `cursorRelOffset` and block-wide
 * impure producer tags (`target`, `frontmatter`, `prompt`, `suggest`, `cursor`).
 */
export function analyzeBlockTagContext(
	blockSource: string,
	cursorRelOffset: number,
): BlockTagContext {
	const openStack: string[] = [];
	const state = { hasImpure: false };
	let pos = 0;
	let inRaw = false;

	while (pos < blockSource.length) {
		const openIdx = blockSource.indexOf('{%', pos);
		if (openIdx === -1) break;
		const closeIdx = blockSource.indexOf('%}', openIdx + 2);
		const endIdx = closeIdx === -1 ? blockSource.length : closeIdx + 2;
		const cursorInsideThisTag = cursorRelOffset >= openIdx && cursorRelOffset <= endIdx;
		const trimLeft = blockSource[openIdx + 2] === '-' ? 1 : 0;
		const innerEnd =
			closeIdx === -1
				? blockSource.length
				: closeIdx - (blockSource[closeIdx - 1] === '-' ? 1 : 0);
		const inner = blockSource.slice(openIdx + 2 + trimLeft, innerEnd);
		const firstTrim = inner.trimStart();
		const headMatch = /^([a-zA-Z_][a-zA-Z0-9_-]*|#)\b/.exec(firstTrim);
		const tagName = headMatch ? headMatch[1]! : null;
		const beforeCursor = endIdx <= cursorRelOffset;

		if (inRaw) {
			if (!cursorInsideThisTag && tagName === 'endraw') {
				inRaw = false;
				applyStatementName('endraw', beforeCursor, openStack, state);
			}
		} else if (tagName === 'rhizome') {
			const kwOffsetInInner = inner.indexOf('rhizome') + 'rhizome'.length;
			const scriptStart = openIdx + 2 + trimLeft + kwOffsetInInner;
			scanScriptBodyStatements(
				blockSource.slice(scriptStart, innerEnd),
				scriptStart,
				cursorRelOffset,
				openStack,
				state,
			);
		} else if (!cursorInsideThisTag) {
			if (tagName === 'raw') {
				inRaw = true;
				applyStatementName('raw', beforeCursor, openStack, state);
			} else if (tagName && tagName !== '#') {
				applyStatementName(tagName, beforeCursor, openStack, state);
			}
		}

		if (closeIdx === -1) break;
		pos = endIdx;
	}

	const innermostOpenTag = openStack.length > 0 ? openStack[openStack.length - 1]! : null;
	return {
		openTagStack: openStack,
		innermostOpenTag,
		inForLoop: openStack.includes('for'),
		inIfBranch: openStack.includes('if'),
		isTopLevel: openStack.length === 0,
		hasImpureProducerTag: state.hasImpure,
	};
}

/**
 * Filters and orders completion candidates by `boostTier` descending, prefix match, and `sortOrder`.
 */
export function filterAndSortCandidates(
	candidates: readonly LanguageCompletionCandidate[],
	query: string,
): readonly LanguageCompletionCandidate[] {
	const normQuery = query.trim().toLowerCase();
	const filtered =
		normQuery.length === 0
			? [...candidates]
			: candidates.filter((c) => {
					const labelLower = c.label.toLowerCase();
					const cleanLabel = labelLower.replace(/^"|"$/g, '');
					return (
						labelLower.includes(normQuery) ||
						cleanLabel.includes(normQuery) ||
						isSubsequence(normQuery, labelLower)
					);
				});

	filtered.sort((a, b) => {
		const boostDiff = (b.boostTier ?? 0) - (a.boostTier ?? 0);
		if (boostDiff !== 0) return boostDiff;
		if (normQuery.length > 0) {
			const aStarts =
				a.label.toLowerCase().startsWith(normQuery) ||
				a.label.toLowerCase().replace(/^"/, '').startsWith(normQuery);
			const bStarts =
				b.label.toLowerCase().startsWith(normQuery) ||
				b.label.toLowerCase().replace(/^"/, '').startsWith(normQuery);
			if (aStarts !== bStarts) return aStarts ? -1 : 1;
		}
		return a.sortOrder - b.sortOrder;
	});
	return filtered;
}

function isSubsequence(needle: string, haystack: string): boolean {
	let ni = 0;
	for (let hi = 0; hi < haystack.length && ni < needle.length; hi++) {
		if (haystack[hi] === needle[ni]) ni++;
	}
	return ni === needle.length;
}
