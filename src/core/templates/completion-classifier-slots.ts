import { filterAndSortCandidates } from './completion-block-context';
import type { LanguageCatalogProvider } from './completion-catalog-types';
import type {
	LanguageCompletionCandidate,
	LanguageCompletionInput,
	LanguageCompletionResult,
} from './completion-engine';
import {
	buildVaultPropertyCandidates,
	escapeClassifierAtom,
} from './completion-property-and-classifier';
import { getCompletionRegistry } from './completion-registry';

function unescapeClassifierAtom(raw: string): string {
	return raw.replace(/\\(.)/g, '$1');
}

function extractBasePropertyKeysFromClassifierBranch(lhsBeforeGt: string): readonly string[] | '*' {
	const parts: string[] = [];
	let buf = '';
	for (let i = 0; i < lhsBeforeGt.length; i++) {
		const ch = lhsBeforeGt[i]!;
		if (ch === '\\' && i + 1 < lhsBeforeGt.length) {
			buf += lhsBeforeGt[i + 1]!;
			i++;
			continue;
		}
		if (ch === '|' || ch === '(' || ch === ')') {
			const t = buf.trim();
			if (t.length > 0) parts.push(t);
			buf = '';
			continue;
		}
		buf += ch;
	}
	const tail = buf.trim();
	if (tail.length > 0) parts.push(tail);
	if (parts.length === 0 || parts.includes('*')) return '*';
	return parts.map((p) => p.toLowerCase());
}

export function resolveClassifierSliceSlot(
	headerBefore: string,
	headerAfter: string,
	headerStartDocOffset: number,
	cursorDocOffset: number,
	isInlineCarrier: boolean,
	hasColonColonAfter: boolean,
	catalog: LanguageCatalogProvider,
): LanguageCompletionResult | null {
	let lastPipeIdx = -1;
	let parenDepth = 0;
	for (let i = 0; i < headerBefore.length; i++) {
		const ch = headerBefore[i]!;
		if (ch === '\\') {
			i++;
			continue;
		}
		if (ch === '(') parenDepth++;
		else if (ch === ')' && parenDepth > 0) parenDepth--;
		else if (ch === '|' && parenDepth === 0) lastPipeIdx = i;
	}

	const branchOffset = lastPipeIdx + 1;
	const branch = headerBefore.slice(branchOffset);
	let firstGt = -1;
	let lastGt = -1;
	for (let i = 0; i < branch.length; i++) {
		const ch = branch[i]!;
		if (ch === '\\') {
			i++;
			continue;
		}
		if (ch === '>') {
			if (firstGt === -1) firstGt = i;
			lastGt = i;
		}
	}

	if (lastGt !== -1) {
		const afterLastGt = branch.slice(lastGt + 1);
		const trimmed = afterLastGt.trimStart();
		const leadWs = afterLastGt.length - trimmed.length;
		const triggerFrom = headerStartDocOffset + branchOffset + lastGt + 1 + leadWs;
		const baseKeys = extractBasePropertyKeysFromClassifierBranch(branch.slice(0, firstGt));
		const contexts = catalog.getClassifierContexts(baseKeys);
		const candidates: LanguageCompletionCandidate[] = contexts.map((ctxName, idx) => ({
			label: ctxName,
			categoryBadge: 'Context',
			icon: 'tag',
			insertText: escapeClassifierAtom(ctxName),
			sortOrder: idx,
		}));
		const queryUnescaped = unescapeClassifierAtom(trimmed);
		const ranked = filterAndSortCandidates(candidates, queryUnescaped);
		return ranked.length === 0
			? null
			: {
					slotKind: 'classifier-context',
					triggerFrom,
					triggerTo: cursorDocOffset,
					replaceFrom: triggerFrom,
					replaceTo: cursorDocOffset,
					query: queryUnescaped,
					candidates: ranked,
				};
	}

	let lastOpenParen = -1;
	for (let i = 0; i < branch.length; i++) {
		if (branch[i] === '\\') i++;
		else if (branch[i] === '(') lastOpenParen = i;
		else if (branch[i] === ')') return null;
	}
	const keyRaw = branch.slice(lastOpenParen + 1);
	const trimmedKey = keyRaw.trimStart();
	const keyQueryUnescaped = unescapeClassifierAtom(trimmedKey);
	const leadWs = keyRaw.length - trimmedKey.length;
	const triggerFrom = headerStartDocOffset + branchOffset + lastOpenParen + 1 + leadWs;
	const trailingKeyMatch = /^[A-Za-z0-9_-]*/.exec(headerAfter);
	const replaceTo = cursorDocOffset + (trailingKeyMatch?.[0].length ?? 0);
	const gtFollows = /^\s*>/.test(headerAfter.slice(trailingKeyMatch?.[0].length ?? 0));
	const mode = !isInlineCarrier
		? 'classifier-expr'
		: hasColonColonAfter || gtFollows
			? 'inline-key-only'
			: 'inline-with-colons';
	const candidates = buildVaultPropertyCandidates(catalog.getVaultProperties(), mode);
	const ranked = filterAndSortCandidates(candidates, keyQueryUnescaped);
	return ranked.length === 0
		? null
		: {
				slotKind: 'vault-property',
				triggerFrom,
				triggerTo: cursorDocOffset,
				replaceFrom: triggerFrom,
				replaceTo,
				query: keyQueryUnescaped,
				candidates: ranked,
			};
}

