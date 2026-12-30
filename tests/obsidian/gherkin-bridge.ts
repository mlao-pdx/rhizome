import { CucumberExpression, ParameterTypeRegistry } from '@cucumber/cucumber-expressions';
import { AstBuilder, compile, GherkinClassicTokenMatcher, Parser } from '@cucumber/gherkin';
import {
	IdGenerator,
	type Pickle,
	type PickleDocString,
	type PickleStepArgument,
	type PickleTable,
} from '@cucumber/messages';

export type { PickleDocString, PickleTable };

/** Mutable per-scenario state created fresh before each live-Obsidian Pickle executes. */
export interface BddScenarioWorld {
	activeNotePath: string | null;
	mobileEmulationToggled: boolean;
	lastQueryMatches: readonly string[] | null;
	readonly scratch: Record<string, unknown>;
}

/** Unwrapped step block argument (`DocString` or `DataTable`) passed as trailing handler arg. */
export type BddStepBlockArgument = PickleDocString | PickleTable;

/** Strongly typed step implementation function bound to `TWorld`. */
export type StepHandler<TWorld, TArgs extends readonly unknown[] = readonly unknown[]> = (
	world: TWorld,
	...args: TArgs
) => void | Promise<void>;

interface RegisteredStepDefinition<TWorld> {
	readonly pattern: string;
	readonly expression: CucumberExpression;
	readonly invoke: (world: TWorld, args: readonly unknown[]) => void | Promise<void>;
}

/** Step registration surface backing `defineStep`, `Given`, `When`, and `Then`. */
export interface StepRegistry<TWorld> {
	readonly defineStep: <TArgs extends readonly unknown[] = readonly never[]>(
		pattern: string,
		handler: StepHandler<TWorld, TArgs>,
	) => void;
	readonly definitions: readonly RegisteredStepDefinition<TWorld>[];
}

/** Executable Pickle with resolved tags, formatted Vitest display name, and bound steps. */
export interface CompiledPickle<TWorld> {
	readonly id: string;
	readonly uri: string;
	readonly name: string;
	readonly testName: string;
	readonly tags: readonly string[];
	readonly ruleId: string | null;
	readonly ruleName: string | null;
	readonly steps: ReadonlyArray<{
		readonly text: string;
		readonly pattern: string;
		run(world: TWorld): Promise<void>;
	}>;
	run(world: TWorld): Promise<void>;
}

/** Compiled `.feature` document ready for serial Vitest suite registration. */
export interface CompiledFeature<TWorld> {
	readonly uri: string;
	readonly featureName: string;
	readonly topLevelPickles: readonly CompiledPickle<TWorld>[];
	readonly rules: ReadonlyArray<{
		readonly id: string;
		readonly name: string;
		readonly pickles: readonly CompiledPickle<TWorld>[];
	}>;
	readonly allPickles: readonly CompiledPickle<TWorld>[];
}

/** Minimal suite/test registrar contract compatible with Vitest `describe` and `test`. */
export interface SuiteRegistrar {
	describe(name: string, fn: () => void): void;
	test(name: string, fn: () => Promise<void>): void;
}

/** Creates an isolated `CucumberExpression` step registry for `TWorld`. */
export function createStepRegistry<TWorld>(
	parameterRegistry: ParameterTypeRegistry = new ParameterTypeRegistry(),
): StepRegistry<TWorld> {
	const definitions: RegisteredStepDefinition<TWorld>[] = [];
	return {
		defineStep<TArgs extends readonly unknown[] = readonly never[]>(
			pattern: string,
			handler: StepHandler<TWorld, TArgs>,
		): void {
			const expression = new CucumberExpression(pattern, parameterRegistry);
			const untyped = handler as (
				w: TWorld,
				...rest: readonly unknown[]
			) => void | Promise<void>;
			definitions.push({
				pattern,
				expression,
				invoke: (w, args) => untyped(w, ...args),
			});
		},
		get definitions(): readonly RegisteredStepDefinition<TWorld>[] {
			return definitions;
		},
	};
}

/** Shared step registry used by live-Obsidian step modules under `tests/obsidian/steps/`. */
export const bddStepRegistry: StepRegistry<BddScenarioWorld> =
	createStepRegistry<BddScenarioWorld>();
