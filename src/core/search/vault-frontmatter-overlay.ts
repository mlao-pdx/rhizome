import {
	accumulateFrontmatterKeyTypesFromOccurrences,
	assessFrontmatterScalarType,
	assessInlineValueType,
	isExplicitlyTypedUserProperty,
	projectCoercedScalar,
} from './property-assessment';
import { buildInvalidPropertyDiagnostic, coercePropertyValue } from './property-coercion';
import type {
	DocumentDiagnostic,
	NormalizedDocument,
	PropertyOccurrence,
	PropertyTypeRegistry,
	ResolvedEngineConfig,
	SanitizedScalar,
	TypedPropertyValue,
} from './types';

function recoverOriginalScalar(
	tv: TypedPropertyValue | undefined,
	fallback: SanitizedScalar,
	inArray: boolean,
): SanitizedScalar {
	if (!tv) return fallback;
	if (tv.kind === 'text') return tv.value;
	if (tv.kind === 'null') return inArray && fallback === '' ? '' : null;
	return tv.raw;
}

/**
 * Computes vault-wide Rung-2 frontmatter types across `docs` and returns an evaluation-time
 * overlay map only for standalone documents whose inline occurrences were normalized without
 * vault-wide `inferredFrontmatterTypes` (zero allocation when `docs` have no eligible inline
 * occurrences or came from `NormalizedDocumentCache`).
 */
