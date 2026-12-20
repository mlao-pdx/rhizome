import { resolveFrontmatterClassifierEntry } from './inline-array-assessment';
import type { InlinePropertyInput, ObsidianMetadataCacheInput } from './metadata-normalizer-file';
import { processInlinePropertiesAndAttributions } from './metadata-normalizer-inline';
import type { PreparedInlineAttribution } from './metadata-normalizer-links';
import type { OriginTargetResolver } from './origin-resolver';
import {
	assessFrontmatterScalarType,
	assessFrontmatterValueType,
	assessInlineValueType,
	isExplicitlyTypedUserProperty,
	joinInferredPropertyTypes,
	projectCoercedScalar,
} from './property-assessment';
import {
	buildInvalidPropertyDiagnostic,
	coercePropertyValue,
	FORBIDDEN_KEYS,
	OMITTED_PROPERTY_VIEW_KEYS,
	resolveUserPropertyType,
	sanitizeLineNumber,
	sanitizeScalar,
} from './property-coercion';
import { stripTagHash } from './scopes';
import { extractValidSpan } from './span-table';
import {
	type DocumentDiagnostic,
	EMPTY_FROZEN_ARRAY,
	getSystemScopeForPropertyKey,
	type ObsidianPosInput,
	type ObsidianPropertyType,
	type PropertyOccurrence,
	type PropertySource,
	type PropertyTypeRegistry,
	type ResolvedEngineConfig,
	type SanitizedScalar,
	type TypedPropertyValue,
} from './types';

export interface NormalizedOccurrencesAndScopes {
	readonly propertyOccurrences: readonly PropertyOccurrence[];
	readonly propertySpanPairs: ReadonlyArray<readonly [number, number] | null>;
	readonly diagnostics: readonly DocumentDiagnostic[];
	readonly aliases: readonly string[];
	readonly aliasLocationTuples: readonly string[];
	readonly aliasSpanPairs: ReadonlyArray<readonly [number, number] | null>;
	readonly tags: readonly string[];
	readonly tagLocationTuples: readonly string[];
	readonly tagSpanPairs: ReadonlyArray<readonly [number, number] | null>;
	readonly cssclasses: readonly string[];
	readonly inlineAttributions: readonly PreparedInlineAttribution[];
	readonly positionedInlineAttributions: readonly PreparedInlineAttribution[];
}

