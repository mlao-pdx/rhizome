/** Syntax flavor of an extracted Markdown document link. */
export type InternalLinkSyntax = 'wikilink' | 'markdown';

/** Discriminated classification of a link target candidate for `NewNoteFromUnresolvedLink`. */
export type ClassifiedInternalLinkTarget =
	| {
			readonly kind: 'note';
			/** Raw target path before `#` (decoded when `syntax === 'markdown'`). */
			readonly linkpath: string;
			/** Vault-relative or bare target path after resolving `./` and `../` against `sourcePath`. */
			readonly resolvedLinkpath: string;
			/** Subpath suffix starting with `#` (`"#Heading"`, `"#^block"`), or `""` when absent. */
			readonly subpath: string;
			/** Full linktext (`<linkpath><subpath>`) suitable for `workspace.openLinkText(...)`. */
			readonly rawLinktext: string;
			/** `true` when the authored link target explicitly specified a folder or root/relative prefix. */
			readonly isPathQualified: boolean;
			/** `true` when relative `..` segments traversed above the vault root or left `.`/`..` segments. */
			readonly hasInvalidTraversal: boolean;
	  }
	| { readonly kind: 'empty' }
	| { readonly kind: 'sameNoteSubpath'; readonly subpath: string }
	| { readonly kind: 'externalUri' }
	| { readonly kind: 'nonMarkdownExtension'; readonly extension: string };

/** Block-composition eligibility of a template note for `NewNoteFromUnresolvedLink`. */
export type UnresolvedLinkTemplateEligibility =
	| {
			readonly eligible: true;
			readonly kind: 'singleCreateBlock' | 'concatenatedInsertBlocks';
			readonly createBlockCount: number;
			readonly insertBlockCount: number;
	  }
	| {
			readonly eligible: false;
			readonly reason: 'noBlocks' | 'multipleCreateBlocks' | 'mixedBlocks';
			readonly createBlockCount: number;
			readonly insertBlockCount: number;
	  };

const URI_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const PERCENT_ENCODED_RUN_RE = /(?:%[0-9A-Fa-f]{2})+/g;

const NON_MARKDOWN_EXTENSIONS_RAW = [
	'canvas base excalidraw pdf epub rtf txt doc docx xls xlsx ppt pptx odt ods odp',
	'png jpg jpeg gif svg webp avif bmp ico tif tiff heic heif',
	'mp3 wav m4a ogg oga 3gp flac aac opus weba mp4 webm ogv mov mkv avi m4v',
	'csv tsv json jsonl yaml yml toml xml ini sql html htm css scss less',
	'js mjs cjs ts mts cts jsx tsx py rb go rs java kt swift c cpp h hpp cs php sh bash zsh ps1 lua',
	'zip tar gz tgz bz2 xz 7z rar wasm bin exe dmg pkg deb rpm apk ipa ttf otf woff woff2',
].join(' ');

const NON_MARKDOWN_FILE_EXTENSIONS: ReadonlySet<string> = new Set(
	NON_MARKDOWN_EXTENSIONS_RAW.split(' '),
);

function decodePercentRuns(value: string): string {
	if (!value.includes('%')) return value;
	return value.replace(PERCENT_ENCODED_RUN_RE, (run) => {
		try {
			return decodeURIComponent(run);
		} catch {
			return run;
		}
	});
}

function resolveRelativeAgainstSource(
	linkpath: string,
	sourcePath: string,
): { readonly resolvedLinkpath: string; readonly hasInvalidTraversal: boolean } {
	const cleanSource = sourcePath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
	const slashIdx = cleanSource.lastIndexOf('/');
	const stack = slashIdx === -1 ? [] : cleanSource.slice(0, slashIdx).split('/').filter(Boolean);
	const rawParts = linkpath.split('/');
	for (let i = 0; i < rawParts.length; i++) {
		const part = rawParts[i]!;
		if (part === '' || part === '.') {
			if (part === '' && i === rawParts.length - 1) {
				return { resolvedLinkpath: `${stack.join('/')}/`, hasInvalidTraversal: false };
			}
			continue;
		}
		if (part === '..') {
			if (stack.length === 0) {
				return { resolvedLinkpath: linkpath, hasInvalidTraversal: true };
			}
			stack.pop();
			continue;
		}
		stack.push(part);
	}
	return { resolvedLinkpath: stack.join('/'), hasInvalidTraversal: false };
}