export function buildVaultFrontmatterEvalOverlay(
	docs: readonly NormalizedDocument[],
	resolvedConfig: ResolvedEngineConfig,
): ReadonlyMap<NormalizedDocument, NormalizedDocument> | null {
	let inlineDocs: NormalizedDocument[] | null = null;
	let candidateKeys: Set<string> | null = null;
	for (let dIdx = 0; dIdx < docs.length; dIdx++) {
		const doc = docs[dIdx]!;
		const occs = doc.propertyOccurrences;
		let docAdded = false;
		for (let i = 0; i < occs.length; i++) {
			const occ = occs[i]!;
			if (occ.source === 'frontmatter') continue;
			if (isExplicitlyTypedUserProperty(occ.key, resolvedConfig.propertyTypes)) continue;
			candidateKeys ??= new Set<string>();
			candidateKeys.add(occ.key);
			if (!docAdded) {
				inlineDocs ??= [];
				inlineDocs.push(doc);
				docAdded = true;
			}
		}
	}
	if (candidateKeys === null || inlineDocs === null) {
		return null;
	}

	const vaultFmTypes = Object.create(null) as PropertyTypeRegistry;
	let hasAnyFmType = false;
	for (let i = 0; i < docs.length; i++) {
		if (
			accumulateFrontmatterKeyTypesFromOccurrences(
				docs[i]!.propertyOccurrences,
				vaultFmTypes,
				resolvedConfig.propertyTypes,
				candidateKeys,
			)
		) {
			hasAnyFmType = true;
		}
	}
	if (!hasAnyFmType) return null;

	let overlay: Map<NormalizedDocument, NormalizedDocument> | null = null;
	for (let dIdx = 0; dIdx < inlineDocs.length; dIdx++) {
		const doc = inlineDocs[dIdx]!;
		let needsReCoerce = false;
		for (let i = 0; i < doc.propertyOccurrences.length; i++) {
			const occ = doc.propertyOccurrences[i]!;
			if (occ.source === 'frontmatter') continue;
			const propType = vaultFmTypes[occ.key];
			if (propType !== undefined && occ.propertyType !== propType) {
				needsReCoerce = true;
				break;
			}
		}
		if (!needsReCoerce) continue;

		let diagsByOccIdx: Map<number, DocumentDiagnostic[]> | null = null;
		if (doc.diagnostics.length > 0) {
			diagsByOccIdx = new Map<number, DocumentDiagnostic[]>();
			for (let j = 0; j < doc.diagnostics.length; j++) {
				const d = doc.diagnostics[j]!;
				let list = diagsByOccIdx.get(d.occurrenceIndex);
				if (!list) {
					list = [];
					diagsByOccIdx.set(d.occurrenceIndex, list);
				}
				list.push(d);
			}
		}

		const nextOccs: PropertyOccurrence[] = [];
		const nextDiags: DocumentDiagnostic[] = [];
		for (let occIdx = 0; occIdx < doc.propertyOccurrences.length; occIdx++) {
			const occ = doc.propertyOccurrences[occIdx]!;
			const propagated = occ.source !== 'frontmatter' ? vaultFmTypes[occ.key] : undefined;
			if (propagated === undefined || occ.propertyType === propagated) {
				nextOccs.push(occ);
				const retained = diagsByOccIdx?.get(occIdx);
				if (retained) {
					nextDiags.push(...retained);
				}
				continue;
			}
			const pushInvalidDiag = (tv: TypedPropertyValue, valIdx: number): void => {
				const diag = buildInvalidPropertyDiagnostic(tv, {
					filePath: doc.file.path,
					fileBasename: doc.file.basename,
					propertyKey: occ.key,
					rawKey: occ.rawKey,
					source: occ.source,
					line: occ.line,
					occurrenceIndex: occIdx,
					valueIndex: valIdx,
					timeZone: resolvedConfig.timeZone,
				});
				if (diag !== null) {
					nextDiags.push(diag);
				}
			};
			const allowUncertain = occ.source !== 'dataview';
			const coerceOpts = { allowUncertain };
			if (Array.isArray(occ.rawValue)) {
				const rawList: SanitizedScalar[] = [];
				const tvs: TypedPropertyValue[] = [];
				for (let vIdx = 0; vIdx < occ.rawValue.length; vIdx++) {
					const existingTv = occ.typedValues[vIdx];
					const rawValItem = occ.rawValue[vIdx]!;
					const rawItem =
						propagated === 'multitext' &&
						existingTv !== undefined &&
						existingTv.kind !== 'invalid' &&
						occ.propertyType !== 'text'
							? rawValItem
							: recoverOriginalScalar(existingTv, rawValItem, true);
					const elemType =
						propagated === 'multitext'
							? occ.propertyType === 'text'
								? (assessInlineValueType(
										rawItem,
										resolvedConfig.timeZone,
										allowUncertain,
									) ?? 'text')
								: (assessFrontmatterScalarType(rawItem, resolvedConfig.timeZone) ??
									'text')
							: propagated;
					const tv = coercePropertyValue(
						rawItem,
						elemType,
						resolvedConfig.timeZone,
						coerceOpts,
					);
					rawList.push(projectCoercedScalar(tv, rawItem, true));
					tvs.push(tv);
					pushInvalidDiag(tv, vIdx);
				}
				nextOccs.push({
					...occ,
					propertyType: propagated,
					rawValue: rawList,
					typedValues: tvs,
				});
			} else {
				const rawItem = recoverOriginalScalar(occ.typedValues[0], occ.rawValue, false);
				const scalarType =
					propagated === 'multitext'
						? (assessInlineValueType(
								rawItem,
								resolvedConfig.timeZone,
								allowUncertain,
							) ?? 'text')
						: propagated;
				const tv = coercePropertyValue(
					rawItem,
					scalarType,
					resolvedConfig.timeZone,
					coerceOpts,
				);
				pushInvalidDiag(tv, 0);
				nextOccs.push({
					...occ,
					propertyType: propagated,
					rawValue: projectCoercedScalar(tv, rawItem, false),
					typedValues: [tv],
				});
			}
		}

		overlay ??= new Map<NormalizedDocument, NormalizedDocument>();
		overlay.set(doc, {
			...doc,
			propertyOccurrences: nextOccs,
			diagnostics: nextDiags,
		});
	}
	return overlay;
}
