const ILLEGAL_PATH_CHAR_RE = /[\\:*?"<>|]/;
const NBSP_CHAR_RE = /[\u00A0\u202F]/g;

function hasControlCharacters(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code <= 0x1f || code === 0x7f) {
			return true;
		}
	}
	return false;
}

export interface ValidatePinnedFromPathOptions {
	readonly configDir?: string | null | undefined;
}

export type PinnedFromPathValidationResult =
	| { readonly ok: true; readonly path: string }
	| { readonly ok: false; readonly issue: string; readonly hint: string };

/**
 * Validates and normalizes an opening-fence `from "<vault-relative-path>"` host-pinning path:
 * - Rejects empty strings, control/illegal filename characters, `.` or `..` traversal or
 *   dot-prefixed hidden segments, and paths inside `options.configDir` (`Vault#configDir`).
 * - Appends `.md` automatically when omitted.
 */
export function validateAndNormalizePinnedFromPath(
	rawPath: string,
	options?: ValidatePinnedFromPathOptions,
): PinnedFromPathValidationResult {
	if (hasControlCharacters(rawPath)) {
		return {
			ok: false,
			issue: "Opening fence 'from' path contains control characters or line breaks.",
			hint: 'Specify a clean vault-relative note path such as \'from "Projects/Alpha.md"\'.',
		};
	}

	if (ILLEGAL_PATH_CHAR_RE.test(rawPath)) {
		return {
			ok: false,
			issue: `Opening fence 'from "${rawPath}"' contains illegal filename characters ('\\', ':', '*', '?', '"', '<', '>', '|').`,
			hint: 'Use forward slashes and valid vault filename characters in \'from "Folder/Note.md"\'.',
		};
	}

	const trimmedRaw = rawPath.replace(NBSP_CHAR_RE, ' ').trim();
	if (trimmedRaw.length === 0) {
		return {
			ok: false,
			issue: "Opening fence 'from' path cannot be empty.",
			hint: 'Provide a non-empty vault-relative note path such as \'from "Projects/Alpha.md"\'.',
		};
	}

	const collapsed = trimmedRaw.replace(/\/+/g, '/').replace(/^\/+/, '');
	if (collapsed.length === 0 || collapsed.endsWith('/')) {
		return {
			ok: false,
			issue: `Opening fence 'from "${rawPath}"' must specify a note filename, not a directory.`,
			hint: 'Include a note name at the end of the path, e.g., \'from "Projects/Alpha.md"\'.',
		};
	}

	if (trimmedRaw.includes('//')) {
		return {
			ok: false,
			issue: `Opening fence 'from "${rawPath}"' contains an empty path segment.`,
			hint: 'Ensure every folder and filename segment in the path is non-empty.',
		};
	}

	const rawSegments = collapsed.split('/');
	const cleanSegments: string[] = [];

	for (let i = 0; i < rawSegments.length; i++) {
		const seg = rawSegments[i]!.trim();
		const isLast = i === rawSegments.length - 1;
		if (seg.length === 0) {
			return {
				ok: false,
				issue: `Opening fence 'from "${rawPath}"' contains an empty path segment.`,
				hint: 'Ensure every folder and filename segment in the path is non-empty.',
			};
		}
		if (seg === '.' || seg === '..') {
			return {
				ok: false,
				issue: `Opening fence 'from "${rawPath}"' cannot contain '.' or '..' traversal segments.`,
				hint: 'Specify a clean vault-relative path without relative traversal segments.',
			};
		}
		if (seg.startsWith('.')) {
			return {
				ok: false,
				issue: `Opening fence 'from "${rawPath}"' cannot reference dot-prefixed hidden folders or files ('${seg}').`,
				hint: 'Choose a visible vault note path outside hidden or configuration folders.',
			};
		}
		if (isLast) {
			const hasMdExt = seg.toLowerCase().endsWith('.md');
			const stem = hasMdExt ? seg.slice(0, -3).trim() : seg;
			if (stem.length === 0 || stem === '.' || stem === '..') {
				return {
					ok: false,
					issue: `Opening fence 'from "${rawPath}"' has an empty or invalid note name before '.md'.`,
					hint: 'Provide a non-empty note name, e.g., \'from "Projects/Alpha.md"\'.',
				};
			}
			cleanSegments.push(`${stem}.md`);
		} else {
			cleanSegments.push(seg);
		}
	}

	const joined = cleanSegments.join('/');
	const lowerJoined = joined.toLowerCase();

	if (typeof options?.configDir === 'string') {
		const normCfg = options.configDir
			.trim()
			.replace(/\\/g, '/')
			.replace(/^\/+|\/+$/g, '')
			.toLowerCase();
		if (
			normCfg.length > 0 &&
			(lowerJoined === normCfg || lowerJoined.startsWith(`${normCfg}/`))
		) {
			return {
				ok: false,
				issue: `Opening fence 'from "${joined}"' cannot point inside Obsidian's configuration folder ('${options.configDir}').`,
				hint: 'Choose a vault note path outside the vault configuration directory.',
			};
		}
	}

	return { ok: true, path: joined };
}
