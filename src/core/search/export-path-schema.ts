import {
	findSingleDistanceCandidate,
	formatCanonicalExportPath,
	isStrictExportPathPrefix,
	osaDistanceMax1,
	parseExportPathString,
	RESERVED_NON_EXPORT_ROOTS,
	UNSAFE_EXPORT_PATH_SEGMENTS,
} from './export-path-canonical';

export {
	findSingleDistanceCandidate,
	formatCanonicalExportPath,
	isStrictExportPathPrefix,
	osaDistanceMax1,
	parseExportPathString,
	RESERVED_NON_EXPORT_ROOTS,
	UNSAFE_EXPORT_PATH_SEGMENTS,
};

export const RHIZOME_SYSTEM_ROOT = 'rhizome';

export const RHIZOME_SYSTEM_DOMAINS = Object.freeze([
	'calendar',
	'tasks',
	'typography',
	'docx',
] as const);

export type RhizomeSystemDomain = (typeof RHIZOME_SYSTEM_DOMAINS)[number];

export const RHIZOME_CALENDAR_SCALAR_KEYS = Object.freeze([
	'workdays',
	'hemisphere',
	'seasons',
	'observedHolidays',
] as const);

export const RHIZOME_CALENDAR_RESERVED_SEGMENTS = Object.freeze([
	...RHIZOME_CALENDAR_SCALAR_KEYS,
	'holidays',
] as const);

export const RHIZOME_TASKS_KEYS = Object.freeze(['briefing'] as const);

export const RHIZOME_TYPOGRAPHY_KEYS = Object.freeze([
	'quotes',
	'ellipsis',
	'dashes',
	'nbsp',
	'hairspace',
	'markdown',
] as const);

export const RHIZOME_DOCX_KEYS = Object.freeze(['paperSize', 'endMark'] as const);

export type ExportPathValidationMode = 'export' | 'import';

export interface ExportPathValidationResult {
	readonly ok: boolean;
	readonly canonicalPath: string;
	readonly issue: string | null;
	readonly hint: string | null;
	readonly suggestedCanonicalPath: string | null;
}

function okResult(canonicalPath: string): ExportPathValidationResult {
	return Object.freeze({
		ok: true,
		canonicalPath,
		issue: null,
		hint: null,
		suggestedCanonicalPath: null,
	});
}

function failResult(
	canonicalPath: string,
	issue: string,
	hint: string | null,
	suggestedCanonicalPath: string | null = null,
): ExportPathValidationResult {
	return Object.freeze({
		ok: false,
		canonicalPath,
		issue,
		hint:
			suggestedCanonicalPath !== null && hint === null
				? `Did you mean '${suggestedCanonicalPath}'?`
				: hint,
		suggestedCanonicalPath,
	});
}

function validateClosedDomainLeaf(
	segments: readonly string[],
	domain: RhizomeSystemDomain,
	allowedKeys: readonly string[],
	mode: ExportPathValidationMode,
	canonicalPath: string,
): ExportPathValidationResult {
	if (segments.length === 2) {
		if (mode === 'import') return okResult(canonicalPath);
		return failResult(
			canonicalPath,
			`Cannot export a scalar directly to reserved system namespace 'rhizome.${domain}'.`,
			`Export a specific key under 'rhizome.${domain}.*' (${allowedKeys.map((k) => `'rhizome.${domain}.${k}'`).join(', ')}).`,
		);
	}
	const key = segments[2]!;
	if (segments.length > 3) {
		return failResult(
			canonicalPath,
			`Invalid system path '${canonicalPath}': 'rhizome.${domain}' supports only direct keys (${allowedKeys.map((k) => `'${k}'`).join(', ')}).`,
			`Use a valid 'rhizome.${domain}.<key>' path.`,
		);
	}
	if (allowedKeys.includes(key)) {
		return okResult(canonicalPath);
	}
	const closeKey = findSingleDistanceCandidate(key, allowedKeys);
	const suggested = closeKey
		? formatCanonicalExportPath([RHIZOME_SYSTEM_ROOT, domain, closeKey])
		: null;
	return failResult(
		canonicalPath,
		`Unknown reserved '${RHIZOME_SYSTEM_ROOT}.${domain}' configuration key '${key}' in '${canonicalPath}'.`,
		suggested
			? `Change '${canonicalPath}' to '${suggested}'.`
			: `Supported 'rhizome.${domain}' keys are ${allowedKeys.map((k) => `'rhizome.${domain}.${k}'`).join(', ')}.`,
		suggested,
	);
}

