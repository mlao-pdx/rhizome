import { parseExportPathString } from './export-path-schema';

export type DecodedImportReference =
	| {
			readonly ok: true;
			readonly segments: readonly string[];
			readonly pathOffset: number;
	  }
	| {
			readonly ok: false;
			readonly issue: string;
			readonly hint: string | null;
	  };

/**
 * Decodes an `ImportReference` token image (`@import.project.finish`, `@import.metrics["q1 pace"]`)
 * into canonical path segments and the relative character offset where `<ExportPath>` begins.
 */
export function decodeImportReference(image: string): DecodedImportReference {
	if (!image.startsWith('@import')) {
		return {
			ok: false,
			issue: `Malformed import reference "${image}".`,
			hint: 'Use "@import.<ExportPath>" (e.g. "@import.project.finish").',
		};
	}
	const rest = image.slice(7);
	if (rest.length === 0) {
		return {
			ok: false,
			issue: '"@import" requires a field path when used in a query (e.g. "@import.project.finish").',
			hint: 'Specify an exported path such as "@import.project.finish".',
		};
	}
	if (rest === '.' || rest.endsWith('.')) {
		return {
			ok: false,
			issue: `Incomplete import reference "${image}": expected a path segment after ".".`,
			hint: 'Add a segment after "." (e.g. "@import.project.finish").',
		};
	}
	let pathOffset = 7;
	let pathInput = rest;
	if (rest.startsWith('.')) {
		pathOffset = 8;
		pathInput = rest.slice(1);
	} else if (rest.startsWith('[')) {
		const closeIdx = rest.indexOf(']');
		if (closeIdx === -1) {
			return {
				ok: false,
				issue: `Unclosed "[" in import reference "${image}".`,
				hint: 'Close the bracketed key (e.g. \'@import["q1 pace"]\').',
			};
		}
		pathOffset = 7;
		pathInput = rest.slice(1, closeIdx).trim() + rest.slice(closeIdx + 1);
	} else {
		return {
			ok: false,
			issue: `Expected "." or "[" after "@import" in "${image}".`,
			hint: 'Use "@import.<ExportPath>" (e.g. "@import.project.finish").',
		};
	}

	const segments = parseExportPathString(pathInput);
	if (!segments || segments.length === 0) {
		return {
			ok: false,
			issue: `Malformed import path in "${image}".`,
			hint: 'Use "@import.<ExportPath>" (e.g. "@import.project.finish" or \'@import.metrics["q1 pace"]\').',
		};
	}
	return { ok: true, segments, pathOffset };
}
