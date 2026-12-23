import { BoundedLruMap } from '@core/cache/bounded-lru-map';
import {
	EMPTY_FROZEN_ARRAY,
	initEngineConfig,
	type NormalizedDocument,
	type ResolvedEngineConfig,
} from '@core/search';
import { sourceDirectlyContainsTargetTag } from './codeblock-capabilities';
import type { ParsedRhizomeTemplate } from './liquid-factory';
import { parsedTemplateHasTargetTag } from './template-pass1-validators';
import { stripLiquidRawAndComments } from './template-source-inspection';
import {
	isRawNormalizedDocument,
	projectVaultQueryMatch,
	type TemplateRuntimeContext,
	type VaultQueryMatch,
} from './types';

const AT_CLIPBOARD_REF_RE = /(?:^|[^a-zA-Z0-9_@.-])@clipboard(?![a-zA-Z0-9_-])/;

function scanQuoteAwareExpressions(cleanedSource: string, pattern: RegExp): boolean {
	let cursor = 0;
	while (cursor < cleanedSource.length) {
		const nextTag = cleanedSource.indexOf('{%', cursor);
		const nextOut = cleanedSource.indexOf('{{', cursor);
		let openIdx = -1;
		let isTag = false;
		if (nextTag !== -1 && (nextOut === -1 || nextTag < nextOut)) {
			openIdx = nextTag;
			isTag = true;
		} else if (nextOut !== -1) {
			openIdx = nextOut;
			isTag = false;
		} else {
			break;
		}

		const closeCh0 = isTag ? '%' : '}';
		let quote: '"' | "'" | null = null;
		let unquoted = '';
		let endIdx = cleanedSource.length;
		for (let i = openIdx + 2; i < cleanedSource.length; i++) {
			const ch = cleanedSource[i]!;
			if (quote !== null) {
				if (ch === '\\') {
					unquoted += '  ';
					i++;
					continue;
				}
				if (ch === quote) quote = null;
				unquoted += ' ';
				continue;
			}
			if (ch === '"' || ch === "'") {
				quote = ch;
				unquoted += ' ';
				continue;
			}
			if (ch === closeCh0 && cleanedSource[i + 1] === '}') {
				endIdx = i + 2;
				break;
			}
			unquoted += ch;
		}
		if (pattern.test(unquoted)) {
			return true;
		}
		cursor = Math.max(openIdx + 2, endIdx);
	}
	return false;
}

/**
 * Returns `true` when `rawBlockSource` or any transitively loaded `{% render %}` / `{% layout %}`
 * file in `parsed.env.fileSources` references `@clipboard` outside `{% raw %}`, comments, and string literals.
 */
export function parsedTemplateReferencesClipboard(
	parsed: ParsedRhizomeTemplate,
	rawBlockSource: string,
): boolean {
	if (
		rawBlockSource.includes('@clipboard') &&
		scanQuoteAwareExpressions(stripLiquidRawAndComments(rawBlockSource), AT_CLIPBOARD_REF_RE)
	) {
		return true;
	}
	for (const fileSource of parsed.env.fileSources.values()) {
		if (
			fileSource.includes('@clipboard') &&
			scanQuoteAwareExpressions(stripLiquidRawAndComments(fileSource), AT_CLIPBOARD_REF_RE)
		) {
			return true;
		}
	}
	return false;
}

/**
 * Classifies whether a Pass-1-parsed `RhizomeCodeBlock` is a `CreateBlock` (`true`) or `InsertBlock` (`false`),
 * including syntax-broken blocks where `parsed.templates === null` after an unclosed tag.
 */
export function isParsedBlockCreateBlock(
	parsed: ParsedRhizomeTemplate,
	rawBlockSource: string,
): boolean {
	if (parsedTemplateHasTargetTag(parsed)) {
		return true;
	}
	if (
		parsed.templates === null ||
		parsed.env.diagnostics.some((diag) => diag.severity === 'error')
	) {
		if (sourceDirectlyContainsTargetTag(rawBlockSource)) {
			return true;
		}
		for (const fileSource of parsed.env.fileSources.values()) {
			if (sourceDirectlyContainsTargetTag(fileSource)) {
				return true;
			}
		}
	}
	return false;
}

