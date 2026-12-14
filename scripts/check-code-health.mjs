#!/usr/bin/env node
// Automated architectural and code-health ratchet (Spec §4.1, Chunk 4.1r1).
// Enforces:
//   1. Non-increasing file-size ceilings (`<= 350` lines default, `<= 250` for `src/main.ts`,
//      or the ratcheted per-file ceiling in `LEGACY_FILE_CEILINGS`).
//   2. Ban on `*ForTesting` exports, `oracle*` exports, and `oracle*.ts` files in `src/**`.
//   3. Ban on un-allowlisted top-level mutable module state (`let`/`var`, mutable `new Map`/`new Set`,
//      and `*_REG` / `*_POOL` scratch registers) outside `MODULE_STATE_ALLOWLIST`.
//   4. Hexagonal import boundary check on `src/core/**` and `src/ports/**`.
//   5. Ambient `Temporal` (`Temporal`, `globalThis.Temporal`, `window.Temporal`) ban across `src/**`.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

export const DEFAULT_MAX_LINES = 350;
export const MAIN_TS_MAX_LINES = 250;
export const RATCHET_SHRINK_THRESHOLD = 25;

// Documented structural exemptions (Spec §4.1.1): Chevrotain `CstParser` requires all grammar
// rules as methods/fields initialized inside one subclass constructor.
export const STRUCTURAL_EXEMPTIONS = Object.freeze({
	'src/core/search/parser.ts': 678,
});