export const Given: StepRegistry<BddScenarioWorld>['defineStep'] = (...args) =>
	bddStepRegistry.defineStep(...args);
export const When: StepRegistry<BddScenarioWorld>['defineStep'] = (...args) =>
	bddStepRegistry.defineStep(...args);
export const Then: StepRegistry<BddScenarioWorld>['defineStep'] = (...args) =>
	bddStepRegistry.defineStep(...args);

/** Converts a Gherkin `DataTable` with a header row into an array of key-value row records. */
export function dataTableToRecords(
	table: PickleTable,
): ReadonlyArray<Readonly<Record<string, string>>> {
	if (table.rows.length === 0) return [];
	const headers = table.rows[0]!.cells.map((c) => c.value);
	return table.rows.slice(1).map((row) => {
		const rec: Record<string, string> = {};
		for (let i = 0; i < headers.length; i++) rec[headers[i]!] = row.cells[i]?.value ?? '';
		return rec;
	});
}

/** Evaluates a Cucumber boolean tag expression (`@tag`, `not`, `and`, `or`, `(...)`). */
export function evaluateTagExpression(expression: string, pickleTags: Iterable<string>): boolean {
	const trimmed = expression.trim();
	if (trimmed.length === 0) return true;
	const tagSet = new Set(pickleTags);
	const tokens = trimmed.match(/\(|\)|@[^\s()]+|[^\s()]+/g) ?? [];
	let pos = 0;

	const parseOr = (): boolean => {
		let left = parseAnd();
		while (pos < tokens.length && tokens[pos]!.toLowerCase() === 'or') {
			pos++;
			const right = parseAnd();
			left = left || right;
		}
		return left;
	};
	const parseAnd = (): boolean => {
		let left = parseNot();
		while (pos < tokens.length && tokens[pos]!.toLowerCase() === 'and') {
			pos++;
			const right = parseNot();
			left = left && right;
		}
		return left;
	};
	const parseNot = (): boolean => {
		if (pos < tokens.length && tokens[pos]!.toLowerCase() === 'not') {
			pos++;
			return !parseNot();
		}
		const tok = tokens[pos];
		if (tok === undefined) {
			throw new Error(`Invalid tag expression "${expression}": unexpected end.`);
		}
		if (tok === '(') {
			pos++;
			const inner = parseOr();
			if (tokens[pos] !== ')') {
				throw new Error(`Invalid tag expression "${expression}": missing ")".`);
			}
			pos++;
			return inner;
		}
		if (!tok.startsWith('@') || tok.length < 2) {
			throw new Error(
				`Invalid tag expression "${expression}": expected "@tag", got "${tok}".`,
			);
		}
		pos++;
		return tagSet.has(tok);
	};

	const result = parseOr();
	if (pos < tokens.length) {
		throw new Error(`Invalid tag expression "${expression}": unexpected "${tokens[pos]}".`);
	}
	return result;
}

function unwrapArg(arg?: PickleStepArgument): BddStepBlockArgument | undefined {
	return arg ? (arg.docString ?? arg.dataTable) : undefined;
}

function bindStep<TWorld>(
	uri: string,
	pickle: Pickle,
	step: Pickle['steps'][number],
	registry: StepRegistry<TWorld>,
): CompiledPickle<TWorld>['steps'][number] {
	const matches = registry.definitions.flatMap((def) => {
		const m = def.expression.match(step.text);
		return m === null ? [] : [{ def, values: m.map((a) => a.getValue(null)) }];
	});
	if (matches.length === 0) {
		throw new Error(`Undefined Gherkin step in ${uri} ("${pickle.name}"): "${step.text}"`);
	}
	if (matches.length > 1) {
		const pats = matches.map((m) => JSON.stringify(m.def.pattern)).join(', ');
		throw new Error(
			`Ambiguous Gherkin step in ${uri} ("${pickle.name}"): "${step.text}" matched ${matches.length} definitions (${pats})`,
		);
	}
	const winner = matches[0]!;
	const blockArg = unwrapArg(step.argument);
	const fullArgs = blockArg !== undefined ? [...winner.values, blockArg] : winner.values;
	return {
		text: step.text,
		pattern: winner.def.pattern,
		async run(world: TWorld): Promise<void> {
			try {
				await winner.def.invoke(world, fullArgs);
			} catch (err) {
				const detail = err instanceof Error ? err.message : String(err);
				throw new Error(
					`Step failed in ${uri} ("${pickle.name}") -> ${step.text}\n${detail}`,
					err instanceof Error ? { cause: err } : undefined,
				);
			}
		},
	};
}