/**
 * Classifies a raw link destination (`[[...]]` target, Markdown link destination, or Reading View
 * `data-href`), filtering out external URLs, same-note `#subpaths`, and non-Markdown file extensions
 * while preserving dotted note names (such as `v1.0 Roadmap`) and resolving `./` / `../` paths.
 */
export function classifyInternalLinkTarget(
	rawTarget: string,
	options?: {
		readonly sourcePath?: string | undefined;
		readonly decodePercentEncoding?: boolean | undefined;
	},
): ClassifiedInternalLinkTarget {
	const trimmed = rawTarget.trim();
	if (trimmed.length === 0) return { kind: 'empty' };
	if (trimmed.startsWith('//') || URI_SCHEME_RE.test(trimmed)) {
		return { kind: 'externalUri' };
	}

	const hashIdx = trimmed.indexOf('#');
	const rawPathPart = (hashIdx === -1 ? trimmed : trimmed.slice(0, hashIdx)).trim();
	const rawSubpath = hashIdx === -1 ? '' : trimmed.slice(hashIdx).trim();

	const linkpath = options?.decodePercentEncoding ? decodePercentRuns(rawPathPart) : rawPathPart;
	const subpath = options?.decodePercentEncoding ? decodePercentRuns(rawSubpath) : rawSubpath;

	if (linkpath.length === 0) {
		return subpath.length > 0 ? { kind: 'sameNoteSubpath', subpath } : { kind: 'empty' };
	}
	if (linkpath.startsWith('//') || URI_SCHEME_RE.test(linkpath)) {
		return { kind: 'externalUri' };
	}

	const lastSlash = linkpath.lastIndexOf('/');
	const leafName = lastSlash === -1 ? linkpath : linkpath.slice(lastSlash + 1);
	if (leafName.length > 0 && !leafName.toLowerCase().endsWith('.md')) {
		const dotIdx = leafName.lastIndexOf('.');
		if (dotIdx > 0 && dotIdx < leafName.length - 1) {
			const ext = leafName.slice(dotIdx + 1).toLowerCase();
			if (NON_MARKDOWN_FILE_EXTENSIONS.has(ext)) {
				return { kind: 'nonMarkdownExtension', extension: ext };
			}
		}
	}

	const isRelative =
		linkpath === '.' ||
		linkpath === '..' ||
		linkpath.startsWith('./') ||
		linkpath.startsWith('../');
	if (isRelative) {
		const rel = resolveRelativeAgainstSource(linkpath, options?.sourcePath ?? '');
		return {
			kind: 'note',
			linkpath,
			resolvedLinkpath: rel.resolvedLinkpath,
			subpath,
			rawLinktext: `${linkpath}${subpath}`,
			isPathQualified: true,
			hasInvalidTraversal: rel.hasInvalidTraversal,
		};
	}

	const isPathQualified = linkpath.includes('/');
	const strippedLeading = linkpath.replace(/^\/+/, '');
	const segments = strippedLeading.split('/');
	const hasInvalidTraversal = segments.some((seg) => seg === '.' || seg === '..');
	return {
		kind: 'note',
		linkpath,
		resolvedLinkpath: strippedLeading,
		subpath,
		rawLinktext: `${linkpath}${subpath}`,
		isPathQualified,
		hasInvalidTraversal,
	};
}

/**
 * Evaluates whether a template's top-level block classifications (`true` = `CreateBlock`,
 * `false` = `InsertBlock`) produce a single `.md` note eligible for `NewNoteFromUnresolvedLink`.
 */
export function classifyUnresolvedLinkTemplateBlocks(
	isCreateBlockFlags: readonly boolean[],
): UnresolvedLinkTemplateEligibility {
	let createBlockCount = 0;
	let insertBlockCount = 0;
	for (const isCreate of isCreateBlockFlags) {
		if (isCreate) createBlockCount++;
		else insertBlockCount++;
	}
	if (createBlockCount === 0 && insertBlockCount === 0) {
		return { eligible: false, reason: 'noBlocks', createBlockCount, insertBlockCount };
	}
	if (createBlockCount === 1 && insertBlockCount === 0) {
		return { eligible: true, kind: 'singleCreateBlock', createBlockCount, insertBlockCount };
	}
	if (createBlockCount === 0 && insertBlockCount >= 1) {
		return {
			eligible: true,
			kind: 'concatenatedInsertBlocks',
			createBlockCount,
			insertBlockCount,
		};
	}
	return {
		eligible: false,
		reason:
			createBlockCount > 1 && insertBlockCount === 0 ? 'multipleCreateBlocks' : 'mixedBlocks',
		createBlockCount,
		insertBlockCount,
	};
}
