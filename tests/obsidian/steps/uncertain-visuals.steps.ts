import { expect } from 'vitest';
import {
	clickScenarioDriverLink,
	inspectScenarioNoteDom,
	invokeBddVault,
	scrubScenarioPlot,
} from '../bdd-harness';
import { type BddScenarioWorld, Given, type PickleDocString, Then, When } from '../gherkin-bridge';

Given(
	'{int} notes matching pattern {string} with content:',
	async (_w, count: number, pattern: string, doc: PickleDocString) => {
		const notes = Array.from({ length: count }, (_, i) => ({
			path: pattern.replace('{n}', String(i + 1).padStart(2, '0')),
			content: doc.content,
		}));
		await invokeBddVault({ action: 'seedNotes', notes });
	},
);

function activeNote(w: BddScenarioWorld): string {
	if (!w.activeNotePath) throw new Error('No scenario note is currently open.');
	return w.activeNotePath;
}

Then(
	'the view should render at least {int} uncertain sparklines and {int} uncertain comparison bars',
	async (w, minDist: number, minCmp: number) => {
		const snap = await inspectScenarioNoteDom(activeNote(w));
		expect(
			snap.uncertainVisuals.distSparklineCount,
			`mode=${snap.activeMode} visuals=${JSON.stringify(snap.uncertainVisuals)}`,
		).toBeGreaterThanOrEqual(minDist);
		expect(
			snap.uncertainVisuals.cmpMicrobarCount,
			`mode=${snap.activeMode} visuals=${JSON.stringify(snap.uncertainVisuals)}`,
		).toBeGreaterThanOrEqual(minCmp);
	},
);

Then('the view should render {int} uncertain plot chart', async (w, count: number) => {
	const snap = await inspectScenarioNoteDom(activeNote(w));
	expect(snap.uncertainVisuals.plotCount, JSON.stringify(snap.uncertainVisuals)).toBe(count);
});

Then('the view should render {int} uncertain drivers card', async (w, count: number) => {
	const snap = await inspectScenarioNoteDom(activeNote(w));
	expect(snap.uncertainVisuals.driversCount, JSON.stringify(snap.uncertainVisuals)).toBe(count);
});

Then('the view should render {int} inline uncertain split pill', async (w, count: number) => {
	const snap = await inspectScenarioNoteDom(activeNote(w));
	expect(snap.uncertainVisuals.inlineSplitCount, JSON.stringify(snap.uncertainVisuals)).toBe(
		count,
	);
});

Then(
	'the view should render an expanded true uncertain callout and a collapsed false uncertain callout',
	async (w) => {
		const snap = await inspectScenarioNoteDom(activeNote(w));
		const callouts = snap.uncertainVisuals.uncertainCallouts;
		const trueCard = callouts.find((c) => c.metadata === 'true');
		const falseCard = callouts.find((c) => c.metadata === 'false');
		expect(trueCard, `callouts=${JSON.stringify(callouts)}`).toBeDefined();
		expect(falseCard, `callouts=${JSON.stringify(callouts)}`).toBeDefined();
		expect(trueCard!.isCollapsed).toBe(false);
		expect(falseCard!.isCollapsed).toBe(true);
	},
);

When(
	'I scrub the rendered uncertain plot at ratio {float} and expect readout containing {string}',
	async (w, ratio: number, expectedSubstring: string) => {
		const res = await scrubScenarioPlot(activeNote(w), ratio);
		expect(res.isScrubbing).toBe(true);
		expect(res.readout).toContain(expectedSubstring);
	},
);

When('I click the uncertain driver link for {string}', async (w, targetHref: string) => {
	await clickScenarioDriverLink(activeNote(w), targetHref);
});
