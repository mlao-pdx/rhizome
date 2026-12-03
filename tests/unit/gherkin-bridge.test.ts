import { describe, expect, it } from 'vitest';
import {
	compileFeatureSource,
	createStepRegistry,
	dataTableToRecords,
	evaluateTagExpression,
	type PickleDocString,
	type PickleTable,
	registerCompiledFeatures,
} from '../obsidian/gherkin-bridge';

interface MockWorld {
	readonly events: string[];
}

describe('gherkin-bridge', () => {
	it('preserves outer Background, Rule-scoped Background, and nested Rule suite hierarchy', async () => {
		const registry = createStepRegistry<MockWorld>();
		registry.defineStep('outer setup {string}', (world, label: string) => {
			world.events.push(`outer:${label}`);
		});
		registry.defineStep('rule setup {int}', (world, num: number) => {
			world.events.push(`rule:${num}`);
		});
		registry.defineStep('action {string}', (world, act: string) => {
			world.events.push(`act:${act}`);
		});

		const featureSource = `
@smoke
Feature: Layered backgrounds and rules
  Background:
    Given outer setup "global"

  Scenario: Top-level scenario
    When action "top"

  @ruleA
  Rule: Scoped rule behavior
    Background:
      Given rule setup 42

    @fast
    Scenario: Nested rule scenario
      When action "nested"
`;

		const compiled = compileFeatureSource(featureSource, 'layered.feature', registry);
		expect(compiled.featureName).toBe('Layered backgrounds and rules');
		expect(compiled.topLevelPickles).toHaveLength(1);
		expect(compiled.rules).toHaveLength(1);
		expect(compiled.rules[0]!.name).toBe('Scoped rule behavior');
		expect(compiled.rules[0]!.pickles).toHaveLength(1);
		expect(compiled.rules[0]!.pickles[0]!.testName).toBe(
			'Nested rule scenario [@smoke @ruleA @fast]',
		);

		const suiteTree: string[] = [];
		const queuedTests: Array<{ readonly path: string; readonly fn: () => Promise<void> }> = [];
		const stack: string[] = [];

		registerCompiledFeatures([compiled], {
			registrar: {
				describe(name, fn) {
					stack.push(name);
					suiteTree.push(stack.join(' > '));
					fn();
					stack.pop();
				},
				test(name, fn) {
					queuedTests.push({ path: [...stack, name].join(' > '), fn });
				},
			},
			getWorld: () => ({ events: [] }),
			tagExpression: '',
		});

		expect(suiteTree).toEqual([
			'Feature: Layered backgrounds and rules',
			'Feature: Layered backgrounds and rules > Rule: Scoped rule behavior',
		]);
		expect(queuedTests.map((t) => t.path)).toEqual([
			'Feature: Layered backgrounds and rules > Top-level scenario [@smoke]',
			'Feature: Layered backgrounds and rules > Rule: Scoped rule behavior > Nested rule scenario [@smoke @ruleA @fast]',
		]);

		const topWorld: MockWorld = { events: [] };
		await compiled.topLevelPickles[0]!.run(topWorld);
		expect(topWorld.events).toEqual(['outer:global', 'act:top']);

		const nestedWorld: MockWorld = { events: [] };
		await compiled.rules[0]!.pickles[0]!.run(nestedWorld);
		expect(nestedWorld.events).toEqual(['outer:global', 'rule:42', 'act:nested']);
	});

	it('interpolates Scenario Outline placeholders in step text, DocStrings, and DataTables', async () => {
		const registry = createStepRegistry<MockWorld>();
		registry.defineStep(
			'seeded note {string} with body:',
			(world, path: string, doc: PickleDocString) => {
				world.events.push(`doc:${path}=${doc.content.trim()}`);
			},
		);
		registry.defineStep('expected rows:', (world, table: PickleTable) => {
			const rows = dataTableToRecords(table);
			world.events.push(`rows:${JSON.stringify(rows)}`);
		});

		const featureSource = `
Feature: Outline interpolation
  Scenario Outline: Render in <mode>
    Given seeded note "Test/<slug>.md" with body:
      """markdown
      mode=<mode>
      value=<val>
      """
    Then expected rows:
      | mode   | doubled |
      | <mode> | <val>   |

    Examples:
      | slug | mode         | val |
      | a    | Reading      | 10  |
      | b    | Live Preview | 20  |
`;

		const compiled = compileFeatureSource(featureSource, 'outline.feature', registry);
		expect(compiled.allPickles).toHaveLength(2);

		const first: MockWorld = { events: [] };
		await compiled.allPickles[0]!.run(first);
		expect(first.events).toEqual([
			'doc:Test/a.md=mode=Reading\nvalue=10',
			'rows:[{"mode":"Reading","doubled":"10"}]',
		]);

		const second: MockWorld = { events: [] };
		await compiled.allPickles[1]!.run(second);
		expect(second.events).toEqual([
			'doc:Test/b.md=mode=Live Preview\nvalue=20',
			'rows:[{"mode":"Live Preview","doubled":"20"}]',
		]);
	});

	it('fails at boot time on undefined or ambiguous steps before running any scenario', () => {
		const emptyRegistry = createStepRegistry<MockWorld>();
		const featureSource = `
Feature: Boot validation
  Scenario: Missing step
    Given an unregistered domain step
`;
		expect(() => compileFeatureSource(featureSource, 'missing.feature', emptyRegistry)).toThrow(
			/Undefined Gherkin step in missing\.feature \("Missing step"\): "an unregistered domain step"/,
		);

		const ambiguousRegistry = createStepRegistry<MockWorld>();
		ambiguousRegistry.defineStep('visit {}', () => {});
		ambiguousRegistry.defineStep('visit {string}', () => {});
		const collidingFeature = `
Feature: Ambiguous validation
  Scenario: Colliding step
    When visit "Test/a.md"
`;
		expect(() =>
			compileFeatureSource(collidingFeature, 'ambiguous.feature', ambiguousRegistry),
		).toThrow(/Ambiguous Gherkin step in ambiguous\.feature \("Colliding step"\)/);
	});

	it('evaluates boolean tag expressions with precedence and filters registered Pickles', () => {
		expect(evaluateTagExpression('', ['@smoke'])).toBe(true);
		expect(evaluateTagExpression('@smoke and not @mobile', ['@smoke'])).toBe(true);
		expect(evaluateTagExpression('@smoke and not @mobile', ['@smoke', '@mobile'])).toBe(false);
		expect(
			evaluateTagExpression('(@mobile or @desktop) and not @wip', ['@desktop', '@smoke']),
		).toBe(true);
		expect(evaluateTagExpression('@a or @b and @c', ['@a'])).toBe(true);
		expect(evaluateTagExpression('(@a or @b) and @c', ['@a'])).toBe(false);
		expect(() => evaluateTagExpression('(@smoke and', ['@smoke'])).toThrow(
			/Invalid tag expression/,
		);
		expect(() => evaluateTagExpression('smoke', ['@smoke'])).toThrow(/expected "@tag"/);

		const registry = createStepRegistry<MockWorld>();
		registry.defineStep('noop', () => {});
		const compiled = compileFeatureSource(
			`
Feature: Tag filter
  @smoke
  Scenario: Keep me
    Given noop

  @smoke @mobile
  Scenario: Skip mobile
    Given noop
`,
			'tags.feature',
			registry,
		);

		const registeredNames: string[] = [];
		registerCompiledFeatures([compiled], {
			registrar: {
				describe(_name, fn) {
					fn();
				},
				test(name) {
					registeredNames.push(name);
				},
			},
			getWorld: () => ({ events: [] }),
			tagExpression: '@smoke and not @mobile',
		});
		expect(registeredNames).toEqual(['Keep me [@smoke]']);
	});
});