/**
 * Resolves Zone 4 `inline-property` completions (`PositionMarker` directives, property keys, and `>` contexts).
 */
export function resolveInlinePropertyCompletions(
	input: LanguageCompletionInput,
): LanguageCompletionResult | null {
	const sliceStart = input.activeSliceFrom ?? 0;
	const slice = input.activeSlice ?? input.docText;
	const relCursor = Math.max(0, Math.min(slice.length, input.cursorOffset - sliceStart));
	const before = slice.slice(0, relCursor);

	if (input.inlineCarrier === undefined || input.inlineCarrier === 'position-marker') {
		const markerMatch = /^\s*%%[!.?~]?\s*(◊?[a-zA-Z]*)$/.exec(before);
		if (
			markerMatch &&
			(input.inlineCarrier === 'position-marker' ||
				before.includes('◊') ||
				!input.catalog ||
				/^\s*%%[!.?~]?\s+/.test(before))
		) {
			const reg = getCompletionRegistry();
			const prefix = markerMatch[1]!;
			const tf = input.cursorOffset - prefix.length;
			const candidates: LanguageCompletionCandidate[] =
				reg.search.positionMarkerDirectives.map((d, idx) => ({
					label: d,
					detail: 'Template target insertion marker',
					categoryBadge: 'Marker',
					icon: 'map-pin',
					insertText: d,
					sortOrder: idx,
				}));
			const ranked = filterAndSortCandidates(candidates, prefix.replace(/^◊/, ''));
			if (ranked.length > 0) {
				return {
					slotKind: 'position-marker',
					triggerFrom: tf,
					triggerTo: input.cursorOffset,
					replaceFrom: tf,
					replaceTo: input.cursorOffset,
					query: prefix,
					candidates: ranked,
				};
			}
		}
		if (input.inlineCarrier === 'position-marker') return null;
	}

	if (!input.catalog) return null;
	const colonRel =
		input.inlineColonColonOffset !== undefined && input.inlineColonColonOffset !== null
			? input.inlineColonColonOffset - sliceStart
			: null;
	if (colonRel !== null && relCursor > colonRel) return null;

	const carrier = input.inlineCarrier ?? 'single';
	const prefixMatch =
		carrier === 'pair'
			? /^(\s*%%~)/.exec(before)
			: carrier === 'bare'
				? /^([ \t]*[-*+][ \t]+)/.exec(before)
				: /^(\s*%%[!.])/.exec(before);
	if (!prefixMatch) return null;

	const headerStartRel = prefixMatch[1]!.length;
	const headerEndRel =
		colonRel !== null ? colonRel : slice.endsWith('%%') ? slice.length - 2 : slice.length;
	if (relCursor < headerStartRel || relCursor > headerEndRel) return null;

	return resolveClassifierSliceSlot(
		slice.slice(headerStartRel, relCursor),
		slice.slice(relCursor, headerEndRel),
		sliceStart + headerStartRel,
		input.cursorOffset,
		true,
		colonRel !== null,
		input.catalog,
	);
}
