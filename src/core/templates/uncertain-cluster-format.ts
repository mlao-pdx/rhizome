import {
	buildDurationSpanFromScalar,
	computeUncertainKde,
	readUncertainSubjectMeta,
	UncertainBoolean,
	UncertainDuration,
	UncertainNumber,
	UncertainNumericInterval,
	UncertainTemporalInterval,
	snapTemporalInstantToInterval,
} from '@core/uncertain';
import type { AnyUncertainDrop } from '@core/uncertain';
import { DurationDrop } from './duration-drop';
import { TemporalDrop } from './temporal-drop';
import type { SplitClusterTelemetry } from './render-telemetry';

/**
 * Formats a domain scalar at arbitrary `x` along an uncertain distribution's support.
 */
export function formatContinuousScalarAtX(
	drop:
		UncertainNumber | UncertainDuration | UncertainTemporalInterval | UncertainNumericInterval,
	x: number,
): string {
	if (drop instanceof UncertainNumber || drop instanceof UncertainNumericInterval) {
		return drop.formatScalarValue(x);
	}
	if (drop instanceof UncertainDuration) {
		const grain = drop.grain === 'day' ? 'day' : drop.displayGrain;
		return new DurationDrop(buildDurationSpanFromScalar(x, grain), drop.language).toString();
	}
	const interval = snapTemporalInstantToInterval(x, drop.grain, drop.timeZone);
	return TemporalDrop.fromDateInterval(interval, drop.timeZone, drop.referenceTimeMs).toString();
}

/**
 * Formats a plain-English cluster phrase such as `"2 clusters, near $600 (50%) or $1,000 (50%)"`.
 */
export function formatClusterSummaryPhrase(
	drop:
		UncertainNumber | UncertainDuration | UncertainTemporalInterval | UncertainNumericInterval,
	clusters: ReadonlyArray<{ readonly center: number; readonly share: number }>,
): string {
	const count = clusters.length;
	const parts = clusters.slice(0, 3).map((c) => {
		const pct = Math.round(c.share * 100);
		return `${formatContinuousScalarAtX(drop, c.center)} (${String(pct)}%)`;
	});
	const joined =
		parts.length === 2
			? `${parts[0]!} or ${parts[1]!}`
			: `${parts.slice(0, -1).join(', ')}, or ${parts[parts.length - 1]!}`;
	return `${String(count)} clusters, near ${joined}`;
}

/**
 * Inspects an uncertain Drop for hollow-middle multi-cluster splitting using the memoized `64`-bin
 * KDE (`computeUncertainKde`) and returns a `SplitClusterTelemetry` record when
 * `clusters.length >= 2 && hollowMiddle`.
 */
export function inspectDropSplitClusterTelemetry(
	drop: AnyUncertainDrop,
	fallbackLabel: string,
	hostDocPath: string | null,
): SplitClusterTelemetry | null {
	if (drop instanceof UncertainBoolean) return null;
	const samples =
		drop instanceof UncertainNumber || drop instanceof UncertainDuration
			? drop.samples
			: drop instanceof UncertainTemporalInterval
				? drop.startMs
				: drop.midpointSamples;

	const kde = computeUncertainKde(samples, 64);
	if (kde.clusters.length < 2 || !kde.hollowMiddle) return null;

	const stamped = readUncertainSubjectMeta(drop);
	const rawName = stamped?.name ?? fallbackLabel;
	const docPath = stamped?.docPath ?? hostDocPath;
	const dedupeKey = `${docPath ?? ''}::${rawName}`;

	return Object.freeze({
		dedupeKey,
		subjectName: rawName,
		docPath,
		middleLabel: formatContinuousScalarAtX(drop, kde.p50),
		clusters: Object.freeze(
			kde.clusters.map((c) =>
				Object.freeze({
					centerLabel: formatContinuousScalarAtX(drop, c.center),
					sharePct: Math.round(c.share * 100),
				}),
			),
		),
	});
}
