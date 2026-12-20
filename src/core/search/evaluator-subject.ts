import { getObjectCollectionItems } from './collection-schema';
import {
	evalClosedWorldCollectionEpistemic,
	evalOpenWorldEpistemic,
	evalRuntimeValueEpistemic,
	filterOccurrencesByKey,
	filterOccurrencesBySelector,
	fromBoolean2VL,
	reduceOpenWorldEntries4VL,
	type EpistemicStateKeyword,
	type Truth4VL,
} from './epistemic-4vl';
import { evalBareSubjectUncertainBoolean } from './evaluator-threshold';
import type { CompiledSubjectSpec } from './execution-plan';
import { rawScalarToTypedEntries } from './scalar-expr-eval';
import type { DocumentEvaluationContext, NormalizedDocument, TypedPropertyValue } from './types';
import { UncertainBoolean } from '../uncertain/uncertain-drops';

export function evalBareOrEpistemicSubject4VL(
	doc: NormalizedDocument,
	subject: CompiledSubjectSpec,
	mode:
		| { readonly kind: 'bare' }
		| {
				readonly kind: 'epistemic';
				readonly state: EpistemicStateKeyword;
				readonly negated: boolean;
		  },
	ctx: DocumentEvaluationContext | undefined,
	activeItem: Record<string, unknown> | null,
	strictTie = false,
): Truth4VL {
	if (mode.kind === 'bare' && (subject.kind === 'property' || subject.kind === 'classifier')) {
		const res = evalBareSubjectUncertainBoolean(doc, subject);
		if (res !== null) {
			if (res instanceof UncertainBoolean) {
				const baseTruth = res.collapseTo4VL();
				const outerMatched = strictTie ? baseTruth === 'FALSE' : baseTruth === 'TRUE';
				if (outerMatched && res.isBorderline() && ctx?.recordBorderlineUncertain) {
					ctx.recordBorderlineUncertain({
						path: doc.file.path,
						basename: doc.file.basename,
						matchProbability: strictTie ? 1 - res.match : res.match,
					});
				}
				return baseTruth;
			}
			return res;
		}
	}

	if (subject.kind === 'property' || subject.kind === 'classifier') {
		const occs =
			subject.kind === 'property'
				? filterOccurrencesByKey(doc.propertyOccurrences, subject.key)
				: filterOccurrencesBySelector(doc.propertyOccurrences, subject.selector);
		const entries: TypedPropertyValue[] = [];
		for (let i = 0; i < occs.length; i++) {
			const occ = occs[i]!;
			for (let j = 0; j < occ.typedValues.length; j++) {
				const tv = occ.typedValues[j]!;
				if (
					subject.kind === 'classifier' &&
					subject.wildcardKey &&
					tv.kind === 'invalid' &&
					tv.expectedType !== subject.propType
				) {
					continue;
				}
				entries.push(tv);
			}
		}
		if (mode.kind === 'bare') {
			return reduceOpenWorldEntries4VL(entries, (e) =>
				e.kind === 'checkbox' ? e.value === true : true,
			);
		}
		return evalOpenWorldEpistemic(occs.length > 0, entries, mode.state, mode.negated);
	}

	if (subject.kind === 'object_collection') {
		const items = getObjectCollectionItems(doc, subject.collection, ctx?.backlinks);
		if (mode.kind === 'bare') return fromBoolean2VL(items.length > 0);
		return evalClosedWorldCollectionEpistemic(items.length, mode.state, mode.negated);
	}

	if (subject.kind === 'string_collection') {
		const arr = doc[subject.collection];
		if (mode.kind === 'bare') return fromBoolean2VL(arr.length > 0);
		return evalClosedWorldCollectionEpistemic(arr.length, mode.state, mode.negated);
	}

	if (subject.kind === 'file_field') {
		const rawVal = doc.file[subject.field];
		if (mode.kind === 'bare') return fromBoolean2VL(rawVal !== '' && rawVal !== 0);
		return evalRuntimeValueEpistemic(rawVal, true, mode.state, mode.negated);
	}

	if (subject.kind === 'collection_field') {
		const items = getObjectCollectionItems(doc, subject.collection, ctx?.backlinks);
		const nonNullEntries: TypedPropertyValue[] = [];
		for (let i = 0; i < items.length; i++) {
			const v = items[i]![subject.field];
			if (v === null || v === undefined || v === '') continue;
			for (const tv of rawScalarToTypedEntries(
				v,
				subject.propType,
				subject.timeZone,
				subject.referenceTimeMs,
			)) {
				if (tv.kind !== 'null') nonNullEntries.push(tv);
			}
		}
		if (mode.kind === 'bare') {
			return fromBoolean2VL(
				nonNullEntries.some((e) => (e.kind === 'checkbox' ? e.value === true : true)),
			);
		}
		return evalClosedWorldCollectionEpistemic(nonNullEntries.length, mode.state, mode.negated);
	}

	const itemVal = activeItem ? activeItem[subject.field] : undefined;
	if (mode.kind === 'epistemic') {
		if (subject.isArray && Array.isArray(itemVal)) {
			return evalClosedWorldCollectionEpistemic(itemVal.length, mode.state, mode.negated);
		}
		return evalRuntimeValueEpistemic(itemVal, true, mode.state, mode.negated);
	}
	const entries = rawScalarToTypedEntries(
		itemVal,
		subject.propType,
		subject.timeZone,
		subject.referenceTimeMs,
	);
	if (!subject.nullable) {
		return fromBoolean2VL(
			entries.some(
				(e) =>
					e.kind !== 'null' &&
					e.kind !== 'invalid' &&
					(e.kind === 'checkbox' ? e.value === true : true),
			),
		);
	}
	return reduceOpenWorldEntries4VL(entries, (e) =>
		e.kind === 'checkbox' ? e.value === true : true,
	);
}