// Ratcheted line-count ceilings for pre-existing `src/` modules scheduled for decomposition
// in Chunks `4.1r2` and `4.1r3`. Ceilings may only ratchet downward or be deleted when a module
// drops to `<= 350` lines (`<= 250` for `src/main.ts`); never increase an existing ceiling.
export const LEGACY_FILE_CEILINGS = Object.freeze({
	'src/adapters/active-query-roster.ts': 1280,
	'src/adapters/backlink-index.ts': 362,
	'src/adapters/backlink-reconcile.ts': 521,
	'src/adapters/body-scan-cache.ts': 738,
	'src/adapters/codeblock-callouts.ts': 355,
	'src/adapters/codeblock-render-cache.ts': 530,
	'src/adapters/codemirror/rhizome-markdown-context.ts': 561,
	'src/adapters/dev-quiescence.ts': 480,
	'src/adapters/frontmatter-type-tracker.ts': 353,
	'src/adapters/inline-host-resolver.ts': 544,
	'src/adapters/logger-format.ts': 584,
	'src/adapters/normalized-document-cache.ts': 1216,
	'src/adapters/obsidian-logger-adapter.ts': 491,
	'src/adapters/prose-scan-plane.ts': 535,
	'src/adapters/render-sentinel-store.ts': 489,
	'src/adapters/rhizome-codeblock.ts': 1073,
	'src/adapters/rhizome-icon-suggest-triggers.ts': 391,
	'src/adapters/rhizome-sample-workbench.ts': 1525,
	'src/adapters/template-create-runner.ts': 400,
	'src/adapters/template-folder-ladder.ts': 470,
	'src/adapters/template-runner.ts': 455,
	'src/adapters/template-target-resolver.ts': 405,
	'src/adapters/vault-query-runner.ts': 1223,
	'src/core/scanner/body-scanner.ts': 400,
	'src/core/scanner/classifier-dag.ts': 365,
	'src/core/scanner/classifier.ts': 381,
	'src/core/scanner/inline-property-helpers.ts': 408,
	'src/core/scanner/inline-property-parser.ts': 435,
	'src/core/scanner/prose-masker.ts': 353,
	'src/core/scanner/prose-stopwords.ts': 407,
	'src/core/scanner/unified-scanner.ts': 570,
	'src/core/search/ast-lowering.ts': 748,
	'src/core/search/ast-utils.ts': 404,
	'src/core/search/document-rebinder.ts': 423,
	'src/core/search/epistemic-4vl.ts': 397,
	'src/core/search/evaluator.ts': 457,
	'src/core/search/execution-plan.ts': 419,
	'src/core/search/graph-dag.ts': 495,
	'src/core/search/graph-evaluator.ts': 487,
	'src/core/search/literals.ts': 363,
	'src/core/search/metadata-normalizer.ts': 1143,
	'src/core/search/property-assessment.ts': 405,
	'src/core/search/property-coercion.ts': 447,
	'src/core/search/prose-index.ts': 505,
	'src/core/search/query-coercion-diagnostics.ts': 688,
	'src/core/search/scalar-expr-eval.ts': 1141,
	'src/core/search/scalar-expr-fast-duration.ts': 480,
	'src/core/search/scalar-expr-lowering.ts': 467,
	'src/core/search/scalar-expr-plan.ts': 911,
	'src/core/search/scalar-expr-validator.ts': 842,
	'src/core/search/stage0-digests.ts': 426,
	'src/core/search/subject-lowering.ts': 404,
	'src/core/search/temporal.ts': 696,
	'src/core/search/tokens.ts': 395,
	'src/core/search/types.ts': 707,
	'src/core/templates/callout-tag.ts': 429,
	'src/core/templates/content-filter.ts': 522,
	'src/core/templates/content-inline-transforms.ts': 485,
	'src/core/templates/content-rules.ts': 417,
	'src/core/templates/content-sections.ts': 547,
	'src/core/templates/cursor-tag.ts': 365,
	'src/core/templates/explain/filter-descriptions.ts': 427,
	'src/core/templates/explain/template-steps-walker.ts': 356,
	'src/core/templates/frontmatter-tag.ts': 373,
	'src/core/templates/group-filter.ts': 609,
	'src/core/templates/heading-filter.ts': 406,
	'src/core/templates/inline-expression.ts': 481,
	'src/core/templates/liquid-4vl-predicates.ts': 398,
	'src/core/templates/liquid-4vl-tokens.ts': 422,
	'src/core/templates/list-filter.ts': 783,
	'src/core/templates/moment-date-formatter.ts': 645,
	'src/core/templates/pivot-filter.ts': 394,
	'src/core/templates/position-marker-editor.ts': 365,
	'src/core/templates/projection-evaluator.ts': 391,
	'src/core/templates/query-sampler.ts': 366,
	'src/core/templates/query-tag.ts': 755,
	'src/core/templates/reducer-utils.ts': 366,
	'src/core/templates/render-limits.ts': 778,
	'src/core/templates/rhizome-arg-parser.ts': 751,
	'src/core/templates/rhizome-context-scope.ts': 636,
	'src/core/templates/rhizome-core-tags.ts': 474,
	'src/core/templates/rhizome-kernel-patches.ts': 980,
	'src/core/templates/rhizome-operators.ts': 541,
	'src/core/templates/rhizome-tag.ts': 479,
	'src/core/templates/sort-group-filters.ts': 453,
	'src/core/templates/spatial-filters.ts': 431,
	'src/core/templates/target-path.ts': 471,
	'src/core/templates/template-analyzer.ts': 881,
	'src/core/templates/template-blocks.ts': 648,
	'src/core/templates/template-engine.ts': 1941,
	'src/core/templates/template-target-state.ts': 569,
	'src/core/templates/temporal-drop.ts': 466,
	'src/core/templates/temporal-liquid-extensions.ts': 380,
	'src/core/templates/text-uri-filters.ts': 381,
	'src/core/templates/types.ts': 439,
	'src/main.ts': 747,
});

/**
 * Explicit allowlist of intentional module-scoped mutable bindings (`<relPath>::<symbolName>`).
 * Note: `scalar-expr-eval.ts` and `scalar-expr-fast-duration.ts` scratch registers/pools are
 * scheduled for removal into per-invocation `EvaluationScratch` in Chunk `4.1r2`.
 */
