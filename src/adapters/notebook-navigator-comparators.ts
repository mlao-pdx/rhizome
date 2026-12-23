import type { TFile } from 'obsidian';
import {
	type NormalizedNnSettings,
	parseNnSettings,
	type ResolvedFolderSortRule,
} from './notebook-navigator-settings';

export { type NormalizedNnSettings, parseNnSettings };

const NATURAL_COLLATOR = new Intl.Collator(undefined, {
	numeric: true,
	sensitivity: 'base',
	usage: 'sort',
});
const STRICT_NUMBER_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;
const ISO_DATE_RE =
	/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const WIKILINK_RE = /^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]$/;

export function compareNaturalStrings(a: string, b: string): number {
	return NATURAL_COLLATOR.compare(a, b) || a.length - b.length;
}

function lookupFrontmatterCaseInsensitive(
	fm: Record<string, unknown> | null | undefined,
	targetKey: string,
): unknown {
	if (!fm || targetKey.length === 0) return undefined;
	if (Object.prototype.hasOwnProperty.call(fm, targetKey)) return fm[targetKey];
	const lower = targetKey.toLowerCase();
	for (const k of Object.keys(fm)) {
		if (k.trim().toLowerCase() === lower) return fm[k];
	}
	return undefined;
}

export function resolveExpectedFolderNoteBasename(
	folderName: string,
	settings: NormalizedNnSettings,
): string | null {
	if (!settings.enableFolderNotes || !settings.folderNoteIsMarkdown || folderName.length === 0) {
		return null;
	}
	const stripped = settings.folderNotePattern.replace(/\.md$/iu, '');
	const resolved = stripped
		.replace(/\{\{\s*folder\s*\}\}|\{\s*folder\s*\}/giu, folderName)
		.trim();
	return resolved.length > 0 ? resolved : folderName;
}

export function resolveDisplayTitleFromFrontmatter(
	fallbackBasename: string,
	fm: Record<string, unknown> | null | undefined,
	settings: NormalizedNnSettings,
): string {
	if (!settings.useFrontmatterMetadata || !fm || settings.frontmatterNameFields.length === 0) {
		return fallbackBasename;
	}
	for (const candidate of settings.frontmatterNameFields) {
		const rawVal = lookupFrontmatterCaseInsensitive(fm, candidate);
		if (typeof rawVal === 'string' && rawVal.trim().length > 0) return rawVal.trim();
		if (Array.isArray(rawVal)) {
			for (const el of rawVal) {
				if (typeof el === 'string' && el.trim().length > 0) return el.trim();
			}
		}
	}
	return fallbackBasename;
}

function resolveTimestampMs(
	file: TFile,
	fm: Record<string, unknown> | null | undefined,
	fields: readonly string[],
	statKind: 'ctime' | 'mtime',
	useFrontmatter: boolean,
): number {
	if (useFrontmatter && fm && fields.length > 0) {
		for (const field of fields) {
			const v = lookupFrontmatterCaseInsensitive(fm, field);
			if (typeof v === 'number' && Number.isFinite(v)) return v;
			if (typeof v === 'string' && v.trim().length > 0) {
				const parsed = Date.parse(v.trim());
				if (Number.isFinite(parsed)) return parsed;
			}
		}
	}
	return statKind === 'ctime' ? file.stat.ctime : file.stat.mtime;
}

function extractPositiveManualRank(
	fm: Record<string, unknown> | null | undefined,
	key: string,
): number | null {
	const v = lookupFrontmatterCaseInsensitive(fm, key);
	if (typeof v === 'number') {
		return Number.isSafeInteger(v) && v > 0 ? v : null;
	}
	if (typeof v === 'string') {
		const cleaned = v.trim().replace(/,/g, '');
		if (!/^\d+$/.test(cleaned)) return null;
		const n = Number(cleaned);
		return Number.isSafeInteger(n) && n > 0 ? n : null;
	}
	return null;
}

type NormalizedGeneralScalar =
	| { readonly kind: 'bool'; readonly val: number }
	| { readonly kind: 'num'; readonly val: number; readonly raw: string }
	| { readonly kind: 'date'; readonly val: number; readonly raw: string }
	| { readonly kind: 'str'; readonly raw: string };

function normalizeGeneralPropertyScalar(
	fm: Record<string, unknown> | null | undefined,
	key: string,
): NormalizedGeneralScalar | null {
	let raw = lookupFrontmatterCaseInsensitive(fm, key);
	if (Array.isArray(raw)) {
		raw = raw.find(
			(el) => el !== null && el !== undefined && (typeof el !== 'string' || el.trim() !== ''),
		);
	}
	if (raw === null || raw === undefined) return null;
	if (typeof raw === 'boolean') return { kind: 'bool', val: raw ? 1 : 0 };
	if (typeof raw === 'number') {
		return Number.isFinite(raw) ? { kind: 'num', val: raw, raw: String(raw) } : null;
	}
	if (typeof raw === 'string') {
		const trimmed = raw.trim();
		if (trimmed.length === 0) return null;
		const wl = WIKILINK_RE.exec(trimmed);
		const text = wl ? (wl[2] ?? wl[1]!).trim() : trimmed;
		if (STRICT_NUMBER_RE.test(text)) {
			const n = Number(text);
			if (Number.isFinite(n)) return { kind: 'num', val: n, raw: text };
		}
		if (ISO_DATE_RE.test(text)) {
			const ms = Date.parse(text);
			if (Number.isFinite(ms)) return { kind: 'date', val: ms, raw: text };
		}
		return { kind: 'str', raw: text };
	}
	return null;
}