/** Parses, compiles, and boot-validates every Pickle in a `.feature` source string. */
export function compileFeatureSource<TWorld>(
	source: string,
	uri: string,
	registry: StepRegistry<TWorld>,
): CompiledFeature<TWorld> {
	const newId = IdGenerator.incrementing();
	const parser = new Parser(new AstBuilder(newId), new GherkinClassicTokenMatcher());
	parser.stopAtFirstError = true;
	const doc = parser.parse(source);
	if (!doc.feature) throw new Error(`Feature file "${uri}" has no Feature definition.`);

	const scenarioRuleMap = new Map<string, { readonly id: string; readonly name: string }>();
	const rules: Array<{
		readonly id: string;
		readonly name: string;
		readonly pickles: CompiledPickle<TWorld>[];
	}> = [];
	const ruleBuckets = new Map<string, CompiledPickle<TWorld>[]>();

	for (const child of doc.feature.children) {
		if (!child.rule) continue;
		const bucket: CompiledPickle<TWorld>[] = [];
		rules.push({ id: child.rule.id, name: child.rule.name, pickles: bucket });
		ruleBuckets.set(child.rule.id, bucket);
		for (const rc of child.rule.children) {
			if (rc.scenario) {
				scenarioRuleMap.set(rc.scenario.id, { id: child.rule.id, name: child.rule.name });
			}
		}
	}

	const topLevelPickles: CompiledPickle<TWorld>[] = [];
	const allPickles: CompiledPickle<TWorld>[] = [];
	for (const pickle of compile(doc, uri, newId)) {
		const steps = pickle.steps.map((s) => bindStep(uri, pickle, s, registry));
		const tags = [...new Set(pickle.tags.map((t) => t.name))];
		const testName = tags.length > 0 ? `${pickle.name} [${tags.join(' ')}]` : pickle.name;
		const rule =
			pickle.astNodeIds[0] !== undefined
				? (scenarioRuleMap.get(pickle.astNodeIds[0]) ?? null)
				: null;
		const entry: CompiledPickle<TWorld> = {
			id: pickle.id,
			uri,
			name: pickle.name,
			testName,
			tags,
			ruleId: rule?.id ?? null,
			ruleName: rule?.name ?? null,
			steps,
			async run(world: TWorld): Promise<void> {
				for (const s of steps) await s.run(world);
			},
		};
		allPickles.push(entry);
		if (rule) ruleBuckets.get(rule.id)!.push(entry);
		else topLevelPickles.push(entry);
	}
	return { uri, featureName: doc.feature.name, topLevelPickles, rules, allPickles };
}

/** Filters pre-validated features by `RHIZOME_BDD_TAGS` and registers nested Vitest suites. */
export function registerCompiledFeatures<TWorld>(
	features: readonly CompiledFeature<TWorld>[],
	options: {
		readonly registrar: SuiteRegistrar;
		readonly getWorld: () => TWorld;
		readonly tagExpression?: string | undefined;
	},
): void {
	const tagExpr = (options.tagExpression ?? process.env.RHIZOME_BDD_TAGS ?? '').trim();
	evaluateTagExpression(tagExpr, []);
	for (const feature of features) {
		const top = feature.topLevelPickles.filter((p) => evaluateTagExpression(tagExpr, p.tags));
		const rules = feature.rules
			.map((r) => ({
				...r,
				pickles: r.pickles.filter((p) => evaluateTagExpression(tagExpr, p.tags)),
			}))
			.filter((r) => r.pickles.length > 0);
		if (top.length === 0 && rules.length === 0) continue;

		options.registrar.describe(`Feature: ${feature.featureName}`, () => {
			for (const p of top) {
				options.registrar.test(p.testName, () => p.run(options.getWorld()));
			}
			for (const r of rules) {
				options.registrar.describe(`Rule: ${r.name}`, () => {
					for (const p of r.pickles) {
						options.registrar.test(p.testName, () => p.run(options.getWorld()));
					}
				});
			}
		});
	}
}