export function normalizeOccurrencesAndScopes(
	filePath: string,
	fileBasename: string,
	cache: ObsidianMetadataCacheInput | null,
	resolvedConfig: ResolvedEngineConfig,
	inlineProperties: readonly InlinePropertyInput[],
	inferredFrontmatterTypes: Readonly<PropertyTypeRegistry> | undefined,
	originResolver: OriginTargetResolver,
	observeSpan: (pair: readonly [number, number] | null) => void,
): NormalizedOccurrencesAndScopes {
	const { timeZone, propertyTypes } = resolvedConfig;
	const localFrontmatterTypes = Object.create(null) as PropertyTypeRegistry;

	const propertyOccurrencesBuf: PropertyOccurrence[] = [];
	const propertySpanPairs: Array<readonly [number, number] | null> = [];
	const diagnosticsBuf: DocumentDiagnostic[] = [];

	const aliasSet = new Set<string>();
	const aliasLocationTuplesBuf: string[] = [];
	const aliasSpanPairs: Array<readonly [number, number] | null> = [];

	const tagSet = new Set<string>();
	const tagLocationTuplesBuf: string[] = [];
	const tagSpanPairs: Array<readonly [number, number] | null> = [];

	const cssclassSet = new Set<string>();

	const recordDocDiagnosticIfInvalid = (
		tv: TypedPropertyValue,
		key: string,
		rawKey: string,
		source: PropertySource,
		line: number | null,
		occurrenceIndex: number,
		valueIndex: number,
	): void => {
		const diag = buildInvalidPropertyDiagnostic(tv, {
			filePath,
			fileBasename,
			propertyKey: key,
			rawKey,
			source,
			line,
			occurrenceIndex,
			valueIndex,
			timeZone,
		});
		if (diag !== null) diagnosticsBuf.push(diag);
	};

	const recordSystemScopeEntry = (
		systemScope: 'tag' | 'aliases' | 'cssclasses',
		val: unknown,
		source: PropertySource,
		rawPosition?: ObsidianPosInput | null,
	): void => {
		const items = Array.isArray(val) ? (val as readonly unknown[]) : [val];
		if (systemScope === 'cssclasses') {
			if (source !== 'frontmatter') return;
			for (const item of items) {
				if (typeof item !== 'string') continue;
				for (const tok of item.split(/\s+/)) {
					if (tok.length > 0) cssclassSet.add(tok);
				}
			}
			return;
		}

		const occOrigin =
			source === 'frontmatter'
				? originResolver.noteOrigin
				: originResolver.resolve(rawPosition);
		const itemSpan = source === 'frontmatter' ? null : extractValidSpan(rawPosition);
		observeSpan(itemSpan);

		if (systemScope === 'aliases') {
			for (const item of items) {
				const s = sanitizeScalar(item);
				if (!s.valid) continue;
				const tv = coercePropertyValue(item, 'multitext', timeZone);
				if (tv.kind === 'text') {
					aliasSet.add(tv.value);
					aliasLocationTuplesBuf.push(tv.value, source, occOrigin);
					aliasSpanPairs.push(itemSpan);
				}
			}
			return;
		}

		for (const item of items) {
			const s = sanitizeScalar(item);
			if (!s.valid) continue;
			const tv = coercePropertyValue(item, 'text', timeZone);
			if (tv.kind === 'text') {
				const stripped = stripTagHash(tv.value);
				if (stripped) {
					tagSet.add(stripped);
					tagLocationTuplesBuf.push(stripped, source, occOrigin);
					tagSpanPairs.push(itemSpan);
				}
			}
		}
	};

	const addOccurrence = (
		rawKey: string,
		val: unknown,
		source: PropertySource,
		rawLine?: number | null,
		rawPosition?: ObsidianPosInput | null,
		rawContexts?: readonly string[],
		rawTags?: readonly string[],
	): void => {
		if (source === 'frontmatter' && rawKey === 'position') return;
		const trimmedKey = rawKey.trim();
		const key = trimmedKey.toLowerCase();
		if (
			!key ||
			FORBIDDEN_KEYS.has(key) ||
			FORBIDDEN_KEYS.has(trimmedKey) ||
			FORBIDDEN_KEYS.has(rawKey)
		) {
			return;
		}

		const systemScope = getSystemScopeForPropertyKey(key);
		if (systemScope !== undefined) {
			recordSystemScopeEntry(systemScope, val, source, rawPosition);
			return;
		}
		if (OMITTED_PROPERTY_VIEW_KEYS.has(key)) return;

		const line = sanitizeLineNumber(rawLine);
		const isExplicit = isExplicitlyTypedUserProperty(key, propertyTypes);
		const allowUncertain = source !== 'dataview';
		let propertyType: ObsidianPropertyType;

		if (isExplicit) {
			propertyType = resolveUserPropertyType(key, propertyTypes);
		} else if (source === 'frontmatter') {
			if (!Array.isArray(val) && !sanitizeScalar(val).valid) return;
			const assessed = assessFrontmatterValueType(val, timeZone);
			if (assessed !== undefined) {
				const joined = joinInferredPropertyTypes(localFrontmatterTypes[key], assessed);
				if (joined !== undefined) localFrontmatterTypes[key] = joined;
			}
			propertyType = assessed ?? (Array.isArray(val) ? 'multitext' : 'text');
		} else {
			const vaultPropagated =
				inferredFrontmatterTypes !== undefined &&
				Object.prototype.hasOwnProperty.call(inferredFrontmatterTypes, key)
					? inferredFrontmatterTypes[key]
					: undefined;
			const propagated = joinInferredPropertyTypes(
				localFrontmatterTypes[key],
				vaultPropagated,
			);
			propertyType =
				propagated ??
				assessInlineValueType(val, timeZone, allowUncertain) ??
				(Array.isArray(val) ? 'multitext' : 'text');
		}

		const occurrenceIndex = propertyOccurrencesBuf.length;
		const occOrigin =
			source === 'frontmatter'
				? originResolver.noteOrigin
				: originResolver.resolve(rawPosition);
		const occSpan = source === 'frontmatter' ? null : extractValidSpan(rawPosition);
		observeSpan(occSpan);

		const contexts: readonly string[] =
			rawContexts && rawContexts.length > 0 ? [...rawContexts] : EMPTY_FROZEN_ARRAY;
		const occTags: readonly string[] =
			rawTags && rawTags.length > 0 ? [...rawTags] : EMPTY_FROZEN_ARRAY;
		const coerceOpts = {
			allowUncertain,
			explicitTextType:
				isExplicit && (propertyType === 'text' || propertyType === 'multitext'),
		};

		if (Array.isArray(val)) {
			const sanitizedList: SanitizedScalar[] = [];
			const typedValues: TypedPropertyValue[] = [];
			const assessEachMultitextElement = !isExplicit && propertyType === 'multitext';
			for (const item of val as readonly unknown[]) {
				const s = sanitizeScalar(item);
				if (!s.valid) continue;
				const valueIndex = typedValues.length;
				const elemType = assessEachMultitextElement
					? (assessFrontmatterScalarType(item, timeZone) ?? 'text')
					: propertyType;
				const tv = coercePropertyValue(item, elemType, timeZone, coerceOpts);
				sanitizedList.push(projectCoercedScalar(tv, s.scalar, true));
				typedValues.push(tv);
				recordDocDiagnosticIfInvalid(
					tv,
					key,
					rawKey,
					source,
					line,
					occurrenceIndex,
					valueIndex,
				);
			}
			propertyOccurrencesBuf.push({
				key,
				rawKey,
				contexts,
				tags: occTags,
				source,
				origin: occOrigin,
				line,
				propertyType,
				rawValue: sanitizedList,
				typedValues,
			});
			propertySpanPairs.push(occSpan);
		} else {
			const s = sanitizeScalar(val);
			if (!s.valid) return;
			const scalarCoerceType =
				!isExplicit && propertyType === 'multitext'
					? (assessInlineValueType(val, timeZone, allowUncertain) ?? 'text')
					: propertyType;
			const tv = coercePropertyValue(val, scalarCoerceType, timeZone, coerceOpts);
			recordDocDiagnosticIfInvalid(tv, key, rawKey, source, line, occurrenceIndex, 0);
			const rawValue =
				isExplicit && propertyType === 'multitext'
					? tv.kind === 'null'
						? null
						: [projectCoercedScalar(tv, s.scalar, true)]
					: projectCoercedScalar(tv, s.scalar, false);
			propertyOccurrencesBuf.push({
				key,
				rawKey,
				contexts,
				tags: occTags,
				source,
				origin: occOrigin,
				line,
				propertyType,
				rawValue,
				typedValues: [tv],
			});
			propertySpanPairs.push(occSpan);
		}
	};

	for (const [k, v] of Object.entries(cache?.frontmatter ?? {})) {
		if (k === 'position') continue;
		const entry = resolveFrontmatterClassifierEntry(k, propertyTypes);
		addOccurrence(entry.key, v, 'frontmatter', null, null, entry.contexts);
	}

	const { inlineAttributions, positionedInlineAttributions } =
		processInlinePropertiesAndAttributions(
			inlineProperties,
			cache?.tags,
			timeZone,
			addOccurrence,
		);

	for (const t of cache?.tags ?? []) {
		const stripped = stripTagHash(t.tag);
		if (stripped) {
			tagSet.add(stripped);
			tagLocationTuplesBuf.push(stripped, 'inline', originResolver.resolve(t.position));
			const tagSpan = extractValidSpan(t.position);
			observeSpan(tagSpan);
			tagSpanPairs.push(tagSpan);
		}
	}

	return {
		propertyOccurrences:
			propertyOccurrencesBuf.length === 0 ? EMPTY_FROZEN_ARRAY : propertyOccurrencesBuf,
		propertySpanPairs,
		diagnostics: diagnosticsBuf.length === 0 ? EMPTY_FROZEN_ARRAY : diagnosticsBuf,
		aliases: aliasSet.size === 0 ? EMPTY_FROZEN_ARRAY : Array.from(aliasSet),
		aliasLocationTuples:
			aliasLocationTuplesBuf.length === 0 ? EMPTY_FROZEN_ARRAY : aliasLocationTuplesBuf,
		aliasSpanPairs,
		tags: tagSet.size === 0 ? EMPTY_FROZEN_ARRAY : Array.from(tagSet).sort(),
		tagLocationTuples:
			tagLocationTuplesBuf.length === 0 ? EMPTY_FROZEN_ARRAY : tagLocationTuplesBuf,
		tagSpanPairs,
		cssclasses: cssclassSet.size === 0 ? EMPTY_FROZEN_ARRAY : Array.from(cssclassSet),
		inlineAttributions,
		positionedInlineAttributions,
	};
}
