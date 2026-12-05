import {
	assessInlineStringType,
	extractFrontmatterKeyTypesFromOccurrences,
	extractFrontmatterKeyTypesFromRecord,
	isExplicitlyTypedUserProperty,
	joinInferredPropertyTypes,
	type NormalizedDocument,
	type ObsidianPropertyType,
	type PropertyOccurrence,
	type PropertyTypeRegistry,
	type ResolvedEngineConfig,
	type TypedPropertyValue,
} from '@core/search';

const EMPTY_TYPE_MAP: Readonly<PropertyTypeRegistry> = Object.freeze(
	Object.create(null) as PropertyTypeRegistry,
);

function sameTypeRegistry(
	a: Readonly<PropertyTypeRegistry> | undefined,
	b: Readonly<PropertyTypeRegistry>,
): boolean {
	if (!a) {
		return Object.keys(b).length === 0;
	}
	const aKeys = Object.keys(a);
	const bKeys = Object.keys(b);
	if (aKeys.length !== bKeys.length) {
		return false;
	}
	for (let i = 0; i < aKeys.length; i++) {
		const k = aKeys[i]!;
		if (a[k] !== b[k]) {
			return false;
		}
	}
	return true;
}

interface KeyTypeCounts {
	text: number;
	multitext: number;
	number: number;
	checkbox: number;
	date: number;
	datetime: number;
}

function computeEffectiveFromCounts(c: KeyTypeCounts): ObsidianPropertyType | undefined {
	const total = c.text + c.multitext + c.number + c.checkbox + c.date + c.datetime;
	if (total === 0) return undefined;
	if (c.multitext > 0) return 'multitext';
	if (c.text > 0) return 'text';
	const families =
		(c.number > 0 ? 1 : 0) + (c.checkbox > 0 ? 1 : 0) + (c.date + c.datetime > 0 ? 1 : 0);
	if (families > 1) return 'text';
	if (c.number > 0) return 'number';
	if (c.checkbox > 0) return 'checkbox';
	if (c.datetime > 0) return 'datetime';
	return 'date';
}

/**
 * Incrementally maintains the vault-wide Rung-2 frontmatter property type lattice
 * (`lowerKey -> ObsidianPropertyType`) with O(1) per-key semilattice reference counts
 * and a reverse index of inline property occurrences so frontmatter edits/deletions
 * invalidate only dependent inline notes in O(affected).
 */
export class FrontmatterTypeTracker {
	private readonly fmByPath = new Map<string, Readonly<PropertyTypeRegistry>>();
	private readonly countsByKey = new Map<string, KeyTypeCounts>();
	private readonly inlineKeysByPath = new Map<string, readonly string[]>();
	private readonly inlinePathsByKey = new Map<string, Set<string>>();
	private readonly trackedPaths = new Set<string>();
	private effectiveTypes: PropertyTypeRegistry = Object.create(null) as PropertyTypeRegistry;
	private cachedSnapshot: Readonly<PropertyTypeRegistry> | null = EMPTY_TYPE_MAP;
	private lastFingerprint = '';

	isPathTracked(path: string): boolean {
		return this.trackedPaths.has(path);
	}

	markPathTracked(path: string): void {
		this.trackedPaths.add(path);
	}

	hasMatchingFingerprint(fingerprint: string): boolean {
		return this.lastFingerprint === fingerprint;
	}

	getPathFrontmatterMap(path: string): Readonly<PropertyTypeRegistry> | undefined {
		return this.fmByPath.get(path);
	}

	clear(): void {
		this.fmByPath.clear();
		this.countsByKey.clear();
		this.inlineKeysByPath.clear();
		this.inlinePathsByKey.clear();
		this.trackedPaths.clear();
		this.effectiveTypes = Object.create(null) as PropertyTypeRegistry;
		this.cachedSnapshot = EMPTY_TYPE_MAP;
	}

	resetIfFingerprintChanged(fingerprint: string): void {
		if (this.lastFingerprint !== fingerprint) {
			this.lastFingerprint = fingerprint;
			this.clear();
		}
	}

