import { filterAndSortCandidates } from './completion-block-context';
import type { LanguageCompletionCandidate, LanguageCompletionResult } from './completion-engine';
import { buildEnumResult } from './completion-enum-slots';
import type { AsBindingRule, CompletionFilterMeta, CompletionTagMeta } from './completion-registry';
import { buildOpenEndedValueHintResult } from './completion-value-hints';

export interface ArgListConstructSpec {
	readonly kind: 'tag' | 'filter';
	readonly meta: CompletionTagMeta | CompletionFilterMeta;
	readonly argTextBeforeCursor: string;
	readonly textAfterCursor: string;
	readonly toDocOffset: (relOffset: number) => number;
	readonly cursorDocOffset: number;
}

export interface ScannedArgSegment {
	readonly start: number;
	readonly raw: string;
	readonly colonIndex: number;
	readonly namedKey: string | null;
}

const STRICT_POSITIONAL_FIRST_FILTERS: ReadonlySet<string> = new Set([
	'replace',
	'remove',
	'lookup',
	'dist',
	'fan',
]);

export function scanTopLevelArgSegments(argText: string): readonly ScannedArgSegment[] {
	const segments: ScannedArgSegment[] = [];
	let segStart = 0;
	let paren = 0;
	let bracket = 0;
	let brace = 0;
	let quote: '"' | "'" | null = null;
	let inTilde = false;
	let firstTopColon = -1;

	const pushSeg = (end: number) => {
		const raw = argText.slice(segStart, end);
		let namedKey: string | null = null;
		if (firstTopColon !== -1) {
			const head = argText.slice(segStart, firstTopColon).trim();
			if (/^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(head)) namedKey = head;
		}
		segments.push({
			start: segStart,
			raw,
			colonIndex: namedKey !== null ? firstTopColon - segStart : -1,
			namedKey,
		});
	};

	for (let i = 0; i < argText.length; i++) {
		const ch = argText[i]!;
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
		if (ch === '(') paren++;
		else if (ch === ')' && paren > 0) paren--;
		else if (ch === '[') bracket++;
		else if (ch === ']' && bracket > 0) bracket--;
		else if (ch === '{') brace++;
		else if (ch === '}' && brace > 0) brace--;
		else if (paren === 0 && bracket === 0 && brace === 0) {
			if (ch === ':' && firstTopColon === -1 && argText[i + 1] !== ':') {
				firstTopColon = i;
			} else if (ch === ',') {
				pushSeg(i);
				segStart = i + 1;
				firstTopColon = -1;
			}
		}
	}
	pushSeg(argText.length);
	return segments;
}

function isNonPathExprNeedingAs(exprBeforeSpace: string): boolean {
	const trimmed = exprBeforeSpace.trim();
	if (trimmed.length === 0 || /\bas(?:\s+[A-Za-z0-9_.-]*)?$/.test(trimmed)) return false;
	const lastChar = trimmed[trimmed.length - 1]!;
	if (
		lastChar === '"' ||
		lastChar === "'" ||
		lastChar === ')' ||
		lastChar === ']' ||
		lastChar === '~'
	) {
		return true;
	}
	if (/^(?:-?\d|\d{4}-\d{2})/.test(trimmed) && !/[A-Za-z_]$/.test(trimmed)) return true;
	return trimmed === 'true' || trimmed === 'false';
}

function slotAcceptsAsBinding(rule: AsBindingRule, isNamed: boolean, posIndex: number): boolean {
	if (rule === 'none') return false;
	if (rule === 'named-values' || rule === 'named-reducers') return isNamed;
	if (isNamed) return false;
	if (rule === 'all-positional') return true;
	if (rule === 'first-positional') return posIndex === 0;
	if (rule === 'second-positional') return posIndex === 1;
	return posIndex >= 1;
}

/**
 * Resolves `<ArgList>` completions (`mandatory-as`, closed enums, `asc`/`desc`, unused option keys).
 */
