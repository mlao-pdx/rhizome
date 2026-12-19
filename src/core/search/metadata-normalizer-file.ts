import type { ExtractedTaskInput } from '../scanner/task-extractor';
import { extractExtensionFromPath, extractFileNameFromPath } from './origin-resolver';
import { MAX_SAFE_EPOCH_MS } from './temporal';
import type { NormalizedFileInfo, ObsidianPosInput } from './types';

export type { ExtractedTaskInput, ObsidianPosInput };

const internalFileEpochMsMap = new WeakMap<
	NormalizedFileInfo,
	{ readonly ctime: number; readonly mtime: number }
>();

/**
 * Returns the internal UTC epoch-millisecond `{ ctime, mtime }` recorded when `file`
 * was normalized by `normalizeObsidianMetadata`, if available.
 */
export function getInternalFileEpochMs(
	file: NormalizedFileInfo,
): { readonly ctime: number; readonly mtime: number } | undefined {
	return internalFileEpochMsMap.get(file);
}

/**
 * Registers the internal UTC epoch-millisecond `{ ctime, mtime }` for a `NormalizedFileInfo`
 * constructed during normalization or incremental rebinding.
 */
export function setInternalFileEpochMs(
	file: NormalizedFileInfo,
	epochs: { readonly ctime: number; readonly mtime: number },
): void {
	internalFileEpochMsMap.set(file, epochs);
}

export interface NormalizedFileInfoFields {
	readonly path: string;
	readonly parent: string;
	readonly name?: string | undefined;
	readonly basename: string;
	readonly extension?: string | undefined;
	readonly created: string;
	readonly modified: string;
	readonly size: number;
}

export interface ObsidianLocInput {
	readonly line: number;
	readonly col: number;
	readonly offset: number;
}

export interface ObsidianFileInput {
	readonly path: string;
	readonly name?: string | undefined;
	readonly basename: string;
	readonly extension?: string | undefined;
	readonly parent?: { readonly path: string } | null | undefined;
	readonly stat: {
		readonly ctime: number;
		readonly mtime: number;
		readonly size: number;
	};
}

export interface ObsidianLinkCacheInput {
	readonly link: string;
	readonly original?: string | undefined;
	readonly displayText?: string | undefined;
	readonly key?: string | undefined;
	readonly position?: ObsidianPosInput | undefined;
}

export interface ObsidianMetadataCacheInput {
	readonly frontmatter?: Readonly<Record<string, unknown>> | undefined;
	readonly tags?:
		| ReadonlyArray<{
				readonly tag: string;
				readonly position?: ObsidianPosInput | undefined;
		  }>
		| undefined;
	readonly headings?:
		| ReadonlyArray<{
				readonly heading: string;
				readonly level: number;
				readonly position?: ObsidianPosInput | undefined;
		  }>
		| undefined;
	readonly links?: readonly ObsidianLinkCacheInput[] | undefined;
	readonly frontmatterLinks?: readonly ObsidianLinkCacheInput[] | undefined;
	readonly embeds?: readonly ObsidianLinkCacheInput[] | undefined;
	readonly blocks?:
		| Readonly<
				Record<
					string,
					{
						readonly id: string;
						readonly position?: ObsidianPosInput | undefined;
					}
				>
		  >
		| undefined;
}

export interface InlinePropertyInput {
	readonly key: string;
	readonly value: unknown;
	readonly contexts?: readonly string[] | undefined;
	readonly tags?: readonly string[] | undefined;
	readonly rawContent?: string | undefined;
	readonly contentRange?: { readonly from: number; readonly to: number } | null | undefined;
	readonly hasInlineCode?: boolean | undefined;
	readonly source?: 'dataview' | 'rhizome' | undefined;
	readonly line?: number | null | undefined;
	readonly position?: ObsidianPosInput | null | undefined;
}

export type ResolveLinkPathFn = (rawTarget: string, sourcePath: string) => string | null;

export function resolveObsidianFileName(tfile: Pick<ObsidianFileInput, 'path' | 'name'>): string {
	return typeof tfile.name === 'string' && tfile.name.length > 0
		? tfile.name
		: extractFileNameFromPath(tfile.path);
}

export function resolveObsidianFileExtension(
	tfile: Pick<ObsidianFileInput, 'path' | 'extension'>,
): string {
	const raw =
		typeof tfile.extension === 'string'
			? tfile.extension
			: extractExtensionFromPath(tfile.path);
	return raw.replace(/^\.+/, '').toLowerCase();
}

/**
 * Constructs a monomorphic 8-key `NormalizedFileInfo` plain object.
 */
export function createNormalizedFileInfo(fields: NormalizedFileInfoFields): NormalizedFileInfo {
	const name =
		typeof fields.name === 'string' && fields.name.length > 0
			? fields.name
			: extractFileNameFromPath(fields.path);
	const rawExt =
		typeof fields.extension === 'string'
			? fields.extension
			: extractExtensionFromPath(fields.path);
	return {
		path: fields.path,
		parent: fields.parent,
		name,
		basename: fields.basename,
		extension: rawExt.replace(/^\.+/, '').toLowerCase(),
		created: fields.created,
		modified: fields.modified,
		size: fields.size,
	};
}

function validateIntegerTimestampMs(val: number, fieldName: string): number {
	if (!Number.isSafeInteger(val) || Math.abs(val) > MAX_SAFE_EPOCH_MS) {
		throw new Error(`Invalid file stat ${fieldName}: ${val}`);
	}
	return val === 0 ? 0 : val;
}

export function validateFileStat(tfile: ObsidianFileInput): {
	readonly ctime: number;
	readonly mtime: number;
	readonly size: number;
} {
	const ctime = validateIntegerTimestampMs(tfile.stat.ctime, 'ctime');
	const mtime = validateIntegerTimestampMs(tfile.stat.mtime, 'mtime');
	if (!Number.isSafeInteger(tfile.stat.size) || tfile.stat.size < 0) {
		throw new Error(`Invalid file stat size: ${tfile.stat.size}`);
	}
	const size = tfile.stat.size === 0 ? 0 : tfile.stat.size;
	return { ctime, mtime, size };
}