	snapshot(): Readonly<PropertyTypeRegistry> {
		if (this.cachedSnapshot === null) {
			const copy = Object.assign(
				Object.create(null) as PropertyTypeRegistry,
				this.effectiveTypes,
			);
			this.cachedSnapshot = Object.freeze(copy);
		}
		return this.cachedSnapshot;
	}

	private adjustKeyCount(
		key: string,
		prevType?: ObsidianPropertyType,
		nextType?: ObsidianPropertyType,
	): void {
		if (prevType === nextType) return;
		let counts = this.countsByKey.get(key);
		if (!counts) {
			counts = { text: 0, multitext: 0, number: 0, checkbox: 0, date: 0, datetime: 0 };
			this.countsByKey.set(key, counts);
		}
		if (prevType !== undefined) {
			counts[prevType]--;
		}
		if (nextType !== undefined) {
			counts[nextType]++;
		}
	}

	private recomputeKeyEffectiveType(key: string, changedKeysOut?: Set<string>): boolean {
		const counts = this.countsByKey.get(key);
		const joined = counts ? computeEffectiveFromCounts(counts) : undefined;
		if (joined === undefined && counts) {
			this.countsByKey.delete(key);
		}
		const prev = this.effectiveTypes[key];
		if (prev === joined) {
			return false;
		}
		if (joined === undefined) {
			delete this.effectiveTypes[key];
		} else {
			this.effectiveTypes[key] = joined;
		}
		this.cachedSnapshot = null;
		changedKeysOut?.add(key);
		return true;
	}

	applyPathFrontmatterMap(
		path: string,
		nextMap: Readonly<PropertyTypeRegistry>,
		changedKeysOut?: Set<string>,
	): boolean {
		const prevMap = this.fmByPath.get(path);
		if (sameTypeRegistry(prevMap, nextMap)) {
			return false;
		}
		const touchedKeys = new Set<string>();
		if (prevMap) {
			for (const k of Object.keys(prevMap)) {
				const prevT = prevMap[k];
				const nextT = nextMap[k];
				if (prevT !== nextT) {
					this.adjustKeyCount(k, prevT, nextT);
					touchedKeys.add(k);
				}
			}
		}
		const nextKeys = Object.keys(nextMap);
		for (let i = 0; i < nextKeys.length; i++) {
			const k = nextKeys[i]!;
			if (prevMap && prevMap[k] !== undefined) continue;
			const nextT = nextMap[k]!;
			this.adjustKeyCount(k, undefined, nextT);
			touchedKeys.add(k);
		}
		if (nextKeys.length === 0) {
			this.fmByPath.delete(path);
		} else {
			this.fmByPath.set(path, nextMap);
		}

		let effectiveChanged = false;
		for (const k of touchedKeys) {
			if (this.recomputeKeyEffectiveType(k, changedKeysOut)) {
				effectiveChanged = true;
			}
		}
		return effectiveChanged;
	}

	upsertFrontmatterFromRecord(
		path: string,
		frontmatter: Readonly<Record<string, unknown>> | null | undefined,
		config: ResolvedEngineConfig,
		changedKeysOut?: Set<string>,
	): boolean {
		this.resetIfFingerprintChanged(config.normalizationFingerprint);
		this.trackedPaths.add(path);
		const nextMap = extractFrontmatterKeyTypesFromRecord(
			frontmatter,
			config.timeZone,
			config.propertyTypes,
		);
		return this.applyPathFrontmatterMap(path, nextMap, changedKeysOut);
	}