export const MODULE_STATE_ALLOWLIST = new Set([
	'src/adapters/dev-quiescence.ts::controllers',
	'src/adapters/render-sentinel-store.ts::runCounter',
	'src/core/search/scalar-expr-eval.ts::NUM_REG_L',
	'src/core/search/scalar-expr-eval.ts::NUM_REG_R',
	'src/core/search/scalar-expr-eval.ts::NUM_REG_POOL_L',
	'src/core/search/scalar-expr-eval.ts::NUM_REG_POOL_R',
	'src/core/search/scalar-expr-eval.ts::TEMP_REG_L',
	'src/core/search/scalar-expr-eval.ts::TEMP_REG_R',
	'src/core/search/scalar-expr-eval.ts::TEMP_REG_POOL',
	'src/core/search/scalar-expr-fast-duration.ts::DUR_REG_L',
	'src/core/search/scalar-expr-fast-duration.ts::DUR_REG_R',
	'src/core/search/scalar-expr-fast-duration.ts::DUR_POOL_L',
	'src/core/search/scalar-expr-fast-duration.ts::DUR_POOL_R',
	'src/core/search/scalar-expr-fast-duration.ts::INT_POOL_L',
	'src/core/search/scalar-expr-fast-duration.ts::INT_POOL_R',
	'src/core/search/scalar-expr-fast-duration.ts::NUM_SCALAR_POOL',
	'src/core/templates/inline-expression.ts::inlineLiquidSingleton',
	'src/core/templates/rhizome-arg-parser.ts::filterPass1Validators',
	'src/core/templates/rhizome-context-scope.ts::hoistedIdentCtor',
	'src/core/templates/rhizome-kernel-patches.ts::fallbackStandaloneLiquid',
	'src/core/templates/rhizome-kernel-patches.ts::fallbackFilterInitializer',
	'src/core/templates/rhizome-tag.ts::cachedLiquidTagTokenCtor',
	'src/core/templates/template-engine.ts::analysisLiquidCache',
	'src/core/templates/template-engine.ts::analysisBinding',
]);

const SCRATCH_REGISTER_NAME_RE = /(?:_REG|_POOL)(?:_L|_R)?$/;
const ORACLE_SYMBOL_RE = /^oracle(?:$|[A-Z_])/;
const ORACLE_FILENAME_RE = /^oracle(?:[-.].*)?\.ts$/;
const SEMVER_EXACT_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SEMVER_CARET_RE = /^\^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SEMVER_TILDE_RE = /^~\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const BANNED_OPTIONAL_MOCK_METHODS = new Set([
	'getAllFolders',
	'getLeaf',
	'getLeavesOfType',
	'getMostRecentLeaf',
	'setActiveLeaf',
	'createEl',
	'createDiv',
	'createSpan',
]);

export function countFileLines(content) {
	if (content.length === 0) return 0;
	const normalized = content.replace(/\r\n/g, '\n');
	const parts = normalized.split('\n');
	return normalized.endsWith('\n') ? parts.length - 1 : parts.length;
}

function collectSourceFiles(srcDir, repoRoot) {
	if (!fs.existsSync(srcDir)) return [];
	const results = [];
	const visit = (dir) => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const abs = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				visit(abs);
			} else if (
				entry.isFile() &&
				entry.name.endsWith('.ts') &&
				!entry.name.endsWith('.d.ts') &&
				!entry.name.endsWith('.test.ts')
			) {
				const rel = path.relative(repoRoot, abs).split(path.sep).join('/');
				results.push({ abs, rel, base: entry.name });
			}
		}
	};
	visit(srcDir);
	results.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
	return results;
}