function comparePresentPropertyScalars(
	a: NormalizedGeneralScalar,
	b: NormalizedGeneralScalar,
): number {
	if (a.kind === 'bool' && b.kind === 'bool') return a.val - b.val;
	if (a.kind === 'num' && b.kind === 'num') return a.val - b.val;
	if (a.kind === 'date' && b.kind === 'date') return a.val - b.val;
	const sA = a.kind === 'bool' ? String(Boolean(a.val)) : a.raw;
	const sB = b.kind === 'bool' ? String(Boolean(b.val)) : b.raw;
	return compareNaturalStrings(sA, sB);
}

function resolveFolderSortRule(
	folderKey: string,
	settings: NormalizedNnSettings,
): ResolvedFolderSortRule {
	if (Object.prototype.hasOwnProperty.call(settings.folderSortOverrides, folderKey)) {
		return settings.folderSortOverrides[folderKey]!;
	}
	if (
		folderKey === '/' &&
		Object.prototype.hasOwnProperty.call(settings.folderSortOverrides, '')
	) {
		return settings.folderSortOverrides['']!;
	}
	return { option: settings.defaultFolderSort, propertyKey: settings.defaultPropertyKey };
}

export function sortDirectNotesInFolder(
	notes: TFile[],
	folderKey: string,
	settings: NormalizedNnSettings,
	getFrontmatter: (file: TFile) => Record<string, unknown> | null | undefined,
): void {
	if (notes.length <= 1) return;
	const rule = resolveFolderSortRule(folderKey, settings);

	if (rule.option === 'filename-asc' || rule.option === 'filename-desc') {
		const sign = rule.option === 'filename-desc' ? -1 : 1;
		notes.sort(
			(a, b) =>
				compareNaturalStrings(a.basename, b.basename) * sign ||
				a.path.localeCompare(b.path),
		);
		return;
	}

	if (rule.option === 'title-asc' || rule.option === 'title-desc') {
		const sign = rule.option === 'title-desc' ? -1 : 1;
		const decorated = notes.map((file) => ({
			file,
			title: resolveDisplayTitleFromFrontmatter(
				file.basename,
				getFrontmatter(file),
				settings,
			),
		}));
		decorated.sort(
			(a, b) =>
				compareNaturalStrings(a.title, b.title) * sign ||
				a.file.path.localeCompare(b.file.path),
		);
		for (let i = 0; i < decorated.length; i++) notes[i] = decorated[i]!.file;
		return;
	}

	if (
		rule.option === 'created-asc' ||
		rule.option === 'created-desc' ||
		rule.option === 'modified-asc' ||
		rule.option === 'modified-desc'
	) {
		const isCreated = rule.option.startsWith('created');
		const sign = rule.option.endsWith('-desc') ? -1 : 1;
		const fields = isCreated
			? settings.frontmatterCreatedFields
			: settings.frontmatterModifiedFields;
		const kind = isCreated ? 'ctime' : 'mtime';
		const decorated = notes.map((file) => {
			const fm = settings.useFrontmatterMetadata ? getFrontmatter(file) : undefined;
			return {
				file,
				ts: resolveTimestampMs(file, fm, fields, kind, settings.useFrontmatterMetadata),
				title: resolveDisplayTitleFromFrontmatter(file.basename, fm, settings),
			};
		});
		decorated.sort(
			(a, b) =>
				(a.ts - b.ts) * sign ||
				compareNaturalStrings(a.title, b.title) ||
				a.file.path.localeCompare(b.file.path),
		);
		for (let i = 0; i < decorated.length; i++) notes[i] = decorated[i]!.file;
		return;
	}

	const isManual =
		rule.propertyKey.toLowerCase() === settings.manualSortPropertyKey.toLowerCase();
	const sign = rule.option === 'property-desc' ? -1 : 1;
	const secKind = settings.propertySortSecondary;
	const decorated = notes.map((file) => {
		const fm = getFrontmatter(file);
		const secStr =
			secKind === 'filename'
				? file.basename
				: secKind === 'title'
					? resolveDisplayTitleFromFrontmatter(file.basename, fm, settings)
					: '';
		const secNum =
			secKind === 'created'
				? resolveTimestampMs(
						file,
						fm,
						settings.frontmatterCreatedFields,
						'ctime',
						settings.useFrontmatterMetadata,
					)
				: secKind === 'modified'
					? -resolveTimestampMs(
							file,
							fm,
							settings.frontmatterModifiedFields,
							'mtime',
							settings.useFrontmatterMetadata,
						)
					: 0;
		return {
			file,
			manualRank: isManual ? extractPositiveManualRank(fm, rule.propertyKey) : null,
			propVal: isManual ? null : normalizeGeneralPropertyScalar(fm, rule.propertyKey),
			secStr,
			secNum,
		};
	});

	decorated.sort((a, b) => {
		if (isManual) {
			if (a.manualRank !== null && b.manualRank !== null && a.manualRank !== b.manualRank) {
				return a.manualRank - b.manualRank;
			}
			if (a.manualRank !== null && b.manualRank === null) return -1;
			if (a.manualRank === null && b.manualRank !== null) return 1;
		} else {
			if (a.propVal === null && b.propVal !== null) return 1;
			if (a.propVal !== null && b.propVal === null) return -1;
			if (a.propVal !== null && b.propVal !== null) {
				const cmp = comparePresentPropertyScalars(a.propVal, b.propVal) * sign;
				if (cmp !== 0) return cmp;
			}
		}
		const secCmp =
			secKind === 'created' || secKind === 'modified'
				? a.secNum - b.secNum
				: compareNaturalStrings(a.secStr, b.secStr);
		return secCmp || a.file.path.localeCompare(b.file.path);
	});
	for (let i = 0; i < decorated.length; i++) notes[i] = decorated[i]!.file;
}