export function normalizeActiveNoteMatch(
	raw: VaultQueryMatch | NormalizedDocument | null | undefined,
	resolveTreeOrderRank?: (path: string) => number | null,
): VaultQueryMatch | null {
	if (!raw || typeof raw !== 'object') return null;
	return isRawNormalizedDocument(raw)
		? projectVaultQueryMatch(
				raw,
				raw.backlinks ?? EMPTY_FROZEN_ARRAY,
				resolveTreeOrderRank?.(raw.file.path) ?? null,
			)
		: raw;
}

export function normalizeCreatedNotesList(
	raw: readonly (VaultQueryMatch | NormalizedDocument)[] | undefined,
): readonly VaultQueryMatch[] {
	if (!raw || raw.length === 0) return EMPTY_FROZEN_ARRAY;
	return Object.freeze(
		raw.map((el) =>
			isRawNormalizedDocument(el)
				? projectVaultQueryMatch(el, el.backlinks ?? EMPTY_FROZEN_ARRAY)
				: el,
		),
	);
}

export function normalizeOneTimeSelections(
	isReactive: boolean,
	raw: readonly string[] | undefined,
): readonly string[] {
	if (isReactive || !raw || raw.length === 0) {
		return EMPTY_FROZEN_ARRAY;
	}
	return Object.freeze(raw.map((item) => (typeof item === 'string' ? item : String(item))));
}

export function normalizeOneTimeScalarString(isReactive: boolean, raw: string | undefined): string {
	if (isReactive || typeof raw !== 'string') {
		return '';
	}
	return raw;
}

export function bindOneTimeGlobalsToRoot(
	rootRecord: Record<string, unknown>,
	trigger: string,
	isReactive: boolean,
	hostPinned: boolean,
	initialPath: string,
	frontmatterSnapshot: Readonly<Record<string, unknown>>,
	runtimeContext: TemplateRuntimeContext | undefined,
): void {
	rootRecord['@trigger'] = trigger;
	rootRecord['@template'] = runtimeContext?.template ?? null;
	rootRecord['@active'] = isReactive
		? null
		: normalizeActiveNoteMatch(
				runtimeContext?.activeNote,
				runtimeContext?.resolveTreeOrderRank,
			);
	rootRecord['@created'] =
		!isReactive || (trigger === 'newNote' && !hostPinned)
			? normalizeCreatedNotesList(runtimeContext?.createdNotes)
			: EMPTY_FROZEN_ARRAY;
	rootRecord['@selections'] = normalizeOneTimeSelections(isReactive, runtimeContext?.selections);
	rootRecord['@selection'] = normalizeOneTimeScalarString(isReactive, runtimeContext?.selection);
	rootRecord['@clipboard'] = normalizeOneTimeScalarString(isReactive, runtimeContext?.clipboard);
	rootRecord['@target'] = initialPath;
	rootRecord['@frontmatter'] = frontmatterSnapshot;
}

const fallbackConfigByZone = new BoundedLruMap<string, ResolvedEngineConfig>(64);

export function getFallbackEngineConfig(timeZone: string): ResolvedEngineConfig {
	const cached = fallbackConfigByZone.get(timeZone);
	if (cached !== undefined) return cached;
	const res = initEngineConfig({ timeZone, propertyTypes: {} });
	if (res.ok) {
		fallbackConfigByZone.set(timeZone, res.config);
		return res.config;
	}
	const utcRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
	if (!utcRes.ok) {
		throw new Error('Failed to initialize fallback UTC engine config.');
	}
	fallbackConfigByZone.set(timeZone, utcRes.config);
	return utcRes.config;
}

export function isDynamicVirtualHostContext(
	runtimeContext: TemplateRuntimeContext | undefined,
	hasPinnedFrom: boolean,
): boolean {
	if (hasPinnedFrom || !runtimeContext) {
		return false;
	}
	if (runtimeContext.trigger === 'newNote' || runtimeContext.enableTargetStaging === true) {
		return true;
	}
	return runtimeContext.isReactive === false && runtimeContext.activeBaseDoc != null;
}