	recordInlineOccurrences(
		path: string,
		occurrences: readonly PropertyOccurrence[],
		config: ResolvedEngineConfig,
	): void {
		const prevKeys = this.inlineKeysByPath.get(path);
		if (prevKeys) {
			for (let i = 0; i < prevKeys.length; i++) {
				const k = prevKeys[i]!;
				const set = this.inlinePathsByKey.get(k);
				if (set) {
					set.delete(path);
					if (set.size === 0) {
						this.inlinePathsByKey.delete(k);
					}
				}
			}
		}
		const unique = new Set<string>();
		for (let i = 0; i < occurrences.length; i++) {
			const occ = occurrences[i]!;
			if (occ.source === 'frontmatter') continue;
			if (isExplicitlyTypedUserProperty(occ.key, config.propertyTypes)) continue;
			unique.add(occ.key);
		}
		if (unique.size === 0) {
			this.inlineKeysByPath.delete(path);
			return;
		}
		const keysArr = [...unique];
		this.inlineKeysByPath.set(path, keysArr);
		for (let i = 0; i < keysArr.length; i++) {
			const k = keysArr[i]!;
			let set = this.inlinePathsByKey.get(k);
			if (!set) {
				set = new Set<string>();
				this.inlinePathsByKey.set(k, set);
			}
			set.add(path);
		}
	}

	deletePath(path: string, changedKeysOut?: Set<string>): boolean {
		this.trackedPaths.delete(path);
		const prevInline = this.inlineKeysByPath.get(path);
		if (prevInline) {
			this.inlineKeysByPath.delete(path);
			for (let i = 0; i < prevInline.length; i++) {
				const k = prevInline[i]!;
				const set = this.inlinePathsByKey.get(k);
				if (set) {
					set.delete(path);
					if (set.size === 0) {
						this.inlinePathsByKey.delete(k);
					}
				}
			}
		}
		return this.applyPathFrontmatterMap(path, EMPTY_TYPE_MAP, changedKeysOut);
	}

	getAffectedInlinePaths(changedKeys: ReadonlySet<string>): Set<string> {
		const affected = new Set<string>();
		for (const k of changedKeys) {
			const paths = this.inlinePathsByKey.get(k);
			if (!paths) continue;
			for (const p of paths) {
				affected.add(p);
			}
		}
		return affected;
	}

	hasStalePropagatedInlineTypes(doc: NormalizedDocument, config: ResolvedEngineConfig): boolean {
		this.resetIfFingerprintChanged(config.normalizationFingerprint);
		let hasInline = false;
		for (let i = 0; i < doc.propertyOccurrences.length; i++) {
			if (doc.propertyOccurrences[i]!.source !== 'frontmatter') {
				hasInline = true;
				break;
			}
		}
		if (!hasInline) return false;

		const localFm = extractFrontmatterKeyTypesFromOccurrences(
			doc.propertyOccurrences,
			config.propertyTypes,
		);
		for (let i = 0; i < doc.propertyOccurrences.length; i++) {
			const occ = doc.propertyOccurrences[i]!;
			if (occ.source === 'frontmatter') continue;
			if (isExplicitlyTypedUserProperty(occ.key, config.propertyTypes)) continue;
			const propagated = joinInferredPropertyTypes(
				localFm[occ.key],
				this.effectiveTypes[occ.key],
			);
			if (propagated !== undefined) {
				if (occ.propertyType !== propagated) return true;
			} else {
				if (occ.typedValues.some((tv) => tv.kind === 'invalid')) {
					return true;
				}
				const recoverRaw = (tv: TypedPropertyValue): string =>
					tv.kind === 'text' ? tv.value : tv.kind === 'null' ? '' : tv.raw;
				let expectedRung3: ObsidianPropertyType;
				if (Array.isArray(occ.rawValue)) {
					let joined: ObsidianPropertyType | undefined;
					for (let j = 0; j < occ.typedValues.length; j++) {
						const elemRaw = recoverRaw(occ.typedValues[j]!);
						joined = joinInferredPropertyTypes(
							joined,
							assessInlineStringType(elemRaw, config.timeZone),
						);
					}
					expectedRung3 =
						joined === undefined
							? 'multitext'
							: joined === 'text'
								? 'multitext'
								: joined;
				} else {
					const scalarRaw =
						occ.typedValues.length > 0 ? recoverRaw(occ.typedValues[0]!) : '';
					expectedRung3 = assessInlineStringType(scalarRaw, config.timeZone) ?? 'text';
				}
				if (occ.propertyType !== expectedRung3) {
					return true;
				}
			}
		}
		return false;
	}
}
