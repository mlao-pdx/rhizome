import {
	findSingleDistanceCandidate,
	formatCanonicalExportPath,
	isStrictExportPathPrefix,
	osaDistanceMax1,
	parseExportPathString,
	RESERVED_NON_EXPORT_ROOTS,
	RHIZOME_CALENDAR_RESERVED_SEGMENTS,
	RHIZOME_CALENDAR_SCALAR_KEYS,
	RHIZOME_DOCX_KEYS,
	RHIZOME_SYSTEM_DOMAINS,
	RHIZOME_SYSTEM_ROOT,
	RHIZOME_TASKS_KEYS,
	RHIZOME_TYPOGRAPHY_KEYS,
	UNSAFE_EXPORT_PATH_SEGMENTS,
	validateExportPath,
	type ExportPathValidationMode,
	type ExportPathValidationResult,
	type RhizomeSystemDomain,
} from '@core/search';
import { isExportInvalidSentinel } from './export-conflict-sentinel';

export {
	findSingleDistanceCandidate,
	formatCanonicalExportPath,
	isStrictExportPathPrefix,
	osaDistanceMax1,
	parseExportPathString,
	RESERVED_NON_EXPORT_ROOTS,
	RHIZOME_CALENDAR_RESERVED_SEGMENTS,
	RHIZOME_CALENDAR_SCALAR_KEYS,
	RHIZOME_DOCX_KEYS,
	RHIZOME_SYSTEM_DOMAINS,
	RHIZOME_SYSTEM_ROOT,
	RHIZOME_TASKS_KEYS,
	RHIZOME_TYPOGRAPHY_KEYS,
	UNSAFE_EXPORT_PATH_SEGMENTS,
	validateExportPath,
	type ExportPathValidationMode,
	type ExportPathValidationResult,
	type RhizomeSystemDomain,
};

export interface SystemKeyValidatorSpec<T> {
	readonly defaultValue: T;
	readonly validate: (
		raw: unknown,
	) => { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string };
}

export type SystemDomainSchemaMap<TConfig extends Record<string, unknown>> = {
	readonly [K in keyof TConfig]: SystemKeyValidatorSpec<TConfig[K]>;
};

export interface SystemConfigFallbackWarning {
	readonly canonicalPath: string;
	readonly reason: string;
}

/**
 * Per-key `B.2 ▷ B.1` system export reader ("Judge, don't sentence", `Exports and Imports.md` §1.3 item 4):
 * validates each `rhizome.<domain>.<key>` independently, falling back to `B.1` `defaultValue` and invoking
 * `onFallback` for that key alone if clashing/cyclic (`'INVALID'`) or mistyped while keeping sibling keys active.
 */
export function readSystemDomainConfig<TConfig extends Record<string, unknown>>(
	domain: RhizomeSystemDomain,
	domainSubtree: Readonly<Record<string, unknown>> | null | undefined,
	schema: SystemDomainSchemaMap<TConfig>,
	onFallback?: (warning: SystemConfigFallbackWarning) => void,
): Readonly<TConfig> {
	const out = Object.create(null) as Record<string, unknown>;
	for (const key of Object.keys(schema) as Array<keyof TConfig & string>) {
		const spec = schema[key];
		const canonicalPath = formatCanonicalExportPath([RHIZOME_SYSTEM_ROOT, domain, key]);
		if (
			!domainSubtree ||
			typeof domainSubtree !== 'object' ||
			isExportInvalidSentinel(domainSubtree) ||
			!Object.prototype.hasOwnProperty.call(domainSubtree, key)
		) {
			if (domainSubtree && isExportInvalidSentinel(domainSubtree)) {
				onFallback?.({
					canonicalPath,
					reason: domainSubtree.conflict.issue,
				});
			}
			out[key] = spec.defaultValue;
			continue;
		}
		const rawVal = domainSubtree[key];
		if (rawVal === undefined) {
			out[key] = spec.defaultValue;
			continue;
		}
		if (isExportInvalidSentinel(rawVal)) {
			onFallback?.({
				canonicalPath,
				reason: rawVal.conflict.issue,
			});
			out[key] = spec.defaultValue;
			continue;
		}
		const checked = spec.validate(rawVal);
		if (!checked.ok) {
			onFallback?.({
				canonicalPath,
				reason: checked.reason,
			});
			out[key] = spec.defaultValue;
			continue;
		}
		out[key] = checked.value;
	}
	return Object.freeze(out) as Readonly<TConfig>;
}
