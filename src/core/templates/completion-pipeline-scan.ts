import { OBJECT_COLLECTION_SCHEMAS, type ObjectCollectionName } from '@core/search';
import { filterAndSortCandidates } from './completion-block-context';
import type { LanguageCompletionCandidate, LanguageCompletionResult } from './completion-engine';
import { getCompletionRegistry } from './completion-registry';

export interface UnescapedSlice {
	readonly text: string;
	readonly toDocOffset: (unescapedIdx: number) => number;
}

export interface PipelineScanState {
	readonly inQuote: boolean;
	readonly inTilde: boolean;
	readonly activePipeIndex: number;
	readonly prevStageName: string | null;
	readonly prevStageHasArgs: boolean;
	readonly inSyncItemClosure: boolean;
	readonly afterWindowInPipeline: boolean;
	readonly enclosingCorrelatedCollection: ObjectCollectionName | null;
}

export function unescapeTablePipes(
	raw: string,
	baseDocOffset: number,
	isTableRow: boolean,
): UnescapedSlice {
	if (!isTableRow || !raw.includes('\\|')) {
		return { text: raw, toDocOffset: (idx) => baseDocOffset + idx };
	}
	const map: number[] = [];
	let out = '';
	let backslashRun = 0;
	for (let i = 0; i < raw.length; i++) {
		if (raw[i] === '\\' && raw[i + 1] === '|' && backslashRun % 2 === 0) {
			map.push(baseDocOffset + i + 1);
			out += '|';
			backslashRun = 0;
			i++;
		} else {
			map.push(baseDocOffset + i);
			out += raw[i]!;
			backslashRun = raw[i] === '\\' ? backslashRun + 1 : 0;
		}
	}
	map.push(baseDocOffset + raw.length);
	return {
		text: out,
		toDocOffset: (idx) => map[Math.min(Math.max(0, idx), map.length - 1)]!,
	};
}

function readCorrelatedCollectionBeforeBrace(
	text: string,
	braceIdx: number,
): ObjectCollectionName | null {
	let end = braceIdx;
	while (
		end > 0 &&
		(text[end - 1] === ' ' ||
			text[end - 1] === '\t' ||
			text[end - 1] === '\n' ||
			text[end - 1] === '\r')
	) {
		end--;
	}
	let start = end;
	while (start > 0 && /[a-zA-Z0-9_-]/.test(text[start - 1]!)) {
		start--;
	}
	if (start === end) return null;
	if (start > 0) {
		const prev = text[start - 1]!;
		if (prev === '-' || prev === '>' || prev === '.' || /\w/.test(prev)) return null;
	}
	const ident = text.slice(start, end);
	return Object.hasOwn(OBJECT_COLLECTION_SCHEMAS, ident) ? (ident as ObjectCollectionName) : null;
}

