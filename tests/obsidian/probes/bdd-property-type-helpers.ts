import type { App } from 'obsidian';
import { XxHash64Accumulator } from '@core/hash/xxhash64';
import { isValidPropertyType, type ObsidianPropertyType } from '@core/search/types';
import type RhizomePlugin from '../../../src/main';
import { ProbeError } from './probe-harness';

/** Strict prefix pattern required for any property key mutated in `.obsidian/types.json` during BDD runs. */
export const SEEDED_TEST_PROPERTY_KEY_RE = /^bdd[a-z0-9_ >()|:]*$/i;

interface PriorAssignedWidget {
	readonly name: string;
	readonly widget: string;
}

interface InternalMetadataTypeManager {
	readonly assignedWidgets?: Record<string, { name: string; widget: string } | undefined>;
	setType?: (name: string, widget: string) => Promise<void>;
	unsetType?: (name: string) => Promise<void>;
}

interface WindowWithSeededPropertyTypes {
	__rhizomeBddSeededPropertyTypes?: Map<string, PriorAssignedWidget | null>;
}

function getSeededPropertyTypeMap(): Map<string, PriorAssignedWidget | null> {
	const g = (
		typeof window !== 'undefined' ? window : globalThis
	) as WindowWithSeededPropertyTypes;
	g.__rhizomeBddSeededPropertyTypes ??= new Map<string, PriorAssignedWidget | null>();
	return g.__rhizomeBddSeededPropertyTypes;
}

function getMetadataTypeManager(app: App): InternalMetadataTypeManager | null {
	return (
		(app as { metadataTypeManager?: InternalMetadataTypeManager }).metadataTypeManager ?? null
	);
}

function resolveTypesJsonPath(app: App): string {
	return `${(app.vault.configDir || '.obsidian').replace(/\/+$/g, '')}/types.json`;
}

/**
 * Validates that a test-seeded vault property key is strictly `bdd*`-prefixed so automated tests
 * never alter author property definitions in `.obsidian/types.json`.
 */
export function assertSeededTestPropertyKey(rawKey: unknown): string {
	if (typeof rawKey !== 'string') {
		throw new ProbeError(
			'PATH_GUARD_VIOLATION',
			'Seeded vault property key must be a non-empty "bdd*"-prefixed string.',
		);
	}
	const trimmed = rawKey.trim();
	if (!SEEDED_TEST_PROPERTY_KEY_RE.test(trimmed)) {
		throw new ProbeError(
			'PATH_GUARD_VIOLATION',
			`Seeded vault property key "${rawKey}" must match ${String(SEEDED_TEST_PROPERTY_KEY_RE)}.`,
		);
	}
	return trimmed;
}

async function mutateFallbackTypesJson(
	app: App,
	mutator: (types: Record<string, string>) => void,
): Promise<void> {
	const adapter = app.vault.adapter;
	if (!adapter || typeof adapter.read !== 'function' || typeof adapter.write !== 'function') {
		return;
	}
	const typesPath = resolveTypesJsonPath(app);
	let parsedTypes: Record<string, string> = {};
	if (typeof adapter.exists === 'function' && (await adapter.exists(typesPath))) {
		try {
			const raw = JSON.parse(await adapter.read(typesPath)) as {
				types?: Record<string, string>;
			};
			if (raw && typeof raw.types === 'object' && raw.types !== null) {
				parsedTypes = { ...raw.types };
			}
		} catch {
			parsedTypes = {};
		}
	}
	mutator(parsedTypes);
	await adapter.write(typesPath, JSON.stringify({ types: parsedTypes }, null, 2));
}

async function invalidatePluginPropertyTypeCaches(app: App, plugin: RhizomePlugin): Promise<void> {
	if (plugin.propertyTypeStore) {
		await plugin.propertyTypeStore.forceReload();
		return;
	}
	const typesPath = resolveTypesJsonPath(app);
	plugin.documentCache?.clear();
	plugin.codeBlockRenderCache?.clear();
	plugin.inlineHostResolver?.notifyMetadataChanged(typesPath);
	plugin.activeQueryRoster?.markVaultDirty();
	plugin.activeQueryRoster?.resetAll();
}

