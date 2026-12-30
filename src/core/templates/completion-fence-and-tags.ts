import { type BlockTagContext, filterAndSortCandidates } from './completion-block-context';
import type {
	LanguageCompletionCandidate,
	LanguageCompletionInput,
	LanguageCompletionResult,
} from './completion-engine';
import { type AuthoringFolderRole, getCompletionRegistry } from './completion-registry';

export function resolveFenceInfoCompletion(
	input: LanguageCompletionInput,
): LanguageCompletionResult | null {
	const infoStartDoc = (input.fenceLineFrom ?? 0) + (input.fenceMarkerEndOffset ?? 3);
	const fullInfo = input.fenceInfoText ?? '';
	const relCursor = Math.max(0, Math.min(fullInfo.length, input.cursorOffset - infoStartDoc));
	const beforeCursor = fullInfo.slice(0, relCursor);

	// 1. Language identifier prefix (`r`..`rhizom`, `rhizome-`..`rhizome-sampl`, exact -> null)
	if (!/\s/.test(beforeCursor)) {
		const trimmed = beforeCursor.toLowerCase();
		if (trimmed.length === 0 || trimmed === 'rhizome' || trimmed === 'rhizome-sample') {
			return null;
		}
		const items: LanguageCompletionCandidate[] = [];
		if ('rhizome'.startsWith(trimmed)) {
			items.push({
				label: 'rhizome',
				detail: 'Reactive or template Rhizome block',
				categoryBadge: 'Block',
				icon: 'code-2',
				insertText: 'rhizome',
				sortOrder: 0,
			});
		}
		if ('rhizome-sample'.startsWith(trimmed)) {
			items.push({
				label: 'rhizome-sample',
				detail: 'Authoring workbench & inspection block',
				categoryBadge: 'Block',
				icon: 'flask-conical',
				insertText: 'rhizome-sample',
				sortOrder: 1,
			});
		}
		if (items.length === 0) return null;
		return {
			slotKind: 'fence-language',
			triggerFrom: infoStartDoc,
			triggerTo: input.cursorOffset,
			replaceFrom: infoStartDoc,
			replaceTo: infoStartDoc + fullInfo.split(/\s/)[0]!.length,
			query: beforeCursor,
			candidates: items,
		};
	}

	// 2. Fence info arguments after `rhizome ` or `rhizome-sample `
	const headMatch = /^(rhizome(?:-sample)?)\s+(.*)$/i.exec(beforeCursor);
	if (!headMatch) return null;
	const argsBefore = headMatch[2]!;
	let quoteCount = 0;
	for (let i = 0; i < argsBefore.length; i++) {
		if (argsBefore[i] === '"' && argsBefore[i - 1] !== '\\') quoteCount++;
	}
	if (quoteCount % 2 === 1) {
		if (!input.catalog) return null;
		const fromQuoteMatch = /\bfrom\s+"([^"\\]*)$/i.exec(argsBefore);
		if (!fromQuoteMatch) return null;
		const query = fromQuoteMatch[1]!;
		const triggerFrom = input.cursorOffset - query.length;
		const replaceFrom = triggerFrom - 1;
		const afterCursor = fullInfo.slice(relCursor);
		const closeIdx = afterCursor.indexOf('"');
		const replaceTo = closeIdx !== -1 ? input.cursorOffset + closeIdx + 1 : input.cursorOffset;
		const candidates: LanguageCompletionCandidate[] = input.catalog
			.getVaultNotePaths()
			.map((notePath, idx) => ({
				label: notePath,
				categoryBadge: 'Note',
				icon: 'file-text',
				insertText: `"${notePath}"`,
				sortOrder: idx,
			}));
		const ranked = filterAndSortCandidates(candidates, query);
		return ranked.length === 0
			? null
			: {
					slotKind: 'vault-path',
					triggerFrom,
					triggerTo: input.cursorOffset,
					replaceFrom,
					replaceTo,
					query,
					candidates: ranked,
				};
	}

	const tokenMatch = /(?:^|\s)([a-zA-Z]*)$/.exec(argsBefore);
	if (!tokenMatch) return null;
	const prefix = tokenMatch[1]!;
	const triggerFrom = input.cursorOffset - prefix.length;
	const fullArgsWithoutPrefix =
		fullInfo.slice(0, relCursor - prefix.length) + fullInfo.slice(relCursor);
	const hasFrom = /\bfrom\b/i.test(fullArgsWithoutPrefix);
	const hasStateFlag = /\b(?:active|closed)\b/i.test(fullArgsWithoutPrefix);

	const candidates: LanguageCompletionCandidate[] = [];
	if (!hasFrom) {
		candidates.push({
			label: 'from ""',
			detail: 'Bind this to another vault note',
			categoryBadge: 'Fence arg',
			icon: 'file-symlink',
			insertText: 'from ""',
			cursorOffsetInInsert: 6,
			sortOrder: 0,
		});
	}
	if (!hasStateFlag) {
		candidates.push(
			{
				label: 'active',
				detail: 'Bind this to the active workspace note',
				categoryBadge: 'Fence arg',
				icon: 'sparkles',
				insertText: 'active',
				sortOrder: 1,
			},
			{
				label: 'closed',
				detail: 'Start workbench details collapsed',
				categoryBadge: 'Fence arg',
				icon: 'chevrons-down-up',
				insertText: 'closed',
				sortOrder: 2,
			},
		);
	}
	const ranked = filterAndSortCandidates(candidates, prefix);
	return ranked.length === 0
		? null
		: {
				slotKind: 'fence-arg',
				triggerFrom,
				triggerTo: input.cursorOffset,
				replaceFrom: triggerFrom,
				replaceTo: input.cursorOffset,
				query: prefix,
				candidates: ranked,
			};
}