export function scanExprPipelineState(text: string): PipelineScanState {
	const reg = getCompletionRegistry();
	let quote: '"' | "'" | null = null;
	let inTilde = false;
	const parenFrames: { pipeIndices: number[]; sawWindow: boolean; syncClosure: boolean }[] = [
		{ pipeIndices: [], sawWindow: false, syncClosure: false },
	];
	const braceStack: (ObjectCollectionName | null)[] = [];

	for (let i = 0; i < text.length; i++) {
		const ch = text[i]!;
		if (quote !== null) {
			if (ch === '\\') i++;
			else if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (ch === '~') {
			inTilde = !inTilde;
			continue;
		}
		if (inTilde) continue;
		const top = parenFrames[parenFrames.length - 1]!;
		if (ch === '(') {
			let inheritedClosure = top.syncClosure;
			if (top.pipeIndices.length > 0) {
				const lastPipe = top.pipeIndices[top.pipeIndices.length - 1]!;
				const m = /^\s*([a-zA-Z_][a-zA-Z0-9_-]*)/.exec(text.slice(lastPipe + 1, i));
				if (
					m &&
					Object.hasOwn(reg.filters, m[1]!) &&
					reg.filters[m[1]!]?.isSyncItemClosure
				) {
					inheritedClosure = true;
				}
			}
			parenFrames.push({
				pipeIndices: [],
				sawWindow: top.sawWindow,
				syncClosure: inheritedClosure,
			});
		} else if (ch === ')' && parenFrames.length > 1) {
			parenFrames.pop();
		} else if (ch === '{') {
			braceStack.push(readCorrelatedCollectionBeforeBrace(text, i));
		} else if (ch === '}' && braceStack.length > 0) {
			braceStack.pop();
		} else if (ch === '|' && text[i + 1] !== '|' && text[i - 1] !== '|') {
			if (top.pipeIndices.length > 0) {
				const prevPipe = top.pipeIndices[top.pipeIndices.length - 1]!;
				const m = /^([a-zA-Z_][a-zA-Z0-9_-]*)/.exec(text.slice(prevPipe + 1, i).trim());
				if (m?.[1] === 'window') top.sawWindow = true;
			}
			top.pipeIndices.push(i);
		}
	}

	const frame = parenFrames[parenFrames.length - 1]!;
	const pipes = frame.pipeIndices;
	const activePipeIndex = pipes.length > 0 ? pipes[pipes.length - 1]! : -1;
	let prevStageName: string | null = null;
	let prevStageHasArgs = false;
	if (pipes.length >= 2) {
		const prevSlice = text.slice(pipes[pipes.length - 2]! + 1, activePipeIndex).trim();
		const pm = /^([a-zA-Z_][a-zA-Z0-9_-]*)(\s*:)?/.exec(prevSlice);
		if (pm) {
			prevStageName = pm[1]!;
			prevStageHasArgs = pm[2] !== undefined;
		}
	}
	let inSyncItemClosure = frame.syncClosure;
	if (!inSyncItemClosure && activePipeIndex !== -1) {
		const cm = /^\s*([a-zA-Z_][a-zA-Z0-9_-]*)\s*:/.exec(text.slice(activePipeIndex + 1));
		if (cm && Object.hasOwn(reg.filters, cm[1]!) && reg.filters[cm[1]!]?.isSyncItemClosure) {
			inSyncItemClosure = true;
		}
	}

	return {
		inQuote: quote !== null,
		inTilde,
		activePipeIndex,
		prevStageName,
		prevStageHasArgs,
		inSyncItemClosure,
		afterWindowInPipeline: frame.sawWindow,
		enclosingCorrelatedCollection:
			braceStack.length > 0 ? braceStack[braceStack.length - 1]! : null,
	};
}

export function resolveDotPathCompletion(
	text: string,
	zone: 'query-body' | 'template-outer' | 'rhizome-script' | 'inline-lozenge',
	toDocOffset: (idx: number) => number,
	cursorDocOffset: number,
): LanguageCompletionResult | null {
	const dotMatch =
		/(?:(@[a-zA-Z_][\w]*(?:\.[a-zA-Z_][\w]*)*)|([a-zA-Z_][\w]*(?:\.[a-zA-Z_][\w]*)*)|\))\s*\.([a-zA-Z0-9_-]*)$/.exec(
			text,
		);
	if (!dotMatch) return null;
	const atChain = dotMatch[1];
	const identChain = dotMatch[2];
	const prefix = dotMatch[3]!;
	const triggerFrom = toDocOffset(text.length - prefix.length);
	const reg = getCompletionRegistry();

	const makeResult = (fields: readonly { name: string; detail?: string }[], badge = 'Field') => {
		const candidates: LanguageCompletionCandidate[] = fields.map((f, idx) => ({
			label: f.name,
			detail: f.detail,
			categoryBadge: badge,
			icon: 'box',
			insertText: f.name,
			sortOrder: idx,
		}));
		const ranked = filterAndSortCandidates(candidates, prefix);
		return ranked.length === 0
			? null
			: {
					slotKind: 'dot-subfield' as const,
					triggerFrom,
					triggerTo: cursorDocOffset,
					replaceFrom: triggerFrom,
					replaceTo: cursorDocOffset,
					query: prefix,
					candidates: ranked,
				};
	};

	const lookupSegmentFields = (seg: string, prevSeg?: string) => {
		if (seg === 'file') {
			return makeResult(
				Object.values(reg.search.fileFields).map((f) => ({
					name: f.name,
					detail: f.summary,
				})),
			);
		}
		if (seg === 'prose') {
			const list = Object.values(reg.search.proseFields).map((f) => ({
				name: f.name,
				detail: f.summary,
			}));
			if (zone !== 'query-body') {
				list.push({
					name: 'paragraphSentences',
					detail: reg.search.templateOnlyProseFields.paragraphSentences.summary,
				});
			}
			return makeResult(list);
		}
		if (seg === 'paragraphSentences' && prevSeg === 'prose') {
			if (zone === 'query-body') return null;
			return makeResult(
				reg.search.templateOnlyProseFields.paragraphSentences.subfields.map((name) => ({
					name,
				})),
			);
		}
		if (seg === 'locations') {
			return makeResult(reg.search.locationsSubfields.map((name) => ({ name })));
		}
		if (Object.hasOwn(OBJECT_COLLECTION_SCHEMAS, seg)) {
			return makeResult(
				Object.keys(OBJECT_COLLECTION_SCHEMAS[seg as ObjectCollectionName]).map((name) => ({
					name,
				})),
			);
		}
		return undefined;
	};

	if (atChain) {
		if (
			atChain === '@import' ||
			atChain.startsWith('@import.') ||
			atChain === '@input' ||
			atChain === '@frontmatter'
		) {
			return null;
		}
		if (atChain === '@template') {
			return makeResult(reg.templateSubfields.map((name) => ({ name })));
		}
		if (atChain === '@active') {
			return makeResult(reg.search.noteRootFields.map((name) => ({ name })));
		}
		if (atChain === '@template.folders') {
			return makeResult(reg.templateFolderRungs.map((name) => ({ name })));
		}
		if (atChain === '@loop' || atChain.endsWith('.parentloop')) {
			return makeResult(reg.loopSubfields.map((name) => ({ name })));
		}
		if (atChain === '@platform') {
			return makeResult(reg.platformSubfields.map((name) => ({ name })));
		}
		const parts = atChain.split('.');
		const found = lookupSegmentFields(parts[parts.length - 1]!, parts[parts.length - 2]);
		if (found !== undefined) return found;
	}

	if (identChain) {
		if (
			identChain === 'query' ||
			identChain === 'properties' ||
			identChain.endsWith('.properties')
		) {
			return null;
		}
		if (identChain === 'this') {
			return makeResult(reg.search.noteRootFields.map((name) => ({ name })));
		}
		const parts = identChain.split('.');
		const found = lookupSegmentFields(parts[parts.length - 1]!, parts[parts.length - 2]);
		if (found !== undefined) return found;
	}

	if (zone === 'query-body') return null;
	const includeNoteFields = Boolean(identChain) || atChain === '@item';
	const combinedSet = new Set<string>([
		...(includeNoteFields ? reg.search.noteRootFields : []),
		...reg.dropSubfields.uncertainAndInterval,
		...reg.dropSubfields.groupByBucket,
		...reg.dropSubfields.treeNode,
		...reg.dropSubfields.driverRow,
	]);
	return makeResult(
		[...combinedSet].map((name) => ({ name })),
		includeNoteFields ? 'Field' : 'Property',
	);
}
