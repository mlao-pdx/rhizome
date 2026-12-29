import {
	computeUncertainKde,
	type FanSeriesDrop,
	UNCERTAIN_SCENARIO_COUNT,
	UncertainBoolean,
	type UncertainDuration,
	type UncertainNumber,
	type UncertainNumericInterval,
	UncertainTemporalInterval,
} from '@core/uncertain';
import { computeFanTargetCrossings } from './plot-fan-render';
import type { PlotTargetOverlay } from './plot-svg-render';
import { formatContinuousScalarAtX } from './uncertain-cluster-format';
import { sanitizeCalloutInlineProse } from './uncertain-explain-callout';
import { extractContinuousDropSummary } from './uncertain-inline-render';

export function buildPlotExplainCalloutMarkdown(
	drop:
		| UncertainNumber
		| UncertainDuration
		| UncertainTemporalInterval
		| UncertainNumericInterval
		| UncertainBoolean,
	target: PlotTargetOverlay | null,
): string {
	if (drop instanceof UncertainBoolean) {
		const n = UNCERTAIN_SCENARIO_COUNT;
		const yesPct = Math.round((drop.matchCount / n) * 1000) / 10;
		const noPct = Math.round((100 - yesPct) * 10) / 10;
		const lines = [
			'> [!info]- How to read this chart',
			`> - **Overall split**: Holds in **${String(yesPct)}%** of modeled cases and does not hold in **${String(noPct)}%** of cases.`,
		];
		const bucketParts: string[] = [];
		if (drop.earlyCount > 0) {
			bucketParts.push(
				`**Too low / early** (${String(Math.round((drop.earlyCount / n) * 1000) / 10)}%)`,
			);
		}
		if (drop.lateCount > 0) {
			bucketParts.push(
				`**Too high / late** (${String(Math.round((drop.lateCount / n) * 1000) / 10)}%)`,
			);
		}
		if (drop.bothCount > 0) {
			bucketParts.push(
				`**Spans both sides** (${String(Math.round((drop.bothCount / n) * 1000) / 10)}%)`,
			);
		}
		if (bucketParts.length > 0) {
			lines.push(
				`> - **Miss breakdown**: Non-matching cases fall into ${bucketParts.join(', ')}.`,
			);
		}
		return lines.join('\n');
	}

	const { samples, p5Label, p50Label, p95Label } = extractContinuousDropSummary(drop);
	const p5 = sanitizeCalloutInlineProse(p5Label);
	const p50 = sanitizeCalloutInlineProse(p50Label);
	const p95 = sanitizeCalloutInlineProse(p95Label);
	const kde = computeUncertainKde(samples, 64);
	const lines: string[] = [
		'> [!info]- How to read this chart',
		`> - **90% range (${p5} to ${p95})**: 9 out of 10 modeled cases land inside the shaded span, with **1 in 20** below **${p5}** and **1 in 20** above **${p95}**.`,
		`> - **50/50 mark (${p50})**: Half of modeled cases finish at or below **${p50}**, and half finish above it.`,
	];

	if (kde.clusters.length >= 2) {
		const centers = kde.clusters
			.map(
				(c) =>
					`**${sanitizeCalloutInlineProse(formatContinuousScalarAtX(drop, c.center))}** (${String(Math.round(c.share * 100))}%)`,
			)
			.join(' and ');
		lines.push(
			kde.hollowMiddle
				? `> - **Split clusters**: Cases gather around ${centers} with an empty gap near the 50/50 mark—a yes/no branch is splitting the outcome into separate groups.`
				: `> - **Separate clusters**: Cases group around ${centers} rather than a single smooth peak.`,
		);
	}

	if (kde.spikes.length > 0) {
		const spikeDesc = kde.spikes
			.map(
				(sp) =>
					`**${sanitizeCalloutInlineProse(formatContinuousScalarAtX(drop, sp.value))}** (${String(Math.round(sp.share * 100))}%)`,
			)
			.join(', ');
		lines.push(
			`> - **Boundary clamp**: Cases pile up directly at ${spikeDesc} where a hard floor or ceiling caps the range.`,
		);
	}

	if (target !== null) {
		let le = 0;
		for (let i = 0; i < samples.length; i++) {
			if (samples[i]! <= target.scalar) le++;
		}
		const lePct = Math.round((le / Math.max(1, samples.length)) * 1000) / 10;
		const overPct = Math.round((100 - lePct) * 10) / 10;
		const safeTgt = sanitizeCalloutInlineProse(target.label);
		lines.push(
			drop instanceof UncertainTemporalInterval
				? `> - **Target (${safeTgt})**: **${String(lePct)}%** of cases finish on or before **${safeTgt}** (**${String(overPct)}%** finish after it).`
				: `> - **Target (${safeTgt})**: **${String(lePct)}%** of cases land at or under **${safeTgt}** (**${String(overPct)}%** exceed it).`,
		);
	}
	return lines.join('\n');
}

export function buildFanPlotExplainCalloutMarkdown(
	fan: FanSeriesDrop,
	target: PlotTargetOverlay | null,
): string {
	const steps = fan.sketch.steps;
	const first = steps[0]!;
	const last = steps[steps.length - 1]!;
	const fLbl = sanitizeCalloutInlineProse(first.xLabel);
	const lLbl = sanitizeCalloutInlineProse(last.xLabel);
	const f5 = sanitizeCalloutInlineProse(fan.formatScalar(first.p5));
	const f50 = sanitizeCalloutInlineProse(fan.formatScalar(first.p50));
	const f95 = sanitizeCalloutInlineProse(fan.formatScalar(first.p95));
	const l5 = sanitizeCalloutInlineProse(fan.formatScalar(last.p5));
	const l50 = sanitizeCalloutInlineProse(fan.formatScalar(last.p50));
	const l95 = sanitizeCalloutInlineProse(fan.formatScalar(last.p95));

	const lines: string[] = [
		'> [!info]- How to read this chart',
		`> - **90% outer band & 50% inner band**: Uncertainty widens step by step from **${fLbl}** (${f5} to ${f95}) to **${lLbl}** (${l5} to ${l95}); the outer band holds 9 out of 10 trajectories and the darker inner band holds the middle half.`,
		`> - **50/50 path (${f50} at ${fLbl} to ${l50} at ${lLbl})**: The solid center line tracks the 50/50 midpoint at each step.`,
	];
	if (target !== null) {
		const cross = computeFanTargetCrossings(steps, target.scalar, target.label);
		const safeTgt = sanitizeCalloutInlineProse(target.label);
		const parts: string[] = [];
		if (cross.fastCrossX) {
			parts.push(
				`the fast 1-in-20 edge reaches **${safeTgt}** by **${sanitizeCalloutInlineProse(cross.fastCrossX)}**`,
			);
		}
		if (cross.medianCrossX) {
			parts.push(
				`the 50/50 path crosses it by **${sanitizeCalloutInlineProse(cross.medianCrossX)}**`,
			);
		}
		if (cross.conservativeCrossX) {
			parts.push(
				`95% of cases clear it by **${sanitizeCalloutInlineProse(cross.conservativeCrossX)}**`,
			);
		}
		lines.push(
			parts.length > 0
				? `> - **Target (${safeTgt})**: Along the trajectory, ${parts.join(', ')}.`
				: `> - **Target (${safeTgt})**: Even by **${lLbl}**, the modeled band has not crossed **${safeTgt}**.`,
		);
	}
	return lines.join('\n');
}