function getLineNumber(sf, pos) {
	return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

function hasExportModifier(node) {
	const mods = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
	return Boolean(mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
}

function checkTestOnlyExports(sf, relPath, violations) {
	const checkName = (name, pos) => {
		if (name.endsWith('ForTesting') || ORACLE_SYMBOL_RE.test(name)) {
			violations.push({
				rule: 'test-only-symbol',
				file: relPath,
				line: getLineNumber(sf, pos),
				message: `Banned test-only symbol "${name}" exported from production module (move to tests/helpers/).`,
			});
		}
	};

	for (const stmt of sf.statements) {
		if (
			(ts.isFunctionDeclaration(stmt) ||
				ts.isClassDeclaration(stmt) ||
				ts.isInterfaceDeclaration(stmt) ||
				ts.isTypeAliasDeclaration(stmt) ||
				ts.isEnumDeclaration(stmt)) &&
			hasExportModifier(stmt) &&
			stmt.name
		) {
			checkName(stmt.name.text, stmt.name.getStart(sf));
		} else if (ts.isVariableStatement(stmt) && hasExportModifier(stmt)) {
			for (const decl of stmt.declarationList.declarations) {
				if (ts.isIdentifier(decl.name)) {
					checkName(decl.name.text, decl.name.getStart(sf));
				}
			}
		} else if (
			ts.isExportDeclaration(stmt) &&
			stmt.exportClause &&
			ts.isNamedExports(stmt.exportClause)
		) {
			for (const el of stmt.exportClause.elements) {
				checkName(el.name.text, el.name.getStart(sf));
			}
		}
	}
}

function isFrozenOrReadonlyCollection(decl, sf) {
	const typeText = decl.type ? decl.type.getText(sf).trim() : '';
	if (/^Readonly(?:Map|Set)\b/.test(typeText)) {
		return true;
	}
	if (
		decl.initializer &&
		ts.isCallExpression(decl.initializer) &&
		decl.initializer.expression.getText(sf) === 'Object.freeze'
	) {
		return true;
	}
	return false;
}

function isNewMutableMapOrSet(initializer) {
	if (!initializer || !ts.isNewExpression(initializer)) return false;
	if (!ts.isIdentifier(initializer.expression)) return false;
	const ctorName = initializer.expression.text;
	return ctorName === 'Map' || ctorName === 'Set';
}

function checkModuleState(sf, relPath, allowlist, matchedAllowlistKeys, violations) {
	for (const stmt of sf.statements) {
		if (!ts.isVariableStatement(stmt)) continue;
		const isConst = Boolean(stmt.declarationList.flags & ts.NodeFlags.Const);
		for (const decl of stmt.declarationList.declarations) {
			if (!ts.isIdentifier(decl.name)) continue;
			const ident = decl.name.text;
			const key = `${relPath}::${ident}`;
			const isMutableLetOrVar = !isConst;
			const isUnboundedMapOrSet =
				isConst &&
				isNewMutableMapOrSet(decl.initializer) &&
				!isFrozenOrReadonlyCollection(decl, sf);
			const isScratchRegister = isConst && SCRATCH_REGISTER_NAME_RE.test(ident);

			if (isMutableLetOrVar || isUnboundedMapOrSet || isScratchRegister) {
				if (allowlist.has(key)) {
					matchedAllowlistKeys.add(key);
				} else {
					const reason = isUnboundedMapOrSet
						? `Unbounded or mutable top-level Map/Set "${ident}" — use BoundedLruMap<K, V> for caches or ReadonlySet/ReadonlyMap for static lookup tables.`
						: `Un-allowlisted top-level mutable state "${ident}" — encapsulate inside a lifecycle-owned instance or register in MODULE_STATE_ALLOWLIST with rationale.`;
					violations.push({
						rule: 'mutable-module-state',
						file: relPath,
						line: getLineNumber(sf, decl.name.getStart(sf)),
						message: reason,
					});
				}
			}
		}
	}
}

function isInsideHexagon(relPath) {
	return relPath.startsWith('src/core/') || relPath.startsWith('src/ports/');
}

function checkImportSpecifiers(sf, relPath, violations) {
	const inHexagon = isInsideHexagon(relPath);
	const checkSpec = (spec, pos) => {
		if (spec === 'fake-indexeddb' || spec.startsWith('fake-indexeddb/')) {
			violations.push({
				rule: 'hexagonal-boundary',
				file: relPath,
				line: getLineNumber(sf, pos),
				message: `Forbidden test-only import "${spec}" in production source.`,
			});
			return;
		}
		if (!inHexagon) return;

		if (
			spec === 'obsidian' ||
			spec.startsWith('obsidian/') ||
			spec.startsWith('@codemirror/') ||
			spec === '@adapters' ||
			spec.startsWith('@adapters/') ||
			spec === '@ui' ||
			spec.startsWith('@ui/')
		) {
			violations.push({
				rule: 'hexagonal-boundary',
				file: relPath,
				line: getLineNumber(sf, pos),
				message: `Hexagonal boundary violation: "${relPath}" must not import "${spec}".`,
			});
			return;
		}

		if (spec.startsWith('.')) {
			const resolved = path.posix.normalize(
				path.posix.join(path.posix.dirname(relPath), spec),
			);
			const staysInHexagon =
				resolved === 'src/core' ||
				resolved.startsWith('src/core/') ||
				resolved === 'src/ports' ||
				resolved.startsWith('src/ports/');
			if (!staysInHexagon) {
				violations.push({
					rule: 'hexagonal-boundary',
					file: relPath,
					line: getLineNumber(sf, pos),
					message: `Hexagonal boundary violation: "${relPath}" imports outside src/core & src/ports via "${spec}" (resolves to "${resolved}").`,
				});
			}
		}
	};

	const visit = (node) => {
		if (
			(ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
			node.moduleSpecifier &&
			ts.isStringLiteral(node.moduleSpecifier)
		) {
			checkSpec(node.moduleSpecifier.text, node.moduleSpecifier.getStart(sf));
		} else if (
			ts.isCallExpression(node) &&
			node.expression.kind === ts.SyntaxKind.ImportKeyword &&
			node.arguments.length > 0 &&
			ts.isStringLiteral(node.arguments[0])
		) {
			checkSpec(node.arguments[0].text, node.arguments[0].getStart(sf));
		}
		ts.forEachChild(node, visit);
	};
	visit(sf);
}

function checkAmbientTemporal(sf, relPath, violations) {
	let importsTemporalPolyfill = false;
	for (const stmt of sf.statements) {
		if (
			ts.isImportDeclaration(stmt) &&
			ts.isStringLiteral(stmt.moduleSpecifier) &&
			stmt.moduleSpecifier.text === '@js-temporal/polyfill' &&
			stmt.importClause?.namedBindings &&
			ts.isNamedImports(stmt.importClause.namedBindings)
		) {
			for (const el of stmt.importClause.namedBindings.elements) {
				if (el.name.text === 'Temporal') {
					importsTemporalPolyfill = true;
				}
			}
		}
	}

	const visit = (node) => {
		// 1. Always reject globalThis.Temporal and window.Temporal
		if (
			ts.isPropertyAccessExpression(node) &&
			node.name.text === 'Temporal' &&
			ts.isIdentifier(node.expression) &&
			(node.expression.text === 'globalThis' || node.expression.text === 'window')
		) {
			violations.push({
				rule: 'ambient-temporal',
				file: relPath,
				line: getLineNumber(sf, node.getStart(sf)),
				message: `Banned "${node.expression.text}.Temporal" access — import { Temporal } from '@js-temporal/polyfill'.`,
			});
			return;
		}
		if (
			ts.isElementAccessExpression(node) &&
			ts.isIdentifier(node.expression) &&
			(node.expression.text === 'globalThis' || node.expression.text === 'window') &&
			ts.isStringLiteral(node.argumentExpression) &&
			node.argumentExpression.text === 'Temporal'
		) {
			violations.push({
				rule: 'ambient-temporal',
				file: relPath,
				line: getLineNumber(sf, node.getStart(sf)),
				message: `Banned "${node.expression.text}['Temporal']" access — import { Temporal } from '@js-temporal/polyfill'.`,
			});
			return;
		}

		// 2. Reject bare identifier `Temporal` when not imported from `@js-temporal/polyfill`
		if (!importsTemporalPolyfill && ts.isIdentifier(node) && node.text === 'Temporal') {
			const parent = node.parent;
			const isPropertyLabel =
				(ts.isPropertyAccessExpression(parent) && parent.name === node) ||
				(ts.isPropertyAssignment(parent) && parent.name === node) ||
				(ts.isPropertySignature(parent) && parent.name === node) ||
				(ts.isImportSpecifier(parent) &&
					(parent.name === node || parent.propertyName === node));
			if (!isPropertyLabel) {
				violations.push({
					rule: 'ambient-temporal',
					file: relPath,
					line: getLineNumber(sf, node.getStart(sf)),
					message:
						"Banned ambient global `Temporal` — import { Temporal } from '@js-temporal/polyfill'.",
				});
			}
		}

		ts.forEachChild(node, visit);
	};
	visit(sf);
}

function checkMockLeaks(sf, relPath, violations) {
	const visit = (node) => {
		if (ts.isIdentifier(node) && node.text === 'mockPath') {
			violations.push({
				rule: 'mock-leak',
				file: relPath,
				line: getLineNumber(sf, node.getStart(sf)),
				message:
					'Banned mock-accommodating identifier "mockPath" in production code — wire realistic fakes in tests/helpers/obsidian-fakes.ts instead.',
			});
		} else if (ts.isAsExpression(node) && ts.isTypeLiteralNode(node.type)) {
			for (const member of node.type.members) {
				if (
					(ts.isPropertySignature(member) || ts.isMethodSignature(member)) &&
					member.questionToken &&
					member.name &&
					ts.isIdentifier(member.name) &&
					BANNED_OPTIONAL_MOCK_METHODS.has(member.name.text)
				) {
					violations.push({
						rule: 'mock-leak',
						file: relPath,
						line: getLineNumber(sf, member.getStart(sf)),
						message: `Banned optional-method mock-accommodating cast "${member.name.text}?" — code against Obsidian 1.15.1+ types and complete fakes in tests/helpers/obsidian-fakes.ts.`,
					});
				}
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(sf);
}

function checkEslintFlatConfigOrdering(repoRoot, violations) {
	const eslintPath = path.join(repoRoot, 'eslint.config.mts');
	if (!fs.existsSync(eslintPath)) return;
	const content = fs.readFileSync(eslintPath, 'utf8');
	const broadIdx = content.indexOf("files: ['src/**/*.ts']");
	const narrowIdx = content.indexOf("files: ['src/core/**/*.ts', 'src/ports/**/*.ts']");
	if (broadIdx === -1 || narrowIdx === -1 || broadIdx >= narrowIdx) {
		violations.push({
			rule: 'eslint-config-order',
			file: 'eslint.config.mts',
			line: 1,
			message:
				"eslint.config.mts MUST declare `files: ['src/**/*.ts']` strictly BEFORE `files: ['src/core/**/*.ts', 'src/ports/**/*.ts']` so flat-config rule resolution preserves the hexagonal `no-restricted-imports` union.",
		});
	}
}

function checkManifestAndVersionsInvariants(repoRoot, violations) {
	const npmrcPath = path.join(repoRoot, '.npmrc');
	if (fs.existsSync(npmrcPath)) {
		const npmrc = fs.readFileSync(npmrcPath, 'utf8');
		if (/^\s*save-exact\s*=\s*true\b/m.test(npmrc)) {
			violations.push({
				rule: 'manifest-versions-invariant',
				file: '.npmrc',
				line: 1,
				message:
					'Never set `save-exact=true` in `.npmrc` — pin production `dependencies` explicitly with `--save-exact` and keep `^` on `devDependencies`.',
			});
		}
	}

	const pkgPath = path.join(repoRoot, 'package.json');
	let pkg = null;
	if (fs.existsSync(pkgPath)) {
		try {
			pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
			if (typeof pkg.version !== 'string' || !SEMVER_EXACT_RE.test(pkg.version)) {
				violations.push({
					rule: 'manifest-versions-invariant',
					file: 'package.json',
					line: 1,
					message: `package.json "version" must be valid SemVer (found ${JSON.stringify(pkg.version)}).`,
				});
			}
			for (const [dep, spec] of Object.entries(pkg.dependencies ?? {})) {
				if (typeof spec !== 'string' || !SEMVER_EXACT_RE.test(spec)) {
					violations.push({
						rule: 'manifest-versions-invariant',
						file: 'package.json',
						line: 1,
						message: `Production dependency "${dep}" must be pinned to an exact x.y.z version (found ${JSON.stringify(spec)}).`,
					});
				}
			}
			for (const [devDep, spec] of Object.entries(pkg.devDependencies ?? {})) {
				const ok =
					devDep === 'typescript'
						? typeof spec === 'string' && SEMVER_TILDE_RE.test(spec)
						: typeof spec === 'string' && SEMVER_CARET_RE.test(spec);
				if (!ok) {
					violations.push({
						rule: 'manifest-versions-invariant',
						file: 'package.json',
						line: 1,
						message:
							devDep === 'typescript'
								? `devDependency "typescript" must use a "~x.y.z" range (found ${JSON.stringify(spec)}).`
								: `devDependency "${devDep}" must use a "^x.y.z" range (found ${JSON.stringify(spec)}).`,
					});
				}
			}
		} catch (err) {
			violations.push({
				rule: 'manifest-versions-invariant',
				file: 'package.json',
				line: 1,
				message: `Failed to parse package.json: ${err instanceof Error ? err.message : String(err)}`,
			});
		}
	}

	const manifestPath = path.join(repoRoot, 'manifest.json');
	const versionsPath = path.join(repoRoot, 'versions.json');
	if (!fs.existsSync(manifestPath) || !fs.existsSync(versionsPath)) {
		return;
	}
	try {
		const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
		const versions = JSON.parse(fs.readFileSync(versionsPath, 'utf8'));
		if (manifest.id !== 'rhizome') {
			violations.push({
				rule: 'manifest-versions-invariant',
				file: 'manifest.json',
				line: 1,
				message: `manifest.json "id" must remain "rhizome" (found "${String(manifest.id)}").`,
			});
		}
		if (manifest.isDesktopOnly !== false) {
			violations.push({
				rule: 'manifest-versions-invariant',
				file: 'manifest.json',
				line: 1,
				message: 'manifest.json "isDesktopOnly" must remain false.',
			});
		}
		if (typeof manifest.version !== 'string' || !SEMVER_EXACT_RE.test(manifest.version)) {
			violations.push({
				rule: 'manifest-versions-invariant',
				file: 'manifest.json',
				line: 1,
				message: `manifest.json "version" must be valid SemVer (found ${JSON.stringify(manifest.version)}).`,
			});
		}
		if (
			typeof manifest.minAppVersion !== 'string' ||
			!SEMVER_EXACT_RE.test(manifest.minAppVersion)
		) {
			violations.push({
				rule: 'manifest-versions-invariant',
				file: 'manifest.json',
				line: 1,
				message: `manifest.json "minAppVersion" must be valid SemVer (found ${JSON.stringify(manifest.minAppVersion)}).`,
			});
		}
		if (pkg && typeof pkg.version === 'string' && manifest.version !== pkg.version) {
			violations.push({
				rule: 'manifest-versions-invariant',
				file: 'manifest.json',
				line: 1,
				message: `manifest.json version ("${String(manifest.version)}") must equal package.json version ("${pkg.version}").`,
			});
		}
		for (const [verKey, minApp] of Object.entries(versions)) {
			if (
				!SEMVER_EXACT_RE.test(verKey) ||
				typeof minApp !== 'string' ||
				!SEMVER_EXACT_RE.test(minApp)
			) {
				violations.push({
					rule: 'manifest-versions-invariant',
					file: 'versions.json',
					line: 1,
					message: `Invalid SemVer mapping in versions.json: ${JSON.stringify(verKey)} -> ${JSON.stringify(minApp)}.`,
				});
			}
		}
		if (versions['0.2.0'] !== '1.14.0') {
			violations.push({
				rule: 'manifest-versions-invariant',
				file: 'versions.json',
				line: 1,
				message: `Historical released entry "0.2.0": "1.14.0" in versions.json must remain intact (found ${JSON.stringify(versions['0.2.0'])}).`,
			});
		}
		if (
			typeof manifest.version === 'string' &&
			manifest.version !== '0.2.0' &&
			versions[manifest.version] !== manifest.minAppVersion
		) {
			violations.push({
				rule: 'manifest-versions-invariant',
				file: 'versions.json',
				line: 1,
				message: `versions.json["${manifest.version}"] (${JSON.stringify(versions[manifest.version])}) must match manifest.json minAppVersion ("${String(manifest.minAppVersion)}").`,
			});
		}
	} catch (err) {
		violations.push({
			rule: 'manifest-versions-invariant',
			file: 'manifest.json',
			line: 1,
			message: `Failed to parse manifest.json or versions.json: ${err instanceof Error ? err.message : String(err)}`,
		});
	}
}

// Audits all production TypeScript modules under `src/` against Chunk 4.1r1 code-health ratchets.
export function auditCodeHealth(options = {}) {
	const repoRoot = path.resolve(options.repoRoot ?? process.cwd());
	const legacyCeilings = options.legacyFileCeilings ?? LEGACY_FILE_CEILINGS;
	const structuralExemptions = options.structuralExemptions ?? STRUCTURAL_EXEMPTIONS;
	const stateAllowlist = options.moduleStateAllowlist ?? MODULE_STATE_ALLOWLIST;
	const defaultMaxLines = options.defaultMaxLines ?? DEFAULT_MAX_LINES;
	const mainMaxLines = options.mainMaxLines ?? MAIN_TS_MAX_LINES;
	const shrinkThreshold = options.ratchetShrinkThreshold ?? RATCHET_SHRINK_THRESHOLD;

	const violations = [];
	const srcFiles = collectSourceFiles(path.join(repoRoot, 'src'), repoRoot);
	const seenRelPaths = new Set();
	const matchedStateAllowlist = new Set();

	for (const file of srcFiles) {
		seenRelPaths.add(file.rel);

		if (ORACLE_FILENAME_RE.test(file.base)) {
			violations.push({
				rule: 'test-only-symbol',
				file: file.rel,
				line: 1,
				message: `Test oracle module "${file.rel}" must live under tests/helpers/oracle/, not src/.`,
			});
		}

		const content = fs.readFileSync(file.abs, 'utf8');
		const lineCount = countFileLines(content);
		const hasStructuralExemption = Object.prototype.hasOwnProperty.call(
			structuralExemptions,
			file.rel,
		);
		const hasLegacyCeiling = Object.prototype.hasOwnProperty.call(legacyCeilings, file.rel);
		const baseLimit = file.rel === 'src/main.ts' ? mainMaxLines : defaultMaxLines;
		const effectiveCeiling = hasStructuralExemption
			? structuralExemptions[file.rel]
			: hasLegacyCeiling
				? legacyCeilings[file.rel]
				: baseLimit;

		if (lineCount > effectiveCeiling) {
			violations.push({
				rule: 'file-size-ceiling',
				file: file.rel,
				line: lineCount,
				message: hasStructuralExemption
					? `File has ${lineCount} lines, exceeding its STRUCTURAL_EXEMPTIONS limit of ${effectiveCeiling} lines.`
					: hasLegacyCeiling
						? `File has ${lineCount} lines, exceeding its ratcheted LEGACY_FILE_CEILINGS limit of ${effectiveCeiling} lines.`
						: `File has ${lineCount} lines, exceeding the ${effectiveCeiling}-line module limit.`,
			});
		} else if (hasLegacyCeiling && lineCount <= baseLimit) {
			violations.push({
				rule: 'file-size-ratchet',
				file: file.rel,
				line: lineCount,
				message: `File shrunk to ${lineCount} lines (<= ${baseLimit}) — delete "${file.rel}" from LEGACY_FILE_CEILINGS in scripts/check-code-health.mjs to lock it under the default cap.`,
			});
		} else if (hasLegacyCeiling && lineCount <= effectiveCeiling - shrinkThreshold) {
			violations.push({
				rule: 'file-size-ratchet',
				file: file.rel,
				line: lineCount,
				message: `File shrunk from ${effectiveCeiling} to ${lineCount} lines (>= ${shrinkThreshold}-line drop) — lower LEGACY_FILE_CEILINGS["${file.rel}"] to ${lineCount}.`,
			});
		}

		const sf = ts.createSourceFile(
			file.rel,
			content,
			ts.ScriptTarget.Latest,
			true,
			ts.ScriptKind.TS,
		);
		checkTestOnlyExports(sf, file.rel, violations);
		checkMockLeaks(sf, file.rel, violations);
		checkModuleState(sf, file.rel, stateAllowlist, matchedStateAllowlist, violations);
		checkImportSpecifiers(sf, file.rel, violations);
		checkAmbientTemporal(sf, file.rel, violations);
	}

	checkEslintFlatConfigOrdering(repoRoot, violations);
	checkManifestAndVersionsInvariants(repoRoot, violations);

	for (const ceilingRel of [
		...Object.keys(legacyCeilings),
		...Object.keys(structuralExemptions),
	]) {
		if (!seenRelPaths.has(ceilingRel)) {
			violations.push({
				rule: 'stale-file-ceiling',
				file: ceilingRel,
				line: 1,
				message: `Stale ceiling entry "${ceilingRel}" — file no longer exists; remove it from scripts/check-code-health.mjs.`,
			});
		}
	}

	for (const stateKey of stateAllowlist) {
		if (!matchedStateAllowlist.has(stateKey)) {
			const [relFile = stateKey] = stateKey.split('::');
			violations.push({
				rule: 'stale-module-state-allowlist',
				file: relFile,
				line: 1,
				message: `Stale MODULE_STATE_ALLOWLIST entry "${stateKey}" — remove unused exemption from scripts/check-code-health.mjs.`,
			});
		}
	}

	return {
		ok: violations.length === 0,
		checkedFileCount: srcFiles.length,
		violations,
	};
}

export function runCheckCodeHealthCli(_argv = [], io = {}) {
	const stdout = io.stdout ?? ((msg) => console.log(msg));
	const stderr = io.stderr ?? ((msg) => console.error(msg));
	const result = auditCodeHealth({
		repoRoot: io.repoRoot,
		legacyFileCeilings: io.legacyFileCeilings,
		structuralExemptions: io.structuralExemptions,
		moduleStateAllowlist: io.moduleStateAllowlist,
	});

	if (!result.ok) {
		stderr(`Code-health check failed with ${result.violations.length} violation(s):\n`);
		for (const v of result.violations) {
			stderr(`  [${v.rule}] ${v.file}:${v.line} — ${v.message}`);
		}
		return 1;
	}

	stdout(`Code-health check passed (${result.checkedFileCount} production files audited).`);
	return 0;
}

const isMainEntry =
	typeof process.argv[1] === 'string' &&
	import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMainEntry) {
	process.exitCode = runCheckCodeHealthCli(process.argv.slice(2));
}