/**
 * Registers `rawKey` (`bdd*`) with `propertyType` in Obsidian's `metadataTypeManager` (`types.json`),
 * recording its prior state so `purgeSeededPropertyTypes` restores `.obsidian/types.json` cleanly.
 */
export async function setSeededTestPropertyType(
	app: App,
	plugin: RhizomePlugin,
	rawKey: string,
	propertyType: ObsidianPropertyType,
): Promise<string> {
	const safeKey = assertSeededTestPropertyKey(rawKey);
	if (!isValidPropertyType(propertyType)) {
		throw new ProbeError(
			'INVALID_INPUT',
			`Unsupported Obsidian property type "${String(propertyType)}".`,
		);
	}
	const lowerKey = safeKey.toLowerCase();
	const seeded = getSeededPropertyTypeMap();
	const mtm = getMetadataTypeManager(app);

	if (mtm && typeof mtm.setType === 'function') {
		if (!seeded.has(lowerKey)) {
			const prior = mtm.assignedWidgets?.[lowerKey];
			seeded.set(lowerKey, prior ? { name: prior.name, widget: prior.widget } : null);
		}
		await mtm.setType(safeKey, propertyType);
	} else {
		await mutateFallbackTypesJson(app, (types) => {
			let existingMatch: PriorAssignedWidget | null = null;
			for (const existingKey of Object.keys(types)) {
				if (existingKey.toLowerCase() === lowerKey) {
					existingMatch = { name: existingKey, widget: types[existingKey]! };
					if (existingKey !== safeKey) {
						delete types[existingKey];
					}
				}
			}
			if (!seeded.has(lowerKey)) {
				seeded.set(lowerKey, existingMatch);
			}
			types[safeKey] = propertyType;
		});
	}

	await invalidatePluginPropertyTypeCaches(app, plugin);
	return safeKey;
}

/** Restores or unsets all `bdd*` property types seeded during the current scenario or suite. */
export async function purgeSeededPropertyTypes(app: App, plugin: RhizomePlugin): Promise<number> {
	const seeded = getSeededPropertyTypeMap();
	if (seeded.size === 0) {
		return 0;
	}
	const entries = [...seeded.entries()];
	const mtm = getMetadataTypeManager(app);

	for (const [lowerKey, prior] of entries) {
		if (mtm && typeof mtm.setType === 'function' && typeof mtm.unsetType === 'function') {
			if (prior !== null) {
				if (mtm.assignedWidgets?.[lowerKey]) {
					mtm.assignedWidgets[lowerKey].name = prior.name;
				}
				await mtm.setType(prior.name, prior.widget);
			} else {
				await mtm.unsetType(lowerKey);
			}
		} else {
			await mutateFallbackTypesJson(app, (types) => {
				for (const k of Object.keys(types)) {
					if (k.toLowerCase() === lowerKey) {
						delete types[k];
					}
				}
				if (prior !== null) {
					types[prior.name] = prior.widget;
				}
			});
		}
		seeded.delete(lowerKey);
	}

	await invalidatePluginPropertyTypeCaches(app, plugin);
	return entries.length;
}

/** Computes an xxHash64 digest of `<configDir>/types.json` to verify suite teardown restoration. */
export async function computeTypesJsonDigest(app: App): Promise<string> {
	const acc = new XxHash64Accumulator();
	const typesPath = resolveTypesJsonPath(app);
	acc.updateString(typesPath);
	const adapter = app.vault.adapter;
	if (!adapter || typeof adapter.exists !== 'function' || !(await adapter.exists(typesPath))) {
		acc.updateString('__TYPES_JSON_ABSENT__');
		return acc.digest().hex;
	}
	acc.updateString('__TYPES_JSON_PRESENT__');
	acc.updateString(await adapter.read(typesPath));
	return acc.digest().hex;
}