export function buildTagNameCompletions(
	prefix: string,
	triggerFrom: number,
	cursorOffset: number,
	folderRole: AuthoringFolderRole,
	inScript: boolean,
	blockCtx: BlockTagContext,
): LanguageCompletionResult | null {
	const reg = getCompletionRegistry();
	const isPartialOrLayout = folderRole === 'partials' || folderRole === 'layouts';
	const candidates: LanguageCompletionCandidate[] = [];
	let order = 0;

	for (const cont of reg.continuationTags) {
		if (cont.outerOnly && inScript) continue;
		if (cont.suppressedInPartialOrLayout && isPartialOrLayout) continue;
		if (!blockCtx.openTagStack.includes(cont.enclosingTag)) continue;
		if (!cont.isCloser && blockCtx.innermostOpenTag !== cont.enclosingTag) continue;
		const isInnermostCloser = cont.isCloser && blockCtx.innermostOpenTag === cont.enclosingTag;
		candidates.push({
			label: cont.name,
			detail: cont.summary,
			categoryBadge: cont.isCloser ? 'End tag' : 'Branch',
			icon: cont.isCloser ? 'corner-left-up' : 'git-branch',
			insertText: cont.name,
			boostTier: isInnermostCloser ? 100 : 40,
			sortOrder: order++,
		});
	}

	for (const tag of Object.values(reg.tags)) {
		if (tag.outerOnly && inScript) continue;
		if (tag.folderRestriction === 'partial-layout-only' && !isPartialOrLayout) continue;
		if (tag.folderRestriction === 'outside-partial-layout' && isPartialOrLayout) continue;
		if (tag.topLevelOnly && !blockCtx.isTopLevel) continue;
		if (tag.disallowedInLoop && blockCtx.inForLoop) continue;
		if (tag.requiresLoop && !blockCtx.inForLoop) continue;
		if (tag.requiresPureExportBlock && blockCtx.hasImpureProducerTag) continue;

		candidates.push({
			label: tag.name,
			detail: tag.summary,
			categoryBadge: 'Tag',
			icon: 'code',
			insertText: tag.statementSkeleton ? tag.statementSkeleton.insertText : tag.name,
			cursorOffsetInInsert: tag.statementSkeleton?.cursorOffset,
			sortOrder: order++,
		});
	}

	const ranked = filterAndSortCandidates(candidates, prefix);
	return ranked.length === 0
		? null
		: {
				slotKind: 'tag-name',
				triggerFrom,
				triggerTo: cursorOffset,
				replaceFrom: triggerFrom,
				replaceTo: cursorOffset,
				query: prefix,
				candidates: ranked,
			};
}
