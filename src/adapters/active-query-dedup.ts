import {
	analyzeQueryDependencyDag,
	decodeQueryReference,
	type NormalizedDocument,
	parseAndLowerQuery,
	QueryReference,
	type SearchAST,
	SearchLexer,
	ThisReference,
} from '@core/search';
import type { LoggerPort } from '@ports/logger-port';
import type { ActiveSubscription } from './active-query-hashing';
import { logQueryCompilation } from './vault-query-logging';

interface TokenizedSubQuery {
	readonly rawQuery: string;
	readonly directUsesThis: boolean;
	readonly queryRefs: ReadonlyArray<{
		readonly startOffset: number;
		readonly endOffset: number;
		readonly rawImage: string;
		readonly queryName: string;
		readonly suffixAfterName: string;
	}>;
}

function tokenizeSubQuery(rawQuery: string): TokenizedSubQuery {
	const lexed = SearchLexer.tokenize(rawQuery);
	let directUsesThis = false;
	const queryRefs: Array<{
		readonly startOffset: number;
		readonly endOffset: number;
		readonly rawImage: string;
		readonly queryName: string;
		readonly suffixAfterName: string;
	}> = [];

	for (let i = 0; i < lexed.tokens.length; i++) {
		const tok = lexed.tokens[i]!;
		if (tok.tokenType === ThisReference) {
			directUsesThis = true;
		} else if (tok.tokenType === QueryReference) {
			const decoded = decodeQueryReference(tok.image);
			if (decoded.ok) {
				const prefixLen = 6 + decoded.queryName.length; // 'query.' + queryName
				queryRefs.push({
					startOffset: tok.startOffset,
					endOffset: tok.startOffset + tok.image.length,
					rawImage: tok.image,
					queryName: decoded.queryName,
					suffixAfterName: tok.image.slice(prefixLen),
				});
			}
		}
	}

	return { rawQuery, directUsesThis, queryRefs };
}

export interface DeduplicatedGroupBatch {
	readonly qIdx: number;
	readonly dedupQueries: Record<string, string>;
	readonly queryHostDocs: Record<string, NormalizedDocument | null | undefined>;
	readonly subDedupMaps: Map<number, ReadonlyMap<string, string>>;
}

export function buildDeduplicatedGroupQueries(
	subs: readonly ActiveSubscription[],
	hostDocsByPath: ReadonlyMap<string, NormalizedDocument | null>,
	logger: LoggerPort | undefined,
): DeduplicatedGroupBatch {
	const queryToDedupKey = new Map<string, string>();
	const dedupQueries: Record<string, string> = Object.create(null) as Record<string, string>;
	const queryHostDocs: Record<string, NormalizedDocument | null | undefined> = Object.create(
		null,
	) as Record<string, NormalizedDocument | null | undefined>;
	const subDedupMaps = new Map<number, ReadonlyMap<string, string>>();
	let qIdx = 0;

	for (const sub of subs) {
		const effectiveHostPath = sub.pinnedFromPath ?? sub.sourcePath;
		const subSourceKey = effectiveHostPath ?? '';
		const subHostDoc =
			effectiveHostPath !== undefined
				? (hostDocsByPath.get(effectiveHostPath) ?? null)
				: undefined;

		const localInfoMap = new Map<string, TokenizedSubQuery>();
		const subDagInputs: Array<{
			readonly name: string;
			readonly ast: SearchAST | null;
		}> = [];
		const parsedDiagsByLocalName = new Map<
			string,
			ReturnType<typeof parseAndLowerQuery>['diagnostics']
		>();

		for (const [localName, rawQuery] of sub.entries) {
			localInfoMap.set(localName, tokenizeSubQuery(rawQuery));
			const parsed = parseAndLowerQuery(rawQuery);
			parsedDiagsByLocalName.set(localName, parsed.diagnostics);
			subDagInputs.push({ name: localName, ast: parsed.ast });
		}

		const subDag = analyzeQueryDependencyDag(subDagInputs, { checkUnknownRefs: true });
		for (const [localName, rawQuery] of sub.entries) {
			const unknownDiags = subDag.unknownRefDiagnosticsByQuery.get(localName) ?? [];
			const cycleDiags = subDag.cycleDiagnosticsByQuery.get(localName) ?? [];
			if (unknownDiags.length > 0 || cycleDiags.length > 0) {
				logQueryCompilation(logger, localName, rawQuery, {
					ast: null,
					prepared: null,
					diagnostics: [
						...(parsedDiagsByLocalName.get(localName) ?? []),
						...unknownDiags,
						...cycleDiags,
					],
					executable: false,
				});
			}
		}

		const resolvedByLocalName = new Map<string, string>();

		const resolveLocalDedupKey = (localName: string): string | undefined => {
			if (subDag.blockedQueryNames.has(localName)) return undefined;
			const existing = resolvedByLocalName.get(localName);
			if (existing !== undefined) return existing;
			const info = localInfoMap.get(localName);
			if (!info) return undefined;

			const resolvedRefKeys: string[] = [];
			for (let i = 0; i < info.queryRefs.length; i++) {
				const ref = info.queryRefs[i]!;
				const depKey = resolveLocalDedupKey(ref.queryName);
				if (depKey === undefined) return undefined;
				resolvedRefKeys.push(depKey);
			}

			let rewritten = info.rawQuery;
			for (let i = info.queryRefs.length - 1; i >= 0; i--) {
				const ref = info.queryRefs[i]!;
				const depKey = resolvedRefKeys[i]!;
				const replacement = `query.${depKey}${ref.suffixAfterName}`;
				rewritten =
					rewritten.slice(0, ref.startOffset) +
					replacement +
					rewritten.slice(ref.endOffset);
			}

			const compositeKey = info.directUsesThis
				? `${subSourceKey}\0${rewritten}`
				: `\0${rewritten}`;
			let dedupKey = queryToDedupKey.get(compositeKey);
			if (dedupKey === undefined) {
				dedupKey = `__q${qIdx++}`;
				queryToDedupKey.set(compositeKey, dedupKey);
				dedupQueries[dedupKey] = rewritten;
				if (info.directUsesThis && effectiveHostPath !== undefined) {
					queryHostDocs[dedupKey] = subHostDoc;
				}
			}
			resolvedByLocalName.set(localName, dedupKey);
			return dedupKey;
		};

		for (const [localName] of sub.entries) {
			resolveLocalDedupKey(localName);
		}
		subDedupMaps.set(sub.id, resolvedByLocalName);
	}

	return { qIdx, dedupQueries, queryHostDocs, subDedupMaps };
}
