import {
	collectQueryTargetCoercionDiagnostics,
	type DocumentDiagnostic,
	encodeDoubleQuoted,
	formatInlineCode,
	type PropertyOccurrence,
	type ResolvedEngineConfig,
	type UnassignedTargetExpectation,
} from '@core/search';
import { escapeExplainProse, type ExplainListItem } from './list-formatter';

const COERCION_NUM_FMT = new Intl.NumberFormat('en-US');
const MAX_COERCION_SAMPLE_NOTES = 5;
const UNSAFE_WIKILINK_CHARS_RE = /[[\]|#^\\\r\n]/;

/**
 * Formats a safe Obsidian `[[path]]` wikilink when `vaultPath` has no unsafe characters,
 * falling back to an inline code span.
 */
export function formatSafeExplainFileLink(vaultPath: string): string {
	const trimmed = vaultPath.trim();
	if (trimmed.length > 0 && !UNSAFE_WIKILINK_CHARS_RE.test(trimmed)) {
		return `[[${trimmed}]]`;
	}
	return formatInlineCode(trimmed);
}

/**
 * Formats a safe Obsidian `[[target|alias]]` wikilink when both `vaultPath` and `alias` contain
 * no unsafe WikiLink/Markdown-injection characters, falling back to an inline code span of `alias`.
 */
export function formatSafeExplainAliasedLink(vaultPath: string | null, alias: string): string {
	const cleanAlias = alias.replace(/[\r\n]+/g, ' ').trim() || 'outcome';
	if (vaultPath) {
		const target = vaultPath.trim().replace(/\.md$/i, '');
		if (
			target.length > 0 &&
			!UNSAFE_WIKILINK_CHARS_RE.test(target) &&
			!UNSAFE_WIKILINK_CHARS_RE.test(cleanAlias)
		) {
			return `[[${target}|${cleanAlias}]]`;
		}
	}
	return formatInlineCode(cleanAlias);
}

/**
 * Minimal document shape required to aggregate queried property coercion diagnostics.
 */
export interface CoercionInspectableDocument {
	readonly file: { readonly path: string; readonly basename?: string | undefined };
	readonly diagnostics: readonly DocumentDiagnostic[];
	readonly propertyOccurrences?: readonly PropertyOccurrence[] | undefined;
}

export interface AggregatedCoercionGroup {
	readonly propertyKey: string;
	readonly expectedType: string;
	readonly totalFailures: number;
	readonly sampleNotePaths: readonly string[];
	readonly sampleRawValue: string;
}

interface RawCoercionBucket {
	readonly propertyKey: string;
	readonly expectedType: string;
	totalFailures: number;
	readonly notePaths: Set<string>;
	readonly sampleRawValue: string;
}

export type CoercionIndexByKey = ReadonlyMap<string, readonly RawCoercionBucket[]>;

function recordCoercionDiagnosticIntoBuckets(
	buckets: Map<string, RawCoercionBucket>,
	filePath: string,
	diag: DocumentDiagnostic,
): void {
	const lowerKey = diag.propertyKey.toLowerCase();
	const mapKey = `${lowerKey}\0${diag.expectedType}`;
	let bucket = buckets.get(mapKey);
	if (!bucket) {
		bucket = {
			propertyKey: lowerKey,
			expectedType: diag.expectedType,
			totalFailures: 0,
			notePaths: new Set<string>(),
			sampleRawValue: diag.rawValue,
		};
		buckets.set(mapKey, bucket);
	}
	bucket.totalFailures++;
	bucket.notePaths.add(filePath);
}

function finalizeCoercionBuckets(
	buckets: Map<string, RawCoercionBucket>,
): AggregatedCoercionGroup[] {
	return [...buckets.values()]
		.sort((a, b) =>
			a.propertyKey < b.propertyKey
				? -1
				: a.propertyKey > b.propertyKey
					? 1
					: a.expectedType < b.expectedType
						? -1
						: a.expectedType > b.expectedType
							? 1
							: 0,
		)
		.map((b) => ({
			propertyKey: b.propertyKey,
			expectedType: b.expectedType,
			totalFailures: b.totalFailures,
			sampleNotePaths: [...b.notePaths].sort().slice(0, MAX_COERCION_SAMPLE_NOTES),
			sampleRawValue: b.sampleRawValue,
		}));
}

/**
 * Pre-buckets normalization-time property coercion diagnostics across `documents` for `targetKeys`.
 */
export function buildCoercionIndexForKeys(
	targetKeys: ReadonlySet<string>,
	documents: readonly CoercionInspectableDocument[] | undefined,
): CoercionIndexByKey {
	const result = new Map<string, RawCoercionBucket[]>();
	if (!documents || documents.length === 0 || targetKeys.size === 0) {
		return result;
	}

	const matchAll = targetKeys.has('*');
	const buckets = new Map<string, RawCoercionBucket>();

	for (const doc of documents) {
		for (const diag of doc.diagnostics) {
			const lowerKey = diag.propertyKey.toLowerCase();
			if (!matchAll && !targetKeys.has(lowerKey)) continue;
			recordCoercionDiagnosticIntoBuckets(buckets, doc.file.path, diag);
		}
	}

	for (const bucket of buckets.values()) {
		let list = result.get(bucket.propertyKey);
		if (!list) {
			list = [];
			result.set(bucket.propertyKey, list);
		}
		list.push(bucket);
	}
	return result;
}

/**
 * Collects aggregated unusable-property-value groups for a single query across both configured
 * (`types.json` / frontmatter) diagnostics and per-query unassigned target expectations.
 */
export function lookupCoercionGroupsForQuery(
	queriedKeys: ReadonlySet<string>,
	coercionIndex: CoercionIndexByKey,
	expectations: readonly UnassignedTargetExpectation[],
	documents: readonly CoercionInspectableDocument[] | undefined,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
): readonly AggregatedCoercionGroup[] {
	if (queriedKeys.size === 0 && expectations.length === 0) {
		return [];
	}
	const buckets = new Map<string, RawCoercionBucket>();

	if (queriedKeys.size > 0 && coercionIndex.size > 0) {
		const keysToRead = queriedKeys.has('*')
			? [...coercionIndex.keys()].sort()
			: [...queriedKeys].sort();
		for (const k of keysToRead) {
			const groups = coercionIndex.get(k);
			if (!groups) continue;
			for (const g of groups) {
				buckets.set(`${g.propertyKey}\0${g.expectedType}`, {
					propertyKey: g.propertyKey,
					expectedType: g.expectedType,
					totalFailures: g.totalFailures,
					notePaths: new Set(g.notePaths),
					sampleRawValue: g.sampleRawValue,
				});
			}
		}
	}

	if (expectations.length > 0 && documents && documents.length > 0) {
		for (let i = 0; i < documents.length; i++) {
			const doc = documents[i]!;
			const targetDiags = collectQueryTargetCoercionDiagnostics(
				doc,
				expectations,
				resolvedConfig,
				referenceTimeMs,
			);
			for (let j = 0; j < targetDiags.length; j++) {
				recordCoercionDiagnosticIntoBuckets(buckets, doc.file.path, targetDiags[j]!);
			}
		}
	}

	return finalizeCoercionBuckets(buckets);
}

/**
 * Formats an {@link AggregatedCoercionGroup} as a plain-language `Unusable Property Values`
 * {@link ExplainListItem} with sample raw value, up to `5` `[[Note]]` links, and a `**Fix**:` hint.
 */
export function formatCoercionExplainItem(group: AggregatedCoercionGroup): ExplainListItem {
	const countFmt = COERCION_NUM_FMT.format(group.totalFailures);
	const propCode = formatInlineCode(`.${group.propertyKey}`);
	const typeCode = formatInlineCode(group.expectedType);
	const quotedRaw = formatInlineCode(encodeDoubleQuoted(group.sampleRawValue));
	const safeSample = escapeExplainProse(quotedRaw);
	const links = group.sampleNotePaths.map((p) => formatSafeExplainFileLink(p)).join(', ');
	const extraCount = Math.max(0, group.totalFailures - group.sampleNotePaths.length);
	const moreSuffix = extraCount > 0 ? ` (+ ${COERCION_NUM_FMT.format(extraCount)} more)` : '';
	const samplePrefix = group.totalFailures > 1 ? 'such as ' : '';
	const invalidCheck = formatInlineCode(`.${group.propertyKey} is invalid`);

	return {
		lead: `**Unusable Property Values**: \`${countFmt}\` ${group.totalFailures === 1 ? 'note has' : 'notes have'} a ${propCode} value that could not be read as a ${typeCode} (${samplePrefix}${safeSample} in ${links}${moreSuffix}); unusable values are skipped during matching.`,
		blocks: [
			{
				kind: 'paragraph',
				text: `**Fix**: Replace ${safeSample} with a valid ${typeCode} value or check ${invalidCheck} to list notes that need cleanup.`,
			},
		],
	};
}