/**
 * Validates `<ExportPath>` segments for `{% export %}` (`mode: 'export'`) or
 * `{% import %}` / `@import.<ExportPath>` (`mode: 'import'`).
 */
export function validateExportPath(
	segments: readonly string[],
	mode: ExportPathValidationMode,
): ExportPathValidationResult {
	const canonicalPath = formatCanonicalExportPath(segments);
	if (segments.length === 0) {
		return failResult(
			'',
			mode === 'export'
				? 'Export path cannot be empty.'
				: "Import path cannot be empty (specify a path such as '@import.project.finish').",
			null,
		);
	}

	for (let i = 0; i < segments.length; i++) {
		const seg = segments[i]!;
		if (seg.length === 0) {
			return failResult(canonicalPath, 'Export path segments cannot be empty.', null);
		}
		if (UNSAFE_EXPORT_PATH_SEGMENTS.has(seg)) {
			return failResult(
				canonicalPath,
				`Unsafe property segment '${seg}' is not allowed in '${canonicalPath}'.`,
				"Avoid '__proto__', 'constructor', and 'prototype' in export and import paths.",
			);
		}
	}

	const root = segments[0]!;
	if (root.startsWith('@') || RESERVED_NON_EXPORT_ROOTS.has(root)) {
		return failResult(
			canonicalPath,
			`Reserved identifier '${root}' cannot be used as an export path root.`,
			'Choose a domain namespace such as `project.*` or `metrics.*`.',
		);
	}

	if (root !== RHIZOME_SYSTEM_ROOT) {
		return okResult(canonicalPath);
	}

	if (segments.length === 1) {
		if (mode === 'import') return okResult(canonicalPath);
		return failResult(
			canonicalPath,
			"Cannot export a scalar directly to the reserved 'rhizome' system root.",
			"Export to a supported system key under 'rhizome.calendar.*', 'rhizome.tasks.*', 'rhizome.typography.*', or 'rhizome.docx.*'.",
		);
	}

	const domain = segments[1]!;
	if (!(RHIZOME_SYSTEM_DOMAINS as readonly string[]).includes(domain)) {
		const closeDomain = findSingleDistanceCandidate(domain, RHIZOME_SYSTEM_DOMAINS);
		let suggested: string | null = null;
		if (closeDomain !== null) {
			const checkFixed = validateExportPath(
				[RHIZOME_SYSTEM_ROOT, closeDomain, ...segments.slice(2)],
				mode,
			);
			if (checkFixed.ok) suggested = checkFixed.canonicalPath;
		}
		return failResult(
			canonicalPath,
			`Unknown reserved 'rhizome.*' system domain '${domain}' in '${canonicalPath}'.`,
			suggested
				? `Change '${canonicalPath}' to '${suggested}'.`
				: "Supported 'rhizome.*' domains are 'rhizome.calendar', 'rhizome.tasks', 'rhizome.typography', and 'rhizome.docx'.",
			suggested,
		);
	}

	if (domain === 'tasks') {
		return validateClosedDomainLeaf(segments, 'tasks', RHIZOME_TASKS_KEYS, mode, canonicalPath);
	}
	if (domain === 'typography') {
		return validateClosedDomainLeaf(
			segments,
			'typography',
			RHIZOME_TYPOGRAPHY_KEYS,
			mode,
			canonicalPath,
		);
	}
	if (domain === 'docx') {
		return validateClosedDomainLeaf(segments, 'docx', RHIZOME_DOCX_KEYS, mode, canonicalPath);
	}

	if (segments.length === 2) {
		if (mode === 'import') return okResult(canonicalPath);
		return failResult(
			canonicalPath,
			"Cannot export a scalar directly to reserved system namespace 'rhizome.calendar'.",
			"Export a calendar key such as 'rhizome.calendar.workdays' or a named anchor under 'rhizome.calendar.holidays.<name>' / 'rhizome.calendar.<category>.<name>'.",
		);
	}

	const calSeg = segments[2]!;
	if (segments.length === 3) {
		if ((RHIZOME_CALENDAR_SCALAR_KEYS as readonly string[]).includes(calSeg)) {
			return okResult(canonicalPath);
		}
		if (calSeg === 'holidays') {
			if (mode === 'import') return okResult(canonicalPath);
			return failResult(
				canonicalPath,
				"Cannot export directly to 'rhizome.calendar.holidays' without a holiday name.",
				'Specify a holiday name, e.g. `rhizome.calendar.holidays["Veterans Day"]`.',
			);
		}
		const closeCal = findSingleDistanceCandidate(calSeg, RHIZOME_CALENDAR_RESERVED_SEGMENTS);
		if (closeCal !== null) {
			const canSuggest =
				mode === 'import' ||
				(RHIZOME_CALENDAR_SCALAR_KEYS as readonly string[]).includes(closeCal);
			const suggested = canSuggest
				? formatCanonicalExportPath([RHIZOME_SYSTEM_ROOT, 'calendar', closeCal])
				: null;
			return failResult(
				canonicalPath,
				`Mistyped reserved 'rhizome.calendar' key '${calSeg}' in '${canonicalPath}'.`,
				suggested
					? `Change '${canonicalPath}' to '${suggested}'.`
					: `Did you mean 'rhizome.calendar.${closeCal}.<name>'?`,
				suggested,
			);
		}
		if (mode === 'import') return okResult(canonicalPath);
		return failResult(
			canonicalPath,
			`Custom 'rhizome.calendar.${calSeg}' anchor categories require an anchor name ('rhizome.calendar.${calSeg}.<name>').`,
			`Export named anchors as 'rhizome.calendar.${calSeg}.<name>', or use one of the reserved settings ('workdays', 'hemisphere', 'seasons', 'observedHolidays').`,
		);
	}

	if (segments.length === 4) {
		if ((RHIZOME_CALENDAR_SCALAR_KEYS as readonly string[]).includes(calSeg)) {
			return failResult(
				canonicalPath,
				`'rhizome.calendar.${calSeg}' is a scalar calendar setting and does not accept subkeys.`,
				`Use 'rhizome.calendar.${calSeg}' directly.`,
			);
		}
		if (calSeg === 'holidays') return okResult(canonicalPath);
		const closeCal = findSingleDistanceCandidate(calSeg, RHIZOME_CALENDAR_RESERVED_SEGMENTS);
		if (closeCal !== null) {
			const suggested =
				closeCal === 'holidays'
					? formatCanonicalExportPath([
							RHIZOME_SYSTEM_ROOT,
							'calendar',
							'holidays',
							segments[3]!,
						])
					: null;
			return failResult(
				canonicalPath,
				`Category '${calSeg}' in '${canonicalPath}' collides with reserved 'rhizome.calendar.${closeCal}' by a single-character typo.`,
				suggested
					? `Change '${canonicalPath}' to '${suggested}'.`
					: `Use 'rhizome.calendar.${closeCal}' or choose a distinct category name.`,
				suggested,
			);
		}
		return okResult(canonicalPath);
	}

	return failResult(
		canonicalPath,
		`Invalid system path '${canonicalPath}': 'rhizome.calendar' supports at most 2 levels ('rhizome.calendar.<category>.<name>').`,
		"Shorten the path to 'rhizome.calendar.<category>.<name>'.",
	);
}