export function resolveArgListSlotCompletion(
	spec: ArgListConstructSpec,
): LanguageCompletionResult | null {
	const segments = scanTopLevelArgSegments(spec.argTextBeforeCursor);
	const activeSeg = segments[segments.length - 1]!;
	const usedNamedKeys = new Set<string>();
	let positionalIndex = 0;
	for (let i = 0; i < segments.length - 1; i++) {
		const seg = segments[i]!;
		if (seg.namedKey !== null) usedNamedKeys.add(seg.namedKey);
		else positionalIndex++;
	}

	const isNamed = activeSeg.namedKey !== null;
	const trimmedActiveSeg = activeSeg.raw.trimStart();
	const afterSegments = scanTopLevelArgSegments(spec.textAfterCursor);
	for (let j = 0; j < afterSegments.length; j++) {
		const afterSeg = afterSegments[j]!;
		if (afterSeg.namedKey === null) continue;
		if (j > 0 || trimmedActiveSeg.length === 0 || /^[\s,]/.test(spec.textAfterCursor)) {
			usedNamedKeys.add(afterSeg.namedKey);
		}
	}

	const exprInSeg = isNamed ? activeSeg.raw.slice(activeSeg.colonIndex + 1) : activeSeg.raw;
	const exprStartInArg = activeSeg.start + (isNamed ? activeSeg.colonIndex + 1 : 0);

	const enums =
		activeSeg.namedKey !== null
			? spec.meta.optionEnums && Object.hasOwn(spec.meta.optionEnums, activeSeg.namedKey)
				? spec.meta.optionEnums[activeSeg.namedKey]
				: undefined
			: spec.meta.positionalEnums && Object.hasOwn(spec.meta.positionalEnums, positionalIndex)
				? spec.meta.positionalEnums[positionalIndex]
				: undefined;
	if (enums && (exprInSeg.trim().length === 0 || !/\s+$/.test(exprInSeg.trimStart()))) {
		const res = buildEnumResult(enums, exprInSeg, exprStartInArg, spec);
		if (res) return res;
	}

	if (isNamed) {
		const openHint = buildOpenEndedValueHintResult(
			activeSeg.namedKey,
			positionalIndex,
			exprInSeg,
			spec,
		);
		if (openHint) return openHint;
	}

	const trailingWordMatch = /^([\s\S]*?\S)\s+([a-zA-Z]*)$/.exec(exprInSeg);
	if (trailingWordMatch) {
		const lhsExpr = trailingWordMatch[1]!;
		const wordPrefix = trailingWordMatch[2]!;
		const triggerFrom = spec.toDocOffset(exprStartInArg + exprInSeg.length - wordPrefix.length);
		const followUps: LanguageCompletionCandidate[] = [];
		if (
			slotAcceptsAsBinding(spec.meta.asBindingRule, isNamed, positionalIndex) &&
			isNonPathExprNeedingAs(lhsExpr)
		) {
			followUps.push({
				label: 'as',
				detail: 'Bind output field name (as <VarPath>)',
				categoryBadge: 'Keyword',
				icon: 'corner-down-right',
				insertText: 'as ',
				boostTier: 100,
				sortOrder: 0,
			});
		}
		if (
			spec.kind === 'filter' &&
			'supportsDirectionModifiers' in spec.meta &&
			spec.meta.supportsDirectionModifiers &&
			!isNamed &&
			!/\b(?:asc|desc)$/.test(lhsExpr.trim())
		) {
			followUps.push(
				{
					label: 'asc',
					detail: 'Ascending order (empty values last)',
					categoryBadge: 'Modifier',
					icon: 'arrow-up-narrow-wide',
					insertText: 'asc',
					sortOrder: 1,
				},
				{
					label: 'desc',
					detail: 'Descending order (empty values last)',
					categoryBadge: 'Modifier',
					icon: 'arrow-down-wide-narrow',
					insertText: 'desc',
					sortOrder: 2,
				},
			);
		}
		const rankedFollowUps = filterAndSortCandidates(followUps, wordPrefix);
		if (rankedFollowUps.length > 0) {
			return {
				slotKind: 'mandatory-as',
				triggerFrom,
				triggerTo: spec.cursorDocOffset,
				replaceFrom: triggerFrom,
				replaceTo: spec.cursorDocOffset,
				query: wordPrefix,
				candidates: rankedFollowUps,
			};
		}
	}

	if (!isNamed) {
		const trimmedSeg = trimmedActiveSeg;
		if (/^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(trimmedSeg) || trimmedSeg.length === 0) {
			const allowAtZero =
				spec.kind === 'tag'
					? spec.meta.name === 'prompt'
					: !STRICT_POSITIONAL_FIRST_FILTERS.has(spec.meta.name);
			if (segments.length > 1 || allowAtZero) {
				const leadWs = activeSeg.raw.length - trimmedSeg.length;
				const keyStart = spec.toDocOffset(activeSeg.start + leadWs);
				const leadSpace = leadWs === 0 ? ' ' : '';
				const repeatable =
					spec.kind === 'filter' && 'repeatableNamedOptions' in spec.meta
						? spec.meta.repeatableNamedOptions
						: [];
				const optionCandidates: LanguageCompletionCandidate[] = [];
				let idx = 0;
				for (const opt of repeatable) {
					optionCandidates.push({
						label: `${opt}:`,
						detail: `${spec.meta.name} rollup reducer`,
						categoryBadge: 'Option',
						icon: 'sliders-horizontal',
						insertText: `${leadSpace}${opt}: `,
						sortOrder: idx++,
					});
				}
				for (const opt of spec.meta.namedOptions) {
					if (!usedNamedKeys.has(opt)) {
						optionCandidates.push({
							label: `${opt}:`,
							detail: `${spec.meta.name} option`,
							categoryBadge: 'Option',
							icon: 'sliders-horizontal',
							insertText: `${leadSpace}${opt}: `,
							sortOrder: idx++,
						});
					}
				}
				const rankedOpts = filterAndSortCandidates(optionCandidates, trimmedSeg);
				if (
					rankedOpts.length > 0 &&
					(spec.kind === 'filter' ||
						segments.length > 1 ||
						trimmedSeg.length > 0 ||
						spec.meta.name === 'prompt')
				) {
					return {
						slotKind: 'arg-option-key',
						triggerFrom: keyStart,
						triggerTo: spec.cursorDocOffset,
						replaceFrom: keyStart,
						replaceTo: spec.cursorDocOffset,
						query: trimmedSeg,
						candidates: rankedOpts,
					};
				}
			}

			if (spec.kind === 'filter' && segments.length === 1 && trimmedSeg.length === 0) {
				const posHint = buildOpenEndedValueHintResult(
					null,
					positionalIndex,
					activeSeg.raw,
					spec,
				);
				if (posHint) return posHint;
			}
		}
	}
	return null;
}
