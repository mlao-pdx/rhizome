import { getInternalFileEpochMs } from './metadata-normalizer';
import type { CompiledSubjectPlan, ScalarOutcome } from './scalar-expr-plan-types';
import type {
	DocumentEvaluationContext,
	NormalizedDocument,
	ObsidianPropertyType,
	TypedPropertyValue,
} from './types';

export function evalThisTreeOrderOutcomes(
	hostPath: string | null,
	expectedPropType: ObsidianPropertyType | null,
	ctx: DocumentEvaluationContext | undefined,
): readonly ScalarOutcome[] {
	if (hostPath === null) return [{ state: 'host_vacuous' }];
	const rank = ctx?.getTreeOrderRank?.(hostPath) ?? null;
	if (rank === null) return [{ state: 'host_vacuous' }];
	if (expectedPropType === null || expectedPropType === 'number') {
		return [{ state: 'value', value: { kind: 'number', value: rank } }];
	}
	if (expectedPropType === 'text' || expectedPropType === 'multitext') {
		return [{ state: 'value', value: { kind: 'text', value: String(rank) } }];
	}
	return [{ state: 'host_vacuous' }];
}

export function evalFileFieldOutcomes(
	doc: NormalizedDocument,
	subj: Extract<CompiledSubjectPlan, { kind: 'file_field' }>,
	ctx: DocumentEvaluationContext | undefined,
	rawScalarToTypedEntries: (
		rawVal: unknown,
		propType: ObsidianPropertyType,
		timeZone: string,
		referenceTimeMs: number,
	) => readonly TypedPropertyValue[],
	entriesToOutcomes: (
		entries: readonly TypedPropertyValue[],
		closedWorld: boolean,
	) => readonly ScalarOutcome[],
): readonly ScalarOutcome[] {
	if (subj.field === 'nnOrder') {
		const rank = ctx?.getTreeOrderRank?.(doc.file.path) ?? null;
		return rank === null
			? [{ state: 'vacuous' }]
			: [{ state: 'value', value: { kind: 'number', value: rank } }];
	}
	const rawVal = doc.file[subj.field];
	const epochs =
		subj.field === 'created' || subj.field === 'modified'
			? getInternalFileEpochMs(doc.file)
			: undefined;
	if (epochs !== undefined) {
		const ms = subj.field === 'created' ? epochs.ctime : epochs.mtime;
		return [
			{
				state: 'value',
				value: {
					kind: 'temporal',
					interval: { start: ms, end: ms + 1, grain: 'ms', raw: String(rawVal) },
					raw: String(rawVal),
				},
			},
		];
	}
	return entriesToOutcomes(
		rawScalarToTypedEntries(rawVal, subj.propType, subj.timeZone, subj.referenceTimeMs),
		true,
	);
}
